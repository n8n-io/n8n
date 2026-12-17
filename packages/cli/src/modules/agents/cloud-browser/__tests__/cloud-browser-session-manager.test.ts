import type { Logger } from '@n8n/backend-common';
import { OperationalError, UserError } from '@n8n/errors';
import type { BrowserToolkit } from '@n8n/mcp-browser';
import { mock } from 'vitest-mock-extended';

import type { AiGatewayCloudBrowserSessionProvider } from '../ai-gateway-cloud-browser-session-provider';
import { CloudBrowserSessionManager, safeErrorDetails } from '../cloud-browser-session-manager';
import type { CloudBrowserSessionScope } from '../cloud-browser-session-provider';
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
	} = { getTargetId: async (pageId) => `target-of-${pageId}` };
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
	return { toolkit, connection, state, drop, changeWindow };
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
