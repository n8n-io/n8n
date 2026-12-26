import { OutputLimitReachedError } from '../../runtime/model/output-limit-reached-error';
import { Agent } from '../agent';

describe('Agent output token limit', () => {
	it.each([0, -1, 1.5, Number.NaN])('rejects a limit of %s', (limit) => {
		expect(() => new Agent('limited').maxOutputTokens(limit)).toThrow(
			'maxOutputTokens must be a positive integer',
		);
	});

	it('sends the limit in the request and reports it when the model reaches it', async () => {
		const requests: Array<Record<string, unknown>> = [];
		const modelFetch = vi.fn(async (url: string, init: { body: string }) => {
			if (!url.endsWith('/messages')) return new Response(null, { status: 404 });
			requests.push(JSON.parse(init.body) as Record<string, unknown>);
			return Response.json({
				id: 'msg_1',
				type: 'message',
				role: 'assistant',
				model: 'my-gateway-alias',
				content: [],
				stop_reason: 'max_tokens',
				stop_sequence: null,
				usage: { input_tokens: 10, output_tokens: 5_000 },
			});
		});
		const agent = new Agent('limited')
			.model({ id: 'anthropic/my-gateway-alias', apiKey: 'key', url: 'https://gateway.test/v1' })
			.instructions('Test agent.')
			.thinking('anthropic', { mode: 'adaptive' })
			.maxOutputTokens(5_000)
			.modelFetch(modelFetch as never);

		const result = await agent.generate('Hello');

		expect(requests).toHaveLength(1);
		expect(requests[0]).toMatchObject({
			max_tokens: 5_000,
			thinking: { type: 'enabled', budget_tokens: 2_500 },
		});
		expect(result.error).toBeInstanceOf(OutputLimitReachedError);
		expect(result.error).toMatchObject({
			limit: 5_000,
			message:
				'The model reached the limit of 5000 output tokens before it returned an answer. Reduce the request scope or use another model.',
		});
	});
});
