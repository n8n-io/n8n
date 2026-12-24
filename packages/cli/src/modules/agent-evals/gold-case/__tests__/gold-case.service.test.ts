import { Person, type User, type UserRepository } from '@n8n/db';
import { BadRequestError, ConflictError, NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { AgentExecutionService } from '@/modules/agents/agent-execution.service';
import type { AgentExecutionThread } from '@/modules/agents/entities/agent-execution-thread.entity';
import type { AgentExecutionThreadRepository } from '@/modules/agents/repositories/agent-execution-thread.repository';

import { GoldCaseService } from '../gold-case.service';
import { ReadableSessions } from '../readable-sessions';
import type { AgentRepository } from '@/modules/agents/repositories/agent.repository';

import type { GoldCaseRepository, GoldCaseRow } from '../../repositories/gold-case.repository';
import type { ModelComparisonRepository } from '../../repositories/model-comparison.repository';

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
		source: 'manual',
		...overrides,
	}) as GoldCaseRow;

describe('GoldCaseService', () => {
	const repository = mock<GoldCaseRepository>();
	const agents = mock<AgentRepository>();
	const getThreadDetail = vi.fn();
	const executionService = { getThreadDetail } as unknown as AgentExecutionService;
	const threads = mock<AgentExecutionThreadRepository>();
	const comparisons = mock<ModelComparisonRepository>();
	const users = mock<UserRepository>();
	const service = () =>
		new GoldCaseService(
			repository,
			executionService,
			agents,
			new ReadableSessions(threads),
			comparisons,
			users,
		);

	/** A session of agent-1 in project-1. */
	const thread = (id: string, overrides: Partial<AgentExecutionThread> = {}) =>
		({
			id,
			projectId: 'project-1',
			agentId: 'agent-1',
			accessScope: 'project',
			ownerId: null,
			...overrides,
		}) as AgentExecutionThread;

	beforeEach(() => {
		agents.existsByIdAndProjectId.mockResolvedValue(true);
		vi.clearAllMocks();
		repository.findByThread.mockResolvedValue(null);
		comparisons.hasUnfinished.mockResolvedValue(false);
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

	it('refuses a session that a model comparison replayed', async () => {
		const replay = detail([execution('Where is my order?')]);
		getThreadDetail.mockResolvedValue({ ...replay, thread: { ...replay.thread, isReplay: true } });

		await expect(
			service().setState(user, 'project-1', 'agent-1', 'thread-1', 'gold'),
		).rejects.toThrow('A replay of a model comparison cannot be a gold case.');
		expect(repository.upsert).not.toHaveBeenCalled();
	});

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

	it('keeps the row for empty while a comparison of the agent runs: it would delete the recordings', async () => {
		comparisons.hasUnfinished.mockResolvedValue(true);

		await expect(
			service().setState(user, 'project-1', 'agent-1', 'thread-1', 'empty'),
		).rejects.toThrow(ConflictError);

		expect(comparisons.hasUnfinished).toHaveBeenCalledWith('agent-1');
		expect(repository.remove).not.toHaveBeenCalled();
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

		await expect(service().list(user, 'project-1', 'agent-1')).rejects.toThrow(NotFoundError);

		expect(repository.listByAgent).not.toHaveBeenCalled();
	});

	it('lists the gold cases of an agent with the first message cut to 140 characters and the goal when known', async () => {
		repository.listByAgent.mockResolvedValue([
			goldRow({
				id: 'a',
				threadId: 't-a',
				state: 'gold',
				userMessages: ['x'.repeat(300)],
				goal: 'Find the order',
			}),
			goldRow({
				id: 'b',
				threadId: 't-b',
				state: 'rejected',
				userMessages: [],
				goal: null,
				createdBy: 'user-gone',
				source: 'automatic',
			}),
		]);
		threads.findManyByIds.mockResolvedValue([thread('t-a'), thread('t-b')]);
		users.findManyByIds.mockResolvedValue([
			Object.assign(new Person(), {
				id: 'user-1',
				firstName: 'Ada',
				lastName: 'Lovelace',
			}),
		]);

		const list = await service().list(user, 'project-1', 'agent-1');

		expect(list).toEqual([
			{
				id: 'a',
				threadId: 't-a',
				state: 'gold',
				firstUserMessage: `${'x'.repeat(140)}...`,
				goal: 'Find the order',
				createdBy: 'user-1',
				createdByName: 'Ada Lovelace',
				source: 'manual',
			},
			{
				id: 'b',
				threadId: 't-b',
				state: 'rejected',
				firstUserMessage: '',
				goal: null,
				createdBy: 'user-gone',
				createdByName: null,
				source: 'automatic',
			},
		]);
	});

	it('lists only the gold cases whose session the user can read', async () => {
		repository.listByAgent.mockResolvedValue([
			goldRow({ id: 'shared', threadId: 't-shared' }),
			goldRow({ id: 'mine', threadId: 't-mine' }),
			goldRow({ id: 'private', threadId: 't-private' }),
			goldRow({ id: 'deleted', threadId: 't-deleted' }),
		]);
		threads.findManyByIds.mockResolvedValue([
			thread('t-shared'),
			thread('t-mine', { accessScope: 'user', ownerId: 'user-1' }),
			thread('t-private', { accessScope: 'user', ownerId: 'user-2' }),
		]);

		const list = await service().list(user, 'project-1', 'agent-1');

		expect(list.map(({ id }) => id)).toEqual(['shared', 'mine']);
	});

	describe('refreshMessages', () => {
		beforeEach(() => {
			repository.updateGoldMessages.mockResolvedValue(true);
		});

		it('writes the user messages of the session into a gold case', async () => {
			getThreadDetail.mockResolvedValue(detail([execution('First'), execution('Second')]));

			const result = await service().refreshMessages(user, 'project-1', 'agent-1', 'thread-1');

			expect(result).toEqual({ refreshed: true });
			expect(getThreadDetail).toHaveBeenCalledWith('thread-1', 'project-1', 'agent-1', 'user-1');
			expect(repository.updateGoldMessages).toHaveBeenCalledWith('agent-1', 'thread-1', [
				'First',
				'Second',
			]);
			expect(repository.upsert).not.toHaveBeenCalled();
		});

		it('returns false when no gold case matches: a rejected case or no case', async () => {
			repository.updateGoldMessages.mockResolvedValue(false);

			const result = await service().refreshMessages(user, 'project-1', 'agent-1', 'thread-1');

			expect(result).toEqual({ refreshed: false });
			expect(repository.upsert).not.toHaveBeenCalled();
		});

		it('checks the agent first', async () => {
			agents.existsByIdAndProjectId.mockResolvedValue(false);

			await expect(
				service().refreshMessages(user, 'project-1', 'agent-1', 'thread-1'),
			).rejects.toThrow(NotFoundError);
			expect(getThreadDetail).not.toHaveBeenCalled();
			expect(repository.updateGoldMessages).not.toHaveBeenCalled();
		});

		const replay = detail([execution('Hi')]);
		it.each([
			['a session that does not exist', null],
			['a replay', { ...replay, thread: { ...replay.thread, isReplay: true } }],
			['a failed session', detail([execution('Hi'), execution('Again', 'error')])],
			['a session without a user message', detail([execution(null)])],
		])('returns false and writes nothing for %s', async (_name, session) => {
			getThreadDetail.mockResolvedValue(session);

			const result = await service().refreshMessages(user, 'project-1', 'agent-1', 'thread-1');

			expect(result).toEqual({ refreshed: false });
			expect(repository.updateGoldMessages).not.toHaveBeenCalled();
			expect(repository.upsert).not.toHaveBeenCalled();
		});
	});

	describe('setGoal', () => {
		beforeEach(() => {
			threads.findManyByIds.mockResolvedValue([thread('thread-1')]);
		});

		it('does not write when the user cannot read the session', async () => {
			threads.findManyByIds.mockResolvedValue([
				thread('thread-1', { accessScope: 'user', ownerId: 'user-2' }),
			]);

			await expect(
				service().setGoal(user, 'project-1', 'agent-1', 'thread-1', 'x'),
			).rejects.toThrow(NotFoundError);

			expect(repository.updateGoal).not.toHaveBeenCalled();
		});

		it('checks the agent first and refuses a session without a gold case', async () => {
			repository.updateGoal.mockResolvedValue(false);

			await expect(
				service().setGoal(user, 'project-1', 'agent-1', 'thread-1', 'Find the order'),
			).rejects.toThrow(NotFoundError);

			expect(agents.existsByIdAndProjectId).toHaveBeenCalledWith('agent-1', 'project-1');
			expect(repository.updateGoal).toHaveBeenCalledWith('agent-1', 'thread-1', 'Find the order');
		});

		it('does not write for an agent of another project', async () => {
			agents.existsByIdAndProjectId.mockResolvedValue(false);

			await expect(
				service().setGoal(user, 'project-1', 'agent-1', 'thread-1', 'x'),
			).rejects.toThrow(NotFoundError);

			expect(repository.updateGoal).not.toHaveBeenCalled();
		});

		it('writes the goal and returns it', async () => {
			repository.updateGoal.mockResolvedValue(true);

			expect(await service().setGoal(user, 'project-1', 'agent-1', 'thread-1', 'New goal')).toEqual(
				{
					goal: 'New goal',
				},
			);
		});
	});
});
