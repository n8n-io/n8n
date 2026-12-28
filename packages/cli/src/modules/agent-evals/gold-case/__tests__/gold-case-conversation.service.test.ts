import type { Logger } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import type { AgentUserProxy, AgentUserReply } from '@n8n/instance-ai/simulated-user';
import { mock } from 'vitest-mock-extended';

import type { CredentialsService } from '@/credentials/credentials.service';
import type { AgentExecutionService } from '@/modules/agents/agent-execution.service';
import type { AgentTestRunService } from '@/modules/agents/agent-test-run.service';

import type { AgentOwnModelResolver } from '../../session-goal/checker-model-resolver';
import type { TurnOutcome } from '../conversation';
import { GoldCaseConversationRunner } from '../gold-case-conversation.service';

vi.mock('node:crypto', async (importOriginal) => ({
	...(await importOriginal<typeof import('node:crypto')>()),
	randomUUID: () => 'session-fixed',
}));

const { createGoldCaseUserMock, createExecutorMock } = vi.hoisted(() => ({
	createGoldCaseUserMock: vi.fn(),
	createExecutorMock: vi.fn(),
}));
vi.mock('../simulated-user', () => ({
	createGoldCaseUser: (...args: unknown[]) => createGoldCaseUserMock(...args),
}));
vi.mock('../preview-turn-executor', () => ({
	createPreviewTurnExecutor: (...args: unknown[]) => createExecutorMock(...args),
}));

const goldCase = { goal: 'Get the order sent express', userMessages: ['Where is my order?'] };

const threadDetail = {
	thread: {
		id: 'session-fixed',
		agentId: 'agent-1',
		agentName: 'Agent',
		title: null,
		sessionNumber: 1,
		createdAt: new Date(0),
		updatedAt: new Date(0),
	},
	executions: [],
};

