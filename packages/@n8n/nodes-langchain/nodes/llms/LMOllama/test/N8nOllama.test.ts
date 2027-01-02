import { jsonParse } from 'n8n-workflow';

import { N8nOllama } from '../N8nOllama';

describe('N8nOllama', () => {
	const createModel = (chunks: object[], think?: boolean) => {
		const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
			const lines = [...chunks, { response: '', done: true }].map((chunk) => JSON.stringify(chunk));
			return new Response(lines.join('\n'));
		});
		const model = new N8nOllama({ model: 'test-model', think, fetch });
		const sentThink = () =>
			jsonParse<{ think?: boolean }>(fetch.mock.calls[0][1]?.body as string).think;
		return { model, sentThink };
	};

	const thinkingChunks = [
		{ thinking: 'Let me ', response: '' },
		{ thinking: 'think.', response: '' },
		{ response: '{"a":' },
		{ response: '1}' },
	];

	it.each([undefined, true, false])(
		'should return only the response and send think: %s to the API',
		async (think) => {
			const { model, sentThink } = createModel(thinkingChunks, think);

			expect(await model.invoke('Hello')).toBe('{"a":1}');
			expect(sentThink()).toBe(think);
		},
	);

	it('should stream only the response', async () => {
		const { model } = createModel(thinkingChunks);

		let streamed = '';
		for await (const text of await model.stream('Hello')) streamed += text;

		expect(streamed).toBe('{"a":1}');
	});

	it('should keep the response of a chunk that also has thinking', async () => {
		const { model } = createModel([{ thinking: 'Let me think.', response: 'Done' }]);

		expect(await model.invoke('Hello')).toBe('Done');
	});
});
