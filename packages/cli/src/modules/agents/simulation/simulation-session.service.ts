import { createHash } from 'node:crypto';

import type { AgentJsonConfig, ToolTestCapability } from '@n8n/api-types';
import { AI_GATEWAY_MANAGED_TAG, isCredentialAgentIntegration } from '@n8n/api-types';
import { CredentialsFinderService, TelemetryProxy } from '@n8n/backend-services';
import { LockAcquisitionTimeoutError, Logger } from '@n8n/backend-common';
import { WorkflowRepository, type User } from '@n8n/db';
import { OnPubSubEvent, OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { NotFoundError, OperationalError, UnexpectedError, UserError } from '@n8n/errors';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

import { Time } from '@n8n/constants';
import { isRecord } from '@n8n/utils/is-record';
import { nodeNameToToolName } from 'n8n-workflow';

import { TtlMap } from '@/utils/ttl-map';

import { AgentSkillRefsService } from '../agent-skill-refs.service';
import { summarizeTools } from '../evaluation/evaluation-config';
import { sanitizeToolName } from '../json-config/agent-config-composition';
import { toAgentDocument } from '../json-config/agent-document';
import { AgentExecutionThreadRepository } from '../repositories/agent-execution-thread.repository';
import { AgentExecutionRepository } from '../repositories/agent-execution.repository';
import { AgentRepository } from '../repositories/agent.repository';
import { ChatIntegrationRegistry } from '../integrations/agent-chat-integration';
import { getIntegrationToolConnectionDescriptors } from '../integrations/integration-tool-factory';
import { instrumentedRunGap } from '../tools/instrumented-run-guard';
import { findWorkflowToolWorkflows } from '../tools/workflow-tool-workflow-resolver';
import { nodeSimulationGap } from './non-http-node-types';
import { SafeTestingFlagGate } from './safe-testing-flag-gate';
import {
	countBy,
	noBlockedReasons,
	safeTrack,
	telemetryBackend,
	telemetrySource,
} from './safe-testing-telemetry';
import { SimulationBackendRegistry } from './simulation-backend-registry';
import {
	type HeldActionDescriptor,
	SimulationSession,
	type SimulationSessionInit,
} from './simulation-session';
import type { SimulationWorldStore } from './simulation-world-store';
import { TestChatModelService } from './test-chat-model.service';
import { SIMULATOR_BACKENDS, TestChatSimulatorFlag } from './test-chat-simulator-flag';
import {
	type OpenWorldInput,
	type SimulatedAgent,
	type SimulatedTool,
	type SimulationBackend,
	type SimulationBackendId,
	type SimulationWorld,
	type SimulatorModel,
	SimulatorUnavailableError,
	type WorldLostReason,
} from './tool-simulation.contracts';
import type { TestChatSimulatorChoice } from '../types/test-chat-simulator';

export interface OpenSimulationInput {
	user: User;
	agentId: string;
	projectId: string;
	/** The thread ID. One world per test chat. */
	testChatId: string;
	/** Seeds a new world. */
	message: string;
	/**
	 * The caller asked for a test run (preview chat in `test` mode). Without it a new chat runs
	 * live even with the flag on, so nothing changes until the panel lets users choose.
	 */
	testRunRequested?: boolean;
	/** Aborts when the turn stops. A test world that still opens then stops too. */
	signal?: AbortSignal;
}

/**
 * The longest time held actions keep a session past its idle time, counted from when the session
 * opened. After it, an idle session expires and its held actions are lost.
 */
export const HELD_ACTIONS_MAX_SESSION_LIFETIME_MS = 4 * Time.hours.toMilliseconds;

/** An idle session expires after this time, and so does its saved world. */
export const IDLE_SESSION_TTL_MS = 30 * Time.minutes.toMilliseconds;

/**
 * The largest saved world. Above it a main does not save the world: it deletes the saved copy and
 * keeps the world in its own memory, so another main opens a new world instead of an old one.
 */
export const SAVED_WORLD_MAX_BYTES = 2 * 1024 * 1024;

/** The most worlds that one main holds open. A test chat past it runs with every tool blocked. */
export const MAX_OPEN_WORLDS_PER_MAIN = 500;

/** The longest time a turn or a Run waits for the lock of its test chat. */
export const TEST_CHAT_LOCK_WAIT_MS = 30 * Time.seconds.toMilliseconds;

/** The lock of a main that stops expires this long after its last renewal. */
const TEST_CHAT_LOCK_LEASE_MS = 30 * Time.seconds.toMilliseconds;

/** A hold that is never given back ends after this time, so the chat does not stay locked. */
const TEST_CHAT_MAX_HOLD_MS = 30 * Time.minutes.toMilliseconds;

export const TEST_CHAT_BUSY =
	'Another reply or Run is in progress in this test chat. Try again when it ends.';

/** Shown on the first tool call after a main dropped the save of an earlier turn or Run. */
export const SAVE_LOST_DETAIL =
	'The test world of this chat could not keep the changes of an earlier reply or Run, because another request changed the chat at the same time. Those changes are gone, together with any actions that they put on hold. Other actions on hold are still there.';

/** The hold of a test chat by a turn or a Run. */
export interface TestChatHold {
	/**
	 * Aborts when the lock ends: this main lost it, or the hold reached its longest time. Then
	 * another main can work on the chat, so a Run must not start more real actions. A turn goes
	 * on: it sends no real writes, and its save checks the revision of the world.
	 */
	signal: AbortSignal;
	/** Gives the lock back. */
	release: () => Promise<void>;
}

/** The claim of a held action replay. `token` is absent when the mains share no store. */
export interface HeldActionClaim {
	token?: string;
}

export interface WorldStoreLimits {
	maxSavedWorldBytes?: number;
	maxOpenWorlds?: number;
	testChatLockWaitMs?: number;
}

/** The simulator of a test chat that started before n8n saved the simulator of each chat. */
const LEGACY_TEST_CHAT_SIMULATOR: TestChatSimulatorChoice = { simulator: 'llm-mock' };

/** Decides whether a draft run is a test run. A marked test chat stays one, also with the flag off. */
@Service()
export class SimulationSessionService {
	private readonly sessions = new TtlMap<string, CachedSession>(
		IDLE_SESSION_TTL_MS,
		// A short sweep closes an idle world soon after it expires.
		5 * Time.minutes.toMilliseconds,
		// An expired world is never served again, so the backend can delete what it holds.
		(expired) => {
			void this.closeWorld(expired.session);
			void this.deleteSaved(expired);
		},
		// The held actions exist only in the session, so it stays until they are committed.
		// The cap stops an abandoned chat from keeping its world open for ever.
		(cached) =>
			cached.session.hasPendingHeldActions() &&
			Date.now() - cached.createdAt < HELD_ACTIONS_MAX_SESSION_LIFETIME_MS,
	);

	private readonly opening = new Map<string, Promise<SimulationSession | undefined>>();

	private readonly restoring = new Map<string, Promise<RestoreOutcome>>();

	/**
	 * Chats that the user reset, with the number of the reset. Their next world is new on purpose,
	 * so it is not a lost world.
	 */
	private readonly resetChats = new TtlMap<string, number>(
		HELD_ACTIONS_MAX_SESSION_LIFETIME_MS,
		5 * Time.minutes.toMilliseconds,
	);

	private resets = 0;

	/** Set when several mains serve test chats. Without it a main keeps its worlds to itself. */
	private worldStore: SimulationWorldStore | undefined;

	private maxSavedWorldBytes = SAVED_WORLD_MAX_BYTES;

	private maxOpenWorlds = MAX_OPEN_WORLDS_PER_MAIN;

	private testChatLockWaitMs = TEST_CHAT_LOCK_WAIT_MS;

	/** Worlds that open or restore now, and count for the cap before they are cached. */
	private reservedWorlds = 0;

	constructor(
		private readonly logger: Logger,
		private readonly flagGate: SafeTestingFlagGate,
		private readonly registry: SimulationBackendRegistry,
		private readonly agentRepository: AgentRepository,
		private readonly skillRefs: AgentSkillRefsService,
		private readonly threadRepository: AgentExecutionThreadRepository,
		private readonly executionRepository: AgentExecutionRepository,
		private readonly workflowRepository: WorkflowRepository,
		private readonly chatIntegrations: ChatIntegrationRegistry,
		private readonly credentialsFinder: CredentialsFinderService,
		private readonly telemetry: TelemetryProxy,
		private readonly simulatorFlag: TestChatSimulatorFlag,
		private readonly testChatModel: TestChatModelService,
	) {}

	private backendFor(choice: TestChatSimulatorChoice): SimulationBackend | undefined {
		return this.registry.get(SIMULATOR_BACKENDS[choice.simulator]);
	}

	/**
	 * Returns the active simulation session bound to this owner, project, agent, and test chat.
	 * Returns nothing when the test chat was removed or the connections of the draft changed,
	 * so the held actions of that world cannot run.
	 */
	async getSession(params: SessionOwner): Promise<SimulationSession | undefined> {
		const key = sessionKey(params);
		// A turn that opens the world now caches its session at the end. A restore that runs during
		// the open would cache another world of the chat, and one of the two worlds is lost.
		await this.opening.get(key)?.catch(() => undefined);
		await this.dropIfStale(key);
		// Another main can have run the last turn of the chat and saved its world. A session without
		// a world holds no held actions, so a restored world replaces it.
		if (this.sessions.get(key)?.session.worldId === undefined) await this.restore(params);
		const cached = this.sessions.get(key);
		if (!cached) return undefined;
		const valid = await this.isStillValid(params, cached);
		// A new turn can replace the entry during the lookups. Its world is not the one read here.
		if (this.sessions.get(key) !== cached) return undefined;
		if (!valid) {
			this.dropSession(key, cached);
			return undefined;
		}
		this.sessions.touch(key);
		return cached.session;
	}

	/** The checks of each turn: the thread keeps its marker and the connections did not change. */
	private async isStillValid(params: SessionOwner, cached: CachedSession): Promise<boolean> {
		if (
			cached.marked &&
			!(await this.threadRepository.findTestChatState(params.testChatId))?.testChat
		) {
			return false;
		}
		if (cached.bindingDigest === undefined) return true;
		const { config } = await this.describeAgent(params.agentId, params.projectId);
		return (await this.bindingFor(config, params.user)).digest === cached.bindingDigest;
	}

	/**
	 * Call it when a turn ends before its agent started, for example because the user stopped it or
	 * the runtime did not load. The turn stays in the chat as a finished one, and a chat with a
	 * finished turn and no marker runs live. So a new test chat gets its marker here. Never throws.
	 * `source` is the run source of the turn, for telemetry only.
	 */
	async keepUnstartedTestChat(owner: SessionOwner, source?: string): Promise<void> {
		const key = sessionKey(owner);
		const cached = this.sessions.get(key);
		if (!cached || cached.marked) return;
		try {
			// Without the mark of a world: no turn used this one, so a later turn cannot lose it.
			const saved = await this.threadRepository.markTestChat(owner.testChatId, cached.choice);
			if (saved && sameChoice(saved.simulator, cached.choice)) {
				cached.marked = true;
				if (saved.started) cached.trackStart(source);
				return;
			}
		} catch (error) {
			this.logger.warn('[SafeTesting] Failed to mark a test chat whose turn did not start', {
				testChatId: owner.testChatId,
				error: error instanceof Error ? error.message : String(error),
			});
			return;
		}
		// The turn has no thread, or another main saved a different simulator.
		this.dropSession(key, cached);
	}

	async openForDraftRun(input: OpenSimulationInput): Promise<SimulationSession | undefined> {
		const session = await this.openSession(input);
		session?.startTurn(input.signal);
		if (session) await this.tellLostSave(input, session);
		return session;
	}

	/**
	 * True when a turn must hold the lock of its chat. A live chat has no saved world, so it takes
	 * no lock. The marker of a test chat is in the database, so each main sees it. Without a store
	 * a hold does nothing, so the thread is not read.
	 */
	async needsTestChatLock({
		testChatId,
		testRunRequested,
	}: Pick<OpenSimulationInput, 'testChatId' | 'testRunRequested'>): Promise<boolean> {
		if (testRunRequested || !this.worldStore) return true;
		return (await this.threadRepository.findTestChatState(testChatId))?.testChat === true;
	}

	/**
	 * Holds the lock of the test chat for a turn or a Run of held actions, so that only one of
	 * them works on the saved world at a time. Without a store each main keeps its worlds to
	 * itself, so it needs no lock.
	 */
	async holdTestChat(owner: SessionOwner): Promise<TestChatHold> {
		const store = this.worldStore;
		const withoutLock = { signal: new AbortController().signal, release: async () => {} };
		if (!store) return withoutLock;
		let release!: () => void;
		const released = new Promise<void>((resolve) => (release = resolve));
		let acquired!: (signal: AbortSignal) => void;
		const held = new Promise<AbortSignal>((resolve) => (acquired = resolve));
		const cap = setTimeout(() => release(), TEST_CHAT_MAX_HOLD_MS);
		cap.unref();
		const lease = store.withChatLock(
			sessionKey(owner),
			async (signal) => {
				acquired(signal);
				await released;
			},
			{ waitTimeoutMs: this.testChatLockWaitMs, leaseTtlMs: TEST_CHAT_LOCK_LEASE_MS },
		);
		// A lease that fails after the race must not be an unhandled rejection.
		void lease.catch(() => undefined);
		let signal: AbortSignal;
		try {
			signal = await Promise.race([held, lease.then(async () => await held)]);
		} catch (error) {
			clearTimeout(cap);
			if (error instanceof LockAcquisitionTimeoutError && error.sawContention) {
				throw new UserError(TEST_CHAT_BUSY);
			}
			// The store does not answer. A save still checks its revision, so a lost save shows.
			this.logger.warn('[SafeTesting] Failed to lock the test chat, so it runs without the lock', {
				error: error instanceof Error ? error.message : String(error),
			});
			return withoutLock;
		}
		return {
			signal,
			release: async () => {
				clearTimeout(cap);
				release();
				await lease.catch(() => undefined);
			},
		};
	}

	/** The world that was saved first can live longer than the dropped one, up to the cap. */
	private async markSaveLost(
		store: SimulationWorldStore,
		key: string,
		generation: number,
	): Promise<void> {
		try {
			await store.markSaveLost(key, generation, HELD_ACTIONS_MAX_SESSION_LIFETIME_MS);
		} catch (error) {
			this.logger.warn('[SafeTesting] Failed to mark the dropped save of a test chat', {
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/**
	 * Tells the user when a main dropped the save of an earlier turn or Run. The mark stays in the
	 * store until a tool call shows the message, because a turn can end without a tool call and
	 * another main can run the next one. Never fails the turn.
	 */
	private async tellLostSave(owner: SessionOwner, session: SimulationSession): Promise<void> {
		const store = this.worldStore;
		const key = sessionKey(owner);
		const generation = this.sessions.get(key)?.generation;
		if (!store || session.worldId === undefined || generation === undefined) return;
		const warn = (message: string) => (error: unknown) =>
			this.logger.warn(message, { error: error instanceof Error ? error.message : String(error) });
		try {
			if (await store.hasSaveLost(key, generation)) {
				session.noteLostWorld(SAVE_LOST_DETAIL, () => {
					void store
						.clearSaveLost(key, generation)
						.catch(warn('[SafeTesting] Failed to clear the lost save mark of a test chat'));
				});
			}
		} catch (error) {
			warn('[SafeTesting] Failed to read the lost save mark of a test chat')(error);
		}
	}

	private async openSession(input: OpenSimulationInput): Promise<SimulationSession | undefined> {
		const key = sessionKey(input);
		await this.dropIfStale(key);
		// Such a world belongs to the connections of the draft, so each turn checks them again.
		const cached = this.sessions.get(key);
		const bound = cached
			? this.backendFor(cached.choice)?.worldDependsOnDraftConnections === true
			: false;
		// A session without a world tries to open the world again on each turn.
		const retry = cached?.session.worldId === undefined;
		if (cached && !bound && !retry) {
			this.sessions.touch(key);
			// Keep the same session, but use the current tools.
			cached.session.updateCapabilities(
				await this.capabilitiesFor(
					await this.describeAgent(input.agentId, input.projectId),
					cached.choice,
					this.modelOf(input),
				),
			);
			return cached.session;
		}
		// Overlapping turns of a new chat share one open, so the chat gets one world.
		const opening = this.opening.get(key);
		if (opening) {
			let shared: SimulationSession | undefined;
			try {
				shared = await opening;
			} catch (error) {
				// Only the turn that opened the world stopped, so this turn opens its own.
				if (error instanceof OpenStoppedError) return await this.openForDraftRun(input);
				throw error;
			}
			const opened = this.sessions.get(key);
			const sharedBound =
				opened !== undefined &&
				this.backendFor(opened.choice)?.worldDependsOnDraftConnections === true;
			// The draft can change during the shared open, so this turn checks the binding itself.
			if (sharedBound && shared) return await this.openForDraftRun(input);
			// A shared open that came back live never answers a caller that asked for a test run.
			if (shared || !input.testRunRequested) return shared;
			return await this.openForDraftRun(input);
		}
		const open = (
			cached && !retry ? this.reuseOrReplace(input, key, cached) : this.openNew(input, cached)
		).finally(() => this.opening.delete(key));
		this.opening.set(key, open);
		try {
			return await open;
		} catch (error) {
			// The reason of the signal tells the caller that this is a stop and not a failure.
			if (error instanceof OpenStoppedError) input.signal?.throwIfAborted();
			throw error;
		}
	}

	/** Only for a backend whose world depends on the connections of the draft. */
	private async reuseOrReplace(
		input: OpenSimulationInput,
		key: string,
		cached: CachedSession,
	): Promise<SimulationSession | undefined> {
		// A session that stored the marker and finds it gone belongs to a thread that was removed.
		if (
			cached.marked &&
			!(await this.threadRepository.findTestChatState(input.testChatId))?.testChat
		) {
			this.dropSession(key, cached);
			return await this.openNew(input);
		}
		const described = await this.describeAgent(input.agentId, input.projectId);
		// Checked every turn: a credential the owner can no longer use changes the binding, so
		// the world that holds data copied through it is dropped.
		const binding = await this.bindingFor(described.config, input.user);
		if (binding.digest === cached.bindingDigest && this.sessions.touch(key)) {
			cached.session.updateCapabilities(
				await this.capabilitiesFor(
					withBindingGaps(described, binding),
					cached.choice,
					this.modelOf(input),
				),
			);
			return cached.session;
		}
		// The old session leaves the cache, so a switch back to its connections opens a new world.
		this.dropSession(key, cached);
		// The thread keeps its marker, so the replacement still detects a removed thread.
		return await this.createSession(input, described, cached.choice, cached.marked, binding);
	}

	/**
	 * The saved MCP connections of the draft and, for each credential, whether the owner can
	 * still use it and its type. Only IDs and types are read, never a secret.
	 */
	private async bindingFor(config: AgentJsonConfig, owner: User): Promise<ConnectionBinding> {
		const servers = config.mcpServers ?? [];
		const credentialIds = [
			...new Set(
				servers
					.filter((server) => (server.authentication ?? 'none') !== 'none')
					.map((server) => server.credential)
					.filter((id): id is string => !!id && id !== AI_GATEWAY_MANAGED_TAG),
			),
		];
		// Stricter than seeing it: a see-only role cannot drive the credential's secret, so a
		// server whose credential the owner can only see stays out of the world.
		const states = new Map(
			await Promise.all(
				credentialIds.map(
					async (id) =>
						[
							id,
							await this.credentialsFinder.findCredentialForUser(id, owner, ['credential:read'], {
								excludeSeeOnlyRoles: true,
							}),
						] as const,
				),
			),
		);
		// Not `updatedAt`: a rename or an OAuth2 token refresh changes it, and would drop the world.
		const credentialState = (id: string | undefined) => {
			if (!id || !states.has(id)) return null;
			return states.get(id)?.type ?? 'unusable';
		};
		const unusableServers = new Set(
			servers
				.filter((server) => credentialState(server.credential) === 'unusable')
				.map((server) => server.name),
		);
		return { digest: bindingDigest(config, credentialState), unusableServers };
	}

	/** An expired entry is already gone and closed by `onExpire`, so it is not closed twice. */
	private dropSession(key: string, cached: CachedSession): void {
		if (!this.sessions.delete(key)) return;
		void this.closeWorld(cached.session);
		void this.deleteSaved(cached);
	}

	/** Deletes the saved world of a session that ends, unless another main saved a newer one. */
	private async deleteSaved(cached: CachedSession): Promise<void> {
		if (!this.worldStore || cached.revision === undefined) return;
		await this.worldStore.delete(cached.key, cached.revision).catch((error: unknown) => {
			this.logger.warn('[SafeTesting] Failed to delete a saved world', {
				error: error instanceof Error ? error.message : String(error),
			});
		});
	}

	/** The worlds end with the process, so the backend can delete what they hold. */
	@OnShutdown()
	async shutdown(): Promise<void> {
		this.sessions.dispose();
		this.resetChats.dispose();
		// The sweep closes the expired entries, so the loop closes only the live ones.
		this.sessions.sweep();
		const sessions = [...this.sessions].map(([, cached]) => cached.session);
		this.sessions.clear();
		await Promise.all(sessions.map(async (session) => await this.closeWorld(session)));
	}

	/** Lets the backend delete what a world holds. Never fails the turn. */
	private async closeWorld(session: SimulationSession): Promise<void> {
		const { worldId } = session;
		const backend = session.backend ? this.registry.get(session.backend) : undefined;
		if (!worldId || !backend?.closeWorld) return;
		// `then` also catches a backend that throws before it returns a promise.
		const closeWorld = backend.closeWorld.bind(backend);
		await Promise.resolve()
			.then(async () => await closeWorld(worldId))
			.catch((error: unknown) => {
				this.logger.warn('[SafeTesting] Failed to close a simulated world', {
					worldId,
					error: error instanceof Error ? error.message : String(error),
				});
			});
	}

	private async openNew(
		input: OpenSimulationInput,
		/** A cached session without a world. It stays when the world fails to open again. */
		worldless?: CachedSession,
	): Promise<SimulationSession | undefined> {
		// Read first: a reset after this point drops the world of this turn, so the next turn uses it.
		const seenReset = this.resetChats.get(sessionKey(input));
		// A test chat stays one, also with the flag off. A new chat is a test run only when asked for.
		const thread = await this.threadRepository.findTestChatState(input.testChatId);
		if (!thread?.testChat) {
			if (!input.testRunRequested) return undefined;
			// A message that asked for a test run must never run live, so it fails instead.
			if (!(await this.flagGate.isEnabled(input.user))) {
				throw new UserError('Test runs are not available, so this message did not run.');
			}
			// The mode is fixed when the chat starts, so a live chat never turns into a test chat.
			// A running execution is this turn: the message queue claims a preview message only
			// when no turn of the thread runs or waits, so an earlier live turn has finished.
			if (await this.executionRepository.hasFinishedByThread(input.testChatId)) {
				throw new UserError('This chat runs live. Start a new chat to run a test.');
			}
		}
		// The flag decides only when the chat starts. Later turns, a restart and another main use
		// the simulator that the chat saved, also when the flag changed since. A test chat from
		// before the simulator column ran on the LLM mock, so it stays there, and the mark of
		// this turn saves that.
		const choice =
			worldless?.choice ??
			(thread?.testChat
				? (thread.simulator ?? LEGACY_TEST_CHAT_SIMULATOR)
				: await this.simulatorFlag.pick(input.user));
		let lostWorld: WorldLostReason | undefined;
		let replaces: number | undefined;
		if (thread?.testChat) {
			// Another main can have run the earlier turns of this chat and saved its world.
			const restored = await this.restore(input, input.message);
			if (restored && 'session' in restored) {
				this.wasReset(input, seenReset);
				return restored.session;
			}
			replaces = restored?.replaces;
			lostWorld = await this.lostWorldReason(input, choice, restored, worldless, seenReset, {
				hadWorld: thread.hadWorld,
			});
		}
		// After a restart or an expired cache, a test chat gets a new world.
		return await this.createSession(
			input,
			await this.describeAgent(input.agentId, input.projectId),
			choice,
			thread?.testChat === true,
			undefined,
			worldless,
			lostWorld,
			replaces,
		).catch((error: unknown) => {
			// The reset still has no new world, so the next turn needs its mark too.
			const key = sessionKey(input);
			if (
				error instanceof OpenStoppedError &&
				seenReset !== undefined &&
				!this.resetChats.get(key)
			) {
				this.resetChats.set(key, seenReset);
			}
			throw error;
		});
	}

	/**
	 * Why a test chat with earlier turns has no world to go on with. `undefined` when it lost
	 * nothing: the user reset the chat, the chat never had a world, or the backend keeps no state.
	 * `hadWorld` comes from the thread, so it holds on each main and after a restart. The saved
	 * world can expire, so the store alone cannot tell a lost world from a chat without one.
	 */
	private async lostWorldReason(
		owner: SessionOwner,
		choice: TestChatSimulatorChoice,
		restored: Exclude<RestoreOutcome, { session: SimulationSession }>,
		worldless: CachedSession | undefined,
		seenReset: number | undefined,
		{ hadWorld }: { hadWorld: boolean },
	): Promise<WorldLostReason | undefined> {
		// A reset that the user asked for starts a new world on purpose.
		if (this.wasReset(owner, seenReset)) return undefined;
		// As on the main that ran the earlier turns, new connections start a new world on purpose.
		if (restored && 'connectionsChanged' in restored) return undefined;
		// Only a world with state is saved. A saved world that this main could not restore held
		// state, also when the backend of this main keeps no state now, as a Gym that did not load
		// and has no LLM mock that saves its worlds.
		const savedWorldLost = restored?.lost === 'world_restore_failed';
		// A session without a world keeps the reason of the turn that lost the world, if any.
		// Another main can have saved a world since then, so a failed restore of it comes first.
		if (worldless && !savedWorldLost) return worldless.lostWorld;
		// A chat whose first world never opened lost nothing. A saved world proves that one opened.
		if (!savedWorldLost && !hadWorld) return undefined;
		if (!savedWorldLost && !(await this.keepsWorldState(this.backendFor(choice)))) {
			return undefined;
		}
		const reason = restored?.lost ?? 'world_missing';
		this.logger.info('[SafeTesting] A test chat lost its world and starts a new one', {
			agentId: owner.agentId,
			testChatId: owner.testChatId,
			reason,
		});
		return reason;
	}

	/**
	 * True when the user reset the chat. Only a turn that started after the reset clears the
	 * mark: the reset drops the world of an earlier turn, so the next turn needs the mark too.
	 */
	private wasReset(owner: SessionOwner, seenReset: number | undefined): boolean {
		const key = sessionKey(owner);
		const reset = this.resetChats.get(key);
		if (reset === undefined) return false;
		if (reset === seenReset) this.resetChats.delete(key);
		return true;
	}

	/** A backend that cannot save its worlds, or whose worlds keep no state now, loses nothing. */
	private async keepsWorldState(backend: SimulationBackend | undefined): Promise<boolean> {
		if (!backend?.saveWorld) return false;
		if (!backend.worldsKeepState) return true;
		try {
			return await backend.worldsKeepState();
		} catch {
			return false;
		}
	}

	private async createSession(
		input: OpenSimulationInput,
		describedAgent: DescribedAgent,
		choice: TestChatSimulatorChoice,
		/** True when the thread already holds the test chat marker. */
		marked = false,
		knownBinding?: ConnectionBinding,
		worldless?: CachedSession,
		lostWorld?: WorldLostReason,
		/**
		 * The revision of a saved world that this main could not restore. The first save of the
		 * new world replaces it. Without it, that save fails and the turn's held actions are lost.
		 */
		replaces?: number,
	): Promise<SimulationSession> {
		const backend = this.backendFor(choice);
		const binding = backend?.worldDependsOnDraftConnections
			? (knownBinding ?? (await this.bindingFor(describedAgent.config, input.user)))
			: undefined;
		const described = binding ? withBindingGaps(describedAgent, binding) : describedAgent;
		const firstMessage = seedMessage(described.config, input.message);
		const model = this.modelOf(input);
		const capabilities = await this.capabilitiesFor(described, choice, model);
		// Read before the world opens, so a reset during the open makes the saves of this world fail.
		const generation = await this.readGeneration(sessionKey(input));
		let world: SimulationWorld | undefined;
		let unavailableDetail: string | undefined;
		if (!backend) {
			unavailableDetail = 'No simulator is set up on this instance.';
		} else if (!this.reserveWorld()) {
			unavailableDetail = OPEN_WORLDS_FULL;
		} else {
			try {
				world = await backend.openWorld({
					...worldInput(input, described, choice, firstMessage, model),
					...(lostWorld ? { lostWorld } : {}),
					...(input.signal ? { signal: input.signal } : {}),
				});
			} catch (error) {
				if (input.signal?.aborted) {
					// `keepUnstartedTestChat` marks a new test chat from this session, without a world.
					if (!marked && !worldless) {
						this.cacheSession(
							input,
							{ world: undefined, capabilities },
							{ marked, choice, createdAt: Date.now(), firstMessage, generation },
						);
					}
					throw new OpenStoppedError('The turn stopped before its test world opened.');
				}
				unavailableDetail =
					error instanceof SimulatorUnavailableError
						? error.message
						: 'The simulator could not start.';
				this.logger.warn('[SafeTesting] Failed to open a simulated world', {
					agentId: input.agentId,
					error: error instanceof Error ? error.message : String(error),
				});
			} finally {
				// The session is cached below without a wait, so the world stays counted.
				this.reservedWorlds--;
			}
		}
		// Keep the same session, so the chat keeps its runtime while the world is missing.
		if (!world && worldless) {
			worldless.session.updateCapabilities(capabilities);
			worldless.session.updateUnavailableDetail(unavailableDetail);
			this.sessions.touch(sessionKey(input));
			return worldless.session;
		}
		return this.cacheSession(
			input,
			{
				world,
				unavailableDetail,
				capabilities,
				// The message says that the chat runs on a new world, so only a world that opened gets it.
				...(world && lostWorld ? { lostWorldDetail: LOST_WORLD_DETAILS[lostWorld] } : {}),
			},
			// The binding stays in this process. The backend never receives it.
			{
				marked,
				choice,
				...(binding ? { bindingDigest: binding.digest } : {}),
				createdAt: Date.now(),
				firstMessage,
				generation,
				// Only a world can replace the saved one. A session without a world never saves.
				...(world && replaces !== undefined ? { replaces } : {}),
				// The next turn tries to open a world again. That world then gets the message.
				...(!world && lostWorld ? { lostWorld } : {}),
			},
		);
	}

	private cacheSession(
		owner: SessionOwner,
		init: Pick<
			SimulationSessionInit,
			| 'world'
			| 'unavailableDetail'
			| 'capabilities'
			| 'heldActions'
			| 'simulatedReviews'
			| 'lostWorldDetail'
		>,
		state: Omit<CachedSession, 'session' | 'key' | 'trackStart'>,
	): SimulationSession {
		const key = sessionKey(owner);
		const { choice } = state;
		const session = new SimulationSession({
			testChatId: owner.testChatId,
			...init,
			// Runs before each turn's agent starts. Without the marker a later turn could run live.
			markTestChat: async (source) => {
				// Once for each session with a world, in the same statement as the marker. A later
				// turn without a world, on any main, then knows that the chat lost one.
				const markWorld = init.world !== undefined && !entry.worldMarked;
				const saved = await this.threadRepository.markTestChat(owner.testChatId, choice, markWorld);
				if (!saved) {
					throw new UnexpectedError('Could not mark the test chat, so this test run cannot start.');
				}
				if (markWorld) entry.worldMarked = true;
				entry.marked = true;
				// Another main saved a different simulator first. The next turn opens a session on it.
				if (!sameChoice(saved.simulator, choice)) {
					this.dropSession(key, entry);
					throw new UserError('This test chat changed its simulator. Send the message again.');
				}
				// Not `entry.marked`: another main can have started the chat after this session opened.
				if (saved.started) entry.trackStart(source);
			},
			saveWorld: async () => await this.saveWorld(entry),
		});
		const entry: CachedSession = {
			session,
			key,
			trackStart: (source) =>
				this.trackTestRunStarted(owner, source, init.world, init.capabilities),
			...state,
		};
		this.sessions.set(key, entry);
		return session;
	}

	/** Shares the worlds of test chats with the other mains, and sets the caps of this main. */
	useWorldStore(store: SimulationWorldStore | undefined, limits: WorldStoreLimits = {}): void {
		this.worldStore = store;
		this.maxSavedWorldBytes = limits.maxSavedWorldBytes ?? SAVED_WORLD_MAX_BYTES;
		this.maxOpenWorlds = limits.maxOpenWorlds ?? MAX_OPEN_WORLDS_PER_MAIN;
		this.testChatLockWaitMs = limits.testChatLockWaitMs ?? TEST_CHAT_LOCK_WAIT_MS;
	}

	/**
	 * The reset generation of the chat, for the saves of a session that opens now. `undefined`
	 * without a store, or when the read fails: the session then never saves its world.
	 */
	private async readGeneration(key: string): Promise<number | undefined> {
		if (!this.worldStore) return undefined;
		try {
			return await this.worldStore.generation(key);
		} catch (error) {
			this.logger.warn(
				'[SafeTesting] Failed to read the reset generation of a test chat. Its world stays on this main.',
				{ error: error instanceof Error ? error.message : String(error) },
			);
			return undefined;
		}
	}

	/**
	 * Takes a slot for a world that opens. Counts the worlds that still open, so overlapping
	 * opens cannot pass the cap. The caller frees the slot once the world is cached or failed.
	 */
	private reserveWorld(): boolean {
		let open = this.reservedWorlds;
		for (const [, cached] of this.sessions) if (cached.session.worldId !== undefined) open++;
		if (open >= this.maxOpenWorlds) {
			this.logger.warn('[SafeTesting] This main holds the most test worlds it can open', {
				maxOpenWorlds: this.maxOpenWorlds,
			});
			return false;
		}
		this.reservedWorlds++;
		return true;
	}

	/**
	 * Claims the replay of a held action in the store that the mains share, so two mains cannot
	 * run one action twice. `true` without a store: the claim of the session is enough. The claim
	 * lives as long as a saved copy of the world from before the replay can.
	 *
	 * The claim is not shorter before the replay starts. A main that stops after the claim leaves
	 * no record of whether the write went out, so the claim must stay: a retry then reports the
	 * action as committed instead of sending it a second time. The commit reads the session
	 * first, so the session is cached here. The fallback TTL is the longest a session can live.
	 */
	async claimHeldAction(
		owner: SessionOwner,
		actionId: string,
	): Promise<HeldActionClaim | undefined> {
		if (!this.worldStore) return {};
		const key = sessionKey(owner);
		const cached = this.sessions.get(key);
		const ttlMs = cached ? this.savedWorldTtlMs(cached) : HELD_ACTIONS_MAX_SESSION_LIFETIME_MS;
		const token = await this.worldStore.claimAction(key, actionId, ttlMs);
		return token === undefined ? undefined : { token };
	}

	/**
	 * Gives back the claim of a replay that did not start. Only this claim: a newer claim of the
	 * action stays. Never fails the commit.
	 */
	async releaseHeldAction(
		owner: SessionOwner,
		actionId: string,
		claim: HeldActionClaim,
	): Promise<void> {
		if (!this.worldStore || claim.token === undefined) return;
		const key = sessionKey(owner);
		await this.worldStore.releaseAction(key, actionId, claim.token).catch((error: unknown) => {
			this.logger.warn('[SafeTesting] Failed to release a held action claim', {
				error: error instanceof Error ? error.message : String(error),
			});
		});
	}

	/**
	 * The time a saved world lives after a save: the idle time of a session, or up to the cap of
	 * a session whose held actions wait.
	 */
	private savedWorldTtlMs(entry: CachedSession): number {
		if (!entry.session.hasPendingHeldActions()) return IDLE_SESSION_TTL_MS;
		const left = HELD_ACTIONS_MAX_SESSION_LIFETIME_MS - (Date.now() - entry.createdAt);
		return Math.max(IDLE_SESSION_TTL_MS, left);
	}

	/**
	 * Saves the world and the held actions of a session, after a turn or a commit. A failure is
	 * logged and does not fail the turn: the next main then opens an older or a new world.
	 */
	private async saveWorld(entry: CachedSession): Promise<void> {
		// A turn and a commit can save at once. One at a time, so an older export never writes
		// over a newer one, and each save reads the revision that the save before it wrote.
		const save = (entry.saving ?? Promise.resolve()).then(async () => await this.saveNow(entry));
		entry.saving = save;
		await save;
	}

	private async saveNow(entry: CachedSession): Promise<void> {
		const store = this.worldStore;
		const { session, key } = entry;
		const { worldId } = session;
		// A save runs in the `finally` of a turn or a commit. All of it is in the `try`, so a
		// failure is logged and never replaces the error of the turn.
		try {
			const backend = session.backend ? this.registry.get(session.backend) : undefined;
			const { generation } = entry;
			// A later turn on this main found a newer saved world and dropped this session while its
			// turn or Run still ran, so the changes are gone. After a reset the store marks nothing.
			if (store && entry.superseded && generation !== undefined) {
				await this.markSaveLost(store, key, generation);
				return;
			}
			if (!store || !worldId || !backend?.saveWorld || this.sessions.get(key) !== entry) return;
			// The generation could not be read, so a save could bring back a world that a reset cleared.
			if (generation === undefined) return;
			const world = await backend.saveWorld(worldId);
			if (world === undefined) return;
			const heldActions = session.listHeldActions();
			const data = savedTestChatJson(
				{
					format: SAVED_TEST_CHAT_FORMAT,
					version: SAVED_TEST_CHAT_VERSION,
					backend: backend.id,
					worldId,
					choice: entry.choice,
					heldActions,
					simulatedReviews: session.listSimulatedReviews(),
					marked: entry.marked,
					createdAt: entry.createdAt,
					firstMessage: entry.firstMessage,
					...(entry.bindingDigest !== undefined ? { bindingDigest: entry.bindingDigest } : {}),
				},
				world,
			);
			// A reset or a newer world can drop the session during the export. Its world must not
			// come back in the store.
			if (this.sessions.get(key) !== entry) {
				if (entry.superseded) await this.markSaveLost(store, key, generation);
				return;
			}
			const bytes = Buffer.byteLength(data);
			if (bytes > this.maxSavedWorldBytes) {
				// An old copy must not answer on another main: it would miss the writes since.
				// Without a revision this session never saved, so a saved world is from another main,
				// unless it is the world that this session replaces.
				const own = entry.revision ?? entry.replaces;
				if (own !== undefined) await store.delete(key, own);
				entry.revision = undefined;
				entry.replaces = undefined;
				this.logger.warn(
					'[SafeTesting] The test chat world is too large to save. It stays on this main, and a turn on another main starts a new world.',
					{ worldId, bytes, maxBytes: this.maxSavedWorldBytes },
				);
				return;
			}
			// The store checks the generation in the same step as the write, so a reset that runs
			// during this save either deletes the new revision or makes the save fail. A replay
			// claim of a pending action then lives as long as this saved world.
			const pending = heldActions
				.filter((action) => action.committedAt === undefined && action.failedAt === undefined)
				.map((action) => action.actionId);
			const ttlMs = this.savedWorldTtlMs(entry);
			const expected = entry.revision ?? entry.replaces;
			let revision = await store.save(key, data, expected, ttlMs, generation, pending);
			// The saved world that this session holds or replaces left the store during the turn
			// (it expired, or another main deleted it), so nothing is saved now. A newer world of
			// another main stays. The generation check still stops a save from before a reset.
			if (
				revision === undefined &&
				expected !== undefined &&
				(await store.revision(key)) === undefined
			) {
				revision = await store.save(key, data, undefined, ttlMs, generation, pending);
			}
			if (revision === undefined) {
				this.logger.warn(
					'[SafeTesting] Another main saved the test chat world first, or the chat was reset. This main drops its copy.',
					{ worldId },
				);
				// The changes of this turn or Run are gone, so the next turn on any main tells the
				// user.
				await this.markSaveLost(store, key, generation);
				// Its revision is old, so each later save would fail too. Not `dropSession`: the
				// saved world is newer, or the reset already cleared it.
				if (this.sessions.get(key) === entry) {
					this.sessions.delete(key);
					await this.closeWorld(session);
				}
				return;
			}
			entry.revision = revision;
			entry.replaces = undefined;
		} catch (error) {
			this.logger.warn('[SafeTesting] Failed to save a simulated world', {
				worldId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/**
	 * Opens the world that another main saved, with its held actions. Shares a running restore.
	 * `undefined` when the mains share no store.
	 * `message` is the message of the turn that restores the world. A restore outside a turn has
	 * no message. The world gets the first message of the chat, when the saved world has it.
	 */
	private async restore(owner: SessionOwner, message = ''): Promise<RestoreOutcome> {
		if (!this.worldStore) return undefined;
		const key = sessionKey(owner);
		const running = this.restoring.get(key);
		if (running) return await running;
		const restore = this.restoreSaved(owner, key, message).finally(() =>
			this.restoring.delete(key),
		);
		this.restoring.set(key, restore);
		return await restore;
	}

	private async restoreSaved(
		owner: SessionOwner,
		key: string,
		message: string,
	): Promise<RestoreOutcome> {
		const store = this.worldStore;
		if (!store) return undefined;
		let worldId: string | undefined;
		// The saved world that this main cannot restore. A new world of the chat replaces it.
		let unrestorable: number | undefined;
		try {
			// Another main can save a newer world during a restore. The turn then takes that one.
			for (let attempt = 0; attempt < MAX_RESTORE_ATTEMPTS; attempt++) {
				unrestorable = undefined;
				let generation: number;
				let current: { revision: number; data: string } | undefined;
				try {
					// Read before the load: a reset after it makes the saves of the restored world fail.
					generation = await store.generation(key);
					current = await store.load(key);
				} catch (error) {
					this.logger.warn('[SafeTesting] Failed to load a saved world', {
						error: error instanceof Error ? error.message : String(error),
					});
					return { lost: 'world_store_unavailable' };
				}
				// Expired, evicted, or never saved.
				if (!current) return { lost: 'world_missing' };
				const { revision } = current;
				let saved: SavedTestChat;
				try {
					saved = parseSavedTestChat(current.data);
				} catch (error) {
					// No main can read it, so it goes. The next save then starts the chat again.
					await store.delete(key, revision);
					throw error;
				}
				const backend = this.backendFor(saved.choice);
				if (!backend?.restoreWorld || backend.id !== saved.backend) {
					// The saved world stays until the new world of this main saves over it. The turn
					// runs on the new world, so the saved world is no longer the state of the chat.
					this.logger.warn(
						'[SafeTesting] This main cannot restore the saved test chat world, so the chat starts a new world here.',
						{
							worldId: saved.worldId,
							savedBackend: saved.backend,
							backend: backend?.id,
							reason: backend?.restoreWorld ? 'other_backend' : 'no_restore',
						},
					);
					return { lost: 'world_restore_failed', replaces: revision };
				}
				worldId = saved.worldId;
				// The saved world stays for a main with room.
				if (!this.reserveWorld()) return { lost: 'world_restore_failed' };
				let world: SimulationWorld | undefined;
				try {
					unrestorable = revision;
					const describedAgent = await this.describeAgent(owner.agentId, owner.projectId);
					// The saved world holds what came through the connections that it was opened with.
					const binding = backend.worldDependsOnDraftConnections
						? await this.bindingFor(describedAgent.config, owner.user)
						: undefined;
					if (binding && binding.digest !== saved.bindingDigest) {
						return { connectionsChanged: true, replaces: revision };
					}
					const described = binding ? withBindingGaps(describedAgent, binding) : describedAgent;
					// The chat input that an open gives, so the restored world is the same world. A world
					// saved without its first message gets the message of the turn.
					const firstMessage = seedMessage(described.config, saved.firstMessage ?? message);
					const model = this.modelOf(owner);
					world = await backend.restoreWorld(
						saved.worldId,
						saved.world,
						worldInput(owner, described, saved.choice, firstMessage, model),
					);
					const capabilities = await this.capabilitiesFor(described, saved.choice, model);
					if ((await store.revision(key)) === revision) {
						const session = this.cacheSession(
							owner,
							{
								world,
								capabilities,
								heldActions: saved.heldActions,
								simulatedReviews: saved.simulatedReviews,
							},
							{
								marked: saved.marked,
								choice: saved.choice,
								...(binding ? { bindingDigest: binding.digest } : {}),
								createdAt: saved.createdAt,
								firstMessage,
								revision,
								generation,
							},
						);
						return { session };
					}
				} catch (error) {
					if (world) await backend.closeWorld?.(world.worldId);
					throw error;
				} finally {
					this.reservedWorlds--;
				}
				// A newer world was saved during the restore. The next attempt takes that one.
				unrestorable = undefined;
				if (world) await backend.closeWorld?.(world.worldId);
			}
			return { lost: 'world_restore_failed' };
		} catch (error) {
			this.logger.warn('[SafeTesting] Failed to restore a simulated world', {
				worldId,
				error: error instanceof Error ? error.message : String(error),
			});
			return {
				lost: 'world_restore_failed',
				...(unrestorable !== undefined ? { replaces: unrestorable } : {}),
			};
		}
	}

	/** Drops the cached session when another main saved a newer world of the chat. */
	private async dropIfStale(key: string): Promise<void> {
		const cached = this.sessions.get(key);
		if (!cached || !this.worldStore || !cached.session.worldId) return;
		// A save of this session writes its revision before it records it. Never fails.
		await cached.saving;
		let revision: number | undefined;
		try {
			revision = await this.worldStore.revision(key);
		} catch (error) {
			this.logger.warn('[SafeTesting] Failed to read the saved world revision', {
				error: error instanceof Error ? error.message : String(error),
			});
			return;
		}
		// Before its first save, a session that replaces a saved world also holds that revision.
		const held =
			revision === cached.revision ||
			(cached.revision === undefined && revision === cached.replaces);
		if (held || this.sessions.get(key) !== cached) return;
		// Not `dropSession`: the saved world is the newer one and stays.
		this.sessions.delete(key);
		cached.superseded = true;
		await this.closeWorld(cached.session);
	}

	/**
	 * The reset route clears the saved world once. Each main then drops its own copy. The new
	 * generation makes a save that runs now, on any main, fail instead of bringing the world back.
	 * A failure goes to the route: the saved world stays, so the reset must not report success.
	 */
	async clearSavedWorld(chat: {
		userId: string;
		projectId: string;
		agentId: string;
		testChatId: string;
	}): Promise<void> {
		// A session from before the reset lives at most this long, so its saves fail until it ends.
		await this.worldStore?.reset(sessionKeyFromIds(chat), HELD_ACTIONS_MAX_SESSION_LIFETIME_MS);
	}

	private trackTestRunStarted(
		input: SessionOwner,
		source: string | undefined,
		world: SimulationWorld | undefined,
		capabilities: ToolTestCapability[],
	): void {
		const blockedReasons = capabilities.flatMap((tool) =>
			tool.testability === 'blocked' ? [tool.reason] : [],
		);
		safeTrack(this.telemetry, this.logger, TELEMETRY_EVENT.AGENTS.AGENT_TEST_RUN_STARTED, {
			agent_id: input.agentId,
			project_id: input.projectId,
			user_id: input.user.id,
			thread_id: input.testChatId,
			source: telemetrySource(source),
			backend: telemetryBackend(world?.backend),
			world_opened: world !== undefined,
			simulated_tool_count: capabilities.length - blockedReasons.length,
			blocked_tool_count: blockedReasons.length,
			blocked_tools_by_reason: countBy(noBlockedReasons(), blockedReasons),
		});
	}

	/** Testability of each tool, before the run starts, with the simulator a new chat would get. */
	async describeTools(
		agentId: string,
		projectId: string,
		user: User,
	): Promise<ToolTestCapability[]> {
		const described = await this.describeAgent(agentId, projectId);
		return await this.capabilitiesFor(
			described,
			await this.simulatorFlag.pick(user),
			this.modelOf({ user, agentId, projectId }),
		);
	}

	private modelOf({
		user,
		agentId,
		projectId,
		testChatId,
	}: Omit<SessionOwner, 'testChatId'> & { testChatId?: string }): SimulatorModel {
		return this.testChatModel.forChat({ userId: user.id, agentId, projectId, testChatId });
	}

	/**
	 * Drops the cached simulation session for a test chat and closes its backend world. Another
	 * main can hold the world of the chat, so the reset route also relays the reset to them.
	 */
	@OnPubSubEvent('reset-agent-test-run', { instanceType: 'main' })
	resetForTestChat(input: {
		userId: string;
		projectId: string;
		agentId: string;
		testChatId: string;
	}): void {
		const key = sessionKeyFromIds(input);
		this.resetChats.set(key, ++this.resets);
		const drop = () => {
			const cached = this.sessions.get(key);
			if (cached) this.dropSession(key, cached);
		};
		drop();
		// An open or a restore that still runs caches its world after this call, so it goes too.
		for (const running of [this.opening.get(key), this.restoring.get(key)]) {
			if (running) void running.then(drop, () => undefined);
		}
	}

	private async describeAgent(agentId: string, projectId: string): Promise<DescribedAgent> {
		const saved = await this.agentRepository.findByIdAndProjectId(agentId, projectId);
		if (!saved?.schema) throw new NotFoundError(`Agent ${agentId} not found`);
		const refs = await this.skillRefs.refsForDraft(saved, {});
		const config: AgentJsonConfig = toAgentDocument(structuredClone(saved.schema), refs);
		const hostGaps = new Map<string, string>();

		const tools: SimulatedTool[] = [];
		// The runtime leaves disabled tools out, so the list does too.
		const enabledConfig = {
			...config,
			tools: config.tools?.filter((ref) => ref.enabled !== false),
		};
		for (const tool of summarizeTools(enabledConfig, saved.tools ?? {}, sanitizeToolName)) {
			const kind = tool.kind === 'other' && tool.name === 'web_search' ? 'web_search' : tool.kind;
			const server =
				kind === 'mcp' ? config.mcpServers?.find((entry) => entry.name === tool.name) : undefined;
			// An MCP server's URL can hold a key, so the simulator gets its name and origin only.
			const description = server ? (server.description ?? undefined) : tool.description;
			const origin = server ? urlOrigin(server.url) : undefined;
			tools.push({
				toolName: tool.name,
				kind,
				...(description ? { description } : {}),
				...(tool.nodeType ? { nodeType: tool.nodeType } : {}),
				...(origin ? { origin } : {}),
			});
			const gap = this.hostGap(kind, server?.transport);
			if (gap) hostGaps.set(tool.name, gap);
		}
		// Test runs leave out the provider's native search and attach the fallback tool,
		// which summarizeTools does not list when native search is configured.
		if (config.config?.webSearch?.enabled && !tools.some((tool) => tool.kind === 'web_search')) {
			tools.push({
				toolName: 'web_search',
				kind: 'web_search',
				description: 'Web search returning {title, url, snippet} result lists',
			});
		}
		for (const ref of config.tools ?? []) {
			if (ref.type !== 'node' || ref.enabled === false) continue;
			const gap = nodeSimulationGap(ref.node.nodeType, ref.node.nodeParameters);
			if (gap) hostGaps.set(nodeNameToToolName(ref.name), gap);
		}
		for (const [toolName, gap] of await this.workflowRunGaps(enabledConfig, projectId)) {
			if (!hostGaps.has(toolName)) hostGaps.set(toolName, gap);
		}
		// Named as the runtime names them: `slack_context`, `slack_action`, `slack_2_action`,
		// plus the shared conversation tools (`do_not_respond`) the channels declare.
		const integrations = (saved.integrations ?? []).filter(isCredentialAgentIntegration);
		const descriptors = getIntegrationToolConnectionDescriptors(
			integrations,
			agentId,
			(integration) => ({
				conversationTools: this.chatIntegrations.get(integration.type)?.conversationTools,
			}),
		);
		const integrationToolNames = new Set<string>();
		for (const descriptor of descriptors) {
			integrationToolNames.add(descriptor.contextToolName);
			integrationToolNames.add(descriptor.actionToolName);
		}
		for (const descriptor of descriptors) {
			for (const toolName of descriptor.conversationTools ?? []) integrationToolNames.add(toolName);
		}
		for (const toolName of integrationToolNames) {
			tools.push({ toolName, kind: 'integration' });
			hostGaps.set(toolName, 'Chat integration tools cannot run in a test run yet.');
		}

		return {
			config,
			agent: {
				agentId,
				projectId,
				name: config.name,
				instructions: config.instructions ?? '',
				tools,
			},
			hostGaps,
		};
	}

	/**
	 * Workflow tools whose run would leave this main process, where the test run's hooks do not
	 * reach. The same rule refuses the run at call time. Legacy refs without an id are found by
	 * name, as the runtime finds them.
	 */
	private async workflowRunGaps(
		config: AgentJsonConfig,
		projectId: string,
	): Promise<Map<string, string>> {
		const gaps = new Map<string, string>();
		const refs = (config.tools ?? []).flatMap((ref) => (ref.type === 'workflow' ? [ref] : []));
		if (refs.length === 0) return gaps;
		const workflows = await findWorkflowToolWorkflows(
			this.workflowRepository,
			refs,
			projectId,
			true,
		);
		for (const ref of refs) {
			const workflow = workflows.get(ref.workflowId ?? ref.workflow);
			const gap = workflow ? instrumentedRunGap(workflow) : undefined;
			if (gap) gaps.set(sanitizeToolName(ref.name ?? ref.workflow), gap);
		}
		return gaps;
	}

	private hostGap(kind: SimulatedTool['kind'], mcpTransport?: string): string | undefined {
		switch (kind) {
			case 'custom':
				return 'Custom code tools can reach any service, so they cannot run in a test run yet.';
			case 'other':
				return 'This kind of tool cannot run in a test run yet.';
			case 'mcp':
				return mcpTransport === 'sse'
					? 'MCP servers that use the SSE transport cannot run in a test run yet.'
					: undefined;
			default:
				return undefined;
		}
	}

	/**
	 * n8n's own rules come first: a tool that no simulator can serve is blocked
	 * before the backend sees it. The backend answers for the rest. A tool that
	 * the backend leaves out is blocked.
	 */
	private async capabilitiesFor(
		{ agent, hostGaps }: DescribedAgent,
		choice: TestChatSimulatorChoice,
		model: SimulatorModel,
	): Promise<ToolTestCapability[]> {
		const forBackend = agent.tools.filter((tool) => !hostGaps.has(tool.toolName));
		const backend = this.backendFor(choice);
		let served = new Map<string, ToolTestCapability>();
		let describeFailed = false;
		if (backend && forBackend.length > 0) {
			try {
				const forDescribe = { ...agent, tools: forBackend };
				const described = await backend.describeTools(forDescribe, {
					model,
					...(choice.providers ? { providers: choice.providers } : {}),
				});
				served = new Map(described.map((tool) => [tool.toolName, tool]));
			} catch (error) {
				describeFailed = true;
				this.logger.warn('[SafeTesting] The simulator failed to describe tools', {
					agentId: agent.agentId,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}

		return agent.tools.map((tool): ToolTestCapability => {
			const blocked = (
				reason: Extract<ToolTestCapability, { testability: 'blocked' }>['reason'],
				detail: string,
			): ToolTestCapability => ({
				toolName: tool.toolName,
				kind: tool.kind,
				testability: 'blocked',
				reason,
				detail,
			});
			const gap = hostGaps.get(tool.toolName);
			if (gap) return blocked('not_simulatable', gap);
			if (!backend)
				return blocked('simulator_unavailable', 'No simulator is set up on this instance.');
			if (describeFailed) {
				return blocked('simulator_unavailable', 'The simulator could not describe its tools.');
			}
			return (
				served.get(tool.toolName) ??
				blocked('unsupported_by_simulator', 'The simulator does not support this tool yet.')
			);
		});
	}
}

/** The turn stopped while its world opened. */
class OpenStoppedError extends OperationalError {}

interface ConnectionBinding {
	digest: string;
	/** MCP servers whose credential the owner can no longer use. They stay out of the world. */
	unusableServers: Set<string>;
}

/** Leaves the servers the owner can no longer use out of the world, with a reason. */
function withBindingGaps(described: DescribedAgent, binding: ConnectionBinding): DescribedAgent {
	if (binding.unusableServers.size === 0) return described;
	const hostGaps = new Map(described.hostGaps);
	for (const name of binding.unusableServers) {
		hostGaps.set(name, 'You can no longer use the credential of this MCP server.');
	}
	return { ...described, hostGaps };
}

/**
 * `lost` when the mains share a store but it gives no world to go on with. `replaces` is the
 * revision of a saved world that this main found and cannot restore, so that a new world of
 * the chat can save over it.
 */
type RestoreOutcome =
	| { session: SimulationSession }
	| { lost: WorldLostReason; replaces?: number }
	/** The connections of the draft changed since the save, so the saved world does not apply. */
	| { connectionsChanged: true; replaces: number }
	| undefined;

interface CachedSession {
	session: SimulationSession;
	key: string;
	/** The revision of the saved world that this session holds. */
	revision?: number;
	/**
	 * The revision of a saved world that this main could not restore. Until the first save of
	 * this session, that save replaces it. Apart from `revision`: the old world can leave the
	 * store during the turn, and the save must then still succeed.
	 */
	replaces?: number;
	/**
	 * The reset generation of the chat when the session opened. Each save gives it to the store,
	 * so a save after a reset fails. `undefined`: the session does not save its world.
	 */
	generation?: number;
	/** True after a newer saved world of another main replaced this session. */
	superseded?: boolean;
	/** The last save of this session. The next save waits for it. */
	saving?: Promise<void>;
	/** Set only for a backend whose world depends on the connections of the draft. */
	bindingDigest?: string;
	/** True after this session stored the test chat marker of its thread. */
	marked: boolean;
	/** Tracks the start of the test chat. Call it once, with the first marker. */
	trackStart: (source?: string) => void;
	/** True after this session stored on its thread that the chat had a world. */
	worldMarked?: boolean;
	/** The simulator of the chat. It does not change for the life of the chat. */
	choice: TestChatSimulatorChoice;
	/** When the session opened, in milliseconds since the epoch. */
	createdAt: number;
	/**
	 * Why the chat lost its world, set only on a session without a world. The turn that opens
	 * the next world gives it to that world, so the user still gets the lost-world message.
	 */
	lostWorld?: WorldLostReason;
	/** The message that opened the world. A restore on another main gives it to the world again. */
	firstMessage: string;
}

const LOST_WORLD_NEXT =
	'This chat now runs on a new, empty test world, so what earlier turns wrote is gone.';

/** Shown on the first tool call after a test chat lost its world. */
export const LOST_WORLD_DETAILS: Record<WorldLostReason, string> = {
	world_store_unavailable: `The saved test world of this chat could not be loaded. ${LOST_WORLD_NEXT}`,
	world_missing: `The test world of this chat expired or was removed. ${LOST_WORLD_NEXT}`,
	world_restore_failed: `The saved test world of this chat could not be opened. ${LOST_WORLD_NEXT}`,
};

const OPEN_WORLDS_FULL =
	'This instance holds the most test worlds it can open. Try again when other test chats end.';

/** A restore that keeps losing to newer saves gives up, and the turn opens a new world. */
const MAX_RESTORE_ATTEMPTS = 3;

const SAVED_TEST_CHAT_FORMAT = 'n8n-test-chat-world';

const SAVED_TEST_CHAT_VERSION = 1;

/** What a main saves after each turn of a test chat, besides the world. */
interface SavedTestChatMeta {
	format: typeof SAVED_TEST_CHAT_FORMAT;
	version: typeof SAVED_TEST_CHAT_VERSION;
	backend: SimulationBackendId;
	worldId: string;
	choice: TestChatSimulatorChoice;
	/** Held actions live in n8n, not in the world, so they travel with it. */
	heldActions: HeldActionDescriptor[];
	/**
	 * The tool calls whose review was simulated and whose result did not come yet, for example
	 * because the user must confirm the call. A main before this field saved none.
	 */
	simulatedReviews?: string[];
	marked: boolean;
	createdAt: number;
	/** The message that opened the world. A main before this field saved no message. */
	firstMessage?: string;
	/**
	 * The digest of the connections that the world was opened with, so that a restore on another
	 * main knows the same world. Only for a backend whose world depends on them.
	 */
	bindingDigest?: string;
}

interface SavedTestChat extends SavedTestChatMeta {
	/** The parsed value of `SimulationBackend.saveWorld`. */
	world: unknown;
}

/** Adds the JSON text of the world as it is, so a large world is not encoded twice. */
function savedTestChatJson(meta: SavedTestChatMeta, worldJson: string): string {
	return `${JSON.stringify(meta).slice(0, -1)},"world":${worldJson}}`;
}

function isSavedTestChat(value: unknown): value is SavedTestChat {
	if (!isRecord(value)) return false;
	return (
		value.format === SAVED_TEST_CHAT_FORMAT &&
		value.version === SAVED_TEST_CHAT_VERSION &&
		typeof value.backend === 'string' &&
		typeof value.worldId === 'string' &&
		isRecord(value.choice) &&
		typeof value.choice.simulator === 'string' &&
		Object.hasOwn(SIMULATOR_BACKENDS, value.choice.simulator) &&
		Array.isArray(value.heldActions) &&
		value.heldActions.every((action) => isRecord(action) && typeof action.actionId === 'string') &&
		(value.simulatedReviews === undefined ||
			(Array.isArray(value.simulatedReviews) &&
				value.simulatedReviews.every((toolCallId) => typeof toolCallId === 'string'))) &&
		typeof value.marked === 'boolean' &&
		typeof value.createdAt === 'number' &&
		(value.firstMessage === undefined || typeof value.firstMessage === 'string') &&
		(value.bindingDigest === undefined || typeof value.bindingDigest === 'string')
	);
}

function parseSavedTestChat(data: string): SavedTestChat {
	const saved: unknown = JSON.parse(data);
	if (!isSavedTestChat(saved)) {
		throw new UnexpectedError(
			`The saved test chat world is not ${SAVED_TEST_CHAT_FORMAT} version ${SAVED_TEST_CHAT_VERSION}.`,
		);
	}
	return saved;
}

/**
 * The message that can seed a world. The guardrails of the agent run in its turn, after the world
 * opens. So when one checks the input of the model, the simulator gets no message at all.
 */
function seedMessage(config: AgentJsonConfig, message: string): string {
	const checksInput = config.config?.guardrails?.main?.some(({ stage }) => stage !== 'after');
	return checksInput ? '' : message;
}

/** What a backend gets about the test chat when it opens or restores the world of the chat. */
function worldInput(
	owner: SessionOwner,
	described: DescribedAgent,
	choice: TestChatSimulatorChoice,
	message: string,
	model: SimulatorModel,
): OpenWorldInput {
	const { agent, hostGaps } = described;
	return {
		ownerId: owner.user.id,
		testChatId: owner.testChatId,
		// Tools n8n blocks (SSE MCP servers, custom code) stay out of the world too.
		agent: { ...agent, tools: agent.tools.filter((tool) => !hostGaps.has(tool.toolName)) },
		firstMessage: message,
		model,
		...(choice.providers ? { providers: choice.providers } : {}),
	};
}

interface DescribedAgent {
	config: AgentJsonConfig;
	agent: SimulatedAgent;
	/** Tools that n8n blocks before any backend sees them, with the reason. */
	hostGaps: Map<string, string>;
}

export type SessionOwner = Pick<
	OpenSimulationInput,
	'user' | 'projectId' | 'agentId' | 'testChatId'
>;

/** A session belongs to one chat of one agent and user, so a reused chat ID never shares a world. */
function sessionKey({ user, projectId, agentId, testChatId }: SessionOwner): string {
	return sessionKeyFromIds({ userId: user.id, projectId, agentId, testChatId });
}

function sessionKeyFromIds(params: {
	userId: string;
	projectId: string;
	agentId: string;
	testChatId: string;
}): string {
	return `${params.userId}:${params.projectId}:${params.agentId}:${params.testChatId}`;
}

/**
 * Identifies the saved MCP server connections of a draft. It reads the credential reference
 * (an ID) and its state (its type, or `unusable`), never the credential. A URL can hold a key,
 * so only a digest is kept.
 */
function bindingDigest(
	config: AgentJsonConfig,
	credentialState: (id: string | undefined) => string | null,
): string {
	const connections = (config.mcpServers ?? [])
		.map((server) =>
			JSON.stringify([
				server.name,
				server.url,
				// n8n blocks an SSE server, so the world of an SSE server does not have it.
				server.transport ?? 'streamableHttp',
				server.authentication ?? 'none',
				server.credential ?? null,
				credentialState(server.credential),
			]),
		)
		// The order of the servers in the draft does not change the connections.
		.sort();
	return createHash('sha256').update(JSON.stringify(connections)).digest('hex');
}

function sameChoice(a: TestChatSimulatorChoice, b: TestChatSimulatorChoice): boolean {
	return a.simulator === b.simulator && a.providers?.join(',') === b.providers?.join(',');
}

function urlOrigin(url: string): string | undefined {
	try {
		const { origin } = new URL(url);
		return origin === 'null' ? undefined : origin;
	} catch {
		return undefined;
	}
}