describe('GoldCaseConversationRunner', () => {
	const user = mock<User>({ id: 'user-1' });
	const ctx = { agentId: 'agent-1', projectId: 'project-1', user };
	const logger = mock<Logger>();
	const testRunService = mock<AgentTestRunService>();
	const credentialsService = mock<CredentialsService>();
	const resolver = mock<AgentOwnModelResolver>();
	const getThreadDetail = vi.fn();
	const executionService = { getThreadDetail } as unknown as AgentExecutionService;
	let executeTurn: ReturnType<typeof vi.fn<(message: string) => Promise<TurnOutcome>>>;
	let simulatedUser: AgentUserProxy;
	let userReplies: AgentUserReply[];

	const runner = () =>
		new GoldCaseConversationRunner(
			logger,
			testRunService,
			executionService,
			credentialsService,
			resolver,
		);

	beforeEach(() => {
		vi.clearAllMocks();
		userReplies = [{ kind: 'done' }];
		simulatedUser = {
			nextMessage: vi.fn(
				async (): Promise<AgentUserReply> => userReplies.shift() ?? { kind: 'done' },
			),
		};
		executeTurn = vi.fn(async () => ({
			kind: 'reply',
			response: 'Hi there',
			executionId: 'exec-1',
		}));
		createGoldCaseUserMock.mockResolvedValue(simulatedUser);
		createExecutorMock.mockReturnValue(executeTurn);
		getThreadDetail.mockResolvedValue(threadDetail);
	});

	it('makes the session id first and runs the beforeFirstTurn hook with it before the first turn', async () => {
		const order: string[] = [];
		executeTurn.mockImplementation(async () => {
			order.push('turn');
			return { kind: 'reply', response: 'Hi there', executionId: 'exec-1' };
		});

		await runner().run(goldCase, ctx, {
			beforeFirstTurn: async (sessionId) => {
				order.push(`hook:${sessionId}`);
			},
		});

		expect(order).toEqual(['hook:session-fixed', 'turn']);
	});

	it('runs the afterFirstTurn hook once, after the first turn ends', async () => {
		const order: string[] = [];
		userReplies = [{ kind: 'message', message: 'And now?' }, { kind: 'done' }];
		executeTurn.mockImplementation(async () => {
			order.push('turn');
			return { kind: 'reply', response: 'Hi there', executionId: 'exec-1' };
		});

		await runner().run(goldCase, ctx, {
			afterFirstTurn: async (sessionId) => {
				order.push(`after:${sessionId}`);
			},
		});

		expect(order).toEqual(['turn', 'after:session-fixed', 'turn']);
	});

	it('lets an error of the hook propagate and runs no turn', async () => {
		await expect(
			runner().run(goldCase, ctx, {
				beforeFirstTurn: async () => await Promise.reject(new Error('replay setup failed')),
			}),
		).rejects.toThrow('replay setup failed');
		expect(executeTurn).not.toHaveBeenCalled();
	});

	it('rejects a gold case with no first message before the hook runs', async () => {
		const beforeFirstTurn = vi.fn();

		await expect(
			runner().run({ goal: 'g', userMessages: [' '] }, ctx, { beforeFirstTurn }),
		).rejects.toThrow('a gold case needs a first user message');
		expect(beforeFirstTurn).not.toHaveBeenCalled();
	});

	it('gives the preview executor the session id and the abort signal', async () => {
		const abortSignal = new AbortController().signal;

		await runner().run(goldCase, ctx, { abortSignal });

		expect(createExecutorMock).toHaveBeenCalledWith(
			{ testRunService, credentialsService },
			{ agentId: 'agent-1', projectId: 'project-1', user, sessionId: 'session-fixed', abortSignal },
		);
	});

	it('returns the stop reason, the turns and the session of the thread', async () => {
		const result = await runner().run(goldCase, ctx);

		expect(result).toMatchObject({
			sessionId: 'session-fixed',
			stopReason: 'goal_reached',
			turns: [{ userMessage: 'Where is my order?', response: 'Hi there', executionId: 'exec-1' }],
		});
		expect(result.session?.thread.id).toBe('session-fixed');
		expect(getThreadDetail).toHaveBeenCalledWith('session-fixed', 'project-1', 'agent-1', 'user-1');
	});

	it('returns a null session when the thread is not found, or cannot be read', async () => {
		getThreadDetail.mockResolvedValueOnce(null);
		expect((await runner().run(goldCase, ctx)).session).toBeNull();

		getThreadDetail.mockRejectedValueOnce(new Error('db down'));
		expect((await runner().run(goldCase, ctx)).session).toBeNull();
		expect(logger.warn).toHaveBeenCalled();
	});

	it('returns user_error with the message and no turns when the simulated user cannot be built', async () => {
		createGoldCaseUserMock.mockRejectedValue(new Error('no credential'));

		const beforeFirstTurn = vi.fn();

		const result = await runner().run(goldCase, ctx, { beforeFirstTurn });

		expect(result).toEqual({
			sessionId: 'session-fixed',
			turns: [],
			stopReason: 'user_error',
			error: 'no credential',
			session: null,
		});
		// A replay must not start for a session that never runs.
		expect(beforeFirstTurn).not.toHaveBeenCalled();
		expect(executeTurn).not.toHaveBeenCalled();
		expect(getThreadDetail).not.toHaveBeenCalled();
	});

	it('passes the model override to the turn executor', async () => {
		const modelOverride = { model: 'openai/gpt-4o', credential: 'cred-1' };

		await runner().run(goldCase, ctx, { modelOverride });

		expect(createExecutorMock).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ modelOverride }),
		);
	});

	it('passes the limits to the loop', async () => {
		userReplies = [{ kind: 'message', message: 'more' }];

		const result = await runner().run(goldCase, ctx, { limits: { maxTurns: 1 } });

		expect(result.stopReason).toBe('turn_limit');
		expect(result.turns).toHaveLength(1);
	});
});
