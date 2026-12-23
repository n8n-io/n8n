import type { Agent as RuntimeAgent } from '@n8n/agents';
import { Logger } from '@n8n/backend-common';
import { Time } from '@n8n/constants';
import {
	principalFromUser,
	ServiceAccountRepository,
	type OperationContext,
	type User,
} from '@n8n/db';
import { OnPubSubEvent, type PubSubCommandMap } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { UnexpectedError, UserError } from '@n8n/errors';
import type { Principal } from '@n8n/permissions';

import { CredentialsService } from '@/credentials/credentials.service';
import { TtlMap } from '@/utils/ttl-map';

import { AgentGoalBasedFlagGate, type AgentGoalBasedFlags } from './agent-goal-based-flag-gate';
import {
	hashAgentSandboxPrincipal,
	type AgentSandboxPrincipalHash,
} from './agent-sandbox-principal';
import { AgentSandboxRuntimeService } from './agent-sandbox-runtime.service';
import { AgentChangePublisher } from './agent-change-publisher.service';
import { AgentCollectionTelemetryService } from './agent-collection-telemetry.service';
import { AgentSkillRefsService } from './agent-skill-refs.service';
import type { ModelOverride } from './agent-context.contracts';
import { buildAgentConfigurationTelemetry } from './agent-telemetry';
import { AgentRuntimeReconstructionService } from './agent-runtime-reconstruction.service';
import type {
	ReconstructedAgentRuntime,
	UserToolAccessSnapshot,
} from './agent-runtime-reconstruction.service';
import type { IAgentConfigurationTelemetryProperties } from './agent-telemetry.types';
import { AgentRepository } from './repositories/agent.repository';
import { getAgentOrThrow } from './utils/get-agent-or-throw';
import { createAgentCredentialProvider } from './utils/agent-credential-provider';
import { resolveAgentRunSource, type AgentRunSource } from './utils/agent-published-snapshot';
import { SafeTestingFlagGate } from './simulation/safe-testing-flag-gate';
import type { SimulationSession } from './simulation/simulation-session';

