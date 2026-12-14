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
	'openai/gpt-5.5': { input: 5, output: 30 },
	'openai/gpt-4.1': { input: 2, output: 8 },
	'openai/gpt-4.1-mini': { input: 0.4, output: 1.6 },
	'openai/gpt-4o-mini': { input: 0.15, output: 0.6 },
	'anthropic/claude-haiku-4-5': { input: 1, output: 5 },
	// Blended 2.8125: Qwen 4 Max (2.25) costs exactly 20% less.
	'openai/exactly-20': { input: 2.8125, output: 2.8125 },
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
		// GPT-5.5 costs 11.25: Kimi K3.1 Pro (4.00) and Qwen 4 Max (2.25) save enough.
		expect(offersFor('openai/gpt-5.5')).toEqual(['kimi-k3.1-pro 64%', 'qwen4-max 80%']);
		// GPT-4.1 costs 3.50: Kimi K3.1 Pro costs more, so Kimi K2.6 (1.71).
		expect(offersFor('openai/gpt-4.1')).toEqual(['kimi-k2.6 51%', 'qwen4-max 35%']);
		// Claude Haiku 4.5 costs 2.00: Kimi K2.6 saves only 14%, and Qwen 4 Max costs more.
		expect(offersFor('anthropic/claude-haiku-4-5')).toEqual(['qwen3.8-flash 88%']);
	});

	it('suggests a model that saves exactly 20%', () => {
		expect(offersFor('openai/exactly-20')).toEqual(['kimi-k2.6 39%', 'qwen4-max 20%']);
	});

	it('does not suggest a model that saves less than 20%', () => {
		// GPT-4.1 mini costs 0.70: only Qwen 3.8 Flash (0.23) saves enough.
		expect(offersFor('openai/gpt-4.1-mini')).toEqual(['qwen3.8-flash 67%']);
		// GPT-4o mini costs 0.26: Qwen 3.8 Flash saves only 12%.
		expect(offersFor('openai/gpt-4o-mini')).toEqual([]);
	});

	it('suggests nothing when the price of the current model is not known', () => {
		expect(offersFor('openai/gpt-unknown')).toEqual([]);
		expect(getCheaperModelOffers([], SUGGESTED_MODELS, prices)).toEqual([]);
		expect(
			getCheaperModelOffers(['openai/gpt-4.1'], SUGGESTED_MODELS, { 'openai/gpt-4.1': null }),
		).toEqual([]);
	});

	it('uses the first current id that has a price', () => {
		expect(
			getCheaperModelOffers(
				['anthropic/claude-haiku-4-5-20251001', 'anthropic/claude-haiku-4-5'],
				SUGGESTED_MODELS,
				prices,
			).map((offer) => offer.candidate.model),
		).toEqual(['qwen3.8-flash']);
	});
});
