import {
	AgentIntegrationConfig,
	hasChannelRuntime,
	isDraftIntegration,
	type AgentIntegrationSettings,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { Time } from '@n8n/constants';
import {
	LOWEST_SHUTDOWN_PRIORITY,
	OnLeaderStepdown,
	OnPubSubEvent,
	OnShutdown,
	type PubSubCommandMap,
} from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { Channel, Chat as ChatSdk, StateAdapter, Thread, UserInfo } from 'chat';
import { InstanceSettings } from 'n8n-core';
import { OperationalError, UnexpectedError } from '@n8n/errors';

import { CredentialsHelper } from '@/credentials-helper';
import { CredentialsService } from '@/credentials/credentials.service';
import { UrlService } from '@n8n/backend-services';

import { AgentChatBridge } from './agent-chat-bridge';
import {
	ChatIntegrationRegistry,
	type AgentChatIntegration,
	type AgentChatIntegrationContext,
} from './agent-chat-integration';
import { AgentChatSubscriptionStateService } from './agent-chat-subscription-state.service';
import { AgentClusterService } from '../agent-cluster.service';
import type { CallbackMetadata } from './callback-store';
import { ComponentMapper, type ShortenCallback } from './component-mapper';
import { loadChatSdk, loadMemoryState } from './esm-loader';
import { buildIntegrationConnectionId } from './integration-tools';
import {
	LEADER_CHANNEL_REQUEST_TIMEOUT_MS,
	LeaderChannelRelayService,
} from './leader-channel-relay.service';
import { channelIntegrationRecorder } from './recording/channel-integration-recorder';
import { recordAdapterCalls } from './recording/recording-adapter';
import { isProjectAgent, type ProjectAgent } from '../entities/agent.entity';
import { AgentChangePublisher } from '../agent-change-publisher.service';
import {
	agentChannelKey,
	agentChannelRef,
	type AgentChannelRef,
	type IntegrationRef,
} from '../utils/agent-channel';
import { decryptAgentCredential } from '../utils/decrypt-agent-credential';
import { AgentMessageQueueRepository } from '../repositories/agent-message-queue.repository';
import { AgentRepository } from '../repositories/agent.repository';
import { AgentChannelStatusReporter } from './agent-channel-status-reporter';
import { SLACK_STREAMING_OPTIONS } from './platforms/slack/slack-bridge-behavior';

// ---------------------------------------------------------------------------
// Chat SDK local interfaces
//
// The `chat` package is ESM-only, so we cannot import types at module level.
// These interfaces mirror the subset of the Chat SDK API we consume.
// ---------------------------------------------------------------------------

type WebhookHandler = (
	request: Request,
	options?: { waitUntil?: (task: Promise<unknown>) => void },
) => Promise<Response>;

export interface ChatInstance {
	initialize(): Promise<void>;
	shutdown(): Promise<void>;
	webhooks: Record<string, WebhookHandler>;
	onNewMention: (handler: unknown) => void;
	onSubscribedMessage: (handler: unknown) => void;
	onAction: (handler: unknown) => void;
	getAdapter(name: string): unknown;
	openDM(user: string): Promise<Thread>;
	thread(threadId: string): Thread;
	channel(channelId: string): Channel;
	getUser(user: string): Promise<UserInfo | null>;
}

interface ChatAgentConnection {
	chat: ChatInstance;
	bridge?: AgentChatBridge;
	disconnecting?: boolean;
	queueConsumers?: Set<Promise<void>>;
	/** Closes a worker's send-only connection after it has been idle for a while. */
	idleTimer?: NodeJS.Timeout;
	/**
	 * Which channel this connection is. The map key encodes the same thing, but
	 * as one string — this keeps callers that need the parts from parsing it back.
	 */
	ref: AgentChannelRef;
	/**
	 * Context captured at connect time. Used by `disconnectOne` to invoke
	 * `onBeforeDisconnect` hooks with the same decrypted credential the connect
	 * ran with — re-decrypting at disconnect time would fail if the credential
	 * was rotated or deleted in between.
	 */
	context: AgentChatIntegrationContext;
}

interface ConnectOptions {
	ingressEnabled?: boolean;
	/**
	 * Build a reply bridge for an outbound connection. A worker uses this to run
	 * chat platform turns: it sends replies but never receives platform events.
	 */
	withBridge?: boolean;
	skipExternalHooks?: boolean;
	settings?: AgentIntegrationSettings;
}

interface DisconnectOptions {
	/**
	 * Skip integration-defined external teardown.
	 * Mirror of `ConnectOptions.skipExternalHooks` — set true on peer mains
	 * reacting to a PubSub broadcast, in graceful-shutdown paths, and during
	 * leader-stepdown so the cluster-wide remote release happens exactly once.
	 */
	skipExternalHooks?: boolean;
}

interface DisconnectChannelOptions {
	deleteSubscriptions?: boolean;
}

/**
 * How long shutdown waits for an in-flight leader operation before closing what
 * it can see. Matches `AgentChannelReconciler`'s own settle bound, and stays well
 * inside the process-wide graceful shutdown budget.
 */
const SHUTDOWN_DRAIN_MS = 5 * Time.seconds.toMilliseconds;

async function getAgentExecutionOrchestratorService() {
	// eslint-disable-next-line import-x/no-cycle
	const { AgentExecutionOrchestratorService } = await import(
		'../agent-execution-orchestrator.service.js'
	);
	return Container.get(AgentExecutionOrchestratorService);
}

/**
 * Teams renders a reply progressively by editing a posted message, not through
 * the platform's own streaming protocol.
 *
 * That protocol needs a handle the adapter holds only for the life of the
 * inbound request, and a turn runs later, from the queue. Giving the SDK a
 * placeholder makes the Teams adapter decline to stream and hand back to the
 * SDK's post-and-edit path, which uses ordinary proactive calls.
 *
 * The interval trades smoothness against Teams' edit throttling. The SDK waits
 * for each edit to land before scheduling the next, so a throttled tenant paces
 * itself, and a skipped interval edit is invisible — but the SDK's final edit is
 * not guarded, so a rejection there would surface instead of the last chunk.
 * Hence a little above the SDK's 500ms default rather than at it.
 */
function streamingOptionsFor(type: AgentIntegrationConfig['type']) {
	if (type === 'slack') return SLACK_STREAMING_OPTIONS;
	if (type !== 'teams') return {};
	return { fallbackStreamingPlaceholderText: '…', streamingUpdateIntervalMs: 750 };
}

/**
 * Manages per-agent Chat SDK instances and their lifecycle.
 *
 * Each integration (e.g. Slack workspace) gets its own `Chat` instance keyed
 * by `agentId:type:credentialId`. This supports multiple integrations per agent
 * (two Slack workspaces, or Slack + Discord in the future).
 */
@Service()
export class ChatIntegrationService {
	private readonly connections = new Map<string, ChatAgentConnection>();
	private readonly outboundConnections = new Map<string, ChatAgentConnection>();
	private readonly outboundConnectionInitializations = new Map<
		string,
		Promise<ChatInstance | undefined>
	>();

	/**
	 * Leader-only operations this main is running as leader, keyed by connection
	 * key. Doubles as a dedupe map — a repeated request joins the running
	 * operation instead of racing it — and as the set a stepdown has to drain.
	 * The action is kept because only a matching one may join; see
	 * {@link runLeaderOperation}.
	 */
	private readonly leaderOperations = new Map<
		string,
		{ action: 'connect' | 'disconnect'; done: Promise<void> }
	>();

	/** One-way: set when shutdown starts, and this main connects nothing after. */
	private shuttingDown = false;

	/** A worker closes a send-only connection that no turn used for this long. */
	static readonly SEND_ONLY_IDLE_MS = 10 * 60 * 1_000;

	constructor(
		private readonly logger: Logger,
		private readonly agentRepository: AgentRepository,
		private readonly credentialsService: CredentialsService,
		private readonly urlService: UrlService,
		private readonly integrationRegistry: ChatIntegrationRegistry,
		private readonly instanceSettings: InstanceSettings,
		private readonly changePublisher: AgentChangePublisher,
		private readonly cluster: AgentClusterService,
		private readonly chatSubscriptionStateService: AgentChatSubscriptionStateService,
		private readonly statusReporter: AgentChannelStatusReporter,
		private readonly leaderChannelRelay: LeaderChannelRelayService,
		private readonly credentialsHelper: CredentialsHelper,
		private readonly messageQueueRepository: AgentMessageQueueRepository,
	) {}

	/**
	 * In multi-main mode, broadcast a connect/disconnect change so every other
	 * main reconciles its in-memory `connections` map. Single-instance setups
	 * skip the round-trip.
	 *
	 * The originating main has already applied the change locally before
	 * calling this — only peer mains need to act on the published command.
	 */
	async broadcastIntegrationChange(
		agentId: string,
		integration: AgentIntegrationConfig,
		action: 'connect' | 'disconnect',
	): Promise<void> {
		// A channel without a platform runtime has no connection for peers to reconcile.
		if (!hasChannelRuntime(integration)) return;
		await this.changePublisher.publish({
			command: 'agent-chat-integration-changed',
			payload: { agentId, integration, action },
		});
	}

	private integrationFromConnectionKey(key: string): AgentChatIntegration | undefined {
		const type = key.split(':')[1];
		return type ? this.integrationRegistry.get(type) : undefined;
	}

	/**
	 * Run only the checks that read our own state, without connecting anything.
	 *
	 * Publishing uses this to reject a channel it cannot start — a credential
	 * another agent already claims — before it writes a version, so the agent is
	 * never left published with a channel that never came up. Deliberately not
	 * the full `onBeforeConnect`: that may call the platform, and a platform
	 * outage must not block a publish (the reconciler retries those instead).
	 */
	async assertStartupPreconditions(
		agentId: string,
		integration: AgentIntegrationConfig,
		projectId: string,
	): Promise<void> {
		if (!hasChannelRuntime(integration)) return;
		const implementation = this.integrationRegistry.require(integration.type);
		// Deliberately not `validateConfig`: publishing already validates the whole
		// configuration, and running it again here would newly reject an agent whose
		// persisted channel predates a later-added required setting — a legacy
		// Telegram entry with no `settings` could no longer be republished.
		await implementation.assertStartupPreconditions?.({
			agentId,
			projectId,
			credentialId: integration.credentialId,
		});
	}

	async validateBeforeConnect(
		agentId: string,
		integration: AgentIntegrationConfig,
		projectId: string,
		actingUserId?: string,
	): Promise<void> {
		if (!hasChannelRuntime(integration)) return;
		const implementation = this.integrationRegistry.require(integration.type);
		implementation.validateConfig?.(integration);
		if (!implementation.onBeforeConnect) return;

		const credential = await this.decryptCredentialForProject(
			integration.credentialId,
			projectId,
			agentId,
			actingUserId,
		);
		await implementation.onBeforeConnect({
			agentId,
			projectId,
			integration,
			credentialId: integration.credentialId,
			credential,
			ingressEnabled: true,
			webhookUrlFor: (platform) => this.buildWebhookUrl(agentId, projectId, platform),
		});
	}

	/**
	 * Connect an agent to a chat platform via the Chat SDK.
	 *
	 * A leader-only integration is routed to the leader and awaited — see
	 * {@link LeaderChannelRelayService}. Everything else connects locally on the
	 * main that was asked.
	 *
	 * `options.skipExternalHooks` skips `onBeforeConnect` and `onAfterConnect`.
	 * These hooks can touch external services and must run exactly once per
	 * cluster — by the originator on a user-initiated connect, or by the leader
	 * on startup. Peer mains reacting to a PubSub broadcast pass `true` so they
	 * only build local runtime state.
	 */
	async connect(
		agentId: string,
		integration: AgentIntegrationConfig,
		projectId: string,
		options: ConnectOptions = {},
	): Promise<void> {
		if (!hasChannelRuntime(integration)) return;
		const ingress = options.ingressEnabled ?? true;
		if (!this.shouldRouteToLeader(integration.type, ingress)) {
			return await this.connectLocal(agentId, integration, projectId, options);
		}

		// Runtime state for this key on this main is ours alone and the leader knows
		// nothing about it: an outbound preview connection a local connect would have
		// replaced, or ingress state left over from a term as leader. Either way a
		// follower must hold neither once the leader owns this channel.
		await this.disconnectLocal(agentId, integration, { skipExternalHooks: true });

		try {
			await this.leaderChannelRelay.request({ agentId, integration, action: 'connect' });
		} catch (error) {
			// A lost acknowledgement can still leave the leader polling, which would
			// keep a runtime claim for a channel this request is about to report as
			// failed. Unacknowledged: the original failure is what the caller needs to
			// see, and a leader that did not answer the connect will not answer this.
			void this.leaderChannelRelay
				.requestWithoutAck({ agentId, integration, action: 'disconnect' })
				.catch((releaseError: unknown) => {
					this.logger.warn(
						`[ChatIntegrationService] Could not release the leader's runtime after a failed connect for ${integration.type} on agent ${agentId}: ${releaseError instanceof Error ? releaseError.message : String(releaseError)}`,
					);
				});
			throw error;
		}
	}

	/**
	 * Build this main's own runtime state for a channel and record what came of it.
	 *
	 * Every main that actually runs a channel arrives here — the one handling the
	 * user's request, a peer applying a broadcast, and the leader serving a
	 * follower's relayed request — and each reports on the connection it built,
	 * because the row is that process's account of itself. A follower that handed
	 * the channel to the leader reports nothing: it is not running it, and the
	 * leader's own row is the answer for that channel.
	 */
	private async connectLocal(
		agentId: string,
		integration: AgentIntegrationConfig,
		projectId: string,
		options: ConnectOptions = {},
	): Promise<void> {
		// The choke point every connect path reaches, so the one place that can
		// refuse a late one: a pubsub broadcast or a tool call landing after the
		// drain would leave an instance nothing closes.
		//
		// Throws rather than returns, because every caller reads a resolved connect
		// as a running channel: a relayed request would acknowledge success for a
		// channel no main is running, and the user would be told it is connected.
		if (this.shuttingDown) {
			throw new OperationalError('This instance is shutting down and cannot start a channel', {
				extra: { agentId, integrationType: integration.type },
			});
		}

		const ingressEnabled = options.ingressEnabled ?? true;
		if (!ingressEnabled) {
			// An outbound Preview connection is not a channel, so it has no status.
			await this.establishConnection(agentId, integration, projectId, options);
			return;
		}

		const ref = agentChannelRef(agentId, integration);
		try {
			await this.establishConnection(agentId, integration, projectId, options);
		} catch (error) {
			// Outside `establishConnection` so that everything a startup does is
			// covered — decrypting the credential and the pre-connect hook run before
			// its internal cleanup block, and a failure in either is exactly the kind
			// a user needs reported: an inaccessible credential, or one already
			// claimed. Recorded once, here, whichever step failed.
			await this.statusReporter.recordFailure(ref, error);
			throw error;
		}

		await this.statusReporter.recordConnected(ref);
	}

	private async establishConnection(
		agentId: string,
		integration: AgentIntegrationConfig,
		projectId: string,
		options: ConnectOptions = {},
	): Promise<void> {
		const key = agentChannelKey(agentChannelRef(agentId, integration));
		const ingressEnabled = options.ingressEnabled ?? true;

		if (ingressEnabled) {
			await this.disconnectOutboundOne(key);
			// Tear down existing connection if reconnecting
			if (this.connections.has(key)) {
				await this.disconnectOne(key);
			}
		}

		const integrationImpl = this.integrationRegistry.require(integration.type);

		const ctx = await this.createConnectionContext(agentId, projectId, integration, ingressEnabled);

		// Pre-connect hook — webhook-based platforms use this to detect
		// credential conflicts (e.g. a Telegram bot token already in use) and
		// abort the connect before we touch any external API.
		if (ingressEnabled && integrationImpl.onBeforeConnect && !options.skipExternalHooks) {
			await integrationImpl.onBeforeConnect(ctx);
		}

		const { chat, bridge } = await this.initializeConnection(ctx, integrationImpl, options, key);

		const targetConnections = ingressEnabled ? this.connections : this.outboundConnections;
		targetConnections.set(key, {
			chat,
			bridge,
			context: ctx,
			ref: agentChannelRef(agentId, integration),
		});

		// Runs on every main, never gated on `skipExternalHooks`: this builds
		// local runtime state each main owns for itself (e.g. Discord's
		// leader-gated Gateway socket), not cluster-wide external state.
		await this.runConnectedHook(integrationImpl, ctx, key);

		this.logger.info(
			`[ChatIntegrationService] ${ingressEnabled ? 'Connected' : 'Outbound connected'}: ${key}`,
		);
	}

	/**
	 * Disconnect one or all integrations for an agent.
	 * If `type` and `credentialId` are provided, disconnects only that integration.
	 * Otherwise disconnects all integrations for the agent.
	 *
	 * A leader-only integration lives on the leader, so its teardown is routed
	 * there and awaited — see {@link LeaderChannelRelayService}.
	 *
	 * `options.skipExternalHooks` skips `onBeforeDisconnect` — set this on peer
	 * mains reacting to a PubSub broadcast so the cluster-wide remote release
	 * happens exactly once.
	 */
	async disconnect(
		agentId: string,
		integration?: IntegrationRef,
		options: DisconnectOptions = {},
	): Promise<void> {
		if (!integration) {
			const keysToRemove = new Set(
				[
					...this.connections.keys(),
					...this.outboundConnections.keys(),
					...this.outboundConnectionInitializations.keys(),
				].filter((key) => key.startsWith(`${agentId}:`)),
			);
			for (const k of keysToRemove) {
				await this.disconnectOne(k, options);
				await this.disconnectOutboundOne(k);
			}
			return;
		}

		// A draft reference (`credentialId: ''`) is not a live connection on any main,
		// so there is nothing for the leader to release — only local state to clear.
		if (integration.credentialId !== '' && this.shouldRouteToLeader(integration.type, true)) {
			// Whatever this main still holds for the key is local state the leader does
			// not know about; external teardown is the leader's to run.
			await this.disconnectLocal(agentId, integration, { skipExternalHooks: true });
			await this.leaderChannelRelay.request({ agentId, integration, action: 'disconnect' });
			return;
		}

		await this.disconnectLocal(agentId, integration, options);
	}

	/**
	 * Stop running a channel on this main, and only on this main: no external
	 * teardown, and no request to the leader to stop running it either.
	 *
	 * This is what a main does when a channel is no longer its to run rather than
	 * gone — it stepped down and the new leader owns it now, or the channel was
	 * removed and whoever handled that already did the cluster-wide part. Going
	 * through {@link disconnect} instead would relay a teardown to the leader and
	 * stop a channel that is meant to keep running.
	 */
	async releaseChannelLocally(agentId: string, integration: IntegrationRef): Promise<void> {
		await this.disconnectLocal(agentId, integration, { skipExternalHooks: true });
	}

	/**
	 * Remove a chat channel everywhere. Persisted thread subscriptions are deleted
	 * by default for real integration removals, but can be preserved for unpublish.
	 */
	async disconnectChannel(
		agentId: string,
		integration: AgentIntegrationConfig,
		options: DisconnectChannelOptions = {},
	): Promise<void> {
		if (!hasChannelRuntime(integration)) return;
		const { deleteSubscriptions = true } = options;

		try {
			await this.disconnect(agentId, integration);
		} catch (error) {
			this.logger.warn(
				`[ChatIntegrationService] Disconnect failed for ${integration.type} on agent ${agentId}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}

		// Outside the catch above: the broadcast is what clears peers holding runtime
		// for a channel that is going away, so a teardown that failed — a leader that
		// did not acknowledge in time — is the case that needs it most.
		await this.broadcastIntegrationChange(agentId, integration, 'disconnect');

		if (!deleteSubscriptions) return;

		try {
			await this.chatSubscriptionStateService.deleteSubscriptionsForIntegration(
				agentId,
				integration,
			);
		} catch (error) {
			this.logger.warn(
				`[ChatIntegrationService] Subscription cleanup failed for ${integration.type} on agent ${agentId}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	/**
	 * Close every Chat instance this main holds, live and outbound. The
	 * leader-stepdown lifecycle uses {@link disconnectLeaderOnlyIntegrations}
	 * instead, so webhook integrations keep answering on the demoted main (now a
	 * follower).
	 *
	 * Lowest shutdown priority, so `AgentChannelReconciler` has stopped starting
	 * channels first: at the same priority a pass still running would outlive the
	 * drain.
	 */
	@OnShutdown(LOWEST_SHUTDOWN_PRIORITY)
	async disconnectAll(): Promise<void> {
		// After this no connect stores anything: one that has not reached its startup
		// is refused, and one already running is refused when it tries to register.
		// So the sweep below only has to close what is there when it looks.
		this.shuttingDown = true;

		// Bounded — an operation is only as bounded as the platform call inside it,
		// and budget spent waiting is budget not spent closing.
		await this.settleLeaderOperations(SHUTDOWN_DRAIN_MS);

		for (const key of this.localRuntimeKeys()) {
			// Graceful shutdown should only clear local runtime state. Cluster-wide
			// remote state must survive so another main can keep receiving events.
			await this.disconnectOne(key, { skipExternalHooks: true });
			await this.disconnectOutboundOne(key);
		}
	}

	/** Every key this main holds runtime for: live, outbound, and still starting. */
	private localRuntimeKeys(): Set<string> {
		return new Set([
			...this.connections.keys(),
			...this.outboundConnections.keys(),
			...this.outboundConnectionInitializations.keys(),
		]);
	}

	/**
	 * On leader stepdown, release only the integrations that require leader
	 * exclusivity (e.g. Telegram polling). Webhook-driven integrations stay
	 * connected on the demoted main so it can keep handling inbound webhooks
	 * routed to it by the load balancer.
	 */
	@OnLeaderStepdown()
	async disconnectLeaderOnlyIntegrations(): Promise<void> {
		// A connect this main accepted as leader can still be starting up. Let it
		// finish so the sweep below sees its connection, instead of leaving a poller
		// running on a main that no longer leads. Stepdown handlers run concurrently,
		// so the drain has to be awaited here rather than ordered between handlers.
		await this.settleLeaderOperations();

		for (const key of [...this.connections.keys()]) {
			const integration = this.integrationFromConnectionKey(key);
			if (integration?.requiresLeader()) {
				await this.disconnectOne(key, { skipExternalHooks: true });
			}
		}
	}

	/**
	 * Diff the previous and next chat integrations of an agent and reconcile
	 * runtime connections accordingly. Used by `AgentConfigService.updateConfig`
	 * after the builder writes a new integrations array, and by
	 * `AgentPublishService.publishAgent` to wake up integrations that were persisted
	 * while the agent was still a draft.
	 *
	 * Disconnects of removed integrations always run (so unpublishing-then-
	 * editing works). Connects of newly-added integrations are gated on
	 * `agent.activeVersionId` — matching the controller's connect endpoint,
	 * which persists configuration but skips runtime connection for unpublished
	 * agents, and `reconnectAll`, which only restores published agents. The
	 * integration entry stays persisted on the entity so it can be picked up
	 * later by `publishAgent` calling this method again.
	 *
	 * Connection failures are logged at the call site — this method propagates
	 * errors from disconnect but swallows connect errors per integration so a
	 * single bad credential doesn't block the others.
	 */
	async syncToConfig(
		agent: ProjectAgent,
		previous: AgentIntegrationConfig[],
		next: AgentIntegrationConfig[],
	): Promise<void> {
		const previousExternal = previous.filter(hasChannelRuntime);
		const nextExternal = next.filter(hasChannelRuntime);
		const previousKeys = new Set(previousExternal.map(buildIntegrationConnectionId));
		const nextKeys = new Set(nextExternal.map(buildIntegrationConnectionId));

		for (const integration of previousExternal) {
			if (!nextKeys.has(buildIntegrationConnectionId(integration))) {
				await this.disconnectChannel(agent.id, integration);
			}
		}

		// A draft has no credential yet, so there is nothing to connect.
		const additions = nextExternal.filter(
			(integration) =>
				!isDraftIntegration(integration) &&
				!previousKeys.has(buildIntegrationConnectionId(integration)),
		);

		if (additions.length > 0 && !agent.activeVersionId) {
			this.logger.debug(
				'[ChatIntegrationService] Skipping connect for unpublished agent — entry persisted, will connect on publish',
				{ agentId: agent.id, pendingTypes: additions.map((i) => i.type) },
			);
			return;
		}

		for (const integration of additions) {
			const key = agentChannelKey(agentChannelRef(agent.id, integration));
			if (this.connections.has(key)) continue;

			try {
				await this.connect(agent.id, integration, agent.projectId);
				await this.broadcastIntegrationChange(agent.id, integration, 'connect');
			} catch (error) {
				this.logger.warn('[ChatIntegrationService] Could not connect integration during sync', {
					agentId: agent.id,
					type: integration.type,
					credentialId: integration.credentialId,
					error,
				});
			}
		}
	}

	/**
	 * Return the first live Chat instance for an agent, or undefined if not connected.
	 */
	getChatInstance(agentId: string, integration?: IntegrationRef): ChatInstance | undefined {
		if (integration) {
			return this.connections.get(agentChannelKey(agentChannelRef(agentId, integration)))?.chat;
		}
		return this.findConnection(agentId)?.chat;
	}

	/**
	 * Every main builds its own bridge, so whichever one handles a resume can drive
	 * the reply. Only ingress connections carry one, hence the predicate.
	 */
	getBridge(
		agentId: string,
		integrationType: string,
		credentialId?: string,
	): AgentChatBridge | undefined {
		// Pin to the originating credential when the caller knows it: an agent with two
		// connections on one platform would otherwise reply into the wrong workspace.
		// No fallback in that case, for the same reason.
		if (credentialId !== undefined) {
			const key = agentChannelKey({ agentId, integrationType, credentialId });
			// Only a worker's send-only connection carries a bridge without ingress.
			return this.connections.get(key)?.bridge ?? this.outboundConnections.get(key)?.bridge;
		}
		return this.findConnection(agentId, integrationType, (c) => c.bridge !== undefined)?.bridge;
	}

	/** Keep the bridge alive from queue admission through response delivery. */
	acquireQueueBridge(agentId: string, integrationType: string, credentialId: string) {
		const connection = this.connections.get(
			agentChannelKey({ agentId, integrationType, credentialId }),
		);
		if (!connection?.bridge || connection.disconnecting) return undefined;
		const done = createDeferredPromise();
		connection.queueConsumers ??= new Set();
		connection.queueConsumers.add(done.promise);
		return {
			bridge: connection.bridge,
			release: () => {
				connection.queueConsumers?.delete(done.promise);
				done.resolve();
			},
		};
	}

	/**
	 * Get a bridge to reply in a chat outside of a queued turn, such as a resume
	 * or a background job wake. A main uses its live bridge, as `getBridge` does.
	 * A worker has none, so it leases a send-only one for the published
	 * connection. Call `release` when the reply is sent.
	 */
	async leaseReplyBridge(
		agentId: string,
		projectId: string,
		integrationType: string,
		credentialId: string | undefined,
	): Promise<ReturnType<ChatIntegrationService['acquireQueueBridge']>> {
		if (!this.cluster.isWorker) {
			const bridge = this.getBridge(agentId, integrationType, credentialId);
			return bridge ? { bridge, release: () => {} } : undefined;
		}
		// Without a credential (an old run that stored none), use the published
		// connection of the platform, as `getBridge` does on a main.
		const connection = await this.messageQueueRepository.findPublishedConnection(
			agentId,
			projectId,
			integrationType,
			credentialId,
		);
		return connection
			? await this.acquireSendOnlyBridge(agentId, projectId, connection)
			: undefined;
	}

	/**
	 * Keep a bridge for a queued turn alive from admission through response
	 * delivery. A main leases its ingress connection, a worker its send-only
	 * one. It never builds a connection, so it can run inside the claim
	 * transaction: a worker calls `warmBridge` first. Returns `undefined` when
	 * no bridge is ready.
	 */
	leaseBridge(
		agentId: string,
		connection: AgentIntegrationConfig,
	): ReturnType<ChatIntegrationService['acquireQueueBridge']> {
		if (this.cluster.isWorker) return this.leaseSendOnlyBridge(agentId, connection);
		return this.acquireQueueBridge(agentId, connection.type, connection.credentialId);
	}

	/**
	 * Build the send-only connection that `leaseBridge` needs on a worker, and
	 * keep it until it is idle. Building calls the chat platform and reads the
	 * credential, so callers run this outside a transaction. Resolves whether a
	 * bridge is ready. A main has nothing to build, so it resolves `false`.
	 */
	async warmBridge(
		agentId: string,
		projectId: string,
		connection: AgentIntegrationConfig,
	): Promise<boolean> {
		if (!this.cluster.isWorker) return false;
		const lease = await this.acquireSendOnlyBridge(agentId, projectId, connection);
		// Releasing starts the idle timer, so a warm connection that no turn uses still closes.
		lease?.release();
		return lease !== undefined;
	}

	/**
	 * Keep a send-only bridge alive from queue admission through response
	 * delivery. Workers use this: they have no ingress connection, so they build
	 * an outbound one with a bridge on first use and keep it until it is idle.
	 * Returns `undefined` when the connection cannot be built, so the message
	 * stays pending and a main runs it after the fallback wait.
	 */
	async acquireSendOnlyBridge(
		agentId: string,
		projectId: string,
		integration: AgentIntegrationConfig,
	): Promise<ReturnType<ChatIntegrationService['acquireQueueBridge']>> {
		if (this.shuttingDown || !hasChannelRuntime(integration)) return undefined;
		const key = agentChannelKey(agentChannelRef(agentId, integration));

		const connection = this.outboundConnections.get(key);
		if (!connection?.bridge || connection.disconnecting) {
			await this.initializeSendOnlyConnection(key, agentId, projectId, integration);
		}
		return this.leaseSendOnlyBridge(agentId, integration);
	}

	/** Lease the send-only bridge of a worker when it is ready. Builds nothing. */
	private leaseSendOnlyBridge(
		agentId: string,
		integration: AgentIntegrationConfig,
	): ReturnType<ChatIntegrationService['acquireQueueBridge']> {
		if (this.shuttingDown || !hasChannelRuntime(integration)) return undefined;
		const key = agentChannelKey(agentChannelRef(agentId, integration));
		const connection = this.outboundConnections.get(key);
		if (!connection?.bridge || connection.disconnecting) return undefined;

		clearTimeout(connection.idleTimer);
		connection.idleTimer = undefined;
		const done = createDeferredPromise();
		const consumers = (connection.queueConsumers ??= new Set());
		consumers.add(done.promise);
		const leased = connection;
		return {
			bridge: connection.bridge,
			release: () => {
				consumers.delete(done.promise);
				done.resolve();
				if (consumers.size > 0 || leased.disconnecting) return;
				leased.idleTimer = setTimeout(() => {
					if (this.outboundConnections.get(key) !== leased || consumers.size > 0) return;
					void this.disposeOutboundConnection(key);
				}, ChatIntegrationService.SEND_ONLY_IDLE_MS);
				leased.idleTimer.unref?.();
			},
		};
	}

	private async initializeSendOnlyConnection(
		key: string,
		agentId: string,
		projectId: string,
		integration: AgentIntegrationConfig,
	): Promise<void> {
		const pending = this.outboundConnectionInitializations.get(key);
		if (pending) {
			await pending;
			if (this.outboundConnections.get(key)?.bridge) return;
		}

		// Register the attempt before the first await, so concurrent turns share it.
		const initialization = (async () => {
			// A connection without a bridge, or one closing, cannot carry a turn.
			await this.disposeOutboundConnection(key);
			await this.connectLocal(agentId, integration, projectId, {
				ingressEnabled: false,
				withBridge: true,
			});
			return this.outboundConnections.get(key)?.chat;
		})().catch((error: unknown) => this.reportOutboundError(agentId, integration, error));
		this.outboundConnectionInitializations.set(key, initialization);
		try {
			await initialization;
		} finally {
			if (this.outboundConnectionInitializations.get(key) === initialization) {
				this.outboundConnectionInitializations.delete(key);
			}
		}
	}

	/** First live connection for an agent, optionally pinned to one platform. */
	private findConnection(
		agentId: string,
		integrationType?: string,
		predicate?: (connection: ChatAgentConnection) => boolean,
	): ChatAgentConnection | undefined {
		const prefix = integrationType ? `${agentId}:${integrationType}:` : `${agentId}:`;
		for (const [key, connection] of this.connections) {
			if (key.startsWith(prefix) && (predicate?.(connection) ?? true)) return connection;
		}
		return undefined;
	}

	/**
	 * Whether a runtime for this channel is live, as far as this main can tell.
	 *
	 * Read it as "do not create or tear down", not as proof of a running poller: a
	 * leader-only channel routed to the leader is deliberately absent from this
	 * main's `connections` map and cannot be inspected from here, so this reports
	 * `true` for one without checking. That is the useful answer for both callers —
	 * a follower must neither restart a channel the leader just started nor tear
	 * down one it cannot see — but a caller needing certainty has to ask the leader.
	 */
	isChannelLive(agentId: string, integration: IntegrationRef): boolean {
		if (this.shouldRouteToLeader(integration.type, true)) return true;
		return this.getChatInstance(agentId, integration) !== undefined;
	}

	/**
	 * Return a Chat instance for integration tools, creating a no-ingress outbound
	 * connection on demand.
	 *
	 * Two cases have nothing to send with: a draft integration, which runs nowhere,
	 * and a published leader-only channel seen from a follower, which runs on the
	 * leader. Both get the same connection — no bridge, no state adapter, no
	 * external hooks — so the leader keeps sole ownership of ingress.
	 */
	async getChatInstanceForTools(
		agentId: string,
		integration: IntegrationRef,
	): Promise<ChatInstance | undefined> {
		const live = this.getChatInstance(agentId, integration);
		if (live) return live;

		const key = agentChannelKey(agentChannelRef(agentId, integration));
		const handleInitializationError = (error: unknown) =>
			this.reportOutboundError(agentId, integration, error);
		const agent = await this.agentRepository
			.findOne({ where: { id: agentId } })
			.catch(handleInitializationError);
		const persistedIntegration = agent?.integrations?.find(
			(candidate) =>
				candidate.type === integration.type && candidate.credentialId === integration.credentialId,
		);
		// A published channel runs on this main already, so an absent connection means
		// a failed start and a fallback would paper over it. The exception is a
		// channel this main handed to the leader: absent here by design.
		const ingressOwnedByLeader = this.shouldRouteToLeader(integration.type, true);
		if (
			!agent ||
			!isProjectAgent(agent) ||
			!persistedIntegration ||
			// A worker never holds ingress, so its outbound connection is the only one.
			(agent.activeVersionId !== null && !ingressOwnedByLeader && !this.cluster.isWorker)
		) {
			await this.disconnectOutboundOne(key);
			return undefined;
		}

		const currentLive = this.getChatInstance(agentId, integration);
		if (currentLive) return currentLive;

		const outbound = this.outboundConnections.get(key)?.chat;
		if (outbound) return outbound;

		return await this.initializeOutboundConnection(key, agent, persistedIntegration);
	}

	getShortenCallback(
		agentId: string,
		integration: IntegrationRef,
		metadata?: CallbackMetadata,
	): ShortenCallback | undefined {
		const key = agentChannelKey(agentChannelRef(agentId, integration));
		// A worker replies through a send-only connection, as in `getBridge`.
		const bridge = this.connections.get(key)?.bridge ?? this.outboundConnections.get(key)?.bridge;
		return bridge?.getShortenCallback(metadata);
	}

	/**
	 * Return the webhook handler for a specific platform on an agent.
	 * This is the pre-built handler from `bot.webhooks[platform]` that
	 * accepts a Web API Request and returns a Web API Response.
	 *
	 * Looks up the connection by platform so that the correct Chat instance
	 * is used when an agent has multiple integrations (e.g. Slack + Discord).
	 *
	 * An optional platform-owned selector distinguishes multiple connections of
	 * the same type. It is only a routing hint; the selected adapter still
	 * authenticates the request.
	 */
	getWebhookHandler(
		agentId: string,
		platform: string,
		connectionSelector?: string,
	): WebhookHandler | undefined {
		const integration = this.integrationRegistry.get(platform);
		for (const [key, conn] of this.connections) {
			if (!key.startsWith(`${agentId}:${platform}:`)) continue;
			if (
				connectionSelector !== undefined &&
				!integration?.matchesWebhookConnection?.(conn.context.credential, connectionSelector)
			) {
				continue;
			}
			return conn.chat.webhooks[platform];
		}
		return undefined;
	}

	/** The channels this main currently has running, ingress connections only. */
	listLiveChannels(): AgentChannelRef[] {
		return [...this.connections.values()].map((conn) => conn.ref);
	}

	hasLiveChannel(ref: AgentChannelRef): boolean {
		return this.connections.has(agentChannelKey(ref));
	}

	/**
	 * Start one channel of a published agent, for whichever role this main holds.
	 *
	 * Webhook-driven integrations connect on every main so that inbound webhooks
	 * load-balanced across mains always find a live handler; integrations that
	 * declare `requiresLeader()` (e.g. Telegram polling) are the caller's job to
	 * filter out on followers, so a single instance owns the long-poll loop.
	 *
	 * External setup runs once per cluster and the leader claims that role here,
	 * because the alternative — every main registering the same webhook — is a
	 * race. Followers build local runtime state only.
	 *
	 * Which channels to start, and when to retry one that failed, is
	 * {@link AgentChannelReconciler}'s decision.
	 */
	async startChannel(agent: ProjectAgent, integration: AgentIntegrationConfig): Promise<void> {
		const skipExternalHooks = !this.instanceSettings.isLeader;
		await this.connect(
			agent.id,
			integration,
			agent.projectId,
			this.connectOptionsFor(integration, skipExternalHooks),
		);
	}

	/**
	 * Reconcile a single integration when notified via PubSub by another main.
	 *
	 * The originating main (the one that handled the user's connect/disconnect
	 * request) updated its own state synchronously before publishing — this
	 * handler runs on every other main so all `connections` maps stay aligned.
	 *
	 * On `connect`, integrations that require the leader are skipped on
	 * followers. On `disconnect`, the integration is always torn down regardless
	 * of role.
	 */
	@OnPubSubEvent('agent-chat-integration-changed', { instanceType: 'main' })
	async handleIntegrationChanged(
		payload: PubSubCommandMap['agent-chat-integration-changed'],
	): Promise<void> {
		const { agentId, integration, action } = payload;
		const { type, credentialId } = integration;

		if (action === 'disconnect') {
			// The originating main already ran integration-defined external teardown.
			// Peers only clear local runtime state to avoid duplicate external side
			// effects — and this must stay local, or a follower would relay a teardown
			// the originator has already had the leader perform.
			await this.disconnectLocal(agentId, integration, { skipExternalHooks: true });
			return;
		}

		const definition = this.integrationRegistry.get(type);
		if (definition?.requiresLeader() && !this.instanceSettings.isLeader) {
			this.logger.debug(
				`[ChatIntegrationService] Ignoring connect for ${type} on agent ${agentId} — leader-only integration on follower`,
			);
			return;
		}

		const key = agentChannelKey({ agentId, integrationType: type, credentialId });
		if (this.connections.has(key)) return;

		const agent = await this.agentRepository.findOne({ where: { id: agentId } });
		if (!agent || !isProjectAgent(agent)) {
			this.logger.warn(
				`[ChatIntegrationService] Cannot connect ${type} — agent ${agentId} not found`,
			);
			return;
		}

		try {
			// The originating main already ran integration-defined external setup.
			// Peers only build local runtime state to avoid duplicate external
			// side effects.
			const options: ConnectOptions = { skipExternalHooks: true };
			await this.connectLocal(agentId, integration, agent.projectId, options);
		} catch (error) {
			this.logger.error(
				`[ChatIntegrationService] Failed to connect ${type} for agent ${agentId} — credential not accessible to the project: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	/**
	 * A worker holds only send-only connections, built on demand. When a channel
	 * changes, close the one for it, so the next turn builds it again from the
	 * saved settings and credential.
	 */
	@OnPubSubEvent('agent-chat-integration-changed', { instanceType: 'worker' })
	async handleIntegrationChangedOnWorker(
		payload: PubSubCommandMap['agent-chat-integration-changed'],
	): Promise<void> {
		const key = agentChannelKey(agentChannelRef(payload.agentId, payload.integration));
		await this.disconnectOutboundOne(key);
	}

	/**
	 * Execute a leader-only channel operation another main asked us to run, and
	 * acknowledge the outcome so that main can report it to the user.
	 *
	 * The `instanceRole` filter is re-evaluated per event, so a follower that once
	 * led never picks this up. Operations for the same connection key are
	 * serialised and joined by the relay, which makes a repeated connect or
	 * disconnect request idempotent rather than a teardown-rebuild race.
	 */
	@OnPubSubEvent('agent-chat-leader-channel-request', {
		instanceType: 'main',
		instanceRole: 'leader',
	})
	async handleLeaderChannelRequest(
		payload: PubSubCommandMap['agent-chat-leader-channel-request'],
	): Promise<void> {
		const { agentId, integration, action } = payload;
		const key = agentChannelKey(agentChannelRef(agentId, integration));

		try {
			await this.runLeaderOperation(
				key,
				action,
				async () => await this.applyLeaderChannelRequest(payload, key),
			);
			await this.leaderChannelRelay.respond(payload);
		} catch (error) {
			const failure = ensureError(error);
			this.logger.warn(
				`[ChatIntegrationService] Leader-only ${action} failed for ${key}: ${failure.message}`,
			);
			await this.leaderChannelRelay.respond(payload, failure);
		}
	}

	// ---------------------------------------------------------------------------
	// Private helpers
	// ---------------------------------------------------------------------------

	/**
	 * Whether this main has to hand the operation to the leader instead of running
	 * it locally. Whether ingress makes a connection leader-bound is the
	 * integration's call, not ours.
	 */
	private shouldRouteToLeader(type: string, ingressEnabled: boolean): boolean {
		return (
			this.cluster.hasMultipleMains() &&
			!this.instanceSettings.isLeader &&
			this.integrationRegistry.get(type)?.requiresLeader({ ingressEnabled }) === true
		);
	}

	/**
	 * Run a leader-only operation for one channel, serialised against whatever else
	 * is running for the same channel.
	 *
	 * A request for the action already in flight joins it, so a retry or a lost
	 * acknowledgement costs nothing and reports the same outcome. A request for the
	 * *other* action queues behind it instead: joining would have a teardown report
	 * success while the connect it joined leaves the leader polling a channel the
	 * caller has already deleted.
	 */
	private async runLeaderOperation(
		key: string,
		action: 'connect' | 'disconnect',
		operation: () => Promise<void>,
	): Promise<void> {
		const running = this.leaderOperations.get(key);
		if (running?.action === action) return await running.done;

		// Its failure is its own requester's to report, so only the ordering matters
		// here.
		const previous = running?.done.catch(() => {});

		const entry = {
			action,
			done: (async () => {
				await previous;
				await operation();
			})(),
		};
		// Registered before the first await, so a request arriving mid-operation
		// chains onto this one rather than the one it replaced.
		this.leaderOperations.set(key, entry);

		try {
			await entry.done;
		} finally {
			if (this.leaderOperations.get(key) === entry) this.leaderOperations.delete(key);
		}
	}

	/**
	 * Wait for leader-only operations to finish so a stepdown sweep sees the
	 * connections they register.
	 *
	 * Bounded, because an operation is only as bounded as the platform call inside
	 * it and a stepdown cannot wait forever. A straggler that lands after the
	 * deadline releases itself: the connect path re-checks leadership and tears its
	 * own connection down.
	 *
	 * Shutdown passes a shorter bound than a stepdown: waiting there spends the
	 * same budget the teardown itself needs.
	 */
	private async settleLeaderOperations(
		timeoutMs = LEADER_CHANNEL_REQUEST_TIMEOUT_MS,
	): Promise<void> {
		const running = [...this.leaderOperations.values()];
		if (running.length === 0) return;

		let expire: NodeJS.Timeout | undefined;
		try {
			await Promise.race([
				Promise.allSettled(running.map(async ({ done }) => await done)),
				new Promise<void>((resolve) => {
					expire = setTimeout(resolve, timeoutMs);
				}),
			]);
		} finally {
			clearTimeout(expire);
		}
	}

	private async disconnectLocal(
		agentId: string,
		integration: IntegrationRef,
		options: DisconnectOptions = {},
	): Promise<void> {
		const key = agentChannelKey(agentChannelRef(agentId, integration));
		await this.disconnectOne(key, options);
		await this.disconnectOutboundOne(key);
	}

	private async disconnectOutboundOne(key: string): Promise<void> {
		await this.outboundConnectionInitializations.get(key);
		await this.disposeOutboundConnection(key);
	}

	private async disposeOutboundConnection(key: string): Promise<void> {
		const conn = this.outboundConnections.get(key);
		if (!conn || conn.disconnecting) return;
		conn.disconnecting = true;
		clearTimeout(conn.idleTimer);
		// A worker turn can still be replying through this connection's bridge.
		if (conn.queueConsumers) await Promise.all(conn.queueConsumers);

		try {
			await conn.chat.shutdown();
		} catch (error) {
			this.logger.warn(
				`[ChatIntegrationService] Error during outbound shutdown for ${key}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}

		// While this connection waited for its leases, a new turn may have stored a
		// new connection under the same key. That one stays.
		if (this.outboundConnections.get(key) === conn) this.outboundConnections.delete(key);

		// Outbound connections never pass through `disconnectOne`, so release
		// per-connection platform state (e.g. Discord pending/Gateway token)
		// here. Ingress teardown already does this in `disconnectOne`.
		await this.runDisconnectedHook(
			this.integrationFromConnectionKey(key),
			conn.context,
			`outbound ${key}`,
		);

		this.logger.info(`[ChatIntegrationService] Outbound disconnected: ${key}`);
	}

	private async disconnectOne(key: string, options: DisconnectOptions = {}): Promise<void> {
		const conn = this.connections.get(key);
		if (!conn) return;
		conn.disconnecting = true;
		// Drop messages held for settling, so no turn starts on a closing connection.
		conn.bridge?.dispose();
		if (conn.queueConsumers) await Promise.all(conn.queueConsumers);

		// External teardown runs while the chat is still live — symmetric with
		// `onAfterConnect`, which runs after `chat.initialize()`. Errors are
		// logged but never re-thrown: local teardown must always complete so a
		// transient remote failure can't leak in-process resources.
		if (!options.skipExternalHooks) await this.runBeforeDisconnectHook(key, conn.context);

		try {
			await conn.chat.shutdown();
		} catch (error) {
			this.logger.warn(
				`[ChatIntegrationService] Error during shutdown for ${key}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}

		this.connections.delete(key);

		// Mirror of the `onConnected` call in `connect()`: always runs, so every
		// main releases the local runtime state it built for this connection.
		await this.runDisconnectedHook(this.integrationFromConnectionKey(key), conn.context, key);

		// Every teardown reaches here, and every one of them means the same thing:
		// this main is no longer running this channel, so it has nothing left to say
		// about it. That holds for a channel being removed and for a purely local
		// release — leader stepdown, a peer applying a broadcast — because the row
		// is this process's account, not the cluster's.
		await this.statusReporter.withdraw(conn.ref);

		this.logger.info(`[ChatIntegrationService] Disconnected: ${key}`);
	}

	private async runDisconnectedHook(
		integration: AgentChatIntegration | undefined,
		context: AgentChatIntegrationContext,
		label: string,
	): Promise<void> {
		if (!integration?.onDisconnected) return;
		try {
			await integration.onDisconnected(context);
		} catch (error) {
			this.logger.warn(
				`[ChatIntegrationService] onDisconnected failed for ${label}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	private async decryptCredentialForProject(
		credentialId: string,
		projectId: string,
		agentId: string,
		actingUserId?: string,
	): Promise<Record<string, unknown>> {
		const projectCredentials =
			await this.credentialsService.findAllCredentialIdsForProject(projectId);
		const globalCredentials = await this.credentialsService.findAllGlobalCredentialIds(true);
		const carried =
			projectCredentials.find((c) => c.id === credentialId) ??
			globalCredentials.find((c) => c.id === credentialId);
		// The acting user or publisher is a fallback. A project credential stays
		// usable after they lose their own access to it.
		const credential =
			carried ??
			(await this.personalRouteCredential(agentId, projectId, credentialId, actingUserId));
		if (!credential) {
			throw new Error(
				`Credential ${credentialId} not found or not accessible to project ${projectId}`,
			);
		}
		// Resolved as a workflow node's credential is, so a field holding an
		// expression (e.g. an external secret) reaches the platform as its value.
		return await decryptAgentCredential(
			this.credentialsHelper,
			credential,
			{ projectId },
			{ kind: 'system', reason: 'integration' },
		);
	}

	private async personalRouteCredential(
		agentId: string,
		projectId: string,
		credentialId: string,
		actingUserId?: string,
	): Promise<{ id: string; name: string; type: string } | undefined> {
		const userId =
			actingUserId ??
			(await this.agentRepository.findByIdAndProjectId(agentId, projectId))?.activeVersion
				?.publishedById;
		if (!userId) return undefined;
		const [personal] = await this.credentialsService.findPersonalRouteCredentials(
			userId,
			projectId,
			[credentialId],
		);
		return personal;
	}

	private buildWebhookUrl(agentId: string, projectId: string, platform: string): string {
		// getWebhookBaseUrl returns the URL with a trailing slash, honours the
		// WEBHOOK_URL env var used by n8n's other webhook triggers.
		const base = this.urlService.getWebhookBaseUrl();
		return `${base}rest/projects/${projectId}/agents/v2/${agentId}/webhooks/${platform}`;
	}

	private connectOptionsFor(
		integration: AgentIntegrationConfig,
		skipExternalHooks: boolean,
	): ConnectOptions {
		return 'settings' in integration
			? { skipExternalHooks, settings: integration.settings }
			: { skipExternalHooks };
	}

	private async createConnectionContext(
		agentId: string,
		projectId: string,
		integration: AgentIntegrationConfig,
		ingressEnabled: boolean,
	): Promise<AgentChatIntegrationContext> {
		// Decrypt the integration credential to get platform tokens
		const decryptedData = await this.decryptCredentialForProject(
			integration.credentialId,
			projectId,
			agentId,
		);

		return {
			agentId,
			projectId,
			integration,
			credentialId: integration.credentialId,
			credential: decryptedData,
			ingressEnabled,
			webhookUrlFor: (platform) => this.buildWebhookUrl(agentId, projectId, platform),
		};
	}

	private async initializeConnection(
		ctx: AgentChatIntegrationContext,
		integrationImpl: AgentChatIntegration,
		options: ConnectOptions,
		key: string,
	): Promise<{ chat: ChatInstance; bridge?: AgentChatBridge }> {
		const { agentId, integration, ingressEnabled } = ctx;
		let state: StateAdapter | undefined;
		let chat!: ChatSdk;
		let bridge: AgentChatBridge | undefined;
		let initializeStarted = false;

		// Initialize the Chat instance (connects adapters, state adapter, etc.) and
		// run post-initialize hooks (e.g. Telegram setWebhook) once it is live.
		// If setup throws after registering subscription state but before
		// initialization starts, disconnect the state directly. Once initialize()
		// starts, chat.shutdown() owns cleanup for adapters, timers, and state.
		try {
			// Delegate adapter construction to the platform implementation.
			const adapter = recordAdapterCalls(
				integration.type,
				await integrationImpl.createAdapter(ctx),
			);
			channelIntegrationRecorder.startFetchRecording();

			// Dynamic imports — chat packages are ESM-only, use loader to bypass CJS transform
			const { Chat } = await loadChatSdk();
			const { createMemoryState } = await loadMemoryState();

			const memoryState = createMemoryState();
			// A worker's send-only connection runs turns, and their tools can subscribe
			// threads. Those subscriptions must reach the main that holds ingress.
			state =
				ingressEnabled || options.withBridge
					? this.chatSubscriptionStateService.createStateAdapter({
							agentId,
							integration,
							delegate: memoryState,
						})
					: memoryState;

			chat = new Chat({
				concurrency: 'concurrent',
				userName: `n8n-agent-${agentId}`,
				// Use the platform type as the adapter key (e.g. 'slack') so that
				// bot.webhooks.slack maps correctly to the handler.
				adapters: { [integration.type]: adapter } as Record<string, never>,
				state,
				...streamingOptionsFor(integration.type),
			});

			if (ingressEnabled || options.withBridge) bridge = await this.createChatBridge(chat, ctx);

			initializeStarted = true;
			await chat.initialize();

			if (ingressEnabled && integrationImpl.onAfterConnect && !options.skipExternalHooks) {
				await integrationImpl.onAfterConnect(ctx);
			}

			// A startup that began before the shutdown flag was set can outlast the
			// teardown sweep, and returning it now would leave runtime nothing closes.
			// Throwing hands it to the catch below, which tears down what we built.
			if (this.shuttingDown) {
				throw new OperationalError(
					'This instance started shutting down while the channel was starting up',
				);
			}
		} catch (error) {
			await this.cleanupFailedConnection(chat, state, initializeStarted);
			// Mirror of the `onConnected` call below. A platform that stashed
			// per-connection state during `createAdapter` — Discord keeps the
			// decrypted bot token there — must get the chance to release it, or a
			// failed connect strands it for the life of the process.
			await this.runDisconnectedHook(integrationImpl, ctx, `${key} after failed connect`);

			throw error;
		}

		// The `chat` variable is returned by `new Chat(...)` from the ESM-only
		// package. Its runtime shape matches our local `ChatInstance` interface.
		// We validate the required methods exist before storing.
		return { chat, bridge };
	}

	private async createChatBridge(
		chat: ChatSdk,
		ctx: AgentChatIntegrationContext,
	): Promise<AgentChatBridge> {
		const { agentId, projectId, integration } = ctx;
		const componentMapper = new ComponentMapper();
		const agentExecutionOrchestratorService = await getAgentExecutionOrchestratorService();

		return AgentChatBridge.create(
			chat,
			agentId,
			agentExecutionOrchestratorService,
			componentMapper,
			this.logger,
			projectId,
			integration,
		);
	}

	private async cleanupFailedConnection(
		chat: ChatSdk,
		state: StateAdapter | undefined,
		initializeStarted: boolean,
	): Promise<void> {
		if (initializeStarted) {
			await chat.shutdown().catch((shutdownError: unknown) => {
				this.logger.warn(
					`[ChatIntegrationService] Shutdown after failed connect threw: ${shutdownError instanceof Error ? shutdownError.message : String(shutdownError)}`,
				);
			});
		} else {
			await state?.disconnect().catch((disconnectError: unknown) => {
				this.logger.warn(
					`[ChatIntegrationService] State cleanup after failed setup threw: ${disconnectError instanceof Error ? disconnectError.message : String(disconnectError)}`,
				);
			});
		}
	}

	private async runConnectedHook(
		integrationImpl: AgentChatIntegration,
		ctx: AgentChatIntegrationContext,
		key: string,
	): Promise<void> {
		if (!integrationImpl.onConnected) return;
		try {
			await integrationImpl.onConnected(ctx);
		} catch (error) {
			this.logger.warn(
				`[ChatIntegrationService] onConnected failed for ${key}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	private reportOutboundError(
		agentId: string,
		integration: IntegrationRef,
		error: unknown,
	): undefined {
		this.logger.warn(
			'[ChatIntegrationService] Could not initialize outbound integration for Preview',
			{
				agentId,
				type: integration.type,
				credentialId: integration.credentialId,
				error,
			},
		);
		return undefined;
	}

	private async initializeOutboundConnection(
		key: string,
		agent: ProjectAgent,
		integration: AgentIntegrationConfig,
	): Promise<ChatInstance | undefined> {
		const agentId = agent.id;
		const handleInitializationError = (error: unknown) =>
			this.reportOutboundError(agentId, integration, error);
		const pending = this.outboundConnectionInitializations.get(key);
		if (pending) return await pending;

		const initialization = this.connect(agentId, integration, agent.projectId, {
			ingressEnabled: false,
		})
			.then(() => this.outboundConnections.get(key)?.chat)
			.catch(handleInitializationError);
		this.outboundConnectionInitializations.set(key, initialization);

		try {
			return await initialization;
		} finally {
			if (this.outboundConnectionInitializations.get(key) === initialization) {
				this.outboundConnectionInitializations.delete(key);
			}
		}
	}

	private async applyLeaderChannelRequest(
		{ agentId, integration, action }: PubSubCommandMap['agent-chat-leader-channel-request'],
		key: string,
	): Promise<void> {
		if (action === 'disconnect') {
			await this.disconnectLocal(agentId, integration);
			return;
		}

		// No "already connected, nothing to do" shortcut: the connection key
		// excludes settings, so a settings-only save arrives on a live key and
		// has to rebuild — same as a local connect does. Duplicate requests are
		// deduped by `runLeaderOperation`, not by inspecting the runtime.
		const agent = await this.agentRepository.findOne({ where: { id: agentId } });
		if (!agent || !isProjectAgent(agent)) {
			throw new UnexpectedError(`Agent ${agentId} not found on the leader instance`);
		}

		await this.connectLocal(agentId, integration, agent.projectId);

		// Leadership can change during startup. A poller must not outlive our
		// term, and the requester has to hear that its channel is not running.
		if (!this.instanceSettings.isLeader) {
			await this.disconnectOne(key, { skipExternalHooks: true });
			throw new OperationalError(
				'This instance stopped being the leader while the channel was starting up',
			);
		}
	}

	private async runBeforeDisconnectHook(
		key: string,
		context: AgentChatIntegrationContext,
	): Promise<void> {
		const integration = this.integrationFromConnectionKey(key);
		if (!integration?.onBeforeDisconnect) return;
		try {
			await integration.onBeforeDisconnect(context);
		} catch (error) {
			this.logger.warn(
				`[ChatIntegrationService] onBeforeDisconnect failed for ${key}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
}
