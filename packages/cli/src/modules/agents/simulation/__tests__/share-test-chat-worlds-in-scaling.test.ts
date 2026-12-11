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
} from '../redis-simulation-world-store';
import { SimulationSessionService } from '../simulation-session.service';

describe('shareTestChatWorldsInScaling', () => {
	const sessions = mock<SimulationSessionService>();
	const redis = mock<RedisClientService>();
	const liveness = mock<AgentExecutionLiveness>();

	beforeEach(() => {
		vi.clearAllMocks();
		redis.toValidPrefix.mockImplementation((prefix) => prefix);
		redis.createClient.mockReturnValue(mock<Redis>());
		Container.set(SimulationSessionService, sessions);
		Container.set(RedisClientService, redis);
		Container.set(AgentExecutionLiveness, liveness);
		Container.set(GlobalConfig, mock<GlobalConfig>({ redis: { prefix: 'n8n' } }));
		Container.set(Logger, mock<Logger>());
	});

	it('should save the worlds in Redis on a main in queue mode or multi-main', () => {
		Container.set(InstanceSettings, mock<InstanceSettings>({ instanceType: 'main' }));
		liveness.isSingleProcess.mockReturnValue(false);

		expect(shareTestChatWorldsInScaling()).toBe(true);

		expect(redis.createClient).toHaveBeenCalledWith({ type: 'cache(n8n)' });
		expect(sessions.useWorldStore).toHaveBeenCalledWith(expect.any(RedisSimulationWorldStore));
	});

	it('should keep the worlds in memory on a single main', () => {
		Container.set(InstanceSettings, mock<InstanceSettings>({ instanceType: 'main' }));
		liveness.isSingleProcess.mockReturnValue(true);

		expect(shareTestChatWorldsInScaling()).toBe(false);

		expect(redis.createClient).not.toHaveBeenCalled();
		expect(sessions.useWorldStore).not.toHaveBeenCalled();
	});

	it('should not connect a worker, which runs no test chat', () => {
		Container.set(InstanceSettings, mock<InstanceSettings>({ instanceType: 'worker' }));
		liveness.isSingleProcess.mockReturnValue(false);

		expect(shareTestChatWorldsInScaling()).toBe(false);

		expect(redis.createClient).not.toHaveBeenCalled();
	});
});
