import type { MockedFunction } from 'vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../utils/eval-agents', () => ({ createEvalAgent: vi.fn() }));

import { createAgentUserProxy as createFromEvaluations } from '../../../evaluations/utils/user-proxy/agent-user';
import { createEvalAgent } from '../../utils/eval-agents';
import { createAgentUserProxy, type AgentUserContext } from '../agent-user';

const mockCreateEvalAgent = createEvalAgent as MockedFunction<typeof createEvalAgent>;

function answering(generate: () => Promise<unknown>): void {
	const structuredOutput = vi.fn().mockReturnValue({ generate });
	mockCreateEvalAgent.mockReturnValue({ structuredOutput } as unknown as ReturnType<
		typeof createEvalAgent
	>);
}

const context: AgentUserContext = {
	goal: 'Get the order sent express',
	dataSetup: 'Order #123 ships tomorrow.',
	transcript: [],
	earlierSessions: [],
};

describe('createAgentUserProxy', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('returns the next message the simulated user writes', async () => {
		answering(async () => ({
			structuredOutput: { action: 'send_message', message: '  Make it express  ' },
		}));

		expect(await createAgentUserProxy().nextMessage(context)).toEqual({
			kind: 'message',
			message: 'Make it express',
		});
	});

	it('returns done when the simulated user declares done', async () => {
		answering(async () => ({ structuredOutput: { action: 'declare_done' } }));

		expect(await createAgentUserProxy().nextMessage(context)).toEqual({ kind: 'done' });
	});

	it('returns an error, not done, when the model call rejects', async () => {
		answering(async () => await Promise.reject(new Error('rate limited')));

		expect(await createAgentUserProxy().nextMessage(context)).toEqual({
			kind: 'error',
			error: expect.stringContaining('rate limited'),
		});
	});

	it('reports and logs a provider failure returned on the result', async () => {
		answering(async () => ({ error: new Error('overloaded') }));
		const warn = vi.fn();
		const logger = {
			info: vi.fn(),
			verbose: vi.fn(),
			success: vi.fn(),
			warn,
			error: vi.fn(),
			isVerbose: false,
		};

		const reply = await createAgentUserProxy({ logger }).nextMessage(context);

		expect(reply).toEqual({ kind: 'error', error: expect.stringContaining('overloaded') });
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('overloaded'));
	});

	it('returns an error when the model gives no usable decision', async () => {
		answering(async () => ({ structuredOutput: { action: 'send_message' } }));

		expect(await createAgentUserProxy().nextMessage(context)).toMatchObject({ kind: 'error' });
	});

	it('returns an error for an empty message', async () => {
		answering(async () => ({ structuredOutput: { action: 'send_message', message: '   ' } }));

		expect(await createAgentUserProxy().nextMessage(context)).toMatchObject({ kind: 'error' });
	});
});

describe('createAgentUserProxy resolvedModel', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('passes the resolved model to the eval agent, and no model id', async () => {
		answering(async () => ({ structuredOutput: { action: 'declare_done' } }));
		const resolvedModel = { id: 'anthropic/claude-sonnet-4-5', apiKey: 'key' };

		await createAgentUserProxy({ resolvedModel }).nextMessage(context);

		const options = mockCreateEvalAgent.mock.calls[0][1];
		expect(options.resolvedModel).toBe(resolvedModel);
		expect(options).not.toHaveProperty('model');
	});
});

describe('evaluations re-export', () => {
	it('is the same simulated user as the built source', () => {
		expect(createFromEvaluations).toBe(createAgentUserProxy);
	});
});
