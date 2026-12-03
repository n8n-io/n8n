import Redis from 'ioredis';
import type { Mock } from 'vitest';

import { redisStore } from '../redis.cache-manager';

vi.mock('ioredis', () => {
	const RedisMock = vi.fn().mockImplementation(function () {
		return {};
	});
	const ClusterMock = vi.fn().mockImplementation(function () {
		return {};
	});
	return {
		default: Object.assign(RedisMock, { Cluster: ClusterMock }),
	};
});

describe('redisStore', () => {
	const mockedRedis = Redis as unknown as Mock & { Cluster: Mock };

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('should default standalone client options to protocol 2', async () => {
		await redisStore({ host: 'localhost', port: 6379 });

		expect(mockedRedis).toHaveBeenCalledWith(
			expect.objectContaining({
				host: 'localhost',
				port: 6379,
				protocol: 2,
			}),
		);
	});

	it('should allow standalone callers to override protocol', async () => {
		await redisStore({ host: 'localhost', protocol: 3 });

		expect(mockedRedis).toHaveBeenCalledWith(
			expect.objectContaining({
				host: 'localhost',
				protocol: 3,
			}),
		);
	});

	it('should default cluster redisOptions to protocol 2', async () => {
		const nodes = [{ host: 'node-1', port: 6379 }];
		await redisStore({ clusterConfig: { nodes } });

		expect(mockedRedis.Cluster).toHaveBeenCalledWith(
			nodes,
			expect.objectContaining({
				redisOptions: expect.objectContaining({
					protocol: 2,
				}),
			}),
		);
	});

	it('should preserve cluster redisOptions and allow overriding protocol', async () => {
		const nodes = [{ host: 'node-1', port: 6379 }];
		await redisStore({
			clusterConfig: {
				nodes,
				options: {
					redisOptions: {
						password: 'secret',
						protocol: 3,
					},
				},
			},
		});

		expect(mockedRedis.Cluster).toHaveBeenCalledWith(
			nodes,
			expect.objectContaining({
				redisOptions: expect.objectContaining({
					password: 'secret',
					protocol: 3,
				}),
			}),
		);
	});
});