export interface GetRuntimeParams {
	agentId: string;
	projectId: string;
	integrationType?: string;
	/** When true, load the published snapshot. */
	usePublishedVersion?: boolean;
	/**
	 * The calling n8n user. When present, the runtime is built with node/workflow
	 * tools filtered down to what this user can access, and the cache key is
	 * scoped to the caller so different users never share a runtime. Absent for
	 * published/integration runs, which keep today's project-scoped runtime.
	 */
	user?: User;
	sandboxPrincipalHash?: AgentSandboxPrincipalHash;
	/** Disable background-job tools and wake hints for task-triggered runtimes. */
	allowBackgroundTasks?: boolean;
	attributionUserId?: string;
	/**
	 * The `ctx` of the run that asks for the runtime. It builds the provider and
	 * the MCP client of a new runtime. It is not part of the cache key, so a
	 * cached runtime keeps the `ctx` of its first build. A run passes its own
	 * `ctx` to the tools in the run options.
	 */
	ctx?: OperationContext;
	/**
	 * Build for the in-app preview chat, which gets an extra instruction saying
	 * the agent cannot change its own setup. It makes the runtime unusable for
	 * every other surface, so it is part of the cache key.
	 */
	previewChat?: boolean;
	/**
	 * A test run. The session is part of the cache key, so no other run reuses its runtime.
	 * Nothing evicts the runtime when the session ends: it stays until the idle TTL expires.
	 */
	simulation?: SimulationSession;
	/**
	 * Run on this model and credential instead of the saved ones, for a model comparison. It is part of
	 * the cache key, so a run without it never gets this runtime.
	 */
	modelOverride?: ModelOverride;
	/**
	 * The safe testing flag of `user`, when the caller already read it. A model comparison reads it one
	 * time and gives it to every replay turn. When it is absent, the preview chat reads the flag.
	 */
	safeTestingEnabled?: boolean;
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

/**
 * How long a passing tool-access re-check stays valid. Cache hits inside this
 * window skip the DB checks entirely, so revoked access takes effect within
 * one interval instead of whenever the runtime happens to rebuild.
 */
const TOOL_ACCESS_RECHECK_INTERVAL_MS = Time.minutes.toMilliseconds;

export interface AgentRuntime extends ReconstructedAgentRuntime {
	agentId: string;
	projectId: string;
	telemetryConfiguration: IAgentConfigurationTelemetryProperties;
	/**
	 * Grants baked into the runtime's tool list and draft integrations at build.
	 * The sliding TTL can keep an active runtime alive indefinitely, so these
	 * are re-checked on cache hits (debounced) rather than waiting for
	 * eviction. Absent when no user-gated tool or integration made it into the
	 * runtime.
	 */
	userToolAccessSnapshot?: UserToolAccessSnapshot;
	/** Epoch ms of the last passing tool-access re-check (build counts as one). */
	toolAccessCheckedAt: number;
	/**
	 * `agents.runtimeRevision` read before the build. A cache hit compares it
	 * with the database, so a lost invalidation message cannot keep this
	 * runtime alive.
	 */
	runtimeRevision: number;
	/**
	 * The agent's service account. Set only on a published runtime: a published
	 * run acts as this account. Draft and preview runtimes keep the builder.
	 */
	agentAccount?: Principal;
}

interface RuntimeInitialization {
	token: symbol;
	promise: Promise<AgentRuntime>;
}

@Service()
export class AgentRuntimeCacheService {
	/**
	 * Cached agent runtimes.  Keys follow the pattern:
	 *   Draft:     `{agentId}:draft[:preview][:{integrationType}][:plans][:bg-tasks][:{callerScope}]`
	 *   Published: `{agentId}:published[:{integrationType}][:plans][:bg-tasks][:{callerScope}]`
	 *
	 * TTL = 30 minutes of inactivity (sliding — each cache hit refreshes the
	 * expiry) so actively used runtimes stay cached while idle agents are
	 * evicted and their memory freed without an explicit shutdown step.
	 * Because the slide can keep a runtime alive indefinitely, user-scoped
	 * runtimes re-verify their baked-in tool access grants on hits (see
	 * `toolAccessStillCurrent`) so revocations don't outlive the cache.
	 *
	 * Separating draft and published with explicit prefixes prevents a draft
	 * runtime from being mistakenly returned to a published-agent execution.
	 *
	 * With sandbox support enabled, caller scope is the workspace principal.
	 * Without it, draft runtimes retain equivalent per-user isolation via a hash.
	 */
	private readonly runtimes = new TtlMap<string, AgentRuntime>(
		30 * Time.minutes.toMilliseconds,
		undefined,
		(runtime) => this.closeAgentResources(runtime.agent, runtime.agentId),
	);

	private readonly runtimeInitializations = new Map<string, RuntimeInitialization>();

	private readonly toolAccessRechecks = new WeakMap<AgentRuntime, Promise<boolean>>();

	private readonly activeRuntimeLeases = new WeakMap<RuntimeAgent, number>();

	private readonly runtimesPendingClose = new WeakMap<RuntimeAgent, string>();

	constructor(
		private readonly logger: Logger,
		private readonly agentRepository: AgentRepository,
		private readonly changePublisher: AgentChangePublisher,
		private readonly agentRuntimeReconstructionService: AgentRuntimeReconstructionService,
		private readonly credentialsService: CredentialsService,
		private readonly agentSandboxRuntimeService: AgentSandboxRuntimeService,
		private readonly agentSkillRefs: AgentSkillRefsService,
		private readonly goalBasedFlags: AgentGoalBasedFlagGate,
		private readonly serviceAccountRepository: ServiceAccountRepository,
		private readonly collectionTelemetry: AgentCollectionTelemetryService,
		private readonly safeTestingFlagGate: SafeTestingFlagGate,
	) {}

