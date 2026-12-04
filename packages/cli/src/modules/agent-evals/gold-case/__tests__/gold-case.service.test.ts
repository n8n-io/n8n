import type { User } from '@n8n/db';
import { BadRequestError, NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { AgentExecutionService } from '@/modules/agents/agent-execution.service';

import { GoldCaseService } from '../gold-case.service';
import type { AgentRepository } from '@/modules/agents/repositories/agent.repository';

import type { GoldCaseRepository, GoldCaseRow } from '../../repositories/gold-case.repository';

const user = mock<User>({ id: 'user-1' });

const execution = (userMessage: string | null, status: 'success' | 'error' = 'success') => ({
	id: `e-${String(userMessage)}`,
	status,
	userMessage,
	model: null,
	duration: 0,
	totalTokens: null,
	error: null,
	timeline: null,
	inputMessageIds: [],
	inputMessages: [],
});

const detail = (executions: Array<ReturnType<typeof execution>>) => ({
	thread: {
		id: 'thread-1',
		agentId: 'agent-1',
		agentName: 'Agent',
		title: null,
		sessionNumber: 1,
		createdAt: new Date(0),
		updatedAt: new Date(0),
	},
	executions,
});

const goldRow = (overrides: Partial<GoldCaseRow> = {}) =>
	({
		id: 'case-1',
		agentId: 'agent-1',
		threadId: 'thread-1',
		state: 'gold',
		userMessages: ['Where is my order?'],
		goal: null,
		createdBy: 'user-1',
		...overrides,
	}) as GoldCaseRow;

describe('GoldCaseService', () => {
	const repository = mock<GoldCaseRepository>();
	const agents = mock<AgentRepository>();
	const getThreadDetail = vi.fn();
	const executionService = { getThreadDetail } as unknown as AgentExecutionService;
	const service = () => new GoldCaseService(repository, executionService, agents);

	beforeEach(() => {
		agents.existsByIdAndProjectId.mockResolvedValue(true);
		vi.clearAllMocks();
		repository.findByThread.mockResolvedValue(null);
		repository.upsert.mockImplementation(async (input) => goldRow(input));
		getThreadDetail.mockResolvedValue(detail([execution('Where is my order?')]));
	});

	it('stores the user messages of the session when it becomes a gold case', async () => {
		getThreadDetail.mockResolvedValue(detail([execution('First'), execution('Second')]));

		const result = await service().setState(user, 'project-1', 'agent-1', 'thread-1', 'gold');

		expect(result).toEqual({ state: 'gold' });
		expect(getThreadDetail).toHaveBeenCalledWith('thread-1', 'project-1', 'agent-1', 'user-1');
		expect(repository.upsert).toHaveBeenCalledWith({
			agentId: 'agent-1',
			threadId: 'thread-1',
			state: 'gold',
			userMessages: ['First', 'Second'],
			createdBy: 'user-1',
		});
	});

	it('refuses a session that does not exist', async () => {
		getThreadDetail.mockResolvedValue(null);

		await expect(
			service().setState(user, 'project-1', 'agent-1', 'thread-1', 'gold'),
		).rejects.toThrow(NotFoundError);
		expect(repository.upsert).not.toHaveBeenCalled();
	});

	it.each(['gold', 'rejected'] as const)(
		'refuses to mark a failed session as %s',
		async (state) => {
			getThreadDetail.mockResolvedValue(detail([execution('Hi'), execution('Again', 'error')]));

			await expect(
				service().setState(user, 'project-1', 'agent-1', 'thread-1', state),
			).rejects.toThrow(BadRequestError);
			expect(repository.upsert).not.toHaveBeenCalled();
		},
	);

	it('refuses a session without a user message', async () => {
		getThreadDetail.mockResolvedValue(detail([execution(null)]));

		await expect(
			service().setState(user, 'project-1', 'agent-1', 'thread-1', 'gold'),
		).rejects.toThrow(BadRequestError);
	});

	it('keeps the stored messages when the user removes a gold case', async () => {
		repository.findByThread.mockResolvedValue(goldRow({ userMessages: ['Stored message'] }));
		getThreadDetail.mockResolvedValue(detail([execution('Newer message')]));

		const result = await service().setState(user, 'project-1', 'agent-1', 'thread-1', 'rejected');

		expect(result).toEqual({ state: 'rejected' });
		expect(repository.upsert).toHaveBeenCalledWith(
			expect.objectContaining({ state: 'rejected', userMessages: ['Stored message'] }),
		);
	});

	it('takes the messages of the session when a session with no row is rejected', async () => {
		await service().setState(user, 'project-1', 'agent-1', 'thread-1', 'rejected');

		expect(repository.upsert).toHaveBeenCalledWith(
			expect.objectContaining({ state: 'rejected', userMessages: ['Where is my order?'] }),
		);
	});

	it('removes the row for empty, also when the session is gone or failed', async () => {
		getThreadDetail.mockResolvedValue(null);

		const result = await service().setState(user, 'project-1', 'agent-1', 'thread-1', 'empty');

		expect(result).toEqual({ state: 'empty' });
		expect(repository.remove).toHaveBeenCalledWith('agent-1', 'thread-1');
		expect(repository.upsert).not.toHaveBeenCalled();
	});

	it.each(['gold', 'rejected', 'empty'] as const)(
		'refuses an agent of another project for %s, and touches nothing',
		async (state) => {
			agents.existsByIdAndProjectId.mockResolvedValue(false);

			await expect(
				service().setState(user, 'project-1', 'agent-1', 'thread-1', state),
			).rejects.toThrow(NotFoundError);

			expect(agents.existsByIdAndProjectId).toHaveBeenCalledWith('agent-1', 'project-1');
			expect(getThreadDetail).not.toHaveBeenCalled();
			expect(repository.upsert).not.toHaveBeenCalled();
			expect(repository.remove).not.toHaveBeenCalled();
		},
	);

	it('refuses to list the gold cases of an agent of another project', async () => {
		agents.existsByIdAndProjectId.mockResolvedValue(false);

		await expect(service().list('project-1', 'agent-1')).rejects.toThrow(NotFoundError);

		expect(repository.listByAgent).not.toHaveBeenCalled();
	});

	it('lists the gold cases of an agent with the first message cut to 140 characters', async () => {
		repository.listByAgent.mockResolvedValue([
			goldRow({ id: 'a', threadId: 't-a', state: 'gold', userMessages: ['x'.repeat(300)] }),
			goldRow({ id: 'b', threadId: 't-b', state: 'rejected', userMessages: [] }),
		]);

		const list = await service().list('project-1', 'agent-1');

		expect(list).toEqual([
			{ id: 'a', threadId: 't-a', state: 'gold', firstUserMessage: `${'x'.repeat(140)}...` },
			{ id: 'b', threadId: 't-b', state: 'rejected', firstUserMessage: '' },
		]);
	});
});
