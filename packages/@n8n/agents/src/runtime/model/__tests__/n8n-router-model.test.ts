import { generateText } from 'ai';

import { createModel } from '../model-factory';

async function captureRequest(baseURL: string) {
	let url = '';
	let body: Record<string, unknown> = {};
	const fetch = async (input: unknown, init?: { body?: unknown }) => {
		url = String(input);
		body = JSON.parse(String(init?.body)) as Record<string, unknown>;
		return new Response('{}', { status: 500 });
	};
	const model = createModel(
		{ id: 'n8n-router/balanced', apiKey: 'gateway-jwt', baseURL, apiStyle: 'responses' } as never,
		fetch as never,
	);
	await generateText({ model, prompt: 'hi', maxRetries: 0 }).catch(() => {});
	return { url, body };
}

describe('n8n Router model', () => {
	it.each([
		['the production gateway', 'https://ai-assistant.n8n.io/v1/gateway/n8n-router/v1'],
		['a gateway on another host', 'https://gateway.example.com/v1/gateway/n8n-router/v1'],
		['a local gateway', 'http://localhost:3000/v1/gateway/n8n-router/v1'],
	])(
		'sends a stateless Responses request with the preset as the model to %s',
		async (_n, baseURL) => {
			const { url, body } = await captureRequest(baseURL);

			expect(url).toBe(`${baseURL}/responses`);
			expect(body.model).toBe('balanced');
			// The router can answer each turn with another model, so no stored items.
			expect(body.store).toBe(false);
		},
	);
});