	private computeRuntimeCacheKey(
		params: GetRuntimeParams,
		goalBasedFlags: AgentGoalBasedFlags,
		safeTestingEnabled?: boolean,
	): string {
		const sandboxEnabled = this.agentSandboxRuntimeService.isEnabled();
		const parts = [params.agentId, params.usePublishedVersion ? 'published' : 'draft'];
		// ponytail: a whole second runtime per agent just to carry one extra
		// instruction paragraph. Move to a per-run instruction override if
		// runtime count becomes a problem — `@n8n/agents` has no such option yet.
		if (params.previewChat) parts.push('preview');
		// A change of the flag must give a new runtime, so the guard follows the flag at once.
		if (safeTestingEnabled) parts.push('safe-testing');
		if (params.integrationType) parts.push(params.integrationType);
		if (goalBasedFlags.planToolsEnabled) parts.push('plans');
		if (params.allowBackgroundTasks !== false && goalBasedFlags.backgroundTasksEnabled) {
			parts.push('bg-tasks');
		}
		if (params.attributionUserId) parts.push(`attribution:${params.attributionUserId}`);
		if (params.simulation) parts.push(params.simulation.runtimeCacheKey);
		if (params.modelOverride) {
			parts.push(`model:${params.modelOverride.model}:${params.modelOverride.credential}`);
		}
		// Per-user runtimes have node/workflow tools filtered by that user's
		// access — keying by user id keeps them from colliding with each other
		// or with the unscoped (no-user) runtime.
		if (sandboxEnabled && params.sandboxPrincipalHash) {
			parts.push(`sandbox:${params.sandboxPrincipalHash}`);
		} else if (!params.usePublishedVersion && params.user) {
			parts.push(`user:${hashAgentSandboxPrincipal({ type: 'n8n-user', userId: params.user.id })}`);
		}
		return parts.join(':');
	}

	private isRuntimeCacheKeyForAgent(key: string, agentId: string): boolean {
		return key === agentId || key.startsWith(`${agentId}:`);
	}

	/**
	 * Drop all cached runtimes (draft and published) for an agent. Then advance
	 * the runtime revision and broadcast the invalidation, so that other
	 * processes rebuild their copies even when the broadcast is lost.
	 *
	 * Pass `skipBroadcast: true` from the pubsub handler to avoid a re-publish
	 * loop when applying an event received from another main.
	 */
	clearRuntimes(agentId: string, options: { skipBroadcast?: boolean } = {}): void {
		for (const key of this.runtimes.keys()) {
			if (!this.isRuntimeCacheKeyForAgent(key, agentId)) continue;
			const entry = this.runtimes.get(key);
			this.runtimes.delete(key);
			if (entry) this.closeAgentResources(entry.agent, agentId);
		}

		for (const key of this.runtimeInitializations.keys()) {
			if (this.isRuntimeCacheKeyForAgent(key, agentId)) {
				this.runtimeInitializations.delete(key);
			}
		}

		if (options.skipBroadcast) return;
		void this.invalidateOnOtherProcesses(agentId);
	}

