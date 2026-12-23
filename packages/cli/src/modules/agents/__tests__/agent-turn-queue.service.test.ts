import { mockLogger } from '@n8n/backend-test-utils';
import type { GlobalConfig } from '@n8n/config';
import type Bull from 'bull';
import { mock } from 'vitest-mock-extended';

import { AgentTurnQueue, type AgentTurnJobHandlers } from '../queue/agent-turn-queue.service';

type JobHandler = (job: Partial<Bull.Job>) => Promise<void>;

function setup() {
	let processJob!: JobHandler;
	const bull = {
		add: vi.fn(async () => ({})),
		pause: vi.fn(async () => {}),
		process: vi.fn((_name: string, _concurrency: number, handler: JobHandler) => {
			processJob = handler;
		}),
	};
	const turnQueue = new AgentTurnQueue(mock<GlobalConfig>(), mockLogger());
	// `init` opens a Bull queue on Redis. Hand the service a fake one instead.
	Object.assign(turnQueue, { queue: bull });
	const handlers = mock<AgentTurnJobHandlers>();
	turnQueue.process(5, handlers);
	return {
		turnQueue,
		bull,
		handlers,
		processJob: async (job: Partial<Bull.Job>) => await processJob(job),
	};
}

describe('AgentTurnQueue', () => {
	it('runs drain jobs', async () => {
		const { handlers, processJob } = setup();

		await processJob({ name: 'drain', data: { threadId: 'thread-1' }, opts: {} });

		expect(handlers.drain).toHaveBeenCalledWith({ threadId: 'thread-1' });
	});

	it('leaves a drain job that it takes while it pauses to the leader scan', async () => {
		const { turnQueue, bull, handlers, processJob } = setup();
		await turnQueue.pause();

		await processJob({ name: 'drain', data: { threadId: 'thread-1' }, opts: {} });

		expect(handlers.drain).not.toHaveBeenCalled();
		expect(bull.add).not.toHaveBeenCalled();
	});
});
