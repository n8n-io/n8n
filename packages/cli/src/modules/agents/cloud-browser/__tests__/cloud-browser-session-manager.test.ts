import type { Logger } from '@n8n/backend-common';
import { OperationalError, UserError } from '@n8n/errors';
import type { BrowserToolkit } from '@n8n/mcp-browser';
import { mock } from 'vitest-mock-extended';

import type { AiGatewayCloudBrowserSessionProvider } from '../ai-gateway-cloud-browser-session-provider';
import {
	CloudBrowserSessionManager,
	safeErrorDetails,
	type CloudBrowserSessionEvent,
} from '../cloud-browser-session-manager';
import type { CloudBrowserSessionScope } from '../cloud-browser-session-provider';
import { CLOUD_BROWSER_SAVED_LOGIN_LOOKUP_TIMEOUT_MS } from '../cloud-browser.constants';
import { EventService, type PushProxy } from '@n8n/backend-services';

const createBrowserTools = vi.fn();
vi.mock('@n8n/mcp-browser', () => ({
	createBrowserTools: (...args: unknown[]) => createBrowserTools(...args),
}));

const IDLE_MS = 15 * 60 * 1000;
const USER_CONTROL_MS = 30 * 60 * 1000;

/** A toolkit whose connection can connect, drop and disconnect, and whose browser opens pages. */
function fakeToolkit() {
	const adapter: {
		onDisconnect?: (reason: string) => void;
		onPageChange?: (change: { type: 'opened' | 'closed'; pageId: string }) => void;
		getTargetId: (pageId: string) => Promise<string | undefined>;
		clearSiteDataExcept: (domain: string) => Promise<void>;
		hasVisitedOnlySite: (domain: string) => boolean;
		getPageUrl: (pageId: string) => string | undefined;
	} = {
		getTargetId: async (pageId) => `target-of-${pageId}`,
		clearSiteDataExcept: vi.fn(async () => {}),
		hasVisitedOnlySite: vi.fn(() => true),
		getPageUrl: vi.fn((): string | undefined => 'https://github.com/login'),
	};
	/** The browser starts with one window, and the tools act on it. */
	const state = { adapter, activePageId: 'page-1' };
	const connection = {
		isConnected: false,
		connect: vi.fn(async () => {
			connection.isConnected = true;
		}),
		disconnect: vi.fn(async () => {
			connection.isConnected = false;
		}),
		getConnection: () => state,
	};
	const toolkit = { tools: [], connection } as unknown as BrowserToolkit;
	/** A site opened or closed a window. */
	const changeWindow = (type: 'opened' | 'closed', pageId: string) =>
		adapter.onPageChange?.({ type, pageId });
	/** The browser closed the connection. */
	const drop = () => {
		connection.isConnected = false;
		adapter.onDisconnect?.('closed');
	};
	return { toolkit, connection, state, adapter, drop, changeWindow };
}

