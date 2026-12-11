import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { BaseError, UserError } from '@n8n/errors';
import type { BrowserToolkit } from '@n8n/mcp-browser';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import { AiGatewayCloudBrowserSessionProvider } from './ai-gateway-cloud-browser-session-provider';
import type {
	CloudBrowserSession,
	CloudBrowserSessionOptions,
	CloudBrowserSessionProvider,
	CloudBrowserSessionScope,
} from './cloud-browser-session-provider';
import { CLOUD_BROWSER_SESSION_IDLE_TIMEOUT_MS } from './cloud-browser.constants';

/** Most entries that each page keeps for each event type, so a long session does not grow without limit. */
const MAX_PAGE_EVENT_ENTRIES = 1000;

/** Why the session of a thread closed without the agent asking for it. */
export type CloudBrowserSessionClosedReason = 'idleTimeout' | 'connectionLost';

/** A session of a thread, with the connection that drives its browser. */
interface ConnectedSession {
	session: CloudBrowserSession;
	scope: CloudBrowserSessionScope;
	/** The provider that created the session. It also releases it. */
	provider: CloudBrowserSessionProvider;
	toolkit: BrowserToolkit;
	/** Tool calls that have not returned yet. The idle timer runs only when this is zero. */
	pendingCalls: number;
	idleTimer?: NodeJS.Timeout;
}

/**
 * Holds the cloud browser session of each thread and its connection. A session
 * lives only as long as its connection, so this process is the only one that
 * can drive it, and a session never outlives this process.
 */
@Service()
export class CloudBrowserSessionManager {
	private readonly sessions = new Map<string, ConnectedSession>();

	/**
	 * Starts and releases of one thread hold its lock, so they run one at a
	 * time and two starts cannot both open a session and leak one.
	 */
	private readonly locks = new Map<string, Promise<unknown>>();

	/** Why the last session of a thread closed, when the agent did not ask for it. */
	private readonly closedReasons = new Map<string, CloudBrowserSessionClosedReason>();

	constructor(
		private readonly aiGatewayProvider: AiGatewayCloudBrowserSessionProvider,
		eventService: EventService,
		private readonly logger: Logger,
	) {
		// No session outlives the run that it was opened for.
		eventService.on('agent-run-ended', async ({ threadId }) => await this.release(threadId));
	}

	/**
	 * Opens a session for the thread of `scope`, and returns it.
	 * A thread has one session: an open one is released first.
	 */
	async start(
		scope: CloudBrowserSessionScope,
		options?: CloudBrowserSessionOptions,
	): Promise<CloudBrowserSession> {
		return await this.withLock(scope.threadId, async () => {
			await this.end(scope.threadId);
			const connected = await this.open(scope, options);
			this.sessions.set(scope.threadId, connected);
			this.scheduleIdleRelease(connected);
			return connected.session;
		});
	}

	/**
	 * Runs `fn` with the toolkit of the thread's session, or with `undefined`
	 * when the thread has no connected session. The session is not released as
	 * idle while `fn` runs.
	 */
	async use<T>(threadId: string, fn: (toolkit: BrowserToolkit | undefined) => Promise<T>) {
		// Wait for a start or release in progress, so `fn` gets the session that follows it.
		await this.locks.get(threadId);
		const connected = this.sessions.get(threadId);
		if (!connected?.toolkit.connection.isConnected) {
			if (connected) await this.releaseBecause(connected, 'connectionLost');
			return await fn(undefined);
		}

		connected.pendingCalls += 1;
		clearTimeout(connected.idleTimer);
		try {
			return await fn(connected.toolkit);
		} finally {
			connected.pendingCalls -= 1;
			this.scheduleIdleRelease(connected);
		}
	}

	/** Releases the session of the thread, if it has one. */
	async release(threadId: string) {
		await this.withLock(threadId, async () => await this.end(threadId));
	}

	/** Why the session of the thread closed, unless the agent or its run closed it. */
	closedReason(threadId: string): CloudBrowserSessionClosedReason | undefined {
		return this.closedReasons.get(threadId);
	}

	@OnShutdown()
	async shutdown() {
		// A thread with a lock can have a start in progress. Its release waits for that start.
		const threadIds = new Set([...this.sessions.keys(), ...this.locks.keys()]);
		await Promise.all([...threadIds].map(async (id) => await this.release(id)));
	}

	private async open(
		scope: CloudBrowserSessionScope,
		options?: CloudBrowserSessionOptions,
	): Promise<ConnectedSession> {
		const provider = this.selectProvider();
		const { session, connectUrl } = await provider.createSession(scope, options);

		let toolkit: BrowserToolkit | undefined;
		try {
			const { createBrowserTools } = await import('@n8n/mcp-browser');
			toolkit = createBrowserTools(
				{ mode: 'remote' },
				{
					cdpEndpoint: connectUrl,
					maxPageEventEntries: MAX_PAGE_EVENT_ENTRIES,
					releaseConsoleHandles: true,
					trackVisitedOrigins: true,
				},
			);
			await toolkit.connection.connect();
			const connected: ConnectedSession = { session, scope, provider, toolkit, pendingCalls: 0 };
			const { adapter } = toolkit.connection.getConnection();
			// The connection uses this hook to clear its own state, so ours runs after it.
			const onDisconnect = adapter.onDisconnect;
			adapter.onDisconnect = (reason, details) => {
				onDisconnect?.(reason, details);
				void this.onConnectionLost(connected);
			};

			this.logger.info('Cloud browser session started', {
				threadId: scope.threadId,
				sessionId: session.id,
			});
			return connected;
		} catch (error) {
			// The session exists at the provider, so it is released also when no tool could use it.
			this.logger.warn('Failed to connect to a cloud browser session', {
				threadId: scope.threadId,
				sessionId: session.id,
				...safeErrorDetails(error),
			});
			await toolkit?.connection.disconnect().catch(() => {});
			await this.releaseWithProvider(provider, scope, session.id);
			throw error;
		}
	}

