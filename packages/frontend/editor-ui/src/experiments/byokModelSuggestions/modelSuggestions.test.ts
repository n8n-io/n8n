import {
	SUGGESTED_MODELS,
	blendedPrice,
	getCheaperModelOffers,
	getCurrentCatalogIds,
	getCurrentModel,
	getOwnCredentialType,
	isSuggestibleChatModel,
} from './modelSuggestions';

// List prices from models.dev, in USD per million tokens.
const prices = {
	'openai/gpt-4.1': { input: 2, output: 8 },
	'openai/gpt-4.1-mini': { input: 0.4, output: 1.6 },
	'openai/gpt-4o-mini': { input: 0.15, output: 0.6 },
	'anthropic/claude-haiku-4-5': { input: 1, output: 5 },
	'moonshotai/kimi-k2.6': { input: 0.95, output: 4 },
	'alibaba/qwen-max': { input: 1.6, output: 6.4 },
	'alibaba/qwen-plus': { input: 0.4, output: 1.2 },
	'alibaba/qwen-flash': { input: 0.05, output: 0.4 },
};

function offersFor(currentId: string) {
	return getCheaperModelOffers([currentId], SUGGESTED_MODELS, prices).map(
		(offer) => `${offer.candidate.model} ${offer.savingsPercent}%`,
	);
}

describe('modelSuggestions', () => {
	it.each([
		['@n8n/n8n-nodes-langchain.lmChatOpenAi', true],
		['@n8n/n8n-nodes-langchain.lmChatAnthropic', true],
		['@n8n/n8n-nodes-langchain.lmChatOllama', false],
		['@n8n/n8n-nodes-langchain.lmChatMoonshot', false],
		['@n8n/n8n-nodes-langchain.lmChatAlibabaCloud', false],
		['n8n-nodes-base.httpRequest', false],
	])('isSuggestibleChatModel(%s) is %s', (nodeType, expected) => {
		expect(isSuggestibleChatModel(nodeType)).toBe(expected);
	});

	it('returns the type of the first own credential', () => {
		expect(
			getOwnCredentialType({
				a: { id: null, name: 'Gateway credits', __aiGatewayManaged: true },
				openAiApi: { id: '1', name: 'My key' },
			}),
		).toBe('openAiApi');
		expect(
			getOwnCredentialType({ a: { id: null, name: '', __aiGatewayManaged: true } }),
		).toBeUndefined();
		expect(getOwnCredentialType(undefined)).toBeUndefined();
	});

	it.each([
		[{ model: { __rl: true, mode: 'list', value: 'gpt-4.1' } }, 'gpt-4.1'],
		[{ model: 'claude-haiku-4-5' }, 'claude-haiku-4-5'],
		[{ modelName: 'models/gemini-2.5-flash' }, 'gemini-2.5-flash'],
		[{ model: '={{ $json.model }}' }, undefined],
		[{}, undefined],
	])('getCurrentModel(%j) is %s', (parameters, expected) => {
		expect(getCurrentModel(parameters)).toBe(expected);
	});

	it('also looks up the alias of a dated model', () => {
		expect(
			getCurrentCatalogIds('@n8n/n8n-nodes-langchain.lmChatAnthropic', {
				model: 'claude-haiku-4-5-20251001',
			}),
		).toEqual(['anthropic/claude-haiku-4-5-20251001', 'anthropic/claude-haiku-4-5']);
		expect(getCurrentCatalogIds('@n8n/n8n-nodes-langchain.lmChatOllama', { model: 'x' })).toEqual(
			[],
		);
	});

	it('weighs input tokens three times more than output tokens', () => {
		expect(blendedPrice({ input: 2, output: 8 })).toBe(3.5);
	});

	it('suggests the strongest model of each family that saves at least 20%', () => {
		// GPT-4.1 costs 3.50: Kimi K2.6 (1.71) and Qwen Max (2.80) both save enough.
		expect(offersFor('openai/gpt-4.1')).toEqual(['kimi-k2.6 51%', 'qwen-max 20%']);
		// Claude Haiku 4.5 costs 2.00: Kimi saves only 14%, and Qwen Max costs more, so Qwen Plus.
		expect(offersFor('anthropic/claude-haiku-4-5')).toEqual(['qwen-plus 70%']);
	});

	it('does not suggest a model that saves less than 20%', () => {
		// GPT-4.1 mini costs 0.70: Kimi costs more and Qwen Plus saves only 14%.
		expect(offersFor('openai/gpt-4.1-mini')).toEqual(['qwen-flash 80%']);
		// GPT-4o mini costs 0.26: only Qwen Flash saves enough.
		expect(offersFor('openai/gpt-4o-mini')).toEqual(['qwen-flash 47%']);
	});

	it('suggests nothing when the price of the current model is not known', () => {
		expect(offersFor('openai/gpt-unknown')).toEqual([]);
		expect(getCheaperModelOffers([], SUGGESTED_MODELS, prices)).toEqual([]);
	});

	it('skips a candidate whose price is not known', () => {
		const { 'moonshotai/kimi-k2.6': _kimi, ...withoutKimi } = prices;
		expect(
			getCheaperModelOffers(['openai/gpt-4.1'], SUGGESTED_MODELS, withoutKimi).map(
				(offer) => offer.candidate.model,
			),
		).toEqual(['qwen-max']);
	});
});
