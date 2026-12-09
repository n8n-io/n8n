import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import Redis from 'ioredis';

import { RedisClientService } from '@/services/redis-client.service';

jest.mock('ioredis', () => {
	const client = () => ({ on: jest.fn() });
	return Object.assign(jest.fn().mockImplementation(client), {
		Cluster: jest.fn().mockImplementation(client),
	});
});

describe('RedisClientService', () => {
	const logger = mockInstance(Logger);
	logger.scoped.mockReturnValue(logger);

	const globalConfig = mockInstance(GlobalConfig, {
		queue: {
			bull: {
				redis: {
					host: 'localhost',
					port: 6379,
					db: 0,
					timeoutThreshold: 10000,
					clusterNodes: '',
					dualStack: false,
				},
			},
		},
	});

	beforeEach(() => {
		jest.clearAllMocks();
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
	});

	it('should set family to 0 when dualStack is enabled', () => {
		globalConfig.queue.bull.redis.dualStack = true;
		try {
			const service = new RedisClientService(logger, globalConfig);
			service.createClient({ type: 'client(bull)' });

			expect(Redis).toHaveBeenCalledWith(expect.objectContaining({ family: 0 }));
		} finally {
			globalConfig.queue.bull.redis.dualStack = false;
		}
	});

	it('should pass protocol 2, family 4 and keepAlive 0 to cluster client redisOptions', () => {
		globalConfig.queue.bull.redis.clusterNodes = 'node1:6379';
		try {
			const service = new RedisClientService(logger, globalConfig);
			service.createClient({ type: 'client(bull)' });

			expect(Redis.Cluster).toHaveBeenCalledWith(
				[{ host: 'node1', port: 6379 }],
				expect.objectContaining({
					redisOptions: expect.objectContaining({ protocol: 2, family: 4, keepAlive: 0 }),
				}),
			);
		} finally {
			globalConfig.queue.bull.redis.clusterNodes = '';
		}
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
});
