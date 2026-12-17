import type { CloudBrowserLiveView, CloudBrowserSessionClosedReason } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { EventService, PushProxy } from '@n8n/backend-services';
import { OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { BaseError, UserError } from '@n8n/errors';
import type { BrowserToolkit, SecretsBuffer } from '@n8n/mcp-browser';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import { AiGatewayCloudBrowserSessionProvider } from './ai-gateway-cloud-browser-session-provider';
import type {
	CloudBrowserAllowedCredentials,
	CloudBrowserSession,
	CloudBrowserSessionOptions,
	CloudBrowserSessionProvider,
	CloudBrowserSessionScope,
} from './cloud-browser-session-provider';
import {
	CLOUD_BROWSER_SESSION_IDLE_TIMEOUT_MS,
	CLOUD_BROWSER_USER_CONTROL_TIMEOUT_MS,
} from './cloud-browser.constants';

/** Most entries that each page keeps for each event type, so a long session does not grow without limit. */
const MAX_PAGE_EVENT_ENTRIES = 1000;
/** The notes kept for each thread until the agent reads them. Older notes are dropped. */
const MAX_USER_NOTES = 5;

/** A window that opened or closed, which was not reported to the agent yet. */
export interface CloudBrowserWindowChange {
	type: 'opened' | 'closed';
	/** The window that the tools act on now. */
	pageId: string;
}

/** A session of a thread, with the connection that drives its browser. */
interface ConnectedSession {
	session: CloudBrowserSession;
	scope: CloudBrowserSessionScope;
	/** The provider that created the session. It also releases it. */
	provider: CloudBrowserSessionProvider;
	toolkit: BrowserToolkit;
	/** Hostnames the user allowed for this session only. They go with the session. */
	allowedHostnames: Set<string>;
	/**
	 * The open windows, oldest first. The tools act on the last one: a window that a site
	 * opens (a sign-in pop-up) covers the one below it until it closes.
	 */
	windows: string[];
	/** The current window when a window change was last reported to the agent. */
	windowReportedToAgent: string;
	/** Tool calls that have not returned yet. The idle timer runs only when this is zero. */
	pendingCalls: number;
	sessionControl: SessionControl;
	/**
	 * Secrets captured from pages of this session, by credentials key. They stay in this
	 * process and go with the session.
	 */
	secrets: Map<string, CapturedSecrets>;
	/** A credential card waits for the user, so the session gets the user control timeout. */
	waitsForCredentialApproval: boolean;
	idleTimer?: NodeJS.Timeout;
}

/** The secrets of one credentials key. */
interface CapturedSecrets {
	/** The values by field. */
	fields: Map<string, string>;
	/** The hostnames of the pages that the values came from, so the user can check them. */
	sourceHostnames: Set<string>;
}

/**
 * Who uses the browser. While the user has control, for example to sign in, the session stays
 * open longer.
 */
type SessionControl =
	| { controlledBy: 'agent' }
	| {
			controlledBy: 'user';
			/** A tool call of the agent waits for the user to give control back. */
			agentWaitingForUser: boolean;
			/** The agent was told to wait for the user instead of ending its run. */
			agentToldToWait: boolean;
	  };

const AGENT_CONTROL: SessionControl = { controlledBy: 'agent' };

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

	/**
	 * What the user wrote about what they did, for the agent's next step. Kept by thread, so a
	 * note still reaches the agent when the session closed before the user gave control back.
	 */
	private readonly userNotes = new Map<string, string[]>();

	/**
	 * The credentials that the run of a thread can create. Kept by thread, so a new session of
	 * the run can create them too. Kept in memory, like the secrets they are made from.
	 */
	private readonly allowedCredentials = new Map<string, CloudBrowserAllowedCredentials>();

	constructor(
		private readonly aiGatewayProvider: AiGatewayCloudBrowserSessionProvider,
		eventService: EventService,
		private readonly logger: Logger,
		private readonly push: PushProxy,
	) {
		// No session outlives the run that it was opened for. Nothing reads its notes or its
		// credentials after it.
		eventService.on('agent-run-ended', async ({ threadId }) => {
			this.userNotes.delete(threadId);
			this.allowedCredentials.delete(threadId);
			await this.release(threadId);
		});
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
		// A new call means the credential card is answered, so the idle timeout applies again.
		connected.waitsForCredentialApproval = false;
		clearTimeout(connected.idleTimer);
		try {
			return await fn(connected.toolkit);
		} finally {
			connected.pendingCalls -= 1;
			this.moveToCurrentWindow(connected);
			this.scheduleIdleRelease(connected);
		}
	}

	/** Releases the session of the thread, if it has one. */
	async release(threadId: string) {
		await this.withLock(threadId, async () => await this.end(threadId));
	}

	/** Allows the hostname until the session of the thread ends. Does nothing without a session. */
	allowHostname(threadId: string, hostname: string) {
		this.sessions.get(threadId)?.allowedHostnames.add(hostname);
	}

	isHostnameAllowed(threadId: string, hostname: string): boolean {
		return this.sessions.get(threadId)?.allowedHostnames.has(hostname) === true;
	}

	/**
	 * Gives the user control of the thread's session when the agent asks for it. The agent's
	 * call then waits for the user. Returns false when the thread has no session.
	 */
	requestUserTakeover(threadId: string): boolean {
		const connected = this.sessions.get(threadId);
		if (!connected) return false;
		connected.sessionControl = {
			controlledBy: 'user',
			agentWaitingForUser: true,
			agentToldToWait: false,
		};
		this.scheduleIdleRelease(connected);
		return true;
	}

	/**
	 * Gives the user control of the thread's session when they ask for it. Only the user who
	 * started the session gets control. Returns false otherwise, or when the thread has no session.
	 */
	giveControlToUser(threadId: string, userId: string): boolean {
		const connected = this.sessions.get(threadId);
		if (connected?.scope.userId !== userId) return false;
		if (connected.sessionControl.controlledBy === 'agent') {
			connected.sessionControl = {
				controlledBy: 'user',
				agentWaitingForUser: false,
				agentToldToWait: false,
			};
		}
		this.scheduleIdleRelease(connected);
		return true;
	}

	/** Whether the user has control of the thread's session. */
	isUserInControl(threadId: string): boolean {
		return this.sessions.get(threadId)?.sessionControl.controlledBy === 'user';
	}

	/**
	 * Makes a tool call of the agent wait for the user while they have control. Returns false
	 * when another call waits already, so a step that makes many calls waits only once.
	 */
	markAgentWaitingForUser(threadId: string): boolean {
		const connected = this.sessions.get(threadId);
		const control = connected?.sessionControl;
		if (!connected || control?.controlledBy !== 'user' || control.agentWaitingForUser) return false;
		control.agentWaitingForUser = true;
		this.scheduleIdleRelease(connected);
		return true;
	}

	/**
	 * Whether a call of the agent waits for the user. The job of that call can show as running
	 * for a short time first, until the job is saved as suspended.
	 */
	isAgentWaitingForUser(threadId: string): boolean {
		const control = this.sessions.get(threadId)?.sessionControl;
		return control?.controlledBy === 'user' && control.agentWaitingForUser;
	}

	/**
	 * Gives control of the thread's session back to the agent. The agent gets the user's note
	 * before its next step, also when the session closed. Only the last notes are kept.
	 */
	returnControlToAgent(threadId: string, note?: string) {
		if (note) {
			const notes = this.userNotes.get(threadId) ?? [];
			notes.push(note);
			if (notes.length > MAX_USER_NOTES) notes.shift();
			this.userNotes.set(threadId, notes);
		}
		const connected = this.sessions.get(threadId);
		if (!connected) return;
		connected.sessionControl = AGENT_CONTROL;
		this.scheduleIdleRelease(connected);
	}

	/** Returns the notes that the user wrote since the last call, once each. */
	drainUserNotes(threadId: string): string[] {
		const notes = this.userNotes.get(threadId) ?? [];
		this.userNotes.delete(threadId);
		return notes;
	}

	/**
	 * Whether to tell an agent that ends its run to wait for the user instead: the user has
	 * control, and nothing waits for them yet. The agent is told once each time.
	 */
	shouldTellAgentToWait(threadId: string): boolean {
		const control = this.sessions.get(threadId)?.sessionControl;
		if (control?.controlledBy !== 'user') return false;
		if (control.agentWaitingForUser || control.agentToldToWait) return false;
		control.agentToldToWait = true;
		return true;
	}

	/**
	 * The secrets buffer of the thread's session, or `undefined` without a session. Read it in
	 * the function given to `use`, so it belongs to the session that the call runs on.
	 * A value captured through it is recorded as coming from `pageHostname`.
	 */
	secretsBuffer(threadId: string, pageHostname?: string): SecretsBuffer | undefined {
		const secrets = this.sessions.get(threadId)?.secrets;
		if (!secrets) return undefined;
		return {
			capture(credentialsKey, field, value) {
				const captured = secrets.get(credentialsKey) ?? {
					fields: new Map<string, string>(),
					sourceHostnames: new Set<string>(),
				};
				captured.fields.set(field, value);
				if (pageHostname) captured.sourceHostnames.add(pageHostname);
				secrets.set(credentialsKey, captured);
			},
			getFields: (credentialsKey) => secrets.get(credentialsKey)?.fields,
			clear: (credentialsKey) => secrets.delete(credentialsKey),
		};
	}

	/** The hostnames of the pages that the secrets of `credentialsKey` came from. */
	secretSourceHostnames(threadId: string, credentialsKey: string): string[] {
		return [...(this.sessions.get(threadId)?.secrets.get(credentialsKey)?.sourceHostnames ?? [])];
	}

	/** How many windows the session of the thread has open. */
	windowCount(threadId: string): number {
		return this.sessions.get(threadId)?.windows.length ?? 0;
	}

	/**
	 * Returns a window change that was not reported to the agent yet, and marks it reported.
	 * Returns each change once.
	 */
	readUnreportedWindowChange(threadId: string): CloudBrowserWindowChange | undefined {
		const connected = this.sessions.get(threadId);
		if (!connected) return undefined;
		const current = currentWindow(connected);
		const reported = connected.windowReportedToAgent;
		if (current === undefined || current === reported) return undefined;
		connected.windowReportedToAgent = current;
		// The window that the agent knew is still open below the new one, or it closed.
		const type = connected.windows.includes(reported) ? 'opened' : 'closed';
		return { type, pageId: current };
	}

	/**
	 * The live view of the thread's session for `userId`. Only the user who started the
	 * session gets its link; anyone else gets `no-session`.
	 */
	async getLiveView(threadId: string, userId: string): Promise<CloudBrowserLiveView> {
		// A start or a release of the thread runs.
		if (this.locks.has(threadId)) return { status: 'starting' };
		const connected = this.sessions.get(threadId);
		if (!connected) {
			const reason = this.closedReasons.get(threadId);
			return reason ? { status: 'closed', reason } : { status: 'no-session' };
		}
		if (connected.scope.userId !== userId) return { status: 'no-session' };
		if (!connected.toolkit.connection.isConnected) {
			return { status: 'closed', reason: 'connectionLost' };
		}

		// Read before the provider answers: the link shows the window that was current then.
		const windowId = currentWindow(connected);
		// The last window closed. A site can open the next one, so the client asks again.
		if (windowId === undefined) return { status: 'starting' };
		let liveViewUrl: string;
		try {
			liveViewUrl = await connected.provider.getLiveViewUrl(
				connected.scope,
				connected.session.id,
				await this.liveViewTargetId(connected),
			);
		} catch (error) {
			this.logger.warn('Failed to get the live view of a cloud browser session', {
				threadId,
				sessionId: connected.session.id,
				...safeErrorDetails(error),
			});
			return { status: 'starting' };
		}
		// The session can end or change while the provider answers. Its link is then old.
		if (this.sessions.get(threadId) !== connected) return { status: 'starting' };
		// The connection can close before its cleanup removes the session.
		if (!connected.toolkit.connection.isConnected) {
			return { status: 'closed', reason: 'connectionLost' };
		}
		return {
			status: 'live',
			liveViewUrl,
			userInControl: connected.sessionControl.controlledBy === 'user',
			sessionId: connected.session.id,
			windowId,
		};
	}

	/**
	 * Keeps the session open for the user control timeout, not the idle timeout, while a credential
	 * card waits. The captured secrets close with the session, so an Allow after the idle timeout
	 * would find no secret.
	 */
	keepForCredentialApproval(threadId: string) {
		const connected = this.sessions.get(threadId);
		if (connected) connected.waitsForCredentialApproval = true;
	}

	/** Lets the run of the thread create these credentials, until the run ends. */
	setAllowedCredentials(threadId: string, allowed: CloudBrowserAllowedCredentials) {
		this.allowedCredentials.set(threadId, allowed);
	}

	/** The credentials that the run of the thread can create. None when the run lists none. */
	getAllowedCredentialsOf(threadId: string): CloudBrowserAllowedCredentials | undefined {
		return this.allowedCredentials.get(threadId);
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
			const { adapter, activePageId } = toolkit.connection.getConnection();
			const connected: ConnectedSession = {
				session,
				scope,
				provider,
				toolkit,
				allowedHostnames: new Set(),
				windows: [activePageId],
				windowReportedToAgent: activePageId,
				pendingCalls: 0,
				sessionControl: AGENT_CONTROL,
				waitsForCredentialApproval: false,
				secrets: new Map(),
			};
			// The connection uses this hook to clear its own state, so ours runs after it.
			const onDisconnect = adapter.onDisconnect;
			adapter.onDisconnect = (reason, details) => {
				onDisconnect?.(reason, details);
				void this.onConnectionLost(connected);
			};
			const onPageChange = adapter.onPageChange;
			adapter.onPageChange = (change) => {
				onPageChange?.(change);
				const { windows } = connected;
				if (change.type === 'opened') windows.push(change.pageId);
				// A page that was open before the session connected is not in the list.
				const closed = windows.indexOf(change.pageId);
				if (change.type === 'closed' && closed !== -1) windows.splice(closed, 1);
				this.moveToCurrentWindow(connected);
				// The live view link shows one window, so its viewer needs a new link.
				// Only the user of the session gets the link.
				this.push.sendToUsers(
					{ type: 'agentCloudBrowserWindowChanged', data: { threadId: connected.scope.threadId } },
					[connected.scope.userId],
				);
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

	/** The window that the live view shows. Without a pop-up, the link of the whole session shows the first window. */
	private async liveViewTargetId(connected: ConnectedSession) {
		const current = currentWindow(connected);
		if (connected.windows.length === 1 || current === undefined) return undefined;
		const { adapter } = connected.toolkit.connection.getConnection();
		return await adapter.getTargetId?.(current);
	}

	/** Points the tools at the current window. A running call stays on its window until it returns. */
	private moveToCurrentWindow(connected: ConnectedSession) {
		const current = currentWindow(connected);
		if (connected.pendingCalls > 0 || current === undefined) return;
		try {
			connected.toolkit.connection.getConnection().activePageId = current;
		} catch (error) {
			// The connection is gone. Its own hook releases the session.
			this.logger.debug('Failed to move the cloud browser tools to the current window', {
				threadId: connected.scope.threadId,
				...safeErrorDetails(error),
			});
		}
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
		// A call that still holds the buffer or its fields must not find the secrets after the session ended.
		for (const { fields } of connected.secrets.values()) fields.clear();
		connected.secrets.clear();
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

		const userInControl = connected.sessionControl.controlledBy === 'user';
		const waitsForUser = userInControl || connected.waitsForCredentialApproval;
		connected.idleTimer = setTimeout(
			async () => {
				this.logger.info('Releasing idle cloud browser session', {
					threadId: connected.scope.threadId,
					sessionId: connected.session.id,
					userInControl,
				});
				await this.releaseBecause(connected, userInControl ? 'userControlTimeout' : 'idleTimeout');
			},
			waitsForUser ? CLOUD_BROWSER_USER_CONTROL_TIMEOUT_MS : CLOUD_BROWSER_SESSION_IDLE_TIMEOUT_MS,
		);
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

/** The window the tools act on, or nothing when every window closed. */
function currentWindow({ windows }: ConnectedSession): string | undefined {
	return windows[windows.length - 1];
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
