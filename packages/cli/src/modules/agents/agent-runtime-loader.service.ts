import type { Agent as RuntimeAgent } from '@n8n/agents';
import { Logger } from '@n8n/backend-common';
import {
	principalFromUser,
	ServiceAccountRepository,
	type OperationContext,
	type User,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { UnexpectedError, UserError } from '@n8n/errors';
import type { Principal } from '@n8n/permissions';

import { CredentialsService } from '@/credentials/credentials.service';

import { AgentCollectionTelemetryService } from './agent-collection-telemetry.service';
import type { ModelOverride } from './agent-context.contracts';
import { AgentGoalBasedFlagGate } from './agent-goal-based-flag-gate';
import {
	AgentRuntimeReconstructionService,
	type ReconstructedAgentRuntime,
} from './agent-runtime-reconstruction.service';
import type { AgentSandboxPrincipalHash } from './agent-sandbox-principal';
import { AgentSandboxRuntimeService } from './agent-sandbox-runtime.service';
import { AgentSkillRefsService } from './agent-skill-refs.service';
import { buildAgentConfigurationTelemetry } from './agent-telemetry';
import type { IAgentConfigurationTelemetryProperties } from './agent-telemetry.types';
import { AgentRepository } from './repositories/agent.repository';
import { SafeTestingFlagGate } from './simulation/safe-testing-flag-gate';
import type { SimulationSession } from './simulation/simulation-session';
import { createAgentCredentialProvider } from './utils/agent-credential-provider';
import { resolveAgentRunSource, type AgentRunSource } from './utils/agent-published-snapshot';
import {
	snapshotErrorHandling,
	type AgentErrorHandlingSnapshot,
} from './utils/extract-agent-workflow-refs';
import { getAgentOrThrow } from './utils/get-agent-or-throw';

export interface LoadAgentRuntimeParams {
	agentId: string;
	projectId: string;
	integrationType?: string;
	/** When true, load the published snapshot. */
	usePublishedVersion?: boolean;
	/**
	 * The calling n8n user. When present, node and workflow tools are filtered to
	 * what this user can access. Absent for published/integration runs, which keep
	 * project-scoped access.
	 */
	user?: User;
	sandboxPrincipalHash?: AgentSandboxPrincipalHash;
	/** Disable background-job tools and wake hints for task-triggered runtimes. */
	allowBackgroundTasks?: boolean;
	attributionUserId?: string;
	/** The `ctx` of the run that asks for the runtime. */
	ctx?: OperationContext;
	/**
	 * Build for the in-app preview chat, which gets an extra instruction saying
	 * the agent cannot change its own setup.
	 */
	previewChat?: boolean;
	/** A test run session whose hooks intercept tool calls for this run. */
	simulation?: SimulationSession;
	/** Run on this model and credential instead of the saved ones, for a model comparison. */
	modelOverride?: ModelOverride;
	/**
	 * The safe testing flag of `user`, when the caller already read it. A model comparison reads it one
	 * time and gives it to every replay turn. When it is absent, the preview chat reads the flag.
	 */
	safeTestingEnabled?: boolean;
	/**
	 * Set on evaluation and replay turns before they start. Nested turns inherit
	 * it. Error workflow dispatch skips these turns.
	 */
	evaluationTurn?: boolean;
}

/** The run source with the model and credential of the override. The agent entity is not changed. */
function withModelOverride(source: AgentRunSource, override: ModelOverride): AgentRunSource {
	const { schema } = source.agent;
	if (!schema) return source;
	return {
		...source,
		agent: {
			...source.agent,
			schema: { ...schema, model: override.model, credential: override.credential },
		},
	};
}

export interface AgentRuntime extends ReconstructedAgentRuntime {
	agentId: string;
	projectId: string;
	telemetryConfiguration: IAgentConfigurationTelemetryProperties;
	/**
	 * The agent's service account. Set only on a published runtime: a published
	 * run acts as this account. Draft and preview runtimes keep the builder.
	 */
	agentAccount?: Principal;
	/** Error handling of the version selected for this run. */
	errorHandling?: AgentErrorHandlingSnapshot;
}

const RUNTIME_CLOSE_TIMEOUT_MS = 10_000;

@Service()
export class AgentRuntimeLoaderService {
	constructor(
		private readonly logger: Logger,
		private readonly agentRepository: AgentRepository,
		private readonly agentRuntimeReconstructionService: AgentRuntimeReconstructionService,
		private readonly credentialsService: CredentialsService,
		private readonly agentSandboxRuntimeService: AgentSandboxRuntimeService,
		private readonly agentSkillRefs: AgentSkillRefsService,
		private readonly goalBasedFlags: AgentGoalBasedFlagGate,
		private readonly serviceAccountRepository: ServiceAccountRepository,
		private readonly collectionTelemetry: AgentCollectionTelemetryService,
		private readonly safeTestingFlagGate: SafeTestingFlagGate,
	) {}

	/**
	 * Build a fresh agent runtime from the DB for a single run.
	 * Callers must close the runtime with `closeRuntime` in a `finally` block.
	 */
	async loadRuntime(params: LoadAgentRuntimeParams): Promise<AgentRuntime> {
		if (this.agentSandboxRuntimeService.isEnabled() && !params.sandboxPrincipalHash) {
			throw new UserError(
				'Agent workspace scope is missing and the runtime cannot be reconstructed',
			);
		}

		const goalBasedFlags = await this.goalBasedFlags.resolveFlags();
		// The safe testing flag turns the MCP guard on in the preview chat of a draft. Read it only for
		// that runtime, which always has a user. Other runtimes do not wait for it. A caller that
		// already read the flag gives its value, and the flag is not read again.
		const safeTestingEnabled =
			params.safeTestingEnabled ??
			(params.previewChat && !params.usePublishedVersion && params.user
				? await this.safeTestingFlagGate.isEnabled(params.user)
				: undefined);

		const {
			agentId,
			projectId,
			integrationType,
			usePublishedVersion,
			user,
			sandboxPrincipalHash,
			allowBackgroundTasks,
			previewChat,
			attributionUserId,
			simulation,
			modelOverride,
			ctx,
			evaluationTurn,
		} = params;

		const agentEntity = await getAgentOrThrow(
			this.agentRepository,
			agentId,
			projectId,
			`Agent ${agentId} not found`,
		);

		const agentAccount = await this.loadAgentAccount(agentEntity.identityId, usePublishedVersion);

		const resolvedSource = await resolveAgentRunSource(
			agentEntity,
			usePublishedVersion === true,
			this.agentSkillRefs,
			{},
		);
		const runSource = modelOverride
			? withModelOverride(resolvedSource, modelOverride)
			: resolvedSource;

		// `user` is undefined for published/integration runs and set for in-app
		// chat, resume, and task-now runs. Forwarded to both the credential
		// provider (so credential lookups are scoped to what this user can access)
		// and the reconstruction service (so node/workflow tools the user cannot
		// run are dropped before the runtime is built).
		// The publisher is a personal-route fallback only. Passing them as `user`
		// would hide project credentials they can no longer read. Even when an
		// interactive caller is attributed (n8n Chat, Public API), a published run
		// resolves personal credentials as the publisher.
		const actingUserId =
			user === undefined && usePublishedVersion
				? (agentEntity.activeVersion?.publishedById ?? undefined)
				: undefined;
		const credentialProvider = createAgentCredentialProvider(
			this.credentialsService,
			projectId,
			user,
			agentId,
			ctx,
			actingUserId,
		);

		// Runs next to the reconstruction, so the count adds no wait to the build.
		const collectionCountPromise = this.collectionTelemetry.countCollections(agentId, projectId);
		const reconstruction = this.agentRuntimeReconstructionService.reconstructFromAgentEntity(
			runSource,
			credentialProvider,
			usePublishedVersion ? 'production' : 'test',
			integrationType,
			user,
			simulation?.instrumentation(),
			usePublishedVersion ? 'integrated' : 'manual',
			sandboxPrincipalHash,
			{
				previewChat,
				allowBackgroundTasks,
				attributionUserId,
				goalBasedFlags,
				ctx,
				...(safeTestingEnabled !== undefined ? { safeTestingEnabled } : {}),
				...(evaluationTurn ? { evaluationTurn: true } : {}),
			},
		);

		const reconstructed = await reconstruction;
		const collectionCount = await collectionCountPromise;

		return {
			...reconstructed,
			agentId,
			projectId,
			telemetryConfiguration: buildAgentConfigurationTelemetry(runSource, collectionCount),
			...(agentAccount !== undefined ? { agentAccount } : {}),
			errorHandling: snapshotErrorHandling(runSource.agent.schema),
		};
	}

	/**
	 * Best-effort close of a built agent runtime. Delegates to `agent.close()`,
	 * which disposes the runtime and disconnects attached MCP clients. Stops
	 * waiting after 10 seconds so a hung close cannot block the caller or mask
	 * the run's result. Errors are logged and never thrown.
	 */
	async closeRuntime(agent: RuntimeAgent, agentId: string): Promise<void> {
		const close = Promise.resolve().then(async () => await agent.close());
		void close.catch(() => {});

		let timeoutId: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<never>((_, reject) => {
			timeoutId = setTimeout(() => {
				reject(new Error(`Agent close timed out after ${RUNTIME_CLOSE_TIMEOUT_MS}ms`));
			}, RUNTIME_CLOSE_TIMEOUT_MS);
		});

		try {
			await Promise.race([close, timeout]);
		} catch (error) {
			this.logger.warn('[AgentRuntimeLoaderService] Failed to close agent resources', {
				agentId,
				error: error instanceof Error ? error.message : String(error),
			});
		} finally {
			clearTimeout(timeoutId);
		}
	}

	/**
	 * The principal of the agent's account, for a published runtime only. The
	 * account always exists, so a missing one is a bug: a run without it would
	 * act with no identity and send no audit event.
	 */
	private async loadAgentAccount(
		identityId: string,
		usePublishedVersion: boolean | undefined,
	): Promise<Principal | undefined> {
		if (!usePublishedVersion) return undefined;
		const account = await this.serviceAccountRepository.findWithRoleById(identityId);
		if (!account) {
			throw new UnexpectedError('Agent service account not found', { extra: { identityId } });
		}
		return principalFromUser(account);
	}
}
