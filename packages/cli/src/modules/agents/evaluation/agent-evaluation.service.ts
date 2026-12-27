import { raceWithAbort, throwIfAborted, type JSONObject } from '@n8n/agents';
import {
	AGENTS_APPROVALS_FLAG,
	applyAgentConfigOverrides,
	type InstanceAiEvalAgentPinnedClock,
	type InstanceAiEvalAgentRunOptions,
} from '@n8n/api-types';
import { AgentsConfig, isHumanReviewEnabled } from '@n8n/config';
import { Container, Service } from '@n8n/di';
import { TransactionRunner, type User } from '@n8n/db';
import { UserError } from '@n8n/errors';

import { CredentialsService } from '@/credentials/credentials.service';
import { KnowledgeStorageUsageService } from '@/modules/knowledge/files/knowledge-storage-usage.service';
import { KnowledgeAvailabilityService } from '@/modules/knowledge/knowledge-availability.service';
import { userHasScopes } from '@/permissions.ee/check-access';

import { AgentChatAttachmentService } from '../agent-chat-attachment.service';
import {
	AgentRuntimeReconstructionService,
	type ReconstructedAgentRuntime,
} from '../agent-runtime-reconstruction.service';
import {
	encodeAgentSandboxHostMetadata,
	hashAgentSandboxPrincipal,
} from '../agent-sandbox-principal';
import { AgentSkillRefsService } from '../agent-skill-refs.service';
import { AgentsSettingsService } from '../agents-settings.service';
import { AgentBackgroundJobService } from '../background/agent-background-job.service';
import { budgetChargeOptions, withBudgetGuardrail } from '../budget-guardrail';
import { AgentExecutionLogStore } from '../execution-log/agent-execution-log-store';
import { formatWakeMessage } from '../background/background-job-messages';
import { Agent, type ProjectAgent } from '../entities/agent.entity';
import { sanitizeToolName } from '../json-config/agent-config-composition';
import { fromAgentDocument, toAgentDocument } from '../json-config/agent-document';
import type { AgentSkillRefs } from '../json-config/agent-document';
import { AgentBackgroundJobRepository } from '../repositories/agent-background-job.repository';
import { AgentExecutionThreadRepository } from '../repositories/agent-execution-thread.repository';
import { AgentRepository } from '../repositories/agent.repository';
import { withToolGuardrails } from '../tool-guardrails';
import { environmentTimeZone } from '../tools/environment-tool';
import { createAgentCredentialProvider } from '../utils/agent-credential-provider';
import type {
	AgentEvaluationBackgroundJobs,
	AgentRuntimeInstrumentation,
	AgentEvaluationPreparationResult,
	AgentEvaluationRuntime,
	AgentEvaluationSkippedFeature,
} from './agent-evaluation.contracts';
import { EvalAgentMemoryReader, type StoredMemory } from './agent-evaluation-memory-reader';
import { createEvalWakeupTimerStore, type EvalWakeupTimerStore } from './eval-wakeup-timer.service';
import { pruneConfigForEval, summarizeTools } from './evaluation-config';

/** Production attaches these on the turn. Eval generate options do not carry them. */
function evalRunOptions(runtime: ReconstructedAgentRuntime): AgentEvaluationRuntime['runOptions'] {
	return (options, scope) => {
		const budgetInput = {
			budget: runtime.budget,
			sessionId: scope.sessionId,
			agentId: scope.agentId,
			...(runtime.modelCredentialGatewayManaged ? { modelCredentialGatewayManaged: true } : {}),
			...(runtime.budget?.alertConfigurationId
				? { alertConfigurationId: runtime.budget.alertConfigurationId }
				: {}),
			...(runtime.guardrailApproval ? { approvalContext: runtime.guardrailApproval } : {}),
		};
		return withToolGuardrails(withBudgetGuardrail(options, budgetInput), {
			toolGuardrails: runtime.toolGuardrails,
			modelGuardrails: runtime.modelGuardrails,
			toolRegistry: runtime.toolRegistry,
			guardrailModel: runtime.guardrailModel,
			guardrailModelId: runtime.guardrailModelId,
			budget: budgetChargeOptions(budgetInput),
			guardrailWorkflowContext: runtime.guardrailWorkflowContext,
			guardrailApproval: runtime.guardrailApproval,
		});
	};
}

