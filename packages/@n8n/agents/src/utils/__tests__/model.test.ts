import { withModelConfigHeaders } from '../model';

describe('withModelConfigHeaders', () => {
	it('adds headers to a model config object and keeps its existing headers', () => {
		const model = { id: 'openai/gpt-6-luna', apiKey: 'sk', headers: { 'x-a': '1' } };
		expect(withModelConfigHeaders(model, { 'x-b': '2' })).toEqual({
			...model,
			headers: { 'x-a': '1', 'x-b': '2' },
		});
	});

	it('lets a new header replace one with the same name', () => {
		const model = { id: 'openai/gpt-6-luna', headers: { 'x-a': 'old' } };
		expect(withModelConfigHeaders(model, { 'x-a': 'new' })).toMatchObject({
			headers: { 'x-a': 'new' },
		});
	});

	it('leaves a model id string unchanged', () => {
		expect(withModelConfigHeaders('openai/gpt-6-luna', { 'x-a': '1' })).toBe('openai/gpt-6-luna');
	});
});
