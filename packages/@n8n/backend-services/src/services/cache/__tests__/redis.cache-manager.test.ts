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

	it('should default standalone client options to protocol 2 and family 4', async () => {
		await redisStore({ host: 'localhost', port: 6379 });

		expect(mockedRedis).toHaveBeenCalledWith(
			expect.objectContaining({
				host: 'localhost',
				port: 6379,
				protocol: 2,
				family: 4,
			}),
		);
	});

	it('should allow standalone callers to override protocol and family', async () => {
		await redisStore({ host: 'localhost', protocol: 3, family: 0 });

		expect(mockedRedis).toHaveBeenCalledWith(
			expect.objectContaining({
				host: 'localhost',
				protocol: 3,
				family: 0,
			}),
		);
	});

	it('should default cluster redisOptions to protocol 2 and family 4', async () => {
		const nodes = [{ host: 'node-1', port: 6379 }];
		await redisStore({ clusterConfig: { nodes } });

		expect(mockedRedis.Cluster).toHaveBeenCalledWith(
			nodes,
			expect.objectContaining({
				redisOptions: expect.objectContaining({
					protocol: 2,
					family: 4,
				}),
			}),
		);
	});

	it('should preserve cluster redisOptions and allow overriding protocol and family', async () => {
		const nodes = [{ host: 'node-1', port: 6379 }];
		await redisStore({
			clusterConfig: {
				nodes,
				options: {
					redisOptions: {
						password: 'secret',
						protocol: 3,
						family: 6,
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
					family: 6,
				}),
			}),
		);
	});
});