type EvalThreadDeletionRefs = Extract<
	Awaited<ReturnType<AgentExecutionThreadRepository['deleteSession']>>,
	{ status: 'deleted' }
>['refs'];

@Service()
export class AgentEvaluationService {
	constructor(
		private readonly settings: AgentsSettingsService,
		private readonly repository: AgentRepository,
		private readonly skillRefs: AgentSkillRefsService,
		private readonly reconstruction: AgentRuntimeReconstructionService,
		private readonly credentials: CredentialsService,
		private readonly memoryReader: EvalAgentMemoryReader,
		private readonly threads: AgentExecutionThreadRepository,
		private readonly txRunner: TransactionRunner,
		private readonly backgroundJobs: AgentBackgroundJobService,
		private readonly backgroundJobRepository: AgentBackgroundJobRepository,
		private readonly chatAttachments: AgentChatAttachmentService,
		private readonly executionLogs: AgentExecutionLogStore,
		private readonly knowledgeStorageUsage: KnowledgeStorageUsageService,
		private readonly knowledgeAvailability: KnowledgeAvailabilityService,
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
	 * Best-effort cleanup of persisted eval threads, their descendant sub-agent
	 * sessions, background jobs, cascaded plans/checkpoints, and stored
	 * attachment binary data.
	 */
	async deleteEvalThreads(params: {
		projectId: string;
		agentId: string;
		userId: string;
		threadIds: string[];
	}): Promise<void> {
		for (const rootThreadId of params.threadIds) {
			try {
				const lineage = await this.collectThreadLineage(
					rootThreadId,
					params.agentId,
					params.projectId,
				);

				for (const entry of lineage) {
					await this.backgroundJobs.cancelForSession(entry.agentId, entry.threadId);
				}

				const externalCleanups: Array<{
					threadId: string;
					agentId: string;
					refs: EvalThreadDeletionRefs;
				}> = [];
				await this.txRunner.run({}, async (ctx) => {
					await this.backgroundJobRepository.deleteByParentThreadIds(
						lineage.map((entry) => entry.threadId),
						ctx,
					);

					for (const entry of [...lineage].reverse()) {
						const deletion = await this.threads.deleteSession(
							params.projectId,
							entry.agentId,
							entry.threadId,
							params.userId,
							ctx,
						);
						if (deletion?.status === 'deleted') {
							externalCleanups.push({ ...entry, refs: deletion.refs });
						}
					}
				});

				for (const { threadId, agentId, refs } of externalCleanups) {
					if (refs.attachmentBinaryDataIds.length > 0) {
						await this.chatAttachments.deleteStoredData(refs.attachmentBinaryDataIds, { threadId });
					}
					await this.deleteExternalExecutionLogs(agentId, threadId, refs.executionLogs);
				}
			} catch {
				// Best-effort cleanup: ignore missing or already-removed eval threads.
			}
		}
	}

	/** Timelines stored outside the database are not removed with the thread row. */
	private async deleteExternalExecutionLogs(
		agentId: string,
		threadId: string,
		executionLogs: EvalThreadDeletionRefs['executionLogs'],
	): Promise<void> {
		const refs = executionLogs.flatMap(({ id, storedAt }) =>
			storedAt === 'db' ? [] : [{ agentId, threadId, executionId: id, storedAt }],
		);
		if (refs.length > 0) await this.executionLogs.delete(refs);
	}

	/**
	 * The background jobs of an eval thread. Production wakes cannot run for an
	 * eval thread, so the eval harness waits on this state and runs the wake
	 * turns itself on its instrumented runtime.
	 */
	async evalBackgroundJobs(threadId: string): Promise<AgentEvaluationBackgroundJobs> {
		// Settles orphaned rows first, so a lost run does not look like a running job.
		const jobs = await this.backgroundJobs.listForThread(threadId);
		const unreceived = (
			await this.backgroundJobRepository.findWakeableUnconsumed(threadId, {})
		).filter((job) => job.status !== 'suspended');
		return {
			running: jobs.filter((job) => job.status === 'running').length,
			awaitingApproval: jobs.filter((job) => job.status === 'suspended').length,
			unreceived: unreceived.map(({ id, title, status }) => ({ id, title, status })),
			...(unreceived.length > 0 ? { wakeMessage: formatWakeMessage(unreceived) } : {}),
		};
	}

	/** Run an eval wake turn as an active wake of the thread, so it gets no duplicate cues. */
	async runEvalWake<T>(threadId: string, run: () => Promise<T>): Promise<T> {
		const { AgentWakeService } = await import('../background/agent-wake.service.js');
		return await Container.get(AgentWakeService).runAsActiveWake(threadId, run);
	}

	/** Mark background results as received after an eval wake turn delivered them. */
	async consumeEvalBackgroundResults(threadId: string, jobIds: string[]): Promise<void> {
		await this.backgroundJobs.markMailConsumed(threadId, jobIds);
	}

	private async collectThreadLineage(
		rootThreadId: string,
		rootAgentId: string,
		projectId: string,
	): Promise<Array<{ threadId: string; agentId: string }>> {
		const lineage: Array<{ threadId: string; agentId: string }> = [
			{ threadId: rootThreadId, agentId: rootAgentId },
		];
		const seen = new Set<string>([rootThreadId]);

		for (let index = 0; index < lineage.length; index++) {
			const children = await this.threads.findByParentThreadId(lineage[index].threadId, projectId);
			for (const child of children) {
				if (seen.has(child.id)) continue;
				seen.add(child.id);
				lineage.push({ threadId: child.id, agentId: child.agentId });
			}
		}

		return lineage;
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
		// The knowledge tools still run and give the model this error, so the result says why scores drop.
		const knowledgeOffReason = this.knowledgeAvailability.isModuleActive()
			? await this.knowledgeStorageUsage.getOverLimitMessage(agentId, {})
			: undefined;
		if (knowledgeOffReason) {
			skippedFeatures.push({ feature: 'knowledge', reason: knowledgeOffReason });
		}
		// Without approvals the runtime drops the guardrails, so a check of them would fail with no cause.
		const { tools, main } = config.config?.guardrails ?? {};
		if (
			(tools?.length || main?.length) &&
			!(await isHumanReviewEnabled(Container.get(AgentsConfig)))
		) {
			skippedFeatures.push({
				feature: 'guardrails',
				reason: `Guardrails do not run on this instance. Set N8N_AGENTS_MODULES=approval or the feature flag ${AGENTS_APPROVALS_FLAG}.`,
			});
		}
		const detached = Object.assign(new Agent(), saved, { schema: pruned.config, integrations: [] });
		const evalWakeupTimers = createEvalWakeupTimerStore();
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
						evalWakeupTimers,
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
		instrumentation: Omit<
			AgentRuntimeInstrumentation,
			'transformDelegatedAgentConfig' | 'wakeupTimers'
		>,
		evalWakeupTimers: EvalWakeupTimerStore,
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
			const runtime = await this.reconstruction.reconstructFromAgentEntity(
				{ ...snapshot, skills },
				createAgentCredentialProvider(this.credentials, projectId, user, snapshot.agent.id),
				'test',
				undefined,
				user,
				this.runtimeInstrumentation(instrumentation, skippedFeatures, evalWakeupTimers),
				'manual',
				hashAgentSandboxPrincipal({ type: 'n8n-user', userId: user.id }),
				{ abortSignal, previewChat },
			);
			if (abortSignal?.aborted) await runtime.agent.close();
			throwIfAborted(abortSignal);
			return { agent: runtime.agent, runOptions: evalRunOptions(runtime) };
		}, abortSignal);
	}

	private runtimeInstrumentation(
		instrumentation: Omit<
			AgentRuntimeInstrumentation,
			'transformDelegatedAgentConfig' | 'wakeupTimers'
		>,
		skippedFeatures: AgentEvaluationSkippedFeature[],
		evalWakeupTimers: EvalWakeupTimerStore,
	): AgentRuntimeInstrumentation {
		const pinnedNow = instrumentation.pinnedClock?.now;
		const wakeupNow =
			pinnedNow !== undefined ? () => new Date(pinnedNow) : instrumentation.memoryClock;

		return {
			...instrumentation,
			wakeupTimers: {
				service: evalWakeupTimers.service(wakeupNow),
				...(wakeupNow !== undefined ? { now: wakeupNow } : {}),
			},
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
