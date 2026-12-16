import type { Logger } from '@n8n/backend-common';
import { OperationalError, UserError } from '@n8n/errors';
import type { BrowserToolkit } from '@n8n/mcp-browser';
import { mock } from 'vitest-mock-extended';

import type { AiGatewayCloudBrowserSessionProvider } from '../ai-gateway-cloud-browser-session-provider';
import { CloudBrowserSessionManager, safeErrorDetails } from '../cloud-browser-session-manager';
import type { CloudBrowserSessionScope } from '../cloud-browser-session-provider';
import { EventService } from '@n8n/backend-services';

const createBrowserTools = vi.fn();
vi.mock('@n8n/mcp-browser', () => ({
	createBrowserTools: (...args: unknown[]) => createBrowserTools(...args),
}));

const IDLE_MS = 15 * 60 * 1000;

/** A toolkit whose connection can connect, drop and disconnect. */
function fakeToolkit() {
	const adapter: { onDisconnect?: (reason: string) => void } = {};
	const connection = {
		isConnected: false,
		connect: vi.fn(async () => {
			connection.isConnected = true;
		}),
		disconnect: vi.fn(async () => {
			connection.isConnected = false;
		}),
		getConnection: () => ({ adapter }),
	};
	const toolkit = { tools: [], connection } as unknown as BrowserToolkit;
	/** The browser closed the connection. */
	const drop = () => {
		connection.isConnected = false;
		adapter.onDisconnect?.('closed');
	};
	return { toolkit, connection, drop };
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
		manager = new CloudBrowserSessionManager(provider, eventService, logger);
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
