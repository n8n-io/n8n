import { supportsInstanceAiNativeSearch } from '../instance-ai-models';

describe('supportsInstanceAiNativeSearch', () => {
	it.each([
		['openai', 'gpt-5.4-mini', 'auto', true],
		['openai', 'gpt-6.2-sol', 'auto', true],
		['openai', 'gpt-6.3-astra', 'auto', true],
		['openai', 'gpt-4o-2024-08-06', 'responses', true],
		['openai', 'gpt-4.1-nano', 'responses', false],
		['openai', 'gpt-5.4', 'chat', false],
		['openai', 'gpt-5-fake', 'auto', false],
		['anthropic', 'claude-sonnet-4-6', 'auto', true],
		['anthropic', 'claude-haiku-4-5-20251001', 'auto', true],
		['anthropic', 'claude-2', 'auto', false],
		['custom', 'gpt-5.4', 'responses', false],
	] as const)('checks %s/%s on %s', (provider, model, format, expected) => {
		expect(supportsInstanceAiNativeSearch(provider, model, format)).toBe(expected);
	});
});
