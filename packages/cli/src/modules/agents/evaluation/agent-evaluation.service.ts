import { raceWithAbort, throwIfAborted, type JSONObject } from '@n8n/agents';
import {
	applyAgentConfigOverrides,
	type InstanceAiEvalAgentPinnedClock,
	type InstanceAiEvalAgentRunOptions,
} from '@n8n/api-types';
import { Service } from '@n8n/di';
import { ExecutionsConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import { UserError } from '@n8n/errors';

import { CredentialsService } from '@/credentials/credentials.service';
import { userHasScopes } from '@/permissions.ee/check-access';

import { AgentRuntimeReconstructionService } from '../agent-runtime-reconstruction.service';
import {
	encodeAgentSandboxHostMetadata,
	hashAgentSandboxPrincipal,
} from '../agent-sandbox-principal';
import { AgentSkillRefsService } from '../agent-skill-refs.service';
import { AgentsSettingsService } from '../agents-settings.service';
import { Agent, type ProjectAgent } from '../entities/agent.entity';
import { sanitizeToolName } from '../json-config/agent-config-composition';
import { fromAgentDocument, toAgentDocument } from '../json-config/agent-document';
import type { AgentSkillRefs } from '../json-config/agent-document';
import { AgentExecutionThreadRepository } from '../repositories/agent-execution-thread.repository';
import { AgentRepository } from '../repositories/agent.repository';
import { environmentTimeZone } from '../tools/environment-tool';
import { createAgentCredentialProvider } from '../utils/agent-credential-provider';
import type {
	AgentRuntimeInstrumentation,
	AgentEvaluationPreparationResult,
	AgentEvaluationSkippedFeature,
} from './agent-evaluation.contracts';
import { EvalAgentMemoryReader, type StoredMemory } from './agent-evaluation-memory-reader';
import { pruneConfigForEval, summarizeTools } from './evaluation-config';

@Service()
export class AgentEvaluationService {
	constructor(
		private readonly settings: AgentsSettingsService,
		private readonly executionsConfig: ExecutionsConfig,
		private readonly repository: AgentRepository,
		private readonly skillRefs: AgentSkillRefsService,
		private readonly reconstruction: AgentRuntimeReconstructionService,
		private readonly credentials: CredentialsService,
		private readonly memoryReader: EvalAgentMemoryReader,
		private readonly threads: AgentExecutionThreadRepository,
	) {}

	/** The zone that `get_environment` reports to an Agent run with this clock. */
	environmentTimeZone(pinnedClock?: InstanceAiEvalAgentPinnedClock): string {
		return environmentTimeZone(pinnedClock);
	}

	/**
	 * Ensure a persisted `AgentExecutionThread` row exists for an eval run so
	 * plan tools and background jobs satisfy foreign-key and parent-identity
	 * constraints. Returns host metadata encoding the eval sandbox scope.
	 */
	async ensureEvalThread(params: {
		threadId: string;
		agentId: string;
		agentName: string;
		projectId: string;
		userId: string;
	}): Promise<JSONObject> {
		await this.threads.findOrCreate(
			params.threadId,
			params.agentId,
			params.agentName,
			params.projectId,
			{ accessScope: 'user', ownerId: params.userId },
			{},
		);

		return encodeAgentSandboxHostMetadata({
			projectId: params.projectId,
			principalHash: hashAgentSandboxPrincipal({ type: 'n8n-user', userId: params.userId }),
		});
	}

	/**
	 * Best-effort cleanup of persisted eval threads and their cascaded plans,
	 * checkpoints, and session artifacts.
	 */
	async deleteEvalThreads(params: {
		projectId: string;
		agentId: string;
		userId: string;
		threadIds: string[];
	}): Promise<void> {
		for (const threadId of params.threadIds) {
			try {
				await this.threads.deleteSession(
					params.projectId,
					params.agentId,
					threadId,
					params.userId,
					{},
				);
			} catch {
				// Best-effort cleanup: ignore missing or already-removed eval threads.
			}
		}
	}

	/**
	 * What an eval Agent's memory stored for one simulated user (resource), so
	 * the judge can grade memory expectations against it.
	 */
	async readStoredMemory(
		agentId: string,
		resourceId: string,
		threadIds: string[],
	): Promise<StoredMemory> {
		return await this.memoryReader.read(agentId, resourceId, threadIds);
	}

	/** Flagged memories of the resource not yet turned into entries. */
	async pendingMemoryCandidateCount(agentId: string, resourceId: string): Promise<number> {
		return await this.memoryReader.pendingCandidateCount(agentId, resourceId);
	}

	private async accessError(
		user: User,
		projectId: string,
		agentId: string,
		abortSignal?: AbortSignal,
	) {
		if (this.executionsConfig.mode === 'queue') {
			return 'Agent eval execution requires main process mode — queue mode is not supported.';
		}
		if (!(await raceWithAbort(async () => await this.settings.getEnabled(), abortSignal))) {
			return 'Agents are disabled. Ask an instance admin to enable them in Settings > Agents.';
		}
		const canExecute = await raceWithAbort(
			async () => await userHasScopes(user, ['agent:execute'], false, { projectId }),
			abortSignal,
		);
		if (!canExecute) {
			return `Agent ${agentId} not found or not accessible`;
		}
		return undefined;
	}

	async prepare(
		user: User,
		projectId: string,
		agentId: string,
		runOptions: InstanceAiEvalAgentRunOptions = {},
	): Promise<AgentEvaluationPreparationResult> {
		const error = await this.accessError(user, projectId, agentId);
		if (error) return { error };
		const saved = await this.repository.findByIdAndProjectId(agentId, projectId);
		if (!saved) return { error: `Agent ${agentId} not found or not accessible` };
		if (!saved.schema) return { error: `Agent ${agentId} has no JSON config to run.` };

		const refs = await this.skillRefs.refsForDraft(saved, {});
		const document = applyAgentConfigOverrides(
			toAgentDocument(structuredClone(saved.schema), refs),
			runOptions.configOverrides,
		);
		if (!document.success) return { error: `Invalid agentRun.configOverrides: ${document.error}` };
		const { config, skippedFeatures } = pruneConfigForEval(document.config, {
			keepMemory: runOptions.keepMemory,
		});
		const pruned = fromAgentDocument(config);
		if ((saved.integrations ?? []).length > 0) {
			skippedFeatures.push({
				feature: 'integrations',
				reason:
					'Chat integrations are not attached in eval runs — the harness drives the agent directly.',
			});
		}
		const detached = Object.assign(new Agent(), saved, { schema: pruned.config, integrations: [] });
		return {
			preparation: {
				config: structuredClone(config),
				tools: summarizeTools(config, saved.tools ?? {}, sanitizeToolName),
				skippedFeatures,
				buildRuntime: async (instrumentation, abortSignal) =>
					await this.buildRuntime(
						user,
						projectId,
						{ agent: detached, skillRefs: pruned.skillRefs },
						skippedFeatures,
						instrumentation,
						abortSignal,
						runOptions.previewChat,
					),
			},
		};
	}

	private async buildRuntime(
		user: User,
		projectId: string,
		snapshot: { agent: ProjectAgent; skillRefs: AgentSkillRefs },
		skippedFeatures: AgentEvaluationSkippedFeature[],
		instrumentation: Omit<AgentRuntimeInstrumentation, 'transformDelegatedAgentConfig'>,
		abortSignal?: AbortSignal,
		previewChat?: boolean,
	) {
		const error = await this.accessError(user, projectId, snapshot.agent.id, abortSignal);
		if (error) throw new UserError(error);
		const skills = await raceWithAbort(
			async () => await this.skillRefs.skillsForRefs(snapshot.skillRefs, {}),
			abortSignal,
		);
		return await raceWithAbort(async () => {
			const { agent } = await this.reconstruction.reconstructFromAgentEntity(
				{ ...snapshot, skills },
				createAgentCredentialProvider(this.credentials, projectId, user, snapshot.agent.id),
				'test',
				undefined,
				user,
				this.runtimeInstrumentation(instrumentation, skippedFeatures),
				'manual',
				hashAgentSandboxPrincipal({ type: 'n8n-user', userId: user.id }),
				{ abortSignal, previewChat },
			);
			if (abortSignal?.aborted) await agent.close();
			throwIfAborted(abortSignal);
			return agent;
		}, abortSignal);
	}

	private runtimeInstrumentation(
		instrumentation: Omit<AgentRuntimeInstrumentation, 'transformDelegatedAgentConfig'>,
		skippedFeatures: AgentEvaluationSkippedFeature[],
	): AgentRuntimeInstrumentation {
		return {
			...instrumentation,
			transformDelegatedAgentConfig: (childConfig, context) => {
				const child = pruneConfigForEval(childConfig);
				skippedFeatures.push(
					...child.skippedFeatures.map((skip) => ({
						...skip,
						feature: `subAgent ${context.subAgentId}: ${skip.feature}`,
					})),
				);
				return child.config;
			},
		};
	}
}
