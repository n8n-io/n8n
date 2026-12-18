import { EventEmitter } from 'node:events';

import type { ISupplyDataFunctions } from 'n8n-workflow';

const mockCreateClient = vi.fn();

vi.mock('redis', () => ({
	createClient: (...args: unknown[]) => mockCreateClient(...args),
}));

vi.mock('@langchain/redis', () => ({
	RedisChatMessageHistory: class {
		constructor(_config: unknown) {}
	},
}));

vi.mock('@langchain/classic/memory', () => ({
	BufferMemory: class {},
	BufferWindowMemory: class {},
}));

vi.mock('@n8n/ai-utilities', () => ({
	logWrapper: (memory: unknown) => memory,
	getConnectionHintNoticeField: () => ({}),
}));

vi.mock('@utils/helpers', () => ({
	getSessionId: () => 'fixed-session',
	coerceSessionIdToString: () => 'fixed-session',
}));

import { MemoryRedisChat } from './MemoryRedisChat.node';

describe('MemoryRedisChat', () => {
	let mockClient: EventEmitter & {
		isOpen: boolean;
		quit: ReturnType<typeof vi.fn>;
		disconnect: ReturnType<typeof vi.fn>;
	};
	let mockLogger: {
		error: ReturnType<typeof vi.fn>;
		debug: ReturnType<typeof vi.fn>;
	};

	beforeEach(() => {
		vi.clearAllMocks();
		mockClient = Object.assign(new EventEmitter(), {
			isOpen: false,
			quit: vi.fn().mockResolvedValue(undefined),
			disconnect: vi.fn().mockResolvedValue(undefined),
		});
		mockCreateClient.mockReturnValue(mockClient);
		mockLogger = {
			error: vi.fn(),
			debug: vi.fn(),
		};
	});

	function createContext(): ISupplyDataFunctions {
		return {
			getCredentials: vi.fn().mockResolvedValue({
				host: 'localhost',
				port: 6379,
				ssl: false,
				database: 0,
			}),
			getNodeParameter: vi.fn((name: string, _itemIndex: number, fallback?: unknown) => {
				if (name === 'sessionTTL') return 0;
				if (name === 'contextWindowLength') return 5;
				return fallback;
			}),
			getNode: () => ({ typeVersion: 1.6, name: 'Redis Chat Memory' }),
			logger: mockLogger,
		} as unknown as ISupplyDataFunctions;
	}

	it('logs Redis client error events without throwing or calling quit()', async () => {
		const node = new MemoryRedisChat();
		const context = createContext();

		await node.supplyData.call(context, 0);

		const unhandledRejections: unknown[] = [];
		const onUnhandledRejection = (reason: unknown) => {
			unhandledRejections.push(reason);
		};
		process.on('unhandledRejection', onUnhandledRejection);

		try {
			const redisError = new Error('connect ECONNREFUSED 127.0.0.1:6379');
			mockClient.emit('error', redisError);

			await new Promise((resolve) => setTimeout(resolve, 20));

			expect(unhandledRejections).toEqual([]);
			expect(mockClient.quit).not.toHaveBeenCalled();
			expect(mockLogger.error).toHaveBeenCalledWith(
				'Redis Error: connect ECONNREFUSED 127.0.0.1:6379',
				{ error: redisError },
			);
		} finally {
			process.off('unhandledRejection', onUnhandledRejection);
		}
	});

	it('only disconnects an open Redis client in closeFunction', async () => {
		const node = new MemoryRedisChat();
		const context = createContext();

		const supplyData = await node.supplyData.call(context, 0);

		mockClient.isOpen = false;
		mockClient.disconnect.mockRejectedValue(new Error('The client is closed'));
		await supplyData.closeFunction?.();
		expect(mockClient.disconnect).not.toHaveBeenCalled();

		mockClient.isOpen = true;
		mockClient.disconnect.mockResolvedValueOnce(undefined);
		await supplyData.closeFunction?.();
		expect(mockClient.disconnect).toHaveBeenCalledTimes(1);

		const disconnectError = new Error('Socket already closed');
		mockClient.disconnect.mockRejectedValueOnce(disconnectError);
		await supplyData.closeFunction?.();
		expect(mockLogger.debug).toHaveBeenCalledWith('Failed to disconnect Redis client', {
			error: disconnectError,
		});
	});

	it('configures a connect timeout and bounded reconnectStrategy', async () => {
		const node = new MemoryRedisChat();
		const context = createContext();

		await node.supplyData.call(context, 0);

		const options = mockCreateClient.mock.calls[0]?.[0] as {
			socket: {
				connectTimeout?: number;
				reconnectStrategy?: (retries: number, cause: Error) => number | false | Error;
			};
		};
		expect(options.socket.connectTimeout).toBe(10000);
		expect(options.socket.reconnectStrategy).toBeTypeOf('function');

		const strategy = options.socket.reconnectStrategy!;
		expect(strategy(0, new Error('ECONNREFUSED'))).toBe(500);
		expect(strategy(1, new Error('ECONNREFUSED'))).toBe(1000);
		expect(strategy(2, new Error('ECONNREFUSED'))).toBe(2000);
		expect(strategy(3, new Error('ECONNREFUSED'))).toBe(false);

		const authError = new Error('WRONGPASS invalid username-password pair');
		authError.name = 'ErrorReply';
		expect(strategy(0, authError)).toBe(false);
	});
});
