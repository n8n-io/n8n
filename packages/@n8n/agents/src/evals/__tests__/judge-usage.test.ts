import { Eval } from '../../sdk/eval';

const usage = { promptTokens: 10, completionTokens: 2, totalTokens: 12, cost: 0.001 };

// The judge call runs through an AgentRuntime. Stand in for it, so no model is called.
vi.mock('../../runtime/loop/agent-runtime', () => ({
	AgentRuntime: class {
		async generate() {
			return {
				messages: [{ role: 'assistant', content: [{ type: 'text', text: 'ok' }] }],
				usage,
			};
		}
	},
}));

describe('Eval judge llm', () => {
	it('returns the usage of the model call with the text', async () => {
		let seen: unknown;
		const judged = new Eval('usage').model('anthropic/claude-haiku-4-5').judge(async ({ llm }) => {
			seen = await llm('hello');
			return { pass: true, reasoning: 'done' };
		});

		await judged.run({ input: 'a', output: 'b' });

		expect(seen).toEqual({ text: 'ok', usage });
	});
});
