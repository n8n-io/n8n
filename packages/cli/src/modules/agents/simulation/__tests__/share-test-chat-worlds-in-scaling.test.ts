import { Logger } from '@n8n/backend-common';
import { RedisClientService } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import type { Redis } from 'ioredis';
import { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { AgentExecutionLiveness } from '../../agent-execution-liveness';
import {
	RedisSimulationWorldStore,
	shareTestChatWorldsInScaling,
	TestChatWorldRedisConnection,
} from '../redis-simulation-world-store';
import { SimulationSessionService } from '../simulation-session.service';

describe('shareTestChatWorldsInScaling', () => {
	const sessions = mock<SimulationSessionService>();
	const redis = mock<RedisClientService>();
	const liveness = mock<AgentExecutionLiveness>();

	const client = mock<Redis>();

	beforeEach(() => {
		vi.clearAllMocks();
		redis.createClient.mockReturnValue(client);
		Container.set(TestChatWorldRedisConnection, new TestChatWorldRedisConnection(redis));
		Container.set(SimulationSessionService, sessions);
		Container.set(RedisClientService, redis);
		Container.set(AgentExecutionLiveness, liveness);
		Container.set(GlobalConfig, mock<GlobalConfig>({ redis: { prefix: 'n8n' } }));
		Container.set(Logger, mock<Logger>());
	});

	it('saves the worlds in Redis on a main in queue mode or multi-main', () => {
		Container.set(InstanceSettings, mock<InstanceSettings>({ instanceType: 'main' }));
		liveness.isSingleProcess.mockReturnValue(false);

		expect(shareTestChatWorldsInScaling()).toBe(true);

		expect(redis.createClient).toHaveBeenCalledWith({ type: 'cache(n8n)' });
		const [store] = sessions.useWorldStore.mock.calls[0];
		expect(store).toBeInstanceOf(RedisSimulationWorldStore);
		expect((store as RedisSimulationWorldStore).worldKey('u:p:a:t')).toBe(
			'n8n:agent-test-world:{u:p:a:t}',
		);
	});

	it('reuses one Redis client and closes it on shutdown', () => {
		Container.set(InstanceSettings, mock<InstanceSettings>({ instanceType: 'main' }));
		liveness.isSingleProcess.mockReturnValue(false);

		shareTestChatWorldsInScaling();
		const connection = Container.get(TestChatWorldRedisConnection);
		expect(connection.open()).toBe(client);
		expect(redis.createClient).toHaveBeenCalledTimes(1);

		connection.close();

		expect(client.disconnect).toHaveBeenCalledTimes(1);
	});

	it('closes nothing on shutdown when it never connected', () => {
		Container.get(TestChatWorldRedisConnection).close();

		expect(redis.createClient).not.toHaveBeenCalled();
		expect(client.disconnect).not.toHaveBeenCalled();
	});

	it('keeps the worlds in memory on a single main', () => {
		Container.set(InstanceSettings, mock<InstanceSettings>({ instanceType: 'main' }));
		liveness.isSingleProcess.mockReturnValue(true);

		expect(shareTestChatWorldsInScaling()).toBe(false);

		expect(redis.createClient).not.toHaveBeenCalled();
		expect(sessions.useWorldStore).not.toHaveBeenCalled();
	});

	it('does not connect a worker, which runs no test chat', () => {
		Container.set(InstanceSettings, mock<InstanceSettings>({ instanceType: 'worker' }));
		liveness.isSingleProcess.mockReturnValue(false);

		expect(shareTestChatWorldsInScaling()).toBe(false);

		expect(redis.createClient).not.toHaveBeenCalled();
	});
});
