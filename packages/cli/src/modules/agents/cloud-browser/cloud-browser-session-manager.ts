import type { CloudBrowserLiveView, CloudBrowserSessionClosedReason } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { EventService, PushProxy } from '@n8n/backend-services';
import { randomUUID } from 'node:crypto';
import { OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { BaseError, UserError } from '@n8n/errors';
import type { BrowserToolkit, ConnectionState, SecretsBuffer } from '@n8n/mcp-browser';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { withTimeout } from '@n8n/utils/promise/with-timeout';

import { AiGatewayCloudBrowserSessionProvider } from './ai-gateway-cloud-browser-session-provider';
import { hostnameOf, registrableDomainOf } from './registrable-domain';
import type {
	CloudBrowserAllowedCredentials,
	CloudBrowserLoginProfile,
	CloudBrowserSession,
	CloudBrowserSessionProvider,
	CloudBrowserSessionScope,
} from './cloud-browser-session-provider';
import {
	CLOUD_BROWSER_SAVED_LOGIN_LOOKUP_TIMEOUT_MS,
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

/**
 * Whether the user can save a login for a registrable domain, and use it later. Called at each
 * check, so a change by an admin applies to a session that is open.
 */
export type CloudBrowserSavedLoginPolicy = (domain: string) => Promise<boolean>;

/** Without a policy, saved logins are off. */
const NO_SAVED_LOGINS: CloudBrowserSavedLoginPolicy = async () => false;

/** What happened to a login when its session ended, for the agent that started the run. */
export type CloudBrowserLoginSaveStatus = 'saved' | 'notSaved' | 'removed';

/** Why n8n did not keep the login of a session. */
type CloudBrowserLoginNotKeptReason =
	| 'notAllowedBySetting'
	| 'providerError'
	| 'sessionDisconnected'
	| 'otherSitesNotCleared';

export interface CloudBrowserLoginSaveResult {
	/** The registrable domain of the login. */
	domain: string;
	status: CloudBrowserLoginSaveStatus;
}

/** Gets what happened to the logins of a thread's sessions, when the run of the thread ends. */
export type CloudBrowserLoginReporter = (
	threadId: string,
	results: CloudBrowserLoginSaveResult[],
) => void | Promise<void>;

/** `replaced`: the thread opened a new session. `runEnded`: the run ended. `shutdown`: n8n stopped. */
export type CloudBrowserSessionEndReason =
	| CloudBrowserSessionClosedReason
	| 'replaced'
	| 'runEnded'
	| 'shutdown';

type SessionEventDetails =
	| { type: 'sessionStarted' }
	| { type: 'sessionEnded'; reason: CloudBrowserSessionEndReason; durationMs: number }
	| { type: 'userTookControl' }
	| { type: 'agentAskedForControl'; isLoginRequest: boolean }
	| { type: 'userReturnedControl'; initiatedBy: 'user' | 'agent' }
	| {
			type: 'loginSettled';
			status: CloudBrowserLoginSaveStatus;
			reason?: CloudBrowserLoginNotKeptReason;
	  }
	| { type: 'loginSaveDeclined' };

/** `sessionId` is not the provider's id, so it can leave n8n. */
export type CloudBrowserSessionEvent = SessionEventDetails & {
	sessionId: string;
	openedWithSavedLogin: boolean;
};

/** How the agent that opens a session decides about its logins, and hears what happens in it. */
export interface CloudBrowserSessionHooks {
	/** Without one, saved logins are off. */
	isSavedLoginAllowed?: CloudBrowserSavedLoginPolicy;
	/** Called once when the run ends, and only when a login was saved, left unsaved or removed. */
	reportLoginResults?: CloudBrowserLoginReporter;
	onSessionEvent?: (event: CloudBrowserSessionEvent) => void;
}

/** The agent hears of these reasons, because it did not end the session itself. */
function isClosedWithoutAgent(
	reason: CloudBrowserSessionEndReason,
): reason is CloudBrowserSessionClosedReason {
	return reason !== 'replaced' && reason !== 'runEnded' && reason !== 'shutdown';
}

/** How a new session opens. */
export interface CloudBrowserStartOptions {
	/** Browse through a residential proxy in this country, for example "DE". */
	proxyCountry?: string;
	/**
	 * The registrable domain of the first URL. When the policy allows it, the session gets a new
	 * login profile, so the user can save the login they make in it.
	 */
	loginDomain?: string;
	/**
	 * The user chose to use their saved login for `loginDomain`. The session opens where the login
	 * was saved, and `proxyCountry` does not apply. When the user has no saved login for the site
	 * now, the session opens as if they had not chosen it.
	 */
	useSavedLogin?: boolean;
}

/** A session that opened. `usesSavedLogin` names the saved login that it uses, if any. */
export type CloudBrowserStartedSession = CloudBrowserSession & { usesSavedLogin?: string };

/** A session of a thread, with the connection that drives its browser. */
interface ConnectedSession {
	session: CloudBrowserSession;
	scope: CloudBrowserSessionScope;
	/** The provider that created the session. It also releases it. */
	provider: CloudBrowserSessionProvider;
	/** Also read when the session ends, outside a tool call. */
	isSavedLoginAllowed: CloudBrowserSavedLoginPolicy;
	reportLoginResults?: CloudBrowserLoginReporter;
	onSessionEvent?: CloudBrowserSessionHooks['onSessionEvent'];
	/** The `sessionId` of its events. */
	eventSessionId: string;
	openedAt: Date;
	toolkit: BrowserToolkit;
	/**
	 * The adapter of the connection. It can still tell which sites the session loaded after the
	 * connection dropped.
	 */
	adapter: ConnectionState['adapter'];
	/** Keeps the sign-ins of the session. Absent when the session has none. */
	loginProfile?: CloudBrowserLoginProfile;
	/** The user chose to save the login. It is saved when the session ends. */
	saveLoginOnEnd: boolean;
	/** Set when a step to keep the login failed. */
	loginNotKeptReason?: CloudBrowserLoginNotKeptReason;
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
	| {
			controlledBy: 'agent';
			/** When the session opened, or when the user gave control back. */
			statusChangedAt: Date;
	  }
	| {
			controlledBy: 'user';
			/** Who asked first for the user to have control. */
			initiatedBy: 'user' | 'agent';
			/** The agent asked the user to sign in. The user can then save the login. */
			isLoginRequest: boolean;
			/** A tool call of the agent waits for the user to give control back. */
			agentWaitingForUser: boolean;
			/** The agent was told to wait for the user instead of ending its run. */
			agentToldToWait: boolean;
			/** When the user got control, or when the agent asked them to act if that was later. */
			statusChangedAt: Date;
			/** The hostname when the user got control. Later pages are where the user browses, so they are not read. */
			hostname?: string;
	  };

/**
 * `waitingForUserAction`: the agent asked the user to do something other than a sign-in.
 * `userInControl`: the user took over the browser without a request.
 */
export type CloudBrowserJobStatus =
	| 'working'
	| 'waitingForApproval'
	| 'waitingForSignIn'
	| 'waitingForUserAction'
	| 'userInControl';

/** What a background job that uses the cloud browser does now. */
export interface CloudBrowserJobState {
	status: CloudBrowserJobStatus;
	statusChangedAt: Date;
	/**
	 * The site that the status is about. While the user has control, it is the site where they got
	 * it. Absent when there is no site yet.
	 */
	hostname?: string;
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

	/**
	 * What happened to the logins of the thread's sessions that ended, by registrable domain, and
	 * who gets it when the run ends. A site that is saved stays saved, also when a later save for
	 * it fails.
	 */
	private readonly loginSaveResults = new Map<
		string,
		{ statuses: Map<string, CloudBrowserLoginSaveStatus>; report?: CloudBrowserLoginReporter }
	>();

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
		options: CloudBrowserStartOptions = {},
		{
			isSavedLoginAllowed = NO_SAVED_LOGINS,
			reportLoginResults,
			onSessionEvent,
		}: CloudBrowserSessionHooks = {},
	): Promise<CloudBrowserStartedSession> {
		return await this.withLock(scope.threadId, async () => {
			await this.end(scope.threadId, 'replaced');
			const { loginDomain, useSavedLogin } = options;
			// Looked up only now: the session that ended can have replaced or deleted the saved login.
			const savedLogin =
				useSavedLogin && loginDomain && (await isSavedLoginAllowed(loginDomain))
					? await this.lookUpSavedLogin(scope.threadId, scope.userId, loginDomain)
					: undefined;
			const connected = await this.open(
				scope,
				options,
				savedLogin,
				isSavedLoginAllowed,
				reportLoginResults,
				onSessionEvent,
			);
			this.sessions.set(scope.threadId, connected);
			this.scheduleIdleRelease(connected);
			this.emit(connected, { type: 'sessionStarted' });
			const { session, loginProfile } = connected;
			return loginProfile?.savedAt ? { ...session, usesSavedLogin: loginProfile.domain } : session;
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

	/**
	 * Releases the session of the thread, if it has one. The run of the thread ended, so this also
	 * reports what happened to the logins of its sessions.
	 */
	async release(threadId: string, reason: 'runEnded' | 'shutdown' = 'runEnded') {
		await this.withLock(threadId, async () => {
			await this.end(threadId, reason);
			await this.reportLoginResults(threadId);
		});
	}

	/**
	 * The user's most recently used saved login for `domain`. Waits for a start or release of the
	 * thread first, so a login that a release deletes is gone.
	 */
	async findSavedLogin(
		threadId: string,
		userId: string,
		domain: string,
	): Promise<CloudBrowserLoginProfile | undefined> {
		await this.locks.get(threadId);
		return await this.lookUpSavedLogin(threadId, userId, domain);
	}

	/** The user's most recently used saved login for `domain`. A failed lookup is only logged, and finds none. */
	private async lookUpSavedLogin(
		threadId: string,
		userId: string,
		domain: string,
	): Promise<CloudBrowserLoginProfile | undefined> {
		try {
			const [savedLogin] = await this.selectProvider().listSavedLoginProfiles({ userId }, domain);
			return savedLogin;
		} catch (error) {
			this.logger.warn(
				'Failed to find a saved cloud browser login, opening the session without one',
				{
					threadId,
					...safeErrorDetails(error),
				},
			);
			return undefined;
		}
	}

	/**
	 * The login that the user can save now in the thread's session, and the date of their saved
	 * login for the site that a save replaces. Nothing when they cannot save one. Only the user
	 * who started the session gets it.
	 */
	async getLoginToSave(
		threadId: string,
		userId: string,
	): Promise<{ domain: string; replacesSavedLoginFrom?: Date } | undefined> {
		const connected = this.sessions.get(threadId);
		if (!connected || !(await this.canSaveLogin(connected, userId))) return undefined;
		const domain = connected.loginProfile?.domain;
		if (!domain) return undefined;
		// A save replaces the user's saved login for the site, so the user is told before they save.
		const savedLogin = await this.findSavedLoginWithTimeout(threadId, userId, domain);
		if (
			this.sessions.get(threadId) !== connected ||
			!(await this.canSaveLogin(connected, userId))
		) {
			return undefined;
		}
		return { domain, ...(savedLogin?.savedAt && { replacesSavedLoginFrom: savedLogin.savedAt }) };
	}

	/**
	 * Like `findSavedLogin`, but stops waiting after a short time, so a slow lookup removes only
	 * the date from the save offer, not the offer.
	 */
	private async findSavedLoginWithTimeout(threadId: string, userId: string, domain: string) {
		try {
			return await withTimeout(
				this.findSavedLogin(threadId, userId, domain),
				CLOUD_BROWSER_SAVED_LOGIN_LOOKUP_TIMEOUT_MS,
				() => new Error('Timed out while finding the saved cloud browser login'),
			);
		} catch (error) {
			this.logger.warn('Offering the login to save without the date of the saved login', {
				threadId,
				...safeErrorDetails(error),
			});
			return undefined;
		}
	}

	/**
	 * Marks the login of the thread's session to be saved when the session ends. Returns false
	 * when the user cannot save it.
	 */
	async markLoginToSave(threadId: string, userId: string): Promise<boolean> {
		const connected = this.sessions.get(threadId);
		if (!connected || !(await this.canSaveLogin(connected, userId))) return false;
		// The session can end while the checks run. Its login profile is then settled already.
		if (this.sessions.get(threadId) !== connected) return false;
		connected.saveLoginOnEnd = true;
		return true;
	}

	/**
	 * The user gave control back without saving the login, and they could save it. Never throws,
	 * so that control still goes back to the agent.
	 */
	async reportLoginSaveDeclined(threadId: string, userId: string) {
		const connected = this.sessions.get(threadId);
		if (!connected) return;
		try {
			if (await this.canSaveLogin(connected, userId)) {
				this.emit(connected, { type: 'loginSaveDeclined' });
			}
		} catch (error) {
			this.logger.warn('Failed to report a declined login save', {
				threadId,
				...safeErrorDetails(error),
			});
		}
	}

	private async reportLoginResults(threadId: string) {
		const results = this.loginSaveResults.get(threadId);
		this.loginSaveResults.delete(threadId);
		if (!results?.report) return;
		try {
			await results.report(
				threadId,
				[...results.statuses].map(([domain, status]) => ({ domain, status })),
			);
		} catch (error) {
			this.logger.warn('Failed to report what happened to the cloud browser logins', {
				threadId,
				...safeErrorDetails(error),
			});
		}
	}

	/** Allows the hostname until the session of the thread ends. Does nothing without a session. */
	allowHostname(threadId: string, hostname: string) {
		this.sessions.get(threadId)?.allowedHostnames.add(hostname);
	}

	isHostnameAllowed(threadId: string, hostname: string): boolean {
		return this.sessions.get(threadId)?.allowedHostnames.has(hostname) === true;
	}

	/** The site of the saved login that the thread's session uses. Absent when it uses none. */
	savedLoginDomain(threadId: string): string | undefined {
		const loginProfile = this.sessions.get(threadId)?.loginProfile;
		return loginProfile?.savedAt ? loginProfile.domain : undefined;
	}

	/**
	 * Gives the user control of the thread's session when the agent asks for it. The agent's
	 * call then waits for the user. Returns false when the thread has no session.
	 */
	requestUserTakeover(threadId: string, { isLoginRequest = false } = {}): boolean {
		const connected = this.sessions.get(threadId);
		if (!connected) return false;
		const previous = connected.sessionControl;
		// A user who already has control can be on another site now, so keep the site where they got it.
		const hostname =
			previous.controlledBy === 'user' ? previous.hostname : currentHostnameOf(connected);
		connected.sessionControl = {
			controlledBy: 'user',
			// The user can take control before the agent asks. Then they still started it.
			initiatedBy: previous.controlledBy === 'user' ? previous.initiatedBy : 'agent',
			isLoginRequest,
			agentWaitingForUser: true,
			agentToldToWait: false,
			statusChangedAt: new Date(),
			hostname,
		};
		if (previous.controlledBy === 'agent') {
			this.emit(connected, { type: 'agentAskedForControl', isLoginRequest });
		}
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
				initiatedBy: 'user',
				isLoginRequest: false,
				agentWaitingForUser: false,
				agentToldToWait: false,
				statusChangedAt: new Date(),
				hostname: currentHostnameOf(connected),
			};
			this.emit(connected, { type: 'userTookControl' });
		}
		this.scheduleIdleRelease(connected);
		return true;
	}

	/** Whether the user has control of the thread's session. */
	isUserInControl(threadId: string): boolean {
		return this.sessions.get(threadId)?.sessionControl.controlledBy === 'user';
	}

	/**
	 * Who has control of the thread's session, and why. Nothing without a session. It does not know
	 * about approvals: the job holds them.
	 */
	getControlState(threadId: string): CloudBrowserJobState | undefined {
		const connected = this.sessions.get(threadId);
		if (!connected) return undefined;

		const control = connected.sessionControl;
		const { statusChangedAt } = control;
		if (control.controlledBy === 'agent') {
			return { status: 'working', statusChangedAt, hostname: currentHostnameOf(connected) };
		}

		const { hostname } = control;
		if (control.isLoginRequest) return { status: 'waitingForSignIn', statusChangedAt, hostname };
		if (control.initiatedBy === 'agent') {
			return { status: 'waitingForUserAction', statusChangedAt, hostname };
		}
		return { status: 'userInControl', statusChangedAt, hostname };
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
		const previous = connected.sessionControl;
		connected.sessionControl = { controlledBy: 'agent', statusChangedAt: new Date() };
		if (previous.controlledBy === 'user') {
			this.emit(connected, { type: 'userReturnedControl', initiatedBy: previous.initiatedBy });
		}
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
		const { loginProfile } = connected;
		return {
			status: 'live',
			liveViewUrl,
			userInControl: connected.sessionControl.controlledBy === 'user',
			sessionId: connected.session.id,
			windowId,
			...(loginProfile && {
				loginProfile: {
					domain: loginProfile.domain,
					...(loginProfile.savedAt && { savedAt: loginProfile.savedAt.toISOString() }),
					...(connected.saveLoginOnEnd && { willBeSavedOnSessionEnd: true }),
				},
			}),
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
		await Promise.all([...threadIds].map(async (id) => await this.release(id, 'shutdown')));
	}

	private async open(
		scope: CloudBrowserSessionScope,
		{ proxyCountry, loginDomain }: CloudBrowserStartOptions,
		savedLogin: CloudBrowserLoginProfile | undefined,
		isSavedLoginAllowed: CloudBrowserSavedLoginPolicy,
		reportLoginResults: CloudBrowserLoginReporter | undefined,
		onSessionEvent: CloudBrowserSessionHooks['onSessionEvent'],
	): Promise<ConnectedSession> {
		const provider = this.selectProvider();
		const loginProfile =
			savedLogin ??
			(loginDomain && (await isSavedLoginAllowed(loginDomain))
				? await this.createLoginProfile(provider, scope, loginDomain)
				: undefined);
		// A saved login must open where it was saved, whatever the agent asked for.
		const location = savedLogin?.savedLocation ?? { proxyCountry };
		let created: Awaited<ReturnType<CloudBrowserSessionProvider['createSession']>>;
		try {
			created = await provider.createSession(scope, {
				...location,
				...(loginProfile && { loginProfileId: loginProfile.id }),
			});
		} catch (error) {
			await this.deleteUnsavedLoginProfile(provider, scope, loginProfile);
			throw error;
		}
		const { session, connectUrl } = created;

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
				isSavedLoginAllowed,
				...(reportLoginResults && { reportLoginResults }),
				...(onSessionEvent && { onSessionEvent }),
				eventSessionId: randomUUID(),
				openedAt: new Date(),
				toolkit,
				adapter,
				...(loginProfile && { loginProfile }),
				saveLoginOnEnd: false,
				allowedHostnames: new Set(),
				windows: [activePageId],
				windowReportedToAgent: activePageId,
				pendingCalls: 0,
				sessionControl: { controlledBy: 'agent', statusChangedAt: new Date() },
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
			await this.deleteUnsavedLoginProfile(provider, scope, loginProfile);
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

	/**
	 * Disconnects the tools from the thread's session and releases it. Call it under the lock.
	 */
	private async end(threadId: string, reason: CloudBrowserSessionEndReason): Promise<void> {
		if (isClosedWithoutAgent(reason)) this.closedReasons.set(threadId, reason);
		else this.closedReasons.delete(threadId);
		const connected = this.sessions.get(threadId);
		if (!connected) return;
		this.sessions.delete(threadId);
		clearTimeout(connected.idleTimer);
		// A call that still holds the buffer or its fields must not find the secrets after the session ended.
		for (const { fields } of connected.secrets.values()) fields.clear();
		connected.secrets.clear();
		// Decided before the disconnect: the other sites can only be cleared while it is connected.
		const keepLoginProfile = await this.shouldKeepLoginProfile(connected);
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
		this.emit(connected, {
			type: 'sessionEnded',
			reason,
			durationMs: Date.now() - connected.openedAt.getTime(),
		});
		await this.settleLoginProfile(connected, keepLoginProfile);
	}

	/** A failing hook must not stop the session. */
	private emit(connected: ConnectedSession, event: SessionEventDetails) {
		try {
			connected.onSessionEvent?.({
				...event,
				sessionId: connected.eventSessionId,
				openedWithSavedLogin: connected.loginProfile?.savedAt !== undefined,
			});
		} catch (error) {
			this.logger.warn('A cloud browser session hook failed', {
				threadId: connected.scope.threadId,
				...safeErrorDetails(error),
			});
		}
	}

	/**
	 * Whether the user can save the login that they made in the session: the agent asked them to
	 * sign in, the session has a new login profile, the policy allows its site now, and the page
	 * is on that site. Otherwise n8n cannot tell where they signed in. A sign-in through another
	 * site (SSO) comes back to the site, so the check still holds for it.
	 */
	private async canSaveLogin(connected: ConnectedSession, userId: string): Promise<boolean> {
		const { loginProfile, sessionControl, scope } = connected;
		if (scope.userId !== userId) return false;
		if (!loginProfile || loginProfile.savedAt || connected.saveLoginOnEnd) return false;
		if (sessionControl.controlledBy !== 'user' || !sessionControl.isLoginRequest) return false;
		if (!(await connected.isSavedLoginAllowed(loginProfile.domain))) return false;
		const windowId = currentWindow(connected);
		const pageUrl = windowId === undefined ? undefined : connected.adapter.getPageUrl(windowId);
		if (!pageUrl || !URL.canParse(pageUrl)) return false;
		return (await registrableDomainOf(new URL(pageUrl).hostname)) === loginProfile.domain;
	}

	/**
	 * Whether to keep the login profile when its session ends: a saved login that the session
	 * used, or a login that the user chose to save. The profile keeps the browser state of the
	 * session, so the other sites are cleared from it first. After a drop they cannot be
	 * cleared, so it is kept only when the session loaded no page or frame of another site.
	 */
	private async shouldKeepLoginProfile(connected: ConnectedSession): Promise<boolean> {
		const { loginProfile, adapter } = connected;
		if (!loginProfile) return false;
		if (!loginProfile.savedAt && !connected.saveLoginOnEnd) return false;
		if (!connected.toolkit.connection.isConnected) {
			if (adapter.hasVisitedOnlySite?.(loginProfile.domain)) return true;
			connected.loginNotKeptReason = 'sessionDisconnected';
			return false;
		}
		if (!adapter.clearSiteDataExcept) {
			connected.loginNotKeptReason = 'otherSitesNotCleared';
			return false;
		}
		try {
			await adapter.clearSiteDataExcept(loginProfile.domain);
			return true;
		} catch (error) {
			this.logger.warn('Failed to clear other sites from a cloud browser login', {
				threadId: connected.scope.threadId,
				...safeErrorDetails(error),
			});
			connected.loginNotKeptReason = 'otherSitesNotCleared';
			return false;
		}
	}

	/**
	 * Saves or deletes the login profile of a session that ended, and records what happened.
	 * Runs under the thread's lock, so a new session cannot open with a profile that this deletes.
	 * Returns the id of the profile when it deleted it.
	 */
	private async settleLoginProfile(connected: ConnectedSession, keep: boolean) {
		const { loginProfile, provider, scope } = connected;
		if (!loginProfile) return;
		const kept = keep && (await this.keepLoginProfile(connected, loginProfile));
		const deleted = !kept && (await this.deleteLoginProfile(provider, scope, loginProfile.id));

		const results = this.loginSaveResults.get(scope.threadId)?.statuses ?? new Map();
		if (connected.saveLoginOnEnd) {
			this.emit(connected, {
				type: 'loginSettled',
				status: kept ? 'saved' : 'notSaved',
				reason: connected.loginNotKeptReason,
			});
			// A login that was saved earlier in the run still exists after a failed save.
			if (results.get(loginProfile.domain) !== 'saved') {
				results.set(loginProfile.domain, kept ? 'saved' : 'notSaved');
			}
		} else if (loginProfile.savedAt && deleted) {
			// The saved login could hold the data of other sites now, so it was deleted.
			results.set(loginProfile.domain, 'removed');
			this.emit(connected, {
				type: 'loginSettled',
				status: 'removed',
				reason: connected.loginNotKeptReason,
			});
		}
		if (results.size > 0) {
			this.loginSaveResults.set(scope.threadId, {
				statuses: results,
				report: connected.reportLoginResults,
			});
		}
	}

	/**
	 * Keeps the login profile of a session that ended. A saved login is kept as it is: the
	 * provider wrote the cleared browser state into it on release. A new login is saved only when
	 * the policy still allows it, because an admin can change it while the session runs. Returns
	 * whether it is kept.
	 */
	private async keepLoginProfile(
		connected: ConnectedSession,
		loginProfile: CloudBrowserLoginProfile,
	): Promise<boolean> {
		if (loginProfile.savedAt) return true;
		if (!(await connected.isSavedLoginAllowed(loginProfile.domain))) {
			connected.loginNotKeptReason = 'notAllowedBySetting';
			return false;
		}
		if (await this.saveLoginProfile(connected, loginProfile)) return true;
		connected.loginNotKeptReason = 'providerError';
		return false;
	}

	/**
	 * Saves a new login profile for its site, where its session ran, then deletes the user's
	 * logins for the site that were saved before it, so the user has one for each site. Returns
	 * whether it saved.
	 */
	private async saveLoginProfile(
		{ provider, scope, session }: ConnectedSession,
		{ id, domain }: CloudBrowserLoginProfile,
	): Promise<boolean> {
		const { regionId, proxyCountry, proxyCity } = session;
		try {
			await provider.saveLoginProfile(scope, {
				id,
				domain,
				location: { regionId, proxyCountry, proxyCity },
			});
		} catch (error) {
			this.logger.warn('Failed to save a cloud browser login', {
				threadId: scope.threadId,
				...safeErrorDetails(error),
			});
			return false;
		}
		// Only after the save worked, so a failed save never loses the old login.
		let savedLogins: CloudBrowserLoginProfile[] = [];
		try {
			savedLogins = await provider.listSavedLoginProfiles(scope, domain);
		} catch (error) {
			this.logger.warn('Failed to list the other saved cloud browser logins of a site', {
				threadId: scope.threadId,
				...safeErrorDetails(error),
			});
		}
		// Only older ones: when two sessions save the site at once, the later save deletes this one.
		const newSavedAt = savedLogins.find((login) => login.id === id)?.savedAt;
		const older = newSavedAt
			? savedLogins.filter(({ savedAt }) => savedAt && savedAt < newSavedAt)
			: [];
		await Promise.all(
			older.map(async (login) => await this.deleteLoginProfile(provider, scope, login.id)),
		);
		return true;
	}

	/** A new, empty login profile for `domain`. Nothing when it fails: the session opens without one. */
	private async createLoginProfile(
		provider: CloudBrowserSessionProvider,
		scope: CloudBrowserSessionScope,
		domain: string,
	): Promise<CloudBrowserLoginProfile | undefined> {
		try {
			return { id: await provider.createLoginProfile(scope), domain };
		} catch (error) {
			this.logger.warn(
				'Failed to create a cloud browser login profile, opening the session without one',
				{
					threadId: scope.threadId,
					...safeErrorDetails(error),
				},
			);
			return undefined;
		}
	}

	/** Deletes a login profile that no session used, unless it is a saved login. */
	private async deleteUnsavedLoginProfile(
		provider: CloudBrowserSessionProvider,
		scope: CloudBrowserSessionScope,
		loginProfile: CloudBrowserLoginProfile | undefined,
	) {
		if (loginProfile && !loginProfile.savedAt) {
			await this.deleteLoginProfile(provider, scope, loginProfile.id);
		}
	}

	/** Returns whether it deleted the profile. A failure is only logged. */
	private async deleteLoginProfile(
		provider: CloudBrowserSessionProvider,
		scope: CloudBrowserSessionScope,
		id: string,
	): Promise<boolean> {
		try {
			await provider.deleteLoginProfile(scope, id);
			return true;
		} catch (error) {
			this.logger.warn('Failed to delete a cloud browser login profile', {
				threadId: scope.threadId,
				...safeErrorDetails(error),
			});
			return false;
		}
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

/** The hostname of the page in the current window. */
function currentHostnameOf(connected: ConnectedSession): string | undefined {
	const windowId = currentWindow(connected);
	return windowId === undefined ? undefined : hostnameOf(connected.adapter.getPageUrl(windowId));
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
