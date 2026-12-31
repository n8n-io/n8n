import type { Logger } from '@n8n/backend-common';
import type { GlobalConfig } from '@n8n/config';
import Redis from 'ioredis';
import { EventEmitter } from 'node:events';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { RedisClientService } from '../redis-client.service';

type EventHandler = (...args: unknown[]) => void;

/**
 * The service disables process exit under test by default. Re-enable it so the
 * cumulative-timeout accounting tests can assert on the exit decision.
 */
const enableExitOnRedisUnreachable = (service: RedisClientService) => {
	(service as unknown as { exitOnRedisUnreachable: boolean }).exitOnRedisUnreachable = true;
};

vi.mock('ioredis', () => {
	const RedisMock = vi.fn().mockImplementation(function () {
		return {
			on: vi.fn(),
		};
	});
	const ClusterMock = vi.fn().mockImplementation(function () {
		return {
			on: vi.fn(),
		};
	});
	return {
		default: Object.assign(RedisMock, { Cluster: ClusterMock }),
	};
});

describe('RedisClientService', () => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);

	const globalConfig = mock<GlobalConfig>({
		queue: {
			bull: {
				redis: {
					host: 'localhost',
					port: 6379,
					db: 0,
					timeoutThreshold: 10000,
					clusterNodes: '',
					dualStack: false,
					keepAlive: undefined,
				},
			},
		},
	});

	const mockedRedis = Redis as unknown as Mock & { Cluster: Mock };

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('should create client with basic options', () => {
		const service = new RedisClientService(logger, globalConfig);
		service.createClient({ type: 'client(bull)' });

		expect(Redis).toHaveBeenCalledWith(
			expect.objectContaining({
				host: 'localhost',
				port: 6379,
				db: 0,
				protocol: 2,
				family: 4,
				keepAlive: 0,
				enableReadyCheck: false,
				maxRetriesPerRequest: null,
			}),
		);

		const callArgs = mockedRedis.mock.calls[0][0];
		expect(callArgs).not.toHaveProperty('keepAliveInterval');
	});

	it('should set family to 0 when dualStack is enabled and 4 when disabled', () => {
		globalConfig.queue.bull.redis.dualStack = true;
		try {
			const service = new RedisClientService(logger, globalConfig);
			service.createClient({ type: 'client(bull)' });

			expect(Redis).toHaveBeenCalledWith(expect.objectContaining({ family: 0 }));

			vi.clearAllMocks();
			globalConfig.queue.bull.redis.dualStack = false;
			service.createClient({ type: 'client(bull)' });

			expect(Redis).toHaveBeenCalledWith(expect.objectContaining({ family: 4 }));
		} finally {
			globalConfig.queue.bull.redis.dualStack = false;
		}
	});

	it('should pass protocol 2 and family 4 to cluster client redisOptions', () => {
		globalConfig.queue.bull.redis.clusterNodes = 'node1:6379,node2:6380';
		try {
			const service = new RedisClientService(logger, globalConfig);
			service.createClient({ type: 'client(bull)' });

			expect(mockedRedis.Cluster).toHaveBeenCalledWith(
				[
					{ host: 'node1', port: 6379 },
					{ host: 'node2', port: 6380 },
				],
				expect.objectContaining({
					redisOptions: expect.objectContaining({
						protocol: 2,
						family: 4,
					}),
				}),
			);
		} finally {
			globalConfig.queue.bull.redis.clusterNodes = '';
		}
	});

	it('should set tls options with servername when tls and serverName are configured', () => {
		globalConfig.queue.bull.redis.tls = true;
		globalConfig.queue.bull.redis.tlsConfig = {
			serverName: 'my-redis.example.com',
			rejectUnauthorized: true,
		};

		const service = new RedisClientService(logger, globalConfig);
		service.createClient({ type: 'client(bull)' });

		expect(Redis).toHaveBeenCalledWith(
			expect.objectContaining({
				tls: { servername: 'my-redis.example.com', rejectUnauthorized: true },
			}),
		);
	});

	it('should set tls options without servername when serverName is empty', () => {
		globalConfig.queue.bull.redis.tls = true;
		globalConfig.queue.bull.redis.tlsConfig = { serverName: '', rejectUnauthorized: true };

		const service = new RedisClientService(logger, globalConfig);
		service.createClient({ type: 'client(bull)' });

		const callArgs = mockedRedis.mock.calls[0][0] as {
			tls: { servername: unknown; rejectUnauthorized: boolean };
		};
		expect(callArgs.tls.servername).toBeUndefined();
		expect(callArgs.tls.rejectUnauthorized).toBe(true);
	});

	it('should pass rejectUnauthorized false when cert validation is disabled', () => {
		globalConfig.queue.bull.redis.tls = true;
		globalConfig.queue.bull.redis.tlsConfig = { serverName: '', rejectUnauthorized: false };

		const service = new RedisClientService(logger, globalConfig);
		service.createClient({ type: 'client(bull)' });

		expect(Redis).toHaveBeenCalledWith(
			expect.objectContaining({
				tls: expect.objectContaining({ rejectUnauthorized: false }),
			}),
		);
	});

	it('should add keepAlive options when configured', () => {
		globalConfig.queue.bull.redis.keepAlive = true;
		globalConfig.queue.bull.redis.keepAliveDelay = 123;
		globalConfig.queue.bull.redis.keepAliveInterval = 456;

		const service = new RedisClientService(logger, globalConfig);
		service.createClient({ type: 'client(bull)' });

		expect(Redis).toHaveBeenCalledWith(
			expect.objectContaining({
				keepAlive: 123,
				keepAliveInterval: 456,
			}),
		);
	});

	it('should set reconnectOnFailover when configured', () => {
		globalConfig.queue.bull.redis.reconnectOnFailover = true;

		const service = new RedisClientService(logger, globalConfig);
		service.createClient({ type: 'client(bull)' });

		expect(Redis).toHaveBeenCalledWith(
			expect.objectContaining({
				reconnectOnError: expect.any(Function),
			}),
		);
	});

	describe('dead connections', () => {
		it.each([
			['bclient(bull)', 30_000, 0],
			['work-queue-consumer(n8n)', undefined, 1],
			['client(bull)', undefined, 1],
			['subscriber(bull)', undefined, 1],
			['cache(n8n)', undefined, 1],
			['publisher(n8n)', undefined, 1],
		] as const)(
			'should give %s a socket timeout of %s and check it %s times in 30 seconds',
			async (type, socketTimeout, checks) => {
				vi.useFakeTimers();
				const ping = vi.fn().mockResolvedValue('PONG');
				mockedRedis.mockImplementationOnce(function () {
					return { on: vi.fn(), status: 'ready', stream: new EventEmitter(), ping };
				});

				new RedisClientService(logger, globalConfig).createClient({ type });
				await vi.advanceTimersByTimeAsync(30_000);
				vi.useRealTimers();

				expect(mockedRedis.mock.calls[0][0].socketTimeout).toBe(socketTimeout);
				expect(ping).toHaveBeenCalledTimes(checks);
			},
		);
	});

	describe('connection recovery', () => {
		it('should set lostConnection synchronously in retryStrategy', () => {
			const service = new RedisClientService(logger, globalConfig);
			service.createClient({ type: 'client(bull)' });

			expect(service.isConnected()).toBe(true);

			const callArgs = mockedRedis.mock.calls[0][0];
			const retryStrategy = callArgs.retryStrategy as () => number;

			retryStrategy();

			expect(service.isConnected()).toBe(false);
		});

		it('should recover when ready fires after retryStrategy', () => {
			const service = new RedisClientService(logger, globalConfig);
			service.createClient({ type: 'client(bull)' });

			const mockClient = mockedRedis.mock.results[0].value;
			const handlers = new Map<string, EventHandler>();
			vi.mocked(mockClient.on).mock.calls.forEach(([event, handler]: [string, EventHandler]) => {
				handlers.set(event, handler);
			});

			const callArgs = mockedRedis.mock.calls[0][0];
			const retryStrategy = callArgs.retryStrategy as () => number;

			retryStrategy();
			expect(service.isConnected()).toBe(false);

			handlers.get('ready')!();
			expect(service.isConnected()).toBe(true);
		});

		it("should not reset another client's retry state when one client recovers", () => {
			const T0 = 1_700_000_000_000;
			const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(T0);
			const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

			const service = new RedisClientService(logger, globalConfig);
			enableExitOnRedisUnreachable(service);
			service.createClient({ type: 'client(bull)' });
			service.createClient({ type: 'subscriber(bull)' });

			const retryA = mockedRedis.mock.calls[0][0].retryStrategy as () => number;

			const mockClientB = mockedRedis.mock.results[1].value;
			const handlersB = new Map<string, EventHandler>();
			vi.mocked(mockClientB.on).mock.calls.forEach(([event, handler]: [string, EventHandler]) => {
				handlersB.set(event, handler);
			});

			// Client A retries, building up cumulative timeout.
			dateNowSpy.mockReturnValue(T0 + 1_000);
			retryA();
			dateNowSpy.mockReturnValue(T0 + 2_000);
			retryA();
			dateNowSpy.mockReturnValue(T0 + 3_000);
			retryA();

			// Client B reconnects. Must not affect Client A's retry state.
			dateNowSpy.mockReturnValue(T0 + 4_000);
			handlersB.get('ready')!();

			// Client A continues failing past the threshold. Should still exit.
			dateNowSpy.mockReturnValue(T0 + 12_001);
			retryA();

			expect(exitSpy).toHaveBeenCalledWith(1);

			dateNowSpy.mockRestore();
			exitSpy.mockRestore();
		});

		it("should reset each client's retry state on its own ready, regardless of aggregate state", () => {
			const T0 = 1_700_000_000_000;
			const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(T0);
			const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

			const service = new RedisClientService(logger, globalConfig);
			enableExitOnRedisUnreachable(service);
			service.createClient({ type: 'client(bull)' });
			service.createClient({ type: 'subscriber(bull)' });

			const retryA = mockedRedis.mock.calls[0][0].retryStrategy as () => number;
			const retryB = mockedRedis.mock.calls[1][0].retryStrategy as () => number;

			const handlersA = new Map<string, EventHandler>();
			vi.mocked(mockedRedis.mock.results[0].value.on).mock.calls.forEach(
				([event, handler]: [string, EventHandler]) => {
					handlersA.set(event, handler);
				},
			);
			const handlersB = new Map<string, EventHandler>();
			vi.mocked(mockedRedis.mock.results[1].value.on).mock.calls.forEach(
				([event, handler]: [string, EventHandler]) => {
					handlersB.set(event, handler);
				},
			);

			// Both clients enter retry. B accumulates state.
			dateNowSpy.mockReturnValue(T0 + 1_000);
			retryA();
			retryB();
			dateNowSpy.mockReturnValue(T0 + 2_000);
			retryB();

			// A recovers first — flips lostConnection to false.
			dateNowSpy.mockReturnValue(T0 + 3_000);
			handlersA.get('ready')!();

			// B recovers. Per-client reset must run even though lostConnection is already false.
			dateNowSpy.mockReturnValue(T0 + 4_000);
			handlersB.get('ready')!();

			// B disconnects again at 15s. Without per-client reset, B carries stale state from
			// window 1, the 13s healthy interval gets billed to cumulative, and the process exits.
			dateNowSpy.mockReturnValue(T0 + 15_000);
			retryB();

			expect(exitSpy).not.toHaveBeenCalled();

			dateNowSpy.mockRestore();
			exitSpy.mockRestore();
		});

		it('should not exit when a new disconnect occurs after recovery within the reset window', () => {
			const T0 = 1_700_000_000_000;
			const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(T0);
			const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

			const service = new RedisClientService(logger, globalConfig);
			enableExitOnRedisUnreachable(service);
			service.createClient({ type: 'client(bull)' });

			const mockClient = mockedRedis.mock.results[0].value;
			const handlers = new Map<string, EventHandler>();
			vi.mocked(mockClient.on).mock.calls.forEach(([event, handler]: [string, EventHandler]) => {
				handlers.set(event, handler);
			});

			const callArgs = mockedRedis.mock.calls[0][0];
			const retryStrategy = callArgs.retryStrategy as () => number;

			// Disconnect window 1: drop at 10s, retry fails at 11s, recover at 12s
			dateNowSpy.mockReturnValue(T0 + 10_000);
			retryStrategy();
			dateNowSpy.mockReturnValue(T0 + 11_000);
			retryStrategy();
			dateNowSpy.mockReturnValue(T0 + 12_000);
			handlers.get('ready')!();

			// Disconnect window 2: drop at 25s, within 30s of the last failed retry.
			dateNowSpy.mockReturnValue(T0 + 25_000);
			retryStrategy();

			expect(exitSpy).not.toHaveBeenCalled();

			dateNowSpy.mockRestore();
			exitSpy.mockRestore();
		});

		it('should not exit the process under test even when the timeout is exceeded', () => {
			const T0 = 1_700_000_000_000;
			const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(T0);
			const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

			// No enableExitOnRedisUnreachable() — exercise the default test behaviour.
			const service = new RedisClientService(logger, globalConfig);
			service.createClient({ type: 'client(bull)' });

			const retryStrategy = mockedRedis.mock.calls[0][0].retryStrategy as () => number;

			// Fail continuously well past the timeout threshold.
			dateNowSpy.mockReturnValue(T0 + 1_000);
			retryStrategy();
			dateNowSpy.mockReturnValue(T0 + 12_001);
			retryStrategy();

			expect(exitSpy).not.toHaveBeenCalled();

			dateNowSpy.mockRestore();
			exitSpy.mockRestore();
		});

		it('should not exit the process for a client created with exitOnUnreachable false', () => {
			const T0 = 1_700_000_000_000;
			const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(T0);
			const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

			const service = new RedisClientService(logger, globalConfig);
			enableExitOnRedisUnreachable(service);
			service.createClient({ type: 'subscriber(n8n)', exitOnUnreachable: false });
			service.createClient({ type: 'client(bull)' });

			const retryBestEffort = mockedRedis.mock.calls[0][0].retryStrategy as () => number;
			const retryDefault = mockedRedis.mock.calls[1][0].retryStrategy as () => number;

			dateNowSpy.mockReturnValue(T0 + 1_000);
			expect(retryBestEffort()).toBe(1000);
			dateNowSpy.mockReturnValue(T0 + 12_001);
			expect(retryBestEffort()).toBe(1000);

			expect(exitSpy).not.toHaveBeenCalled();

			// Other clients still exit past the timeout.
			dateNowSpy.mockReturnValue(T0 + 13_000);
			retryDefault();
			dateNowSpy.mockReturnValue(T0 + 24_001);
			retryDefault();

			expect(exitSpy).toHaveBeenCalledWith(1);

			dateNowSpy.mockRestore();
			exitSpy.mockRestore();
		});
	});
});