	/**
	 * Where a new session comes from. Checked for each session: a provider
	 * can become available or not while the instance runs.
	 */
	private selectProvider(): CloudBrowserSessionProvider {
		if (this.aiGatewayProvider.isAvailable()) return this.aiGatewayProvider;
		throw new UserError('The cloud browser is not available on this instance');
	}

	private async onConnectionLost(connected: ConnectedSession) {
		const { threadId } = connected.scope;
		// A session that this manager closed is no longer the session of the thread.
		if (this.sessions.get(threadId) !== connected) return;
		this.logger.warn('Cloud browser session lost', { threadId, sessionId: connected.session.id });
		await this.releaseBecause(connected, 'connectionLost');
	}

	/** Disconnects the tools from the thread's session and releases it. Call it under the lock. */
	private async end(threadId: string, reason?: CloudBrowserSessionClosedReason) {
		if (reason) this.closedReasons.set(threadId, reason);
		else this.closedReasons.delete(threadId);
		const connected = this.sessions.get(threadId);
		if (!connected) return;
		this.sessions.delete(threadId);
		clearTimeout(connected.idleTimer);
		// The session ends with its connection, also when the provider cannot be reached.
		try {
			await connected.toolkit.connection.disconnect();
		} catch (error) {
			this.logger.warn('Failed to disconnect from a cloud browser session', {
				threadId,
				sessionId: connected.session.id,
				...safeErrorDetails(error),
			});
		}
		await this.releaseWithProvider(connected.provider, connected.scope, connected.session.id);
	}

	/** A failure is only logged, since nothing more can be done about it here. */
	private async releaseWithProvider(
		provider: CloudBrowserSessionProvider,
		scope: CloudBrowserSessionScope,
		sessionId: string,
	) {
		try {
			await provider.releaseSession(scope, sessionId);
		} catch (error) {
			this.logger.warn('Failed to release cloud browser session', {
				threadId: scope.threadId,
				sessionId,
				...safeErrorDetails(error),
			});
		}
	}

	private scheduleIdleRelease(connected: ConnectedSession) {
		clearTimeout(connected.idleTimer);
		if (connected.pendingCalls > 0 || this.sessions.get(connected.scope.threadId) !== connected)
			return;

		connected.idleTimer = setTimeout(async () => {
			this.logger.info('Releasing idle cloud browser session', {
				threadId: connected.scope.threadId,
				sessionId: connected.session.id,
			});
			await this.releaseBecause(connected, 'idleTimeout');
		}, CLOUD_BROWSER_SESSION_IDLE_TIMEOUT_MS);
		// The timer alone must not keep the process running.
		connected.idleTimer.unref();
	}

	/**
	 * Releases a session that the agent did not close, and keeps the reason for the agent.
	 * Does nothing when the thread has another session by the time the lock is free.
	 */
	private async releaseBecause(
		connected: ConnectedSession,
		reason: CloudBrowserSessionClosedReason,
	) {
		const { threadId } = connected.scope;
		await this.withLock(threadId, async () => {
			if (this.sessions.get(threadId) !== connected) return;
			await this.end(threadId, reason);
		});
	}

	/** Runs `fn` after every earlier start or release of the thread has settled. */
	private async withLock<T>(threadId: string, fn: () => Promise<T>): Promise<T> {
		const run = (this.locks.get(threadId) ?? Promise.resolve()).then(fn, fn);
		// A failed step must not stop the steps queued after it.
		const settled = run.catch(() => undefined);
		this.locks.set(threadId, settled);
		void settled.then(() => {
			if (this.locks.get(threadId) === settled) this.locks.delete(threadId);
		});
		return await run;
	}
}

/**
 * The details of an error that are safe to log: its class, and for a failed
 * gateway request the status code and the gateway's own error type and
 * message. Any other message is never logged: a browser error can contain the
 * connect URL of the session, which holds a signing key, or the sites the user
 * visited.
 */
export function safeErrorDetails(error: unknown) {
	const { extra } = error instanceof BaseError ? error : {};
	return {
		errorName: ensureError(error).name,
		...(typeof extra?.statusCode === 'number' && { statusCode: extra.statusCode }),
		...(typeof extra?.gatewayErrorType === 'string' && {
			gatewayErrorType: extra.gatewayErrorType,
		}),
		...(typeof extra?.gatewayErrorMessage === 'string' && {
			gatewayErrorMessage: extra.gatewayErrorMessage,
		}),
	};
}
