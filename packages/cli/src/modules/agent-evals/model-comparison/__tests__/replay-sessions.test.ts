import type { Logger } from '@n8n/backend-common';
import { ConflictError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { AgentExecutionService } from '@/modules/agents/agent-execution.service';
import type { AgentExecutionThread } from '@/modules/agents/entities/agent-execution-thread.entity';
import type { AgentExecutionThreadRepository } from '@/modules/agents/repositories/agent-execution-thread.repository';

import { ReplaySessions } from '../replay-sessions';

const session = (id: string, overrides: Partial<AgentExecutionThread> = {}) =>
	({
		id,
		projectId: 'project-1',
		agentId: 'agent-1',
		ownerId: 'user-1',
		isReplay: true,
		...overrides,
	}) as AgentExecutionThread;

describe('ReplaySessions', () => {
	const logger = mock<Logger>();
	const threads = mock<AgentExecutionThreadRepository>();
	const executionService = mock<AgentExecutionService>();
	const replaySessions = () => new ReplaySessions(logger, threads, executionService);

	beforeEach(() => {
		vi.clearAllMocks();
		executionService.deleteThread.mockResolvedValue(true);
	});

	it('deletes each replay session once, as its owner', async () => {
		threads.findManyByIds.mockResolvedValue([session('s1'), session('s2', { ownerId: 'user-2' })]);

		await replaySessions().delete('project-1', 'agent-1', ['s1', null, 's2', 's1']);

		expect(threads.findManyByIds).toHaveBeenCalledWith(['s1', 's2']);
		expect(executionService.deleteThread.mock.calls).toEqual([
			['project-1', 'agent-1', 's1', 'user-1'],
			['project-1', 'agent-1', 's2', 'user-2'],
		]);
	});

	it('keeps a session that is not a replay of this agent, or that has no owner', async () => {
		threads.findManyByIds.mockResolvedValue([
			session('chat', { isReplay: false }),
			session('other-agent', { agentId: 'agent-2' }),
			session('other-project', { projectId: 'project-2' }),
			session('no-owner', { ownerId: null }),
		]);

		await replaySessions().delete('project-1', 'agent-1', [
			'chat',
			'other-agent',
			'other-project',
			'no-owner',
		]);

		expect(executionService.deleteThread).not.toHaveBeenCalled();
	});

	it('goes on after a session that cannot be deleted, and never rejects', async () => {
		threads.findManyByIds.mockResolvedValue([session('busy'), session('s2')]);
		executionService.deleteThread.mockRejectedValueOnce(new ConflictError('busy'));

		await replaySessions().delete('project-1', 'agent-1', ['busy', 's2']);

		expect(executionService.deleteThread).toHaveBeenCalledTimes(2);
		expect(logger.warn).toHaveBeenCalledTimes(1);

		threads.findManyByIds.mockRejectedValue(new Error('db down'));
		await expect(replaySessions().delete('project-1', 'agent-1', ['s1'])).resolves.toBeUndefined();
	});

	it('reads nothing when there is no session', async () => {
		await replaySessions().delete('project-1', 'agent-1', [null]);

		expect(threads.findManyByIds).not.toHaveBeenCalled();
	});
});
