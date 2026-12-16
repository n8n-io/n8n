import type { Logger } from '@n8n/backend-common';
import { getModelCallContext } from '@n8n/ai-utilities/model-usage';
import type { User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type {
	AgentSessionDetail,
	AgentSessionTurn,
} from '@/modules/agents/agent-context.contracts';

import type { CheckerModelResolver } from '../checker-model-resolver';
import { checkSessionGoal } from '../session-goal-check';

// The check runs its prompt through an `Eval` judge handler. Stand in for `Eval`, so no model is called.
const { llmMock, modelMock } = vi.hoisted(() => ({ llmMock: vi.fn(), modelMock: vi.fn() }));
vi.mock('@n8n/agents', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/agents')>()),
	Eval: class {
		private handler?: (input: Record<string, unknown>) => Promise<unknown>;

		model(config: unknown) {
			modelMock(config);
			return this;
		}

		judge(handler: (input: Record<string, unknown>) => Promise<unknown>) {
			this.handler = handler;
			return this;
		}

		async run(input: Record<string, unknown>) {
			return await this.handler?.({ ...input, llm: llmMock });
		}
	},
}));

const turn = (overrides: Partial<AgentSessionTurn> = {}): AgentSessionTurn => ({
	id: 'turn-1',
	status: 'success',
	userMessage: 'Book a room for Friday',
	model: null,
	duration: 100,
	totalTokens: null,
	error: null,
	timeline: [{ type: 'text', content: 'Booked room 4.', timestamp: 1 }],
	...overrides,
});

const session = (executions: AgentSessionTurn[] = [turn()]): AgentSessionDetail => ({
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

const reply = (verdict: string) =>
	JSON.stringify({ goal: 'Book a room', verdict, reason: 'The tool call succeeded.' });

describe('checkSessionGoal', () => {
	const user = mock<User>({ id: 'user-1' });
	const ctx = { agentId: 'agent-1', projectId: 'project-1', user };
	const logger = mock<Logger>();
	const resolver = { resolve: vi.fn() } satisfies CheckerModelResolver;
	const deps = { resolver, logger };

	beforeEach(() => {
		vi.clearAllMocks();
		resolver.resolve.mockResolvedValue('anthropic/claude-sonnet-4-5');
	});

	it('returns the goal, the verdict, the reason, the usage and the latency', async () => {
		llmMock.mockResolvedValue({
			text: reply('achieved'),
			usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120, cost: 0.002 },
		});

		const result = await checkSessionGoal(deps, session(), ctx);

		expect(result).toMatchObject({
			status: 'completed',
			goal: 'Book a room',
			verdict: 'achieved',
			reason: 'The tool call succeeded.',
			usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120, cost: 0.002 },
		});
		expect(result.latencyMs).toBeGreaterThanOrEqual(0);
		expect(resolver.resolve).toHaveBeenCalledWith(ctx);
		expect(modelMock).toHaveBeenCalledWith('anthropic/claude-sonnet-4-5');
	});

	it('gives a null cost when the usage has none, and a null usage when the model gave none', async () => {
		llmMock.mockResolvedValueOnce({
			text: reply('achieved'),
			usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
		});
		expect((await checkSessionGoal(deps, session(), ctx)).usage?.cost).toBeNull();

		llmMock.mockResolvedValueOnce({ text: reply('achieved') });
		expect((await checkSessionGoal(deps, session(), ctx)).usage).toBeNull();
	});

	it('returns inconclusive with the usage when the reply has no readable verdict', async () => {
		llmMock.mockResolvedValue({
			text: 'I am not sure.',
			usage: { promptTokens: 5, completionTokens: 5, totalTokens: 10 },
		});

		const result = await checkSessionGoal(deps, session(), ctx);

		expect(result).toMatchObject({ status: 'completed', verdict: 'inconclusive', goal: null });
		expect(result.usage?.totalTokens).toBe(10);
	});

	it('makes no model call and returns inconclusive for a session with no user input', async () => {
		const result = await checkSessionGoal(deps, session([turn({ userMessage: null })]), ctx);

		expect(result).toMatchObject({ status: 'completed', verdict: 'inconclusive', usage: null });
		expect(resolver.resolve).not.toHaveBeenCalled();
		expect(llmMock).not.toHaveBeenCalled();
	});

	it('returns status error when the resolver throws, without throwing', async () => {
		resolver.resolve.mockRejectedValue(new Error('no credential'));

		const result = await checkSessionGoal(deps, session(), ctx);

		expect(result).toMatchObject({ status: 'error', verdict: null, reason: 'no credential' });
		expect(logger.error).toHaveBeenCalled();
		expect(JSON.stringify(logger.error.mock.calls)).not.toContain('Book a room');
	});

	it('returns status error when the model call throws', async () => {
		llmMock.mockRejectedValue(new Error('rate limited'));

		const result = await checkSessionGoal(deps, session(), ctx);

		expect(result).toMatchObject({ status: 'error', verdict: null, reason: 'rate limited' });
	});

	it('sends the transcript of the session to the model', async () => {
		llmMock.mockResolvedValue({ text: reply('achieved') });

		await checkSessionGoal(deps, session(), ctx);

		const prompt = String(llmMock.mock.calls[0][0]);
		expect(prompt).toContain('User: Book a room for Friday');
		expect(prompt).toContain('Assistant: Booked room 4.');
	});

	it('grades against a given goal and keeps it, also when the reply names another goal', async () => {
		llmMock.mockResolvedValue({
			text: JSON.stringify({ goal: 'Cancel a room', verdict: 'achieved', reason: 'Booked.' }),
		});

		const result = await checkSessionGoal(deps, session(), ctx, 'Book a room for Friday');

		expect(result).toMatchObject({ goal: 'Book a room for Friday', verdict: 'achieved' });
		const prompt = String(llmMock.mock.calls[0][0]);
		expect(prompt).toContain('Book a room for Friday');
		expect(prompt).not.toMatch(/last goal that the user stated/i);
	});

	it('returns status error for a session that cannot be read, without throwing', async () => {
		const malformed = turn({ userMessage: null, inputMessages: [{ content: undefined }] as never });

		const result = await checkSessionGoal(deps, session([malformed]), ctx);

		expect(result).toMatchObject({ status: 'error', verdict: null });
		expect(logger.error).toHaveBeenCalled();
	});

	it('records the model call as an eval call of the agent', async () => {
		let callContext: unknown;
		llmMock.mockImplementation(async () => {
			callContext = getModelCallContext();
			return { text: reply('achieved') };
		});

		await checkSessionGoal(deps, session(), ctx);

		expect(callContext).toEqual({
			callerType: 'agent',
			executionMode: 'evaluation',
			agentId: 'agent-1',
			projectId: 'project-1',
			userId: 'user-1',
		});
	});
});