	/**
	 * The revision bump is the durable signal: other processes see it on their
	 * next cache hit. The pub/sub message only frees their memory sooner.
	 */
	private async invalidateOnOtherProcesses(agentId: string): Promise<void> {
		try {
			await this.agentRepository.bumpRuntimeRevision(agentId);
		} catch (error) {
			this.logger.warn('[AgentRuntimeCacheService] Failed to advance the agent runtime revision', {
				agentId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
		await this.changePublisher.publish({ command: 'agent-config-changed', payload: { agentId } });
	}

	/**
	 * Whether the cached runtime still matches the agent revision in the
	 * database. Each hit reads one column by primary key. When the read fails,
	 * serve the cached runtime: the turn needs the database anyway and fails
	 * there with a clearer error.
	 */
	private async revisionStillCurrent(runtime: AgentRuntime): Promise<boolean> {
		try {
			const revision = await this.agentRepository.findRuntimeRevision(runtime.agentId);
			return revision === runtime.runtimeRevision;
		} catch (error) {
			this.logger.warn('[AgentRuntimeCacheService] Failed to read the agent runtime revision', {
				agentId: runtime.agentId,
				error: error instanceof Error ? error.message : String(error),
			});
			return true;
		}
	}

	/**
	 * Reconcile the local runtime cache when a peer main reports that an
	 * agent's configuration changed. The originating main has already cleared
	 * its own cache synchronously before publishing — this handler runs on
	 * every other main so the next request rebuilds the runtime from the
	 * current DB state.
	 */
	@OnPubSubEvent('agent-config-changed', { instanceType: 'main' })
	handleAgentConfigChanged(payload: PubSubCommandMap['agent-config-changed']): void {
		this.clearRuntimes(payload.agentId, { skipBroadcast: true });
	}

	/**
	 * Best-effort close of an agent instance. Delegates to `agent.close()`
	 * which disposes the runtime and disconnects any attached MCP clients.
	 * Errors are logged but never thrown.
	 */
	private closeAgentResources(agent: RuntimeAgent, agentId: string): void {
		if (this.activeRuntimeLeases.has(agent)) {
			this.runtimesPendingClose.set(agent, agentId);
			return;
		}

		agent.close().catch((error) => {
			this.logger.warn('[AgentRuntimeCacheService] Failed to close agent resources on eviction', {
				agentId,
				error: error instanceof Error ? error.message : String(error),
			});
		});
	}

	private acquireRuntimeLease(runtime: AgentRuntime): AgentRuntime {
		const { agent } = runtime;
		this.activeRuntimeLeases.set(agent, (this.activeRuntimeLeases.get(agent) ?? 0) + 1);
		return runtime;
	}

	releaseRuntimeLease(agent: RuntimeAgent): void {
		const activeLeases = this.activeRuntimeLeases.get(agent);
		if (activeLeases === undefined) return;
		if (activeLeases > 1) {
			this.activeRuntimeLeases.set(agent, activeLeases - 1);
			return;
		}

		this.activeRuntimeLeases.delete(agent);
		const agentId = this.runtimesPendingClose.get(agent);
		if (agentId !== undefined) {
			this.runtimesPendingClose.delete(agent);
			this.closeAgentResources(agent, agentId);
		}
	}

	/**
	 * Return a leased cached runtime, or reconstruct one from the DB.
	 * Callers must release the lease in a `finally` block.
	 */
	async getRuntime(params: GetRuntimeParams): Promise<AgentRuntime> {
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
		const cacheKey = this.computeRuntimeCacheKey(params, goalBasedFlags, safeTestingEnabled);

		const cached = this.runtimes.get(cacheKey);
		if (cached) {
			const runtime = await this.acquireCachedRuntime(cacheKey, cached, params);
			if (runtime) return runtime;
		}

		const initialization = this.runtimeInitializations.get(cacheKey);
		if (initialization) return this.acquireRuntimeLease(await initialization.promise);

		return this.acquireRuntimeLease(
			await this.initializeRuntime(cacheKey, params, goalBasedFlags, safeTestingEnabled).promise,
		);
	}

	/**
	 * Node/workflow tools are permission-filtered once at build time, so an
	 * actively used runtime kept alive by the sliding TTL would otherwise
	 * honor grants forever. Re-check the baked-in grants at most once per
	 * `TOOL_ACCESS_RECHECK_INTERVAL_MS`; hits inside the window are free.
	 */
	private async toolAccessStillCurrent(
		runtime: AgentRuntime,
		params: GetRuntimeParams,
	): Promise<boolean> {
		const { userToolAccessSnapshot } = runtime;
		const { user } = params;
		if (!userToolAccessSnapshot || !user) return true;
		if (Date.now() - runtime.toolAccessCheckedAt < TOOL_ACCESS_RECHECK_INTERVAL_MS) return true;

		const inFlight = this.toolAccessRechecks.get(runtime);
		if (inFlight) return await inFlight;

		const recheck = (async () => {
			try {
				const stillGranted = await this.agentRuntimeReconstructionService.userStillHasToolAccess(
					userToolAccessSnapshot,
					params.projectId,
					user,
				);
				if (stillGranted) runtime.toolAccessCheckedAt = Date.now();
				return stillGranted;
			} catch (error) {
				// Availability over freshness: a failing re-check must not take down
				// the chat — serve the cached runtime and retry next interval.
				runtime.toolAccessCheckedAt = Date.now();
				this.logger.warn('[AgentRuntimeCacheService] Failed to re-check tool access', {
					agentId: runtime.agentId,
					error: error instanceof Error ? error.message : String(error),
				});
				return true;
			}
		})();
		this.toolAccessRechecks.set(runtime, recheck);

		try {
			return await recheck;
		} finally {
			if (this.toolAccessRechecks.get(runtime) === recheck) {
				this.toolAccessRechecks.delete(runtime);
			}
		}
	}

	private async reconstructRuntime(
		params: GetRuntimeParams,
		goalBasedFlags: AgentGoalBasedFlags,
		safeTestingEnabled: boolean | undefined,
	): Promise<AgentRuntime> {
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

		// `user` here is whatever `computeRuntimeCacheKey` above already keyed
		// this build on — undefined for published/integration runs, set for
		// in-app chat/resume/task-now. Forwarded to both the credential provider
		// (so credential lookups are scoped to what this user can access) and
		// the reconstruction service (so node/workflow tools the user can't run
		// are dropped before the runtime is built).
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
			},
		);
		const {
			agent: agentInstance,
			toolRegistry,
			mcpServerAttributions,
			userToolAccessSnapshot,
			budget,
			toolGuardrails,
			modelGuardrails,
			guardrailModel,
			guardrailModelId,
			guardrailWorkflowContext,
			guardrailApproval,
		} = await reconstruction;

		const collectionCount = await collectionCountPromise;

		return {
			agent: agentInstance,
			agentId,
			toolRegistry,
			mcpServerAttributions,
			...(budget !== undefined ? { budget } : {}),
			...(toolGuardrails !== undefined ? { toolGuardrails } : {}),
			...(modelGuardrails !== undefined ? { modelGuardrails } : {}),
			...(guardrailModel !== undefined ? { guardrailModel } : {}),
			...(guardrailModelId !== undefined ? { guardrailModelId } : {}),
			...(guardrailWorkflowContext !== undefined ? { guardrailWorkflowContext } : {}),
			...(guardrailApproval !== undefined ? { guardrailApproval } : {}),
			projectId,
			telemetryConfiguration: buildAgentConfigurationTelemetry(runSource, collectionCount),
			...(userToolAccessSnapshot !== undefined ? { userToolAccessSnapshot } : {}),
			toolAccessCheckedAt: Date.now(),
			runtimeRevision: agentEntity.runtimeRevision,
			...(agentAccount !== undefined ? { agentAccount } : {}),
		};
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
		if (!account)
			throw new UnexpectedError('Agent service account not found', { extra: { identityId } });
		return principalFromUser(account);
	}

	private async acquireCachedRuntime(
		cacheKey: string,
		cached: AgentRuntime,
		params: GetRuntimeParams,
	): Promise<AgentRuntime | undefined> {
		const [revisionStillCurrent, accessStillCurrent] = await Promise.all([
			this.revisionStillCurrent(cached),
			this.toolAccessStillCurrent(cached, params),
		]);
		const current = this.runtimes.get(cacheKey);
		// The access check can race with cache invalidation or replacement.
		if (current !== cached) {
			if (current) return this.acquireRuntimeLease(current);
			return undefined;
		}
		if (revisionStillCurrent && accessStillCurrent) {
			this.runtimes.touch(cacheKey);
			return this.acquireRuntimeLease(cached);
		}
		// Rebuild after another process changed the agent, or after a grant is revoked.
		this.runtimes.delete(cacheKey);
		this.closeAgentResources(cached.agent, params.agentId);
		return undefined;
	}

	private initializeRuntime(
		cacheKey: string,
		params: GetRuntimeParams,
		goalBasedFlags: AgentGoalBasedFlags,
		safeTestingEnabled: boolean | undefined,
	): RuntimeInitialization {
		const token = Symbol(cacheKey);
		const runtimeInitialization: RuntimeInitialization = {
			token,
			promise: (async () => {
				const runtime = await this.reconstructRuntime(params, goalBasedFlags, safeTestingEnabled);
				if (this.runtimeInitializations.get(cacheKey)?.token !== token) {
					this.closeAgentResources(runtime.agent, params.agentId);
					throw new Error(`Agent ${params.agentId} runtime initialization was invalidated`);
				}

				this.runtimes.set(cacheKey, runtime);
				const cachedRuntime = this.runtimes.get(cacheKey);
				if (!cachedRuntime) throw new Error(`Agent ${params.agentId} failed to reconstruct`);
				return cachedRuntime;
			})(),
		};
		runtimeInitialization.promise = runtimeInitialization.promise.finally(() => {
			if (this.runtimeInitializations.get(cacheKey)?.token === token) {
				this.runtimeInitializations.delete(cacheKey);
			}
		});
		this.runtimeInitializations.set(cacheKey, runtimeInitialization);

		return runtimeInitialization;
	}
}