describe('CloudBrowserSessionManager', () => {
	const scope: CloudBrowserSessionScope = {
		userId: 'user-1',
		agentId: 'agent-1',
		threadId: 'thread-1',
		attribution: { instanceAiThreadId: 'conversation-1', instanceAiTaskId: 'thread-1' },
	};
	const logger = mock<Logger>();
	const provider = mock<AiGatewayCloudBrowserSessionProvider>();
	let eventService: EventService;
	let push: ReturnType<typeof mock<PushProxy>>;
	let manager: CloudBrowserSessionManager;
	let sessionCount: number;

	const reportLoginResults = vi.fn();
	const onSessionEvent = vi.fn<(event: CloudBrowserSessionEvent) => void>();
	/** The login hooks of an agent with this policy, which reports to `reportLoginResults`. */
	const loginHooks = (isSavedLoginAllowed?: (domain: string) => Promise<boolean>) => ({
		...(isSavedLoginAllowed && { isSavedLoginAllowed }),
		reportLoginResults,
		onSessionEvent,
	});
	/** The session events about the login, without the fields that every session event has. */
	const loginEvents = () =>
		onSessionEvent.mock.calls
			.map(([event]) => event)
			.filter(({ type }) => type === 'loginSettled' || type === 'loginSaveDeclined')
			.map(({ sessionId, openedWithSavedLogin, ...details }) => details);
	/** Ends the run of the thread, and gives what was reported about its logins since the last call. */
	const reportedLogins = async () => {
		await manager.release('thread-1');
		const results = reportLoginResults.mock.calls.flatMap(([, loginResults]) => loginResults);
		reportLoginResults.mockClear();
		return results;
	};

	/** The toolkit that the manager gives for the thread, or `undefined` without a session. */
	const toolkitOf = async (threadId: string) =>
		await manager.use(threadId, async (toolkit) => toolkit);

	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
		sessionCount = 0;
		provider.createSession.mockImplementation(async (_scope, options) => {
			sessionCount += 1;
			return {
				session: {
					id: `sess-${sessionCount}`,
					regionId: 'us-east-1',
					regionCountry: 'US',
					...(options?.proxyCountry && { proxyCountry: options.proxyCountry }),
				},
				connectUrl: `wss://connect.test/sess-${sessionCount}?signingKey=secret`,
			};
		});
		provider.releaseSession.mockResolvedValue();
		provider.isAvailable.mockReturnValue(true);
		eventService = new EventService();
		push = mock<PushProxy>();
		manager = new CloudBrowserSessionManager(provider, eventService, logger, push);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('opens no session and gives a reason for the user when no provider is available', async () => {
		provider.isAvailable.mockReturnValue(false);

		const start = manager.start(scope);

		await expect(start).rejects.toThrow(UserError);
		await expect(start).rejects.toThrow('The cloud browser is not available on this instance');
		expect(provider.createSession).not.toHaveBeenCalled();
		expect(createBrowserTools).not.toHaveBeenCalled();
		expect(await toolkitOf('thread-1')).toBeUndefined();
	});

	it('releases a session that is open when its provider is no longer available', async () => {
		createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
		await manager.start(scope);
		provider.isAvailable.mockReturnValue(false);

		await manager.release('thread-1');

		expect(provider.releaseSession).toHaveBeenCalledWith(scope, 'sess-1');
	});

	it('gives the new session, with its proxy country and without its connect URL', async () => {
		createBrowserTools.mockReturnValue(fakeToolkit().toolkit);

		expect(await manager.start(scope, { proxyCountry: 'DE' })).toEqual({
			id: 'sess-1',
			regionId: 'us-east-1',
			regionCountry: 'US',
			proxyCountry: 'DE',
		});
	});

	it('gives no proxy country for a session without a proxy', async () => {
		createBrowserTools.mockReturnValue(fakeToolkit().toolkit);

		expect(await manager.start(scope)).toEqual({
			id: 'sess-1',
			regionId: 'us-east-1',
			regionCountry: 'US',
		});
	});

	it('knows no reason for a thread that had no session, or whose session the run released', async () => {
		createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
		expect(manager.closedReason('thread-1')).toBeUndefined();
		await manager.start(scope);

		await manager.release('thread-1');

		expect(manager.closedReason('thread-1')).toBeUndefined();
	});

	it('forgets why a session closed when the thread starts a new one', async () => {
		const first = fakeToolkit();
		createBrowserTools.mockReturnValueOnce(first.toolkit).mockReturnValue(fakeToolkit().toolkit);
		await manager.start(scope);
		first.drop();
		await vi.advanceTimersByTimeAsync(0);
		expect(manager.closedReason('thread-1')).toBe('connectionLost');

		await manager.start(scope);

		expect(manager.closedReason('thread-1')).toBeUndefined();
	});

	it('opens a session for the thread and connects the tools to it', async () => {
		const { toolkit, connection } = fakeToolkit();
		createBrowserTools.mockReturnValue(toolkit);

		await manager.start(scope, { proxyCountry: 'DE' });

		expect(provider.createSession).toHaveBeenCalledWith(scope, { proxyCountry: 'DE' });
		expect(createBrowserTools).toHaveBeenCalledWith(
			{ mode: 'remote' },
			{
				cdpEndpoint: 'wss://connect.test/sess-1?signingKey=secret',
				maxPageEventEntries: 1000,
				releaseConsoleHandles: true,
				trackVisitedOrigins: true,
			},
		);
		expect(connection.connect).toHaveBeenCalledTimes(1);
		expect(await toolkitOf('thread-1')).toBe(toolkit);
		expect(await toolkitOf('thread-2')).toBeUndefined();
	});

	it('releases the session of the thread before it opens a new one', async () => {
		const first = fakeToolkit();
		const second = fakeToolkit();
		createBrowserTools.mockReturnValueOnce(first.toolkit).mockReturnValueOnce(second.toolkit);

		await manager.start(scope);
		await manager.start(scope);

		expect(first.connection.disconnect).toHaveBeenCalledTimes(1);
		expect(provider.releaseSession).toHaveBeenCalledWith(scope, 'sess-1');
		expect(provider.releaseSession).toHaveBeenCalledTimes(1);
		expect(await toolkitOf('thread-1')).toBe(second.toolkit);
	});

	it('opens one session at a time when two starts of a thread overlap', async () => {
		const first = fakeToolkit();
		const second = fakeToolkit();
		createBrowserTools.mockReturnValueOnce(first.toolkit).mockReturnValueOnce(second.toolkit);

		await Promise.all([manager.start(scope), manager.start(scope)]);

		expect(provider.releaseSession).toHaveBeenCalledTimes(1);
		expect(provider.releaseSession).toHaveBeenCalledWith(scope, 'sess-1');
		expect(first.connection.disconnect).toHaveBeenCalledTimes(1);
		expect(second.connection.disconnect).not.toHaveBeenCalled();
	});

	it('gives a tool call the session of a start that is still in progress', async () => {
		const { toolkit } = fakeToolkit();
		createBrowserTools.mockReturnValue(toolkit);

		const starting = manager.start(scope);

		expect(await toolkitOf('thread-1')).toBe(toolkit);
		await starting;
	});

	it('releases the session with the provider when the disconnect fails', async () => {
		const { toolkit, connection } = fakeToolkit();
		createBrowserTools.mockReturnValue(toolkit);
		await manager.start(scope);
		connection.disconnect.mockRejectedValue(new Error('socket is gone'));

		await manager.release('thread-1');

		expect(provider.releaseSession).toHaveBeenCalledWith(scope, 'sess-1');
		expect(await toolkitOf('thread-1')).toBeUndefined();
		expect(logger.warn).toHaveBeenCalledWith('Failed to disconnect from a cloud browser session', {
			threadId: 'thread-1',
			sessionId: 'sess-1',
			errorName: 'Error',
		});
	});

	it('releases the session of a thread when its run ends', async () => {
		const { toolkit, connection } = fakeToolkit();
		createBrowserTools.mockReturnValue(toolkit);
		await manager.start(scope);

		eventService.emit('agent-run-ended', { threadId: 'thread-1' });

		expect(await toolkitOf('thread-1')).toBeUndefined();
		expect(connection.disconnect).toHaveBeenCalledTimes(1);
		expect(provider.releaseSession).toHaveBeenCalledWith(scope, 'sess-1');
	});

	it('keeps the session of a thread when the run of another thread ends', async () => {
		const { toolkit } = fakeToolkit();
		createBrowserTools.mockReturnValue(toolkit);
		await manager.start(scope);

		eventService.emit('agent-run-ended', { threadId: 'thread-2' });

		expect(await toolkitOf('thread-1')).toBe(toolkit);
		expect(provider.releaseSession).not.toHaveBeenCalled();
	});

	it('keeps the credentials of a run, with no session, until the run ends', async () => {
		const allowed = {
			projectId: 'project-1',
			projectLabel: 'your personal project',
			credentials: [{ type: 'openAiApi', name: 'OpenAI', secretFields: ['apiKey'] }],
		};
		manager.setAllowedCredentials('thread-1', allowed);

		eventService.emit('agent-run-ended', { threadId: 'thread-2' });
		expect(manager.getAllowedCredentialsOf('thread-1')).toEqual(allowed);

		eventService.emit('agent-run-ended', { threadId: 'thread-1' });
		expect(manager.getAllowedCredentialsOf('thread-1')).toBeUndefined();
	});

	it('ends the session on release, also when the provider fails', async () => {
		const { toolkit, connection } = fakeToolkit();
		createBrowserTools.mockReturnValue(toolkit);
		provider.releaseSession.mockRejectedValue(new Error('provider is down'));
		await manager.start(scope);

		await manager.release('thread-1');

		expect(connection.disconnect).toHaveBeenCalledTimes(1);
		expect(provider.releaseSession).toHaveBeenCalledWith(scope, 'sess-1');
		expect(await toolkitOf('thread-1')).toBeUndefined();
		expect(logger.warn).toHaveBeenCalledWith('Failed to release cloud browser session', {
			threadId: 'thread-1',
			sessionId: 'sess-1',
			errorName: 'Error',
		});
	});

	it('releases the session and keeps the connect URL out of the log when the tools cannot connect', async () => {
		const { toolkit, connection } = fakeToolkit();
		connection.connect.mockRejectedValue(
			new Error('connect failed: wss://connect.test/sess-1?signingKey=secret'),
		);
		createBrowserTools.mockReturnValue(toolkit);

		await expect(manager.start(scope)).rejects.toThrow('connect failed');

		expect(provider.releaseSession).toHaveBeenCalledWith(scope, 'sess-1');
		expect(await toolkitOf('thread-1')).toBeUndefined();
		expect(logger.warn).toHaveBeenCalledWith('Failed to connect to a cloud browser session', {
			threadId: 'thread-1',
			sessionId: 'sess-1',
			errorName: 'Error',
		});
		expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('signingKey');
	});

	it('releases the session when the tools cannot be created for it', async () => {
		createBrowserTools.mockImplementation(() => {
			throw new Error('wss://connect.test/sess-1?signingKey=secret');
		});

		await expect(manager.start(scope)).rejects.toThrow();

		expect(provider.releaseSession).toHaveBeenCalledWith(scope, 'sess-1');
		expect(await toolkitOf('thread-1')).toBeUndefined();
		expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('signingKey');
	});

	it('disconnects and releases the session when its connection cannot be read after it connected', async () => {
		const { toolkit, connection } = fakeToolkit();
		connection.getConnection = () => {
			throw new Error('not connected');
		};
		createBrowserTools.mockReturnValue(toolkit);

		await expect(manager.start(scope)).rejects.toThrow('not connected');

		expect(connection.disconnect).toHaveBeenCalledTimes(1);
		expect(provider.releaseSession).toHaveBeenCalledWith(scope, 'sess-1');
		expect(await toolkitOf('thread-1')).toBeUndefined();
	});

	it('ends the session when the browser closes the connection', async () => {
		const { toolkit, drop } = fakeToolkit();
		createBrowserTools.mockReturnValue(toolkit);
		await manager.start(scope);

		drop();
		await vi.advanceTimersByTimeAsync(0);

		expect(provider.releaseSession).toHaveBeenCalledWith(scope, 'sess-1');
		expect(await toolkitOf('thread-1')).toBeUndefined();
		expect(manager.closedReason('thread-1')).toBe('connectionLost');
	});

	it('gives no toolkit and releases the session when its connection is not open', async () => {
		const { toolkit, connection } = fakeToolkit();
		createBrowserTools.mockReturnValue(toolkit);
		await manager.start(scope);
		connection.isConnected = false;

		expect(await toolkitOf('thread-1')).toBeUndefined();
		expect(provider.releaseSession).toHaveBeenCalledWith(scope, 'sess-1');
		expect(manager.closedReason('thread-1')).toBe('connectionLost');
	});

	it('releases a session that no tool used for 15 minutes', async () => {
		const { toolkit, connection } = fakeToolkit();
		createBrowserTools.mockReturnValue(toolkit);
		await manager.start(scope);

		await vi.advanceTimersByTimeAsync(IDLE_MS - 1000);
		expect(await toolkitOf('thread-1')).toBe(toolkit);
		await vi.advanceTimersByTimeAsync(IDLE_MS - 1000);
		expect(connection.disconnect).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1000);

		expect(connection.disconnect).toHaveBeenCalledTimes(1);
		expect(provider.releaseSession).toHaveBeenCalledWith(scope, 'sess-1');
		expect(await toolkitOf('thread-1')).toBeUndefined();
		expect(manager.closedReason('thread-1')).toBe('idleTimeout');
	});

	it('releases a session that no tool used after its start', async () => {
		const { toolkit, connection } = fakeToolkit();
		createBrowserTools.mockReturnValue(toolkit);
		await manager.start(scope);

		await vi.advanceTimersByTimeAsync(IDLE_MS);

		expect(connection.disconnect).toHaveBeenCalledTimes(1);
		expect(manager.closedReason('thread-1')).toBe('idleTimeout');
	});

	it('keeps the session while a tool call runs longer than the idle time', async () => {
		const { toolkit, connection } = fakeToolkit();
		createBrowserTools.mockReturnValue(toolkit);
		await manager.start(scope);
		let finishCall = () => {};
		const call = manager.use(
			'thread-1',
			async () => await new Promise<void>((resolve) => (finishCall = resolve)),
		);
		// A second call that returns at once must not start the idle time of the first.
		await toolkitOf('thread-1');

		await vi.advanceTimersByTimeAsync(2 * IDLE_MS);
		expect(connection.disconnect).not.toHaveBeenCalled();

		finishCall();
		await call;
		await vi.advanceTimersByTimeAsync(IDLE_MS);
		expect(connection.disconnect).toHaveBeenCalledTimes(1);
	});

	describe('session events', () => {
		let events: CloudBrowserSessionEvent[];
		const onSessionEvent = (event: CloudBrowserSessionEvent) => events.push(event);
		let browser: ReturnType<typeof fakeToolkit>;

		beforeEach(() => {
			events = [];
			createBrowserTools.mockImplementation(() => {
				browser = fakeToolkit();
				return browser.toolkit;
			});
		});

		it('tells that a session started and ended, with one id and how long it was open', async () => {
			await manager.start(scope, {}, { onSessionEvent });
			await vi.advanceTimersByTimeAsync(5_000);
			await manager.release('thread-1');

			const sessionId = events[0]?.sessionId;
			expect(events).toEqual([
				{ type: 'sessionStarted', sessionId: expect.any(String), openedWithSavedLogin: false },
				{
					type: 'sessionEnded',
					sessionId,
					openedWithSavedLogin: false,
					reason: 'runEnded',
					durationMs: 5_000,
				},
			]);
		});

		it.each([
			['replaced', async () => await manager.start(scope, {}, { onSessionEvent })],
			['shutdown', async () => await manager.shutdown()],
			['idleTimeout', async () => await vi.advanceTimersByTimeAsync(IDLE_MS)],
			[
				'connectionLost',
				async () => {
					browser.drop();
					await vi.advanceTimersByTimeAsync(0);
				},
			],
		])('gives the reason %s when the session ends that way', async (reason, endSession) => {
			await manager.start(scope, {}, { onSessionEvent });

			await endSession();

			const ended = events.find((event) => event.type === 'sessionEnded');
			expect(ended).toMatchObject({ sessionId: events[0]?.sessionId, reason });
		});

		it('tells that a session opened with a saved login', async () => {
			provider.listSavedLoginProfiles.mockResolvedValue([
				{
					id: 'saved-profile',
					domain: 'github.com',
					savedAt: new Date('2026-12-01T10:00:00.000Z'),
					savedLocation: { regionId: 'eu-central-1' },
				},
			]);

			await manager.start(
				scope,
				{ loginDomain: 'github.com', useSavedLogin: true },
				{ isSavedLoginAllowed: async () => true, onSessionEvent },
			);

			expect(events).toEqual([expect.objectContaining({ openedWithSavedLogin: true })]);
		});

		describe('control', () => {
			/** The events after the start, without the fields that every event has. */
			const controlEvents = () =>
				events
					.slice(1)
					.map(({ sessionId: _sessionId, openedWithSavedLogin: _saved, ...details }) => details);

			beforeEach(async () => {
				await manager.start(scope, {}, { onSessionEvent });
			});

			it('tells that the user took control and gave it back', () => {
				manager.giveControlToUser('thread-1', 'user-1');
				manager.returnControlToAgent('thread-1');

				expect(controlEvents()).toEqual([
					{ type: 'userTookControl' },
					{ type: 'userReturnedControl', initiatedBy: 'user' },
				]);
			});

			it('tells that the agent asked for the user, and that the user gave control back', () => {
				manager.requestUserTakeover('thread-1', { isLoginRequest: true });
				manager.returnControlToAgent('thread-1');

				expect(controlEvents()).toEqual([
					{ type: 'agentAskedForControl', isLoginRequest: true },
					{ type: 'userReturnedControl', initiatedBy: 'agent' },
				]);
			});

			it('keeps the user as the one who started it when the agent asks after the user took control', () => {
				manager.giveControlToUser('thread-1', 'user-1');
				manager.requestUserTakeover('thread-1');
				manager.returnControlToAgent('thread-1');

				expect(controlEvents()).toEqual([
					{ type: 'userTookControl' },
					{ type: 'userReturnedControl', initiatedBy: 'user' },
				]);
			});
		});

		it('keeps the session working when the hook fails', async () => {
			const failingHook = () => {
				throw new Error('telemetry down');
			};

			await manager.start(scope, {}, { onSessionEvent: failingHook });

			expect(await toolkitOf('thread-1')).toBeDefined();
			await expect(manager.release('thread-1')).resolves.toBeUndefined();
		});
	});

	describe('login profiles', () => {
		const allowAll = async (): Promise<boolean> => true;
		const savedLogin = {
			id: 'saved-profile',
			domain: 'github.com',
			savedAt: new Date('2026-12-01T10:00:00.000Z'),
			savedLocation: { regionId: 'eu-central-1', proxyCountry: 'DE', proxyCity: 'BERLIN' },
		};

		/** The user chose to use their saved login for the site. */
		const withSavedLogin = { loginDomain: 'github.com', useSavedLogin: true };

		beforeEach(() => {
			provider.createLoginProfile.mockResolvedValue('new-profile');
			provider.deleteLoginProfile.mockResolvedValue();
			provider.listSavedLoginProfiles.mockResolvedValue([savedLogin]);
		});

		it('gives a session on an allowed site a new login profile, and deletes it when the user did not save it', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			const isSavedLoginAllowed = vi.fn(async (domain: string) => domain === 'github.com');

			await manager.start(
				scope,
				{ proxyCountry: 'DE', loginDomain: 'github.com' },
				loginHooks(isSavedLoginAllowed),
			);

			expect(provider.createLoginProfile).toHaveBeenCalledWith(scope);
			expect(provider.createSession).toHaveBeenCalledWith(scope, {
				proxyCountry: 'DE',
				loginProfileId: 'new-profile',
			});

			await manager.release('thread-1');

			expect(provider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'new-profile');
			expect(provider.saveLoginProfile).not.toHaveBeenCalled();
			expect(await reportedLogins()).toEqual([]);
		});

		it.each([
			[
				'the policy does not allow the site',
				{ loginDomain: 'github.com' },
				async (): Promise<boolean> => false,
			],
			['the first URL has no site', {}, allowAll],
			['the agent gives no policy', { loginDomain: 'github.com' }, undefined],
		])('opens a session without a login profile when %s', async (_, options, policy) => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);

			await manager.start(scope, options, loginHooks(policy));

			expect(provider.createLoginProfile).not.toHaveBeenCalled();
			expect(provider.createSession).toHaveBeenCalledWith(scope, { proxyCountry: undefined });
		});

		it('opens the session without a login profile when the profile cannot be created', async () => {
			const { toolkit } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			provider.createLoginProfile.mockRejectedValue(new OperationalError('gateway down'));

			await manager.start(scope, { loginDomain: 'github.com' }, loginHooks(allowAll));

			expect(provider.createSession).toHaveBeenCalledWith(scope, { proxyCountry: undefined });
			expect(await toolkitOf('thread-1')).toBe(toolkit);
		});

		it('opens a session with a saved login where the login was saved, not where the agent asked', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);

			await manager.start(scope, { proxyCountry: 'US', ...withSavedLogin }, loginHooks(allowAll));

			expect(provider.createLoginProfile).not.toHaveBeenCalled();
			expect(provider.createSession).toHaveBeenCalledWith(scope, {
				regionId: 'eu-central-1',
				proxyCountry: 'DE',
				proxyCity: 'BERLIN',
				loginProfileId: 'saved-profile',
			});
		});

		it('keeps a saved login with only its own site when the session ends', async () => {
			const { toolkit, adapter, connection } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			await manager.start(scope, withSavedLogin, loginHooks(allowAll));

			await manager.release('thread-1');

			expect(adapter.clearSiteDataExcept).toHaveBeenCalledWith('github.com');
			// The other sites are cleared while the browser is still connected.
			expect(vi.mocked(adapter.clearSiteDataExcept).mock.invocationCallOrder[0]).toBeLessThan(
				connection.disconnect.mock.invocationCallOrder[0],
			);
			expect(provider.deleteLoginProfile).not.toHaveBeenCalled();
			expect(await reportedLogins()).toEqual([]);
		});

		it('deletes a saved login when the other sites cannot be cleared from it, and reports it once', async () => {
			const { toolkit, adapter } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			vi.mocked(adapter.clearSiteDataExcept).mockRejectedValue(new Error('page crashed'));
			await manager.start(scope, withSavedLogin, loginHooks(allowAll));

			await manager.release('thread-1');

			expect(provider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'saved-profile');
			expect(loginEvents()).toEqual([
				{ type: 'loginSettled', status: 'removed', reason: 'otherSitesNotCleared' },
			]);
			expect(await reportedLogins()).toEqual([{ domain: 'github.com', status: 'removed' }]);
			expect(await reportedLogins()).toEqual([]);
		});

		it.each([
			['keeps', true, []],
			['deletes', false, [{ domain: 'github.com', status: 'removed' }]],
		])(
			'%s a saved login after a drop when the session loaded only its site: %s',
			async (_, visitedOnlySite, results) => {
				const { toolkit, adapter, drop } = fakeToolkit();
				createBrowserTools.mockReturnValue(toolkit);
				vi.mocked(adapter.hasVisitedOnlySite).mockReturnValue(visitedOnlySite);
				await manager.start(scope, withSavedLogin, loginHooks(allowAll));

				drop();
				await vi.advanceTimersByTimeAsync(0);

				expect(adapter.hasVisitedOnlySite).toHaveBeenCalledWith('github.com');
				expect(adapter.clearSiteDataExcept).not.toHaveBeenCalled();
				expect(provider.deleteLoginProfile).toHaveBeenCalledTimes(visitedOnlySite ? 0 : 1);
				expect(loginEvents()).toEqual(
					visitedOnlySite
						? []
						: [{ type: 'loginSettled', status: 'removed', reason: 'sessionDisconnected' }],
				);
				expect(await reportedLogins()).toEqual(results);
			},
		);

		it('deletes a saved login before the next session of the thread can open with it', async () => {
			const first = fakeToolkit();
			createBrowserTools.mockReturnValueOnce(first.toolkit).mockReturnValue(fakeToolkit().toolkit);
			vi.mocked(first.adapter.clearSiteDataExcept).mockRejectedValue(new Error('page crashed'));
			await manager.start(scope, withSavedLogin, loginHooks(allowAll));

			await manager.start(scope, withSavedLogin, loginHooks(allowAll));

			expect(provider.deleteLoginProfile.mock.invocationCallOrder[0]).toBeLessThan(
				provider.createSession.mock.invocationCallOrder[1],
			);
		});

		it.each([
			['the session cannot be created', 'create'],
			['the browser cannot connect', 'connect'],
		])('deletes the new login profile when %s', async (_, failure) => {
			const { toolkit, connection } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			if (failure === 'create') provider.createSession.mockRejectedValue(new Error('no browser'));
			else connection.connect.mockRejectedValue(new Error('no connection'));

			await expect(
				manager.start(scope, { loginDomain: 'github.com' }, loginHooks(allowAll)),
			).rejects.toThrow();

			expect(provider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'new-profile');
		});

		it('names the saved login that the new session uses', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);

			expect(await manager.start(scope, withSavedLogin, loginHooks(allowAll))).toEqual({
				id: 'sess-1',
				regionId: 'us-east-1',
				regionCountry: 'US',
				proxyCountry: 'DE',
				usesSavedLogin: 'github.com',
			});
		});

		it('tells the site of the saved login that the session uses', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);

			await manager.start(scope, withSavedLogin, loginHooks(allowAll));

			expect(manager.savedLoginDomain(scope.threadId)).toBe('github.com');
		});

		it('tells no saved login for a session that signs in with a new login profile', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);

			await manager.start(scope, { loginDomain: 'github.com' }, loginHooks(allowAll));

			expect(manager.savedLoginDomain(scope.threadId)).toBeUndefined();
		});

		it('opens with a new login profile when the session that ends deletes the saved login', async () => {
			const first = fakeToolkit();
			createBrowserTools.mockReturnValueOnce(first.toolkit).mockReturnValue(fakeToolkit().toolkit);
			vi.mocked(first.adapter.clearSiteDataExcept).mockRejectedValue(new Error('page crashed'));
			await manager.start(scope, withSavedLogin, loginHooks(allowAll));
			provider.deleteLoginProfile.mockImplementation(async () => {
				provider.listSavedLoginProfiles.mockResolvedValue([]);
			});

			const session = await manager.start(scope, withSavedLogin, loginHooks(allowAll));

			expect(provider.createSession).toHaveBeenLastCalledWith(scope, {
				proxyCountry: undefined,
				loginProfileId: 'new-profile',
			});
			expect(session).not.toHaveProperty('usesSavedLogin');
		});

		it('finds the newest saved login of the user for the site', async () => {
			provider.listSavedLoginProfiles.mockResolvedValue([
				savedLogin,
				{ ...savedLogin, id: 'older-profile' },
			]);

			expect(await manager.findSavedLogin('thread-1', 'user-1', 'github.com')).toBe(savedLogin);
			expect(provider.listSavedLoginProfiles).toHaveBeenCalledWith(
				{ userId: 'user-1' },
				'github.com',
			);
		});

		it('finds no saved login when the lookup fails', async () => {
			provider.listSavedLoginProfiles.mockRejectedValue(new OperationalError('gateway down'));

			expect(await manager.findSavedLogin('thread-1', 'user-1', 'github.com')).toBeUndefined();
		});

		it('looks for a saved login only after a release of the thread deleted it', async () => {
			const { toolkit, adapter } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			vi.mocked(adapter.clearSiteDataExcept).mockRejectedValue(new Error('page crashed'));
			await manager.start(scope, withSavedLogin, loginHooks(allowAll));
			provider.listSavedLoginProfiles.mockClear();

			const release = manager.release('thread-1');
			const lookup = manager.findSavedLogin('thread-1', 'user-1', 'github.com');
			await Promise.all([release, lookup]);

			expect(provider.deleteLoginProfile.mock.invocationCallOrder[0]).toBeLessThan(
				provider.listSavedLoginProfiles.mock.invocationCallOrder[0],
			);
		});

		it('keeps a saved login when its session cannot be created', async () => {
			provider.createSession.mockRejectedValue(new Error('no browser'));

			await expect(manager.start(scope, withSavedLogin, loginHooks(allowAll))).rejects.toThrow();

			expect(provider.deleteLoginProfile).not.toHaveBeenCalled();
		});

		it('looks up the saved login when the session opens', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			const isSavedLoginAllowed = vi.fn(allowAll);

			await manager.start(scope, withSavedLogin, loginHooks(isSavedLoginAllowed));

			expect(isSavedLoginAllowed).toHaveBeenCalledWith('github.com');
			expect(provider.listSavedLoginProfiles).toHaveBeenCalledWith(
				{ userId: 'user-1' },
				'github.com',
			);
		});

		it.each([
			[
				'the user has no saved login for the site now',
				() => provider.listSavedLoginProfiles.mockResolvedValue([]),
			],
			[
				'the saved login cannot be looked up',
				() =>
					provider.listSavedLoginProfiles.mockRejectedValue(new OperationalError('gateway down')),
			],
		])('opens with a new login profile when %s', async (_, change) => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			change();

			const session = await manager.start(scope, withSavedLogin, loginHooks(allowAll));

			expect(provider.createSession).toHaveBeenCalledWith(scope, {
				proxyCountry: undefined,
				loginProfileId: 'new-profile',
			});
			expect(session).not.toHaveProperty('usesSavedLogin');
		});

		it('opens without a saved login when the policy no longer allows the site', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);

			await manager.start(
				scope,
				withSavedLogin,
				loginHooks(async () => false),
			);

			expect(provider.listSavedLoginProfiles).not.toHaveBeenCalled();
			expect(provider.createSession).toHaveBeenCalledWith(scope, { proxyCountry: undefined });
		});

		describe('saving a login', () => {
			/** Opens a session with a new login profile, where the agent asks the user to sign in. */
			const startSignIn = async (policy: (domain: string) => Promise<boolean> = allowAll) => {
				const browser = fakeToolkit();
				createBrowserTools.mockReturnValue(browser.toolkit);
				await manager.start(
					scope,
					{ proxyCountry: 'DE', loginDomain: 'github.com' },
					loginHooks(policy),
				);
				manager.requestUserTakeover('thread-1', { isLoginRequest: true });
				return browser;
			};

			beforeEach(() => {
				provider.listSavedLoginProfiles.mockResolvedValue([]);
				provider.saveLoginProfile.mockResolvedValue();
			});

			it('offers the login after the agent asked the user to sign in, with the date of the saved login it replaces', async () => {
				await startSignIn();
				provider.listSavedLoginProfiles.mockResolvedValue([savedLogin]);

				expect(await manager.getLoginToSave('thread-1', 'user-1')).toEqual({
					domain: 'github.com',
					replacesSavedLoginFrom: new Date('2026-12-01T10:00:00.000Z'),
				});
				expect(provider.listSavedLoginProfiles).toHaveBeenCalledWith(
					{ userId: 'user-1' },
					'github.com',
				);
			});

			it('offers the login without a date when the user has no saved login for the site', async () => {
				await startSignIn();

				expect(await manager.getLoginToSave('thread-1', 'user-1')).toEqual({
					domain: 'github.com',
				});
			});

			it('offers the login without a date when the saved-login lookup is slow', async () => {
				await startSignIn();
				provider.listSavedLoginProfiles.mockReturnValue(new Promise(() => {}));

				const loginToSave = manager.getLoginToSave('thread-1', 'user-1');
				await vi.advanceTimersByTimeAsync(CLOUD_BROWSER_SAVED_LOGIN_LOOKUP_TIMEOUT_MS);

				expect(await loginToSave).toEqual({ domain: 'github.com' });
			});

			it.each([
				['another user asks', async () => {}, 'user-2'],
				[
					'the user took control without a sign-in request',
					async () => {
						manager.returnControlToAgent('thread-1');
						manager.giveControlToUser('thread-1', 'user-1');
					},
					'user-1',
				],
				['the agent has control', async () => manager.returnControlToAgent('thread-1'), 'user-1'],
				[
					'the page is on another site',
					async (browser: ReturnType<typeof fakeToolkit>) =>
						vi.mocked(browser.adapter.getPageUrl).mockReturnValue('https://accounts.example.com/'),
					'user-1',
				],
				[
					'the page has no URL',
					async (browser: ReturnType<typeof fakeToolkit>) =>
						vi.mocked(browser.adapter.getPageUrl).mockReturnValue(undefined),
					'user-1',
				],
				[
					'the user already chose to save it',
					async () => {
						await manager.markLoginToSave('thread-1', 'user-1');
					},
					'user-1',
				],
			])('offers no login to save when %s', async (_, change, userId) => {
				const browser = await startSignIn();
				await change(browser);

				expect(await manager.getLoginToSave('thread-1', userId)).toBeUndefined();
				expect(await manager.markLoginToSave('thread-1', userId)).toBe(false);
			});

			it('offers no login to save when the policy no longer allows the site', async () => {
				let allowed = true;
				await startSignIn(async () => allowed);
				allowed = false;

				expect(await manager.getLoginToSave('thread-1', 'user-1')).toBeUndefined();
				expect(await manager.markLoginToSave('thread-1', 'user-1')).toBe(false);
			});

			it('offers no login to save in a session that uses a saved login, or that has no login profile', async () => {
				createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
				provider.listSavedLoginProfiles.mockResolvedValueOnce([savedLogin]);
				await manager.start(scope, withSavedLogin, loginHooks(allowAll));
				manager.requestUserTakeover('thread-1', { isLoginRequest: true });
				expect(await manager.getLoginToSave('thread-1', 'user-1')).toBeUndefined();

				await manager.start(scope, {}, loginHooks(allowAll));
				manager.requestUserTakeover('thread-1', { isLoginRequest: true });
				expect(await manager.getLoginToSave('thread-1', 'user-1')).toBeUndefined();
			});

			it.each([
				[
					'the page leaves the site',
					(browser: ReturnType<typeof fakeToolkit>) =>
						vi.mocked(browser.adapter.getPageUrl).mockReturnValue('https://example.com/'),
				],
				['the session ends', async () => await manager.release('thread-1')],
			])('offers no login to save when %s during the saved-login lookup', async (_, change) => {
				const browser = await startSignIn();
				provider.listSavedLoginProfiles.mockImplementation(async () => {
					await change(browser);
					return [savedLogin];
				});

				expect(await manager.getLoginToSave('thread-1', 'user-1')).toBeUndefined();
			});

			it('offers no login to save for a thread without a session', async () => {
				expect(await manager.getLoginToSave('thread-1', 'user-1')).toBeUndefined();
				expect(await manager.markLoginToSave('thread-1', 'user-1')).toBe(false);
			});

			it('does not mark the login when the session ends while the checks run', async () => {
				let allow: (allowed: boolean) => void = () => {};
				const policy = vi.fn(async () => true);
				await startSignIn(policy);
				policy.mockImplementationOnce(
					async () => await new Promise<boolean>((resolve) => (allow = resolve)),
				);

				const mark = manager.markLoginToSave('thread-1', 'user-1');
				await manager.release('thread-1');
				allow(true);

				expect(await mark).toBe(false);
				expect(provider.saveLoginProfile).not.toHaveBeenCalled();
			});

			it('opens with the login that the ending session saved, when that save deleted the saved login the user chose', async () => {
				await startSignIn();
				await manager.markLoginToSave('thread-1', 'user-1');
				const newLogin = {
					id: 'new-profile',
					domain: 'github.com',
					savedAt: new Date('2026-12-09T10:00:00.000Z'),
					savedLocation: { regionId: 'us-east-1', proxyCountry: 'DE' },
				};
				// The ending session saves a newer login, and its save deletes the one the user chose.
				const deleted = new Set<string>();
				provider.deleteLoginProfile.mockImplementation(async (_, id) => {
					deleted.add(id);
				});
				provider.listSavedLoginProfiles.mockImplementation(async () =>
					(provider.saveLoginProfile.mock.calls.length > 0
						? [newLogin, savedLogin]
						: [savedLogin]
					).filter(({ id }) => !deleted.has(id)),
				);
				createBrowserTools.mockReturnValue(fakeToolkit().toolkit);

				const session = await manager.start(scope, withSavedLogin, loginHooks(allowAll));

				expect(provider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'saved-profile');
				expect(provider.createSession).toHaveBeenLastCalledWith(scope, {
					regionId: 'us-east-1',
					proxyCountry: 'DE',
					loginProfileId: 'new-profile',
				});
				expect(session).toMatchObject({ usesSavedLogin: 'github.com' });
			});

			it('saves a marked login where the session ran when it ends, then deletes the older saved logins of the site', async () => {
				await startSignIn();
				expect(await manager.markLoginToSave('thread-1', 'user-1')).toBe(true);
				provider.listSavedLoginProfiles.mockResolvedValue([
					{
						id: 'new-profile',
						domain: 'github.com',
						savedAt: new Date('2026-12-09T10:00:00.000Z'),
					},
					savedLogin,
				]);

				await manager.release('thread-1');

				expect(provider.saveLoginProfile).toHaveBeenCalledWith(scope, {
					id: 'new-profile',
					domain: 'github.com',
					location: { regionId: 'us-east-1', proxyCountry: 'DE', proxyCity: undefined },
				});
				// Only after the save worked, so a failed save never loses the old login.
				expect(provider.saveLoginProfile.mock.invocationCallOrder[0]).toBeLessThan(
					provider.deleteLoginProfile.mock.invocationCallOrder[0],
				);
				expect(provider.deleteLoginProfile).toHaveBeenCalledTimes(1);
				expect(provider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'saved-profile');
				expect(loginEvents()).toEqual([{ type: 'loginSettled', status: 'saved' }]);
				expect(await reportedLogins()).toEqual([{ domain: 'github.com', status: 'saved' }]);
			});

			it('keeps a login of the site that was saved after it, so two saves at once keep one login', async () => {
				await startSignIn();
				await manager.markLoginToSave('thread-1', 'user-1');
				// Another session saved the site while this one saved.
				provider.listSavedLoginProfiles.mockResolvedValue([
					{
						id: 'newer-profile',
						domain: 'github.com',
						savedAt: new Date('2026-12-09T10:00:01.000Z'),
					},
					{
						id: 'new-profile',
						domain: 'github.com',
						savedAt: new Date('2026-12-09T10:00:00.000Z'),
					},
					savedLogin,
				]);

				await manager.release('thread-1');

				expect(provider.deleteLoginProfile).toHaveBeenCalledTimes(1);
				expect(provider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'saved-profile');
				expect(await reportedLogins()).toEqual([{ domain: 'github.com', status: 'saved' }]);
			});

			it('keeps a login of the site saved at the same time', async () => {
				const savedAt = new Date('2026-12-09T10:00:00.000Z');
				await startSignIn();
				await manager.markLoginToSave('thread-1', 'user-1');
				provider.listSavedLoginProfiles.mockResolvedValue([
					{ id: 'new-profile', domain: 'github.com', savedAt },
					{ id: 'other-profile', domain: 'github.com', savedAt },
				]);

				await manager.release('thread-1');

				expect(provider.deleteLoginProfile).not.toHaveBeenCalled();
			});

			it('deletes no other login when the list does not have the saved login', async () => {
				await startSignIn();
				await manager.markLoginToSave('thread-1', 'user-1');
				provider.listSavedLoginProfiles.mockResolvedValue([savedLogin]);

				await manager.release('thread-1');

				expect(provider.deleteLoginProfile).not.toHaveBeenCalled();
				expect(await reportedLogins()).toEqual([{ domain: 'github.com', status: 'saved' }]);
			});

			it('keeps the saved login when the older saved logins cannot be listed', async () => {
				await startSignIn();
				await manager.markLoginToSave('thread-1', 'user-1');
				provider.listSavedLoginProfiles.mockRejectedValue(new OperationalError('gateway down'));

				await manager.release('thread-1');

				expect(provider.deleteLoginProfile).not.toHaveBeenCalled();
				expect(await reportedLogins()).toEqual([{ domain: 'github.com', status: 'saved' }]);
			});

			it.each([
				['the policy no longer allows the site', 'policy', 'notAllowedBySetting'],
				['the save fails', 'save', 'providerError'],
			])(
				'deletes a marked login and reports it as not saved when %s',
				async (_, failure, reason) => {
					let allowed = true;
					await startSignIn(async () => allowed);
					await manager.markLoginToSave('thread-1', 'user-1');
					if (failure === 'policy') allowed = false;
					else provider.saveLoginProfile.mockRejectedValue(new OperationalError('gateway down'));

					await manager.release('thread-1');

					expect(provider.saveLoginProfile).toHaveBeenCalledTimes(failure === 'policy' ? 0 : 1);
					expect(provider.deleteLoginProfile).toHaveBeenCalledTimes(1);
					expect(provider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'new-profile');
					expect(loginEvents()).toEqual([{ type: 'loginSettled', status: 'notSaved', reason }]);
					expect(await reportedLogins()).toEqual([{ domain: 'github.com', status: 'notSaved' }]);
				},
			);

			it('tells that the user declined to save the login only when they could save it', async () => {
				const browser = await startSignIn();
				vi.mocked(browser.adapter.getPageUrl).mockReturnValue('https://example.com/');
				await manager.reportLoginSaveDeclined('thread-1', 'user-1');
				expect(loginEvents()).toEqual([]);

				vi.mocked(browser.adapter.getPageUrl).mockReturnValue('https://github.com/login');
				await manager.reportLoginSaveDeclined('thread-1', 'user-1');
				expect(loginEvents()).toEqual([{ type: 'loginSaveDeclined' }]);
			});

			it('does not throw when it cannot check whether the declined login could be saved', async () => {
				let policyFails = false;
				await startSignIn(async () => {
					if (policyFails) throw new OperationalError('settings down');
					return true;
				});
				policyFails = true;

				await expect(
					manager.reportLoginSaveDeclined('thread-1', 'user-1'),
				).resolves.toBeUndefined();
				expect(loginEvents()).toEqual([]);
			});

			it('reports a login as saved when a later session of the run fails to save it again', async () => {
				await startSignIn();
				await manager.markLoginToSave('thread-1', 'user-1');
				provider.createLoginProfile.mockResolvedValue('second-profile');
				// The new session of the thread ends the first one, in the same run.
				await startSignIn();
				await manager.markLoginToSave('thread-1', 'user-1');
				provider.saveLoginProfile.mockRejectedValue(new OperationalError('gateway down'));

				expect(await reportedLogins()).toEqual([{ domain: 'github.com', status: 'saved' }]);
			});

			it('reports what happened to the logins once, when the run of the thread ends', async () => {
				await startSignIn();
				await manager.markLoginToSave('thread-1', 'user-1');
				// A new session of the thread ends the first one, but not the run.
				await startSignIn();
				expect(reportLoginResults).not.toHaveBeenCalled();

				await manager.release('thread-1');
				await manager.release('thread-1');

				expect(reportLoginResults).toHaveBeenCalledTimes(1);
				expect(reportLoginResults).toHaveBeenCalledWith('thread-1', [
					{ domain: 'github.com', status: 'saved' },
				]);
			});

			it('reports nothing when the run saved, kept unsaved or removed no login', async () => {
				await startSignIn();

				await manager.release('thread-1');

				// The new login profile was deleted, but the user never chose to save it.
				expect(provider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'new-profile');
				expect(reportLoginResults).not.toHaveBeenCalled();
			});

			it('releases the session and logs only the class of the error when the report fails', async () => {
				await startSignIn();
				await manager.markLoginToSave('thread-1', 'user-1');
				reportLoginResults.mockRejectedValueOnce(new Error('report failed for github.com'));

				await expect(manager.release('thread-1')).resolves.toBeUndefined();

				expect(provider.releaseSession).toHaveBeenCalledWith(scope, 'sess-1');
				expect(logger.warn).toHaveBeenCalledWith(
					'Failed to report what happened to the cloud browser logins',
					{ threadId: 'thread-1', errorName: 'Error' },
				);
			});

			it('tells the live view about the login profile and that it will be saved', async () => {
				provider.getLiveViewUrl.mockResolvedValue('https://live.test/sess-1');
				await startSignIn();

				expect(await manager.getLiveView('thread-1', 'user-1')).toMatchObject({
					loginProfile: { domain: 'github.com' },
				});

				await manager.markLoginToSave('thread-1', 'user-1');

				expect(await manager.getLiveView('thread-1', 'user-1')).toMatchObject({
					loginProfile: { domain: 'github.com', willBeSavedOnSessionEnd: true },
				});
			});

			it('tells the live view the date of the saved login that the session uses', async () => {
				provider.getLiveViewUrl.mockResolvedValue('https://live.test/sess-1');
				createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
				provider.listSavedLoginProfiles.mockResolvedValueOnce([savedLogin]);
				await manager.start(scope, withSavedLogin, loginHooks(allowAll));

				expect(await manager.getLiveView('thread-1', 'user-1')).toMatchObject({
					loginProfile: { domain: 'github.com', savedAt: '2026-12-01T10:00:00.000Z' },
				});
			});
		});
	});

	describe('user control', () => {
		it.each([
			['the agent asks', (m: CloudBrowserSessionManager) => m.requestUserTakeover('thread-1')],
			[
				'the user takes over',
				(m: CloudBrowserSessionManager) => m.giveControlToUser('thread-1', 'user-1'),
			],
		])(
			'keeps the session for 30 minutes when %s, then closes it for that reason',
			async (_, giveControl) => {
				const { toolkit, connection } = fakeToolkit();
				createBrowserTools.mockReturnValue(toolkit);
				await manager.start(scope);

				expect(giveControl(manager)).toBe(true);
				await vi.advanceTimersByTimeAsync(USER_CONTROL_MS - 1000);
				expect(connection.disconnect).not.toHaveBeenCalled();

				await vi.advanceTimersByTimeAsync(1000);

				expect(connection.disconnect).toHaveBeenCalledTimes(1);
				expect(provider.releaseSession).toHaveBeenCalledWith(scope, 'sess-1');
				expect(manager.closedReason('thread-1')).toBe('userControlTimeout');
			},
		);

		it('keeps the session for 30 minutes from when a call of the agent starts to wait for the user', async () => {
			const { toolkit, connection } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			await manager.start(scope);
			manager.giveControlToUser('thread-1', 'user-1');
			await vi.advanceTimersByTimeAsync(10 * 60 * 1000);

			// The job waits for the user from now, for 30 minutes.
			manager.markAgentWaitingForUser('thread-1');
			await vi.advanceTimersByTimeAsync(USER_CONTROL_MS - 1000);
			expect(connection.disconnect).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1000);

			expect(connection.disconnect).toHaveBeenCalledTimes(1);
			expect(manager.closedReason('thread-1')).toBe('userControlTimeout');
		});

		it('keeps the session for 30 minutes while a credential card waits for the user', async () => {
			const { toolkit, connection } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			await manager.start(scope);

			// Like browser_create_credential: it opens the card inside its call.
			await manager.use('thread-1', async () => manager.keepForCredentialApproval('thread-1'));
			await vi.advanceTimersByTimeAsync(USER_CONTROL_MS - 1000);
			expect(connection.disconnect).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1000);

			expect(connection.disconnect).toHaveBeenCalledTimes(1);
			expect(manager.closedReason('thread-1')).toBe('idleTimeout');
		});

		it('goes back to the idle time of 15 minutes with the next tool call after a credential card', async () => {
			const { toolkit, connection } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			await manager.start(scope);
			await manager.use('thread-1', async () => manager.keepForCredentialApproval('thread-1'));

			await toolkitOf('thread-1');
			await vi.advanceTimersByTimeAsync(IDLE_MS - 1000);
			expect(connection.disconnect).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1000);

			expect(connection.disconnect).toHaveBeenCalledTimes(1);
			expect(manager.closedReason('thread-1')).toBe('idleTimeout');
		});

		it('goes back to the idle time of 15 minutes when the user gives control back', async () => {
			const { toolkit, connection } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			await manager.start(scope);
			manager.requestUserTakeover('thread-1');
			await vi.advanceTimersByTimeAsync(20 * 60 * 1000);

			manager.returnControlToAgent('thread-1');
			await vi.advanceTimersByTimeAsync(IDLE_MS - 1000);
			expect(connection.disconnect).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1000);

			expect(connection.disconnect).toHaveBeenCalledTimes(1);
			expect(manager.closedReason('thread-1')).toBe('idleTimeout');
		});

		it('tells the live view who has control', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			provider.getLiveViewUrl.mockResolvedValue('https://live.test/sess-1');
			await manager.start(scope);

			manager.requestUserTakeover('thread-1');
			expect(manager.isUserInControl('thread-1')).toBe(true);
			expect(await manager.getLiveView('thread-1', 'user-1')).toMatchObject({
				userInControl: true,
			});

			manager.returnControlToAgent('thread-1');
			expect(manager.isUserInControl('thread-1')).toBe(false);
			expect(await manager.getLiveView('thread-1', 'user-1')).toMatchObject({
				userInControl: false,
			});
		});

		it.each<[string, (m: CloudBrowserSessionManager) => void, string]>([
			[
				'the agent asks the user to sign in',
				(m) => m.requestUserTakeover('thread-1', { isLoginRequest: true }),
				'waitingForSignIn',
			],
			[
				'the agent asks the user for something else',
				(m) => m.requestUserTakeover('thread-1'),
				'waitingForUserAction',
			],
			[
				'the user takes over without a request',
				(m) => m.giveControlToUser('thread-1', 'user-1'),
				'userInControl',
			],
		])(
			'says what the browser waits for, where and since when, after %s',
			async (_, act, status) => {
				vi.setSystemTime(new Date('2026-09-01T10:00:00Z'));
				createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
				await manager.start(scope);
				expect(manager.getControlState('thread-1')).toEqual({
					status: 'working',
					statusChangedAt: new Date('2026-09-01T10:00:00Z'),
					hostname: 'github.com',
				});

				vi.setSystemTime(new Date('2026-09-01T10:05:00Z'));
				act(manager);

				expect(manager.getControlState('thread-1')).toEqual({
					status,
					statusChangedAt: new Date('2026-09-01T10:05:00Z'),
					hostname: 'github.com',
				});
			},
		);

		it('does not read the pages that the user opens while they have control', async () => {
			vi.setSystemTime(new Date('2026-09-01T10:00:00Z'));
			const { toolkit, adapter } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			await manager.start(scope);
			manager.giveControlToUser('thread-1', 'user-1');
			adapter.getPageUrl = () => 'https://private.example.com/inbox';

			// The agent asks for a sign-in while the user already has control.
			vi.setSystemTime(new Date('2026-09-01T10:05:00Z'));
			manager.requestUserTakeover('thread-1', { isLoginRequest: true });
			expect(manager.getControlState('thread-1')).toEqual({
				status: 'waitingForSignIn',
				statusChangedAt: new Date('2026-09-01T10:05:00Z'),
				hostname: 'github.com',
			});

			vi.setSystemTime(new Date('2026-09-01T10:10:00Z'));
			manager.returnControlToAgent('thread-1');
			expect(manager.getControlState('thread-1')).toEqual({
				status: 'working',
				statusChangedAt: new Date('2026-09-01T10:10:00Z'),
				hostname: 'private.example.com',
			});
		});

		it('gives no state without a session', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			expect(manager.getControlState('thread-1')).toBeUndefined();

			await manager.start(scope);
			await manager.release('thread-1');

			expect(manager.getControlState('thread-1')).toBeUndefined();
		});

		it('gives no control to the user of a thread without a session', () => {
			expect(manager.requestUserTakeover('thread-1')).toBe(false);
			expect(() => manager.returnControlToAgent('thread-1')).not.toThrow();
		});

		it('gives control only to the user who started the session', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			await manager.start(scope);

			expect(manager.giveControlToUser('thread-1', 'user-2')).toBe(false);
			expect(manager.isUserInControl('thread-1')).toBe(false);

			expect(manager.giveControlToUser('thread-1', 'user-1')).toBe(true);
			expect(manager.isUserInControl('thread-1')).toBe(true);
		});

		it('lets one call of the agent wait for the user, until the user gives control back', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			await manager.start(scope);
			expect(manager.markAgentWaitingForUser('thread-1')).toBe(false);

			manager.giveControlToUser('thread-1', 'user-1');
			expect(manager.markAgentWaitingForUser('thread-1')).toBe(true);
			expect(manager.markAgentWaitingForUser('thread-1')).toBe(false);

			manager.returnControlToAgent('thread-1');
			manager.giveControlToUser('thread-1', 'user-1');
			expect(manager.markAgentWaitingForUser('thread-1')).toBe(true);
		});

		it('says that a call of the agent waits for the user, until the user gives control back', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			await manager.start(scope);
			expect(manager.isAgentWaitingForUser('thread-1')).toBe(false);

			// The user has control, but no call of the agent waits for them yet.
			manager.giveControlToUser('thread-1', 'user-1');
			expect(manager.isAgentWaitingForUser('thread-1')).toBe(false);

			manager.markAgentWaitingForUser('thread-1');
			expect(manager.isAgentWaitingForUser('thread-1')).toBe(true);

			manager.returnControlToAgent('thread-1');
			expect(manager.isAgentWaitingForUser('thread-1')).toBe(false);

			manager.requestUserTakeover('thread-1');
			expect(manager.isAgentWaitingForUser('thread-1')).toBe(true);
			expect(manager.isAgentWaitingForUser('thread-2')).toBe(false);
		});

		it('keeps only the last 5 notes of the user until the agent reads them', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			await manager.start(scope);

			for (const note of ['1', '2', '3', '4', '5', '6', '7']) {
				manager.returnControlToAgent('thread-1', note);
			}

			expect(manager.drainUserNotes('thread-1')).toEqual(['3', '4', '5', '6', '7']);
		});

		it('drops the notes of the user when the run of the thread ends', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			await manager.start(scope);
			manager.giveControlToUser('thread-1', 'user-1');
			manager.returnControlToAgent('thread-1', 'Use the work account.');
			manager.returnControlToAgent('thread-2', 'Use the other account.');

			eventService.emit('agent-run-ended', { threadId: 'thread-1' });

			expect(manager.drainUserNotes('thread-1')).toEqual([]);
			expect(manager.drainUserNotes('thread-2')).toEqual(['Use the other account.']);
		});

		it('lets no other call wait when the agent asked the user to take over', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			await manager.start(scope);

			manager.requestUserTakeover('thread-1');

			expect(manager.markAgentWaitingForUser('thread-1')).toBe(false);
		});

		it('gives each note of the user once', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			await manager.start(scope);
			manager.giveControlToUser('thread-1', 'user-1');

			manager.returnControlToAgent('thread-1', 'Use the work account.');
			manager.returnControlToAgent('thread-1');

			expect(manager.drainUserNotes('thread-1')).toEqual(['Use the work account.']);
			expect(manager.drainUserNotes('thread-1')).toEqual([]);
			expect(manager.drainUserNotes('thread-2')).toEqual([]);
		});

		it('keeps the note of the user when the session closed before they gave control back', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			await manager.start(scope);
			manager.giveControlToUser('thread-1', 'user-1');
			await vi.advanceTimersByTimeAsync(USER_CONTROL_MS);
			expect(manager.closedReason('thread-1')).toBe('userControlTimeout');

			manager.returnControlToAgent('thread-1', 'Use the work account.');

			expect(manager.drainUserNotes('thread-1')).toEqual(['Use the work account.']);
			expect(manager.drainUserNotes('thread-1')).toEqual([]);
		});

		it('tells the agent to wait once each time the user takes control and nothing waits for them', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			await manager.start(scope);
			expect(manager.shouldTellAgentToWait('thread-1')).toBe(false);

			manager.giveControlToUser('thread-1', 'user-1');
			expect(manager.shouldTellAgentToWait('thread-1')).toBe(true);
			expect(manager.shouldTellAgentToWait('thread-1')).toBe(false);

			manager.returnControlToAgent('thread-1');
			manager.giveControlToUser('thread-1', 'user-1');
			manager.markAgentWaitingForUser('thread-1');
			expect(manager.shouldTellAgentToWait('thread-1')).toBe(false);

			manager.returnControlToAgent('thread-1');
			manager.giveControlToUser('thread-1', 'user-1');
			expect(manager.shouldTellAgentToWait('thread-1')).toBe(true);
		});
	});

	describe('secrets buffer', () => {
		beforeEach(() => {
			createBrowserTools.mockImplementation(() => fakeToolkit().toolkit);
		});

		it('keeps the captured fields of each credentials key apart', async () => {
			await manager.start(scope);
			const buffer = manager.secretsBuffer('thread-1');

			buffer?.capture('openai', 'apiKey', 'sk-1');
			buffer?.capture('openai', 'orgId', 'org-1');
			buffer?.capture('github', 'token', 'ghp-1');

			expect(buffer?.getFields('openai')).toEqual(
				new Map([
					['apiKey', 'sk-1'],
					['orgId', 'org-1'],
				]),
			);
			expect(buffer?.getFields('github')).toEqual(new Map([['token', 'ghp-1']]));
		});

		it('keeps the last value when a field is captured again', async () => {
			await manager.start(scope);
			const buffer = manager.secretsBuffer('thread-1');

			buffer?.capture('openai', 'apiKey', 'sk-old');
			buffer?.capture('openai', 'apiKey', 'sk-new');

			expect(buffer?.getFields('openai')?.get('apiKey')).toBe('sk-new');
		});

		it('clears one credentials key and keeps the others', async () => {
			await manager.start(scope);
			const buffer = manager.secretsBuffer('thread-1');
			buffer?.capture('openai', 'apiKey', 'sk-1');
			buffer?.capture('github', 'token', 'ghp-1');

			buffer?.clear('openai');

			expect(buffer?.getFields('openai')).toBeUndefined();
			expect(manager.secretsBuffer('thread-1')?.getFields('github')?.get('token')).toBe('ghp-1');
		});

		it('gives the secrets of the session to each read of its buffer', async () => {
			await manager.start(scope);

			manager.secretsBuffer('thread-1')?.capture('openai', 'apiKey', 'sk-1');

			expect(manager.secretsBuffer('thread-1')?.getFields('openai')?.get('apiKey')).toBe('sk-1');
		});

		it('gives no buffer for a thread without a session', () => {
			expect(manager.secretsBuffer('thread-1')).toBeUndefined();
		});

		it('keeps the secrets of a thread out of the buffer of another thread', async () => {
			await manager.start(scope);
			await manager.start({ ...scope, threadId: 'thread-2' });

			manager.secretsBuffer('thread-1')?.capture('openai', 'apiKey', 'sk-1');

			expect(manager.secretsBuffer('thread-2')?.getFields('openai')).toBeUndefined();
		});

		it('starts a new session of the thread with an empty buffer', async () => {
			await manager.start(scope);
			manager.secretsBuffer('thread-1')?.capture('openai', 'apiKey', 'sk-1');

			await manager.start(scope);

			expect(manager.secretsBuffer('thread-1')?.getFields('openai')).toBeUndefined();
		});

		it('empties a buffer that a call still holds when its session ends', async () => {
			await manager.start(scope);
			const buffer = manager.secretsBuffer('thread-1');
			buffer?.capture('openai', 'apiKey', 'sk-1');

			await manager.release('thread-1');

			expect(buffer?.getFields('openai')).toBeUndefined();
			expect(manager.secretsBuffer('thread-1')).toBeUndefined();
		});

		it('keeps a capture through the buffer of an ended session out of the next session', async () => {
			await manager.start(scope);
			const oldBuffer = manager.secretsBuffer('thread-1', 'old.example.com');
			await manager.release('thread-1');
			await manager.start(scope);

			oldBuffer?.capture('openai', 'apiKey', 'sk-late');

			expect(manager.secretsBuffer('thread-1')?.getFields('openai')).toBeUndefined();
			expect(manager.secretSourceHostnames('thread-1', 'openai')).toEqual([]);
		});

		it('empties the fields that a call still holds when its session ends', async () => {
			await manager.start(scope);
			manager.secretsBuffer('thread-1')?.capture('openai', 'apiKey', 'sk-1');
			const fields = manager.secretsBuffer('thread-1')?.getFields('openai');

			await manager.release('thread-1');

			expect(fields?.size).toBe(0);
		});

		it('empties the buffer when the run of the thread ends', async () => {
			await manager.start(scope);
			const buffer = manager.secretsBuffer('thread-1');
			buffer?.capture('openai', 'apiKey', 'sk-1');

			eventService.emit('agent-run-ended', { threadId: 'thread-1' });
			await vi.waitFor(() => expect(provider.releaseSession).toHaveBeenCalled());

			expect(buffer?.getFields('openai')).toBeUndefined();
		});

		it('records the hostnames that the secrets of each credentials key came from', async () => {
			await manager.start(scope);

			manager.secretsBuffer('thread-1', 'platform.openai.com')?.capture('openai', 'apiKey', 'sk');
			manager.secretsBuffer('thread-1', 'auth.openai.com')?.capture('openai', 'orgId', 'org');
			manager.secretsBuffer('thread-1', 'platform.openai.com')?.capture('openai', 'apiKey', 'sk');
			manager.secretsBuffer('thread-1', 'github.com')?.capture('github', 'token', 'ghp');

			expect(manager.secretSourceHostnames('thread-1', 'openai')).toEqual([
				'platform.openai.com',
				'auth.openai.com',
			]);
			expect(manager.secretSourceHostnames('thread-1', 'github')).toEqual(['github.com']);
		});

		it('records no hostname for a capture without one', async () => {
			await manager.start(scope);

			manager.secretsBuffer('thread-1')?.capture('openai', 'apiKey', 'sk');

			expect(manager.secretSourceHostnames('thread-1', 'openai')).toEqual([]);
		});

		it('forgets the hostnames of a credentials key when it is cleared or its session ends', async () => {
			await manager.start(scope);
			const buffer = manager.secretsBuffer('thread-1', 'platform.openai.com');
			buffer?.capture('openai', 'apiKey', 'sk');
			buffer?.capture('github', 'token', 'ghp');

			buffer?.clear('openai');

			expect(manager.secretSourceHostnames('thread-1', 'openai')).toEqual([]);
			await manager.release('thread-1');
			expect(manager.secretSourceHostnames('thread-1', 'github')).toEqual([]);
		});

		it('empties the buffer when the session is released as idle', async () => {
			await manager.start(scope);
			const buffer = manager.secretsBuffer('thread-1');
			buffer?.capture('openai', 'apiKey', 'sk-1');

			await vi.advanceTimersByTimeAsync(IDLE_MS);

			expect(buffer?.getFields('openai')).toBeUndefined();
		});
	});

	it('allows a hostname only in the session of the thread, until that session ends', async () => {
		createBrowserTools.mockImplementation(() => fakeToolkit().toolkit);
		await manager.start(scope);
		await manager.start({ ...scope, threadId: 'thread-2' });

		manager.allowHostname('thread-1', 'example.com');

		expect(manager.isHostnameAllowed('thread-1', 'example.com')).toBe(true);
		expect(manager.isHostnameAllowed('thread-1', 'other.com')).toBe(false);
		expect(manager.isHostnameAllowed('thread-2', 'example.com')).toBe(false);

		await manager.start(scope);

		expect(manager.isHostnameAllowed('thread-1', 'example.com')).toBe(false);
	});

	it('allows no hostname for a thread without a session', () => {
		manager.allowHostname('thread-1', 'example.com');

		expect(manager.isHostnameAllowed('thread-1', 'example.com')).toBe(false);
	});

	describe('windows', () => {
		/** What a tool call of `thread-1` tells the agent about the windows after it ran. */
		const windowsAfterCall = () => ({
			count: manager.windowCount('thread-1'),
			change: manager.readUnreportedWindowChange('thread-1'),
		});

		it('moves the tools to a window that a site opens, and back to the window below when it closes', async () => {
			const { toolkit, state, changeWindow } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			await manager.start(scope);
			expect(windowsAfterCall()).toEqual({ count: 1, change: undefined });

			changeWindow('opened', 'page-2');

			expect(state.activePageId).toBe('page-2');
			expect(windowsAfterCall()).toEqual({
				count: 2,
				change: { type: 'opened', pageId: 'page-2' },
			});
			expect(windowsAfterCall()).toEqual({ count: 2, change: undefined });

			changeWindow('closed', 'page-2');

			expect(state.activePageId).toBe('page-1');
			expect(windowsAfterCall()).toEqual({
				count: 1,
				change: { type: 'closed', pageId: 'page-1' },
			});
		});

		it('tells the user of the session when a window opens or closes, so the live view can show it', async () => {
			const { toolkit, changeWindow } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			await manager.start(scope);
			expect(push.sendToUsers).not.toHaveBeenCalled();

			changeWindow('opened', 'page-2');
			changeWindow('closed', 'page-2');

			const message = { type: 'agentCloudBrowserWindowChanged', data: { threadId: 'thread-1' } };
			expect(push.sendToUsers.mock.calls).toEqual([
				[message, ['user-1']],
				[message, ['user-1']],
			]);
		});

		it('keeps a running call on its window, and moves the tools when the call returns', async () => {
			const { toolkit, state, changeWindow } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			await manager.start(scope);
			let finishCall = () => {};
			const call = manager.use(
				'thread-1',
				async () => await new Promise<void>((resolve) => (finishCall = resolve)),
			);
			await vi.advanceTimersByTimeAsync(0);

			changeWindow('opened', 'page-2');
			expect(state.activePageId).toBe('page-1');

			finishCall();
			await call;
			expect(state.activePageId).toBe('page-2');
		});

		it('keeps the windows when a page that it does not know closes', async () => {
			const { toolkit, state, changeWindow } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			await manager.start(scope);
			changeWindow('opened', 'page-2');
			windowsAfterCall();

			changeWindow('closed', 'page-0');

			expect(state.activePageId).toBe('page-2');
			expect(windowsAfterCall()).toEqual({ count: 2, change: undefined });
		});

		it('gives no windows and no change for a thread without a session', () => {
			expect(windowsAfterCall()).toEqual({ count: 0, change: undefined });
		});

		it('keeps the tools on the last window and notes no change when that window closes', async () => {
			const { toolkit, state, changeWindow } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			await manager.start(scope);
			windowsAfterCall();

			changeWindow('closed', 'page-1');

			expect(state.activePageId).toBe('page-1');
			expect(windowsAfterCall()).toEqual({ count: 0, change: undefined });
		});

		it('logs and keeps the session when the connection is gone as a window opens', async () => {
			const { toolkit, connection, changeWindow } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			await manager.start(scope);
			connection.getConnection = () => {
				throw new Error('not connected');
			};

			changeWindow('opened', 'page-2');

			expect(logger.debug).toHaveBeenCalledWith(
				'Failed to move the cloud browser tools to the current window',
				expect.objectContaining({ threadId: 'thread-1' }),
			);
			expect(windowsAfterCall()).toEqual({
				count: 2,
				change: { type: 'opened', pageId: 'page-2' },
			});
		});

		it('notes a window that opened between two calls', async () => {
			const { toolkit, changeWindow } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			await manager.start(scope);
			windowsAfterCall();

			changeWindow('opened', 'page-2');
			changeWindow('opened', 'page-3');

			expect(windowsAfterCall()).toEqual({
				count: 3,
				change: { type: 'opened', pageId: 'page-3' },
			});
		});
	});

	describe('getLiveView', () => {
		it('gives the owner the live view link of the session of the thread', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			provider.getLiveViewUrl.mockResolvedValue('https://live.test/sess-1');
			await manager.start(scope);

			expect(await manager.getLiveView('thread-1', 'user-1')).toEqual({
				status: 'live',
				liveViewUrl: 'https://live.test/sess-1',
				userInControl: false,
				sessionId: 'sess-1',
				windowId: 'page-1',
			});
			// One window: the link of the whole session shows it.
			expect(provider.getLiveViewUrl).toHaveBeenCalledWith(scope, 'sess-1', undefined);
		});

		it('gives the link of the current window when a site opened one', async () => {
			const { toolkit, changeWindow } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			provider.getLiveViewUrl.mockResolvedValue('https://live.test/page-2');
			await manager.start(scope);
			changeWindow('opened', 'page-2');

			expect(await manager.getLiveView('thread-1', 'user-1')).toMatchObject({
				liveViewUrl: 'https://live.test/page-2',
				windowId: 'page-2',
			});
			expect(provider.getLiveViewUrl).toHaveBeenCalledWith(scope, 'sess-1', 'target-of-page-2');
		});

		it('says that the session is starting while it has no window', async () => {
			const { toolkit, changeWindow } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			await manager.start(scope);
			changeWindow('closed', 'page-1');

			expect(await manager.getLiveView('thread-1', 'user-1')).toEqual({ status: 'starting' });
			expect(provider.getLiveViewUrl).not.toHaveBeenCalled();
		});

		it('gives the link of the whole session when the browser cannot name its windows', async () => {
			const { toolkit, state, changeWindow } = fakeToolkit();
			Object.assign(state.adapter, { getTargetId: undefined });
			createBrowserTools.mockReturnValue(toolkit);
			await manager.start(scope);
			changeWindow('opened', 'page-2');

			await manager.getLiveView('thread-1', 'user-1');

			expect(provider.getLiveViewUrl).toHaveBeenCalledWith(scope, 'sess-1', undefined);
		});

		it('hides the session from another user', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			await manager.start(scope);

			expect(await manager.getLiveView('thread-1', 'user-2')).toEqual({ status: 'no-session' });
			expect(provider.getLiveViewUrl).not.toHaveBeenCalled();
		});

		it('says that no session is open for a thread without one', async () => {
			expect(await manager.getLiveView('thread-1', 'user-1')).toEqual({ status: 'no-session' });
		});

		it('says that the session is starting while its start runs', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			let finishCreate = () => {};
			provider.createSession.mockImplementation(async () => {
				await new Promise<void>((resolve) => (finishCreate = resolve));
				return {
					session: { id: 'sess-1', regionId: 'us-east-1' },
					connectUrl: 'wss://connect.test/sess-1',
				};
			});
			const start = manager.start(scope);
			await vi.advanceTimersByTimeAsync(0);

			expect(await manager.getLiveView('thread-1', 'user-1')).toEqual({ status: 'starting' });

			finishCreate();
			await start;
			provider.getLiveViewUrl.mockResolvedValue('https://live.test/sess-1');
			expect(await manager.getLiveView('thread-1', 'user-1')).toEqual({
				status: 'live',
				liveViewUrl: 'https://live.test/sess-1',
				userInControl: false,
				sessionId: 'sess-1',
				windowId: 'page-1',
			});
		});

		it.each([
			['the browser closed the connection', (drop: () => void) => drop()],
			[
				'the connection is not open',
				(_: () => void, toolkit: { connection: { isConnected: boolean } }) => {
					toolkit.connection.isConnected = false;
				},
			],
		])('says that the session closed when %s', async (_, close) => {
			const { toolkit, connection, drop } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			await manager.start(scope);
			close(drop, { connection });
			await vi.advanceTimersByTimeAsync(0);

			expect(await manager.getLiveView('thread-1', 'user-1')).toEqual({
				status: 'closed',
				reason: 'connectionLost',
			});
			expect(provider.getLiveViewUrl).not.toHaveBeenCalled();
		});

		it('says that the session closed after the idle time', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			await manager.start(scope);
			await vi.advanceTimersByTimeAsync(IDLE_MS);

			expect(await manager.getLiveView('thread-1', 'user-1')).toEqual({
				status: 'closed',
				reason: 'idleTimeout',
			});
		});

		it('gives no link when the session ended while the link was asked for', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			await manager.start(scope);
			provider.getLiveViewUrl.mockImplementation(async () => {
				await manager.release('thread-1');
				return 'https://live.test/sess-1';
			});

			expect(await manager.getLiveView('thread-1', 'user-1')).toEqual({ status: 'starting' });
		});

		it('gives no link when the connection closed while the link was asked for', async () => {
			const { toolkit, connection } = fakeToolkit();
			createBrowserTools.mockReturnValue(toolkit);
			await manager.start(scope);
			provider.getLiveViewUrl.mockImplementation(async () => {
				connection.isConnected = false;
				return 'https://live.test/sess-1';
			});

			expect(await manager.getLiveView('thread-1', 'user-1')).toEqual({
				status: 'closed',
				reason: 'connectionLost',
			});
		});

		it('asks the client to try again, and keeps the link out of the log, when the provider fails', async () => {
			createBrowserTools.mockReturnValue(fakeToolkit().toolkit);
			await manager.start(scope);
			provider.getLiveViewUrl.mockRejectedValue(new Error('failed: https://live.test/secret'));

			expect(await manager.getLiveView('thread-1', 'user-1')).toEqual({ status: 'starting' });
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to get the live view of a cloud browser session',
				{
					threadId: 'thread-1',
					sessionId: 'sess-1',
					errorName: 'Error',
				},
			);
		});
	});

	it('does not close the next session of a thread when a tool call ends after its run released the session', async () => {
		const first = fakeToolkit();
		const second = fakeToolkit();
		createBrowserTools.mockReturnValueOnce(first.toolkit).mockReturnValue(second.toolkit);
		await manager.start(scope);
		let finishCall = () => {};
		const call = manager.use(
			'thread-1',
			async () => await new Promise<void>((resolve) => (finishCall = resolve)),
		);

		await manager.release('thread-1');
		await manager.start(scope);
		// A call that keeps running holds the new session open past the idle time.
		void manager.use('thread-1', async () => await new Promise<void>(() => {}));
		finishCall();
		await call;
		await vi.advanceTimersByTimeAsync(2 * IDLE_MS);

		expect(first.connection.disconnect).toHaveBeenCalledTimes(1);
		expect(second.connection.disconnect).not.toHaveBeenCalled();
	});

	it('does not close the next session of a thread when the connection of the old one drops during a start', async () => {
		const first = fakeToolkit();
		const second = fakeToolkit();
		createBrowserTools.mockReturnValueOnce(first.toolkit).mockReturnValue(second.toolkit);
		await manager.start(scope);

		// The new start is queued before the drop, so its release of the old session waits behind it.
		const starting = manager.start(scope);
		first.drop();
		await starting;
		await vi.advanceTimersByTimeAsync(0);

		expect(second.connection.disconnect).not.toHaveBeenCalled();
		expect(await toolkitOf('thread-1')).toBe(second.toolkit);
		expect(manager.closedReason('thread-1')).toBeUndefined();
	});

	it('releases the sessions of all threads on shutdown', async () => {
		const first = fakeToolkit();
		const second = fakeToolkit();
		createBrowserTools.mockReturnValueOnce(first.toolkit).mockReturnValueOnce(second.toolkit);
		const otherScope = { ...scope, threadId: 'thread-2' };
		await manager.start(scope);
		await manager.start(otherScope);

		await manager.shutdown();

		expect(first.connection.disconnect).toHaveBeenCalledTimes(1);
		expect(second.connection.disconnect).toHaveBeenCalledTimes(1);
		expect(provider.releaseSession).toHaveBeenCalledWith(scope, 'sess-1');
		expect(provider.releaseSession).toHaveBeenCalledWith(otherScope, 'sess-2');
	});

	it('releases on shutdown a session whose start is still in progress', async () => {
		const { toolkit, connection } = fakeToolkit();
		createBrowserTools.mockReturnValue(toolkit);
		let finishCreate = () => {};
		provider.createSession.mockImplementationOnce(
			async () =>
				await new Promise((resolve) => {
					finishCreate = () =>
						resolve({
							session: { id: 'sess-1', regionId: 'us-east-1' },
							connectUrl: 'wss://connect.test/sess-1?signingKey=secret',
						});
				}),
		);
		const starting = manager.start(scope);
		await vi.advanceTimersByTimeAsync(0);

		const shuttingDown = manager.shutdown();
		finishCreate();
		await Promise.all([starting, shuttingDown]);

		expect(connection.disconnect).toHaveBeenCalledTimes(1);
		expect(provider.releaseSession).toHaveBeenCalledWith(scope, 'sess-1');
		expect(await toolkitOf('thread-1')).toBeUndefined();
	});
});

describe('safeErrorDetails', () => {
	it('gives only the class of an error that is not a gateway error', () => {
		expect(safeErrorDetails(new Error('wss://connect.test/sess-1?signingKey=secret'))).toEqual({
			errorName: 'Error',
		});
	});

	it('gives the status code and the error of the gateway, and no other detail', () => {
		const error = new OperationalError('wss://connect.test/sess-1?signingKey=secret', {
			extra: {
				statusCode: 402,
				gatewayErrorType: 'insufficient_credits',
				gatewayErrorMessage: 'Not enough credits',
				connectUrl: 'wss://connect.test/sess-1?signingKey=secret',
			},
		});

		expect(safeErrorDetails(error)).toEqual({
			errorName: 'OperationalError',
			statusCode: 402,
			gatewayErrorType: 'insufficient_credits',
			gatewayErrorMessage: 'Not enough credits',
		});
	});

	it('leaves out gateway details of the wrong type', () => {
		const error = new OperationalError('failed', {
			extra: {
				statusCode: '402',
				gatewayErrorType: { url: 'wss://connect.test' },
				gatewayErrorMessage: 500,
			},
		});

		expect(safeErrorDetails(error)).toEqual({ errorName: 'OperationalError' });
	});
});
