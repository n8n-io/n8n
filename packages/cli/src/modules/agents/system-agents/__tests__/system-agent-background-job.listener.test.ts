import type { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { mock } from 'vitest-mock-extended';

import type { AgentBackgroundJob } from '../../entities/agent-background-job.entity';
import type { AgentBackgroundJobRepository } from '../../repositories/agent-background-job.repository';
import { SystemAgentBackgroundJobListener } from '../system-agent-background-job.listener';
import { SystemAgentRegistry } from '../system-agent-registry';
import type { SystemAgentProvider } from '../system-agent.types';

function makeJob(overrides: Partial<AgentBackgroundJob> = {}): AgentBackgroundJob {
	return {
		id: 'job-1',
		kind: 'subagent',
		status: 'completed',
		parentAgentId: 'system-agent-1',
		parentThreadId: 'thread-1',
		parentResourceId: 'system-chat:user-1',
		...overrides,
	} as AgentBackgroundJob;
}

describe('SystemAgentBackgroundJobListener', () => {
	function setup() {
		const eventService = new EventService();
		const jobRepository = mock<AgentBackgroundJobRepository>();
		const systemAgents = new SystemAgentRegistry();
		const logger = mock<Logger>();
		logger.scoped.mockReturnValue(logger);
		const onBackgroundJobEnded = vi.fn<NonNullable<SystemAgentProvider['onBackgroundJobEnded']>>();
		systemAgents.register(
			mock<SystemAgentProvider>({ agentId: 'system-agent-1', onBackgroundJobEnded }),
		);
		new SystemAgentBackgroundJobListener(eventService, jobRepository, systemAgents, logger).init();

		const emitJobEnded = async (jobId: string) => {
			eventService.emit('agent-background-job-ended', { jobId });
			// Nobody awaits the handler, so wait until its promises settle.
			await new Promise(setImmediate);
		};

		return { jobRepository, systemAgents, logger, onBackgroundJobEnded, emitJobEnded };
	}

	it('gives the ended job, its user and its thread to the system agent that started it', async () => {
		const { jobRepository, onBackgroundJobEnded, emitJobEnded } = setup();
		const job = makeJob();
		jobRepository.findById.mockResolvedValue(job);

		await emitJobEnded('job-1');

		expect(jobRepository.findById).toHaveBeenCalledWith('job-1', {});
		expect(onBackgroundJobEnded.mock.calls).toEqual([
			[{ userId: 'user-1', threadId: 'thread-1' }, job],
		]);
	});

	it('tells only the system agent that started the job', async () => {
		const { jobRepository, systemAgents, onBackgroundJobEnded, emitJobEnded } = setup();
		const otherHook = vi.fn<NonNullable<SystemAgentProvider['onBackgroundJobEnded']>>();
		systemAgents.register(
			mock<SystemAgentProvider>({ agentId: 'system-agent-2', onBackgroundJobEnded: otherHook }),
		);
		const job = makeJob({ parentAgentId: 'system-agent-2' });
		jobRepository.findById.mockResolvedValue(job);

		await emitJobEnded('job-1');

		expect(otherHook.mock.calls).toEqual([[{ userId: 'user-1', threadId: 'thread-1' }, job]]);
		expect(onBackgroundJobEnded).not.toHaveBeenCalled();
	});

	it.each([
		['the job is not found', null],
		['the parent agent is not a system agent', makeJob({ parentAgentId: 'agent-of-a-user' })],
		['the job is not in a system chat', makeJob({ parentResourceId: 'draft-chat:user-1' })],
		['the resource id has no user id', makeJob({ parentResourceId: 'system-chat:' })],
	])('tells no system agent when %s', async (_case, job) => {
		const { jobRepository, logger, onBackgroundJobEnded, emitJobEnded } = setup();
		jobRepository.findById.mockResolvedValue(job);

		await emitJobEnded('job-1');

		expect(onBackgroundJobEnded).not.toHaveBeenCalled();
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('does nothing when the system agent does not listen for ended jobs', async () => {
		const { jobRepository, systemAgents, logger, onBackgroundJobEnded, emitJobEnded } = setup();
		systemAgents.register({ agentId: 'system-agent-2' } as SystemAgentProvider);
		jobRepository.findById.mockResolvedValue(makeJob({ parentAgentId: 'system-agent-2' }));

		await emitJobEnded('job-1');

		expect(onBackgroundJobEnded).not.toHaveBeenCalled();
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('logs a warning and does not throw when the job cannot be read', async () => {
		const { jobRepository, logger, onBackgroundJobEnded, emitJobEnded } = setup();
		const error = new Error('db down');
		jobRepository.findById.mockRejectedValue(error);

		await expect(emitJobEnded('job-1')).resolves.toBeUndefined();

		expect(logger.warn).toHaveBeenCalledWith('Failed to report the end of a background job', {
			jobId: 'job-1',
			error,
		});
		expect(onBackgroundJobEnded).not.toHaveBeenCalled();
	});

	it('logs a warning and does not throw when the system agent throws', async () => {
		const { jobRepository, logger, onBackgroundJobEnded, emitJobEnded } = setup();
		const error = new Error('telemetry failed');
		jobRepository.findById.mockResolvedValue(makeJob());
		onBackgroundJobEnded.mockImplementation(() => {
			throw error;
		});

		await expect(emitJobEnded('job-1')).resolves.toBeUndefined();

		expect(logger.warn).toHaveBeenCalledWith('Failed to report the end of a background job', {
			jobId: 'job-1',
			error,
		});
	});
});
