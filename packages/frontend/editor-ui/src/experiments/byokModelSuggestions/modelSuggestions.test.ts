import {
	SUGGESTED_MODELS,
	blendedPrice,
	getCheaperModelOffers,
	getCurrentCatalogIds,
	getCurrentModel,
	getModelTier,
	getOwnCredentialType,
	isSuggestibleChatModel,
	refersToNode,
} from './modelSuggestions';

// List prices and families from models.dev, in USD per million tokens.
const prices = {
	'openai/gpt-6.3-astra': { input: 8, output: 40, family: 'gpt-astra' },
	'openai/gpt-6.2-sol': { input: 2, output: 10, family: 'gpt-sol' },
	'openai/gpt-5.5': { input: 5, output: 30, family: 'gpt' },
	'openai/gpt-4o-mini': { input: 0.15, output: 0.6, family: 'gpt-mini' },
	'openai/gpt-oss-120b': { input: 2, output: 8, family: 'gpt-oss' },
	'anthropic/claude-haiku-4-5': { input: 1, output: 5, family: 'claude-haiku' },
	'anthropic/claude-haiku-5-5': { input: 0.1, output: 0.5, family: 'claude-haiku' },
	'google/gemini-4-hydrogen': { input: 1.5, output: 7.5, family: 'gemini' },
	// Blended 2.8125: Qwen 4 Max (2.25) costs exactly 20% less.
	'openai/gpt-9': { input: 2.8125, output: 2.8125, family: 'gpt' },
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
		['@n8n/n8n-nodes-langchain.lmChatMistralCloud', false],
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

	it('gives the tier of a model by its family, or by its id for a mixed family', () => {
		expect(getModelTier('openai/gpt-6.2-sol', 'gpt-sol')).toBe(2);
		expect(getModelTier('anthropic/claude-fable-5-2', 'claude-fable')).toBe(4);
		expect(getModelTier('google/gemini-4-hydrogen', 'gemini')).toBe(2);
		expect(getModelTier('google/gemini-4-carbon', 'gemini')).toBe(3);
		expect(getModelTier('openai/gpt-oss-120b', 'gpt-oss')).toBeUndefined();
		expect(getModelTier('openai/x', undefined)).toBeUndefined();
		expect(getModelTier('openai/x', 'constructor')).toBeUndefined();
		expect(getModelTier('constructor', undefined)).toBeUndefined();
	});

	it('suggests the strongest model of each family that saves at least 20% at the same tier', () => {
		// GPT-5.5 (large, 11.25): Kimi K3.1 Pro (4.00) and Qwen 4 Max (2.25) are large too.
		expect(offersFor('openai/gpt-5.5')).toEqual(['kimi-k3.1-pro 64%', 'qwen4-max 80%']);
		// GPT-6.2 Sol (mid, 4.00): Kimi K3.1 Pro costs the same, Qwen 4 Max saves 43%.
		expect(offersFor('openai/gpt-6.2-sol')).toEqual(['qwen4-max 43%']);
		// Gemini 4 Hydrogen (mid, 3.00): only Qwen 4 Max saves enough.
		expect(offersFor('google/gemini-4-hydrogen')).toEqual(['qwen4-max 25%']);
		// Claude Haiku 4.5 (small, 2.00): Qwen 3.8 Flash is small too.
		expect(offersFor('anthropic/claude-haiku-4-5')).toEqual(['qwen3.8-flash 88%']);
	});

	it('suggests a model that saves exactly 20%', () => {
		expect(offersFor('openai/gpt-9')).toEqual(['qwen4-max 20%']);
	});

	it('does not suggest a model of a lower tier, even when it is cheaper', () => {
		// GPT-6.3 Astra is a frontier model. No Kimi or Qwen model is at that tier.
		expect(offersFor('openai/gpt-6.3-astra')).toEqual([]);
	});

	it('does not suggest a model that saves less than 20%', () => {
		// Claude Haiku 5.5 (0.20) and GPT-4o mini (0.26) cost less than or near Qwen 3.8 Flash (0.23).
		expect(offersFor('anthropic/claude-haiku-5-5')).toEqual([]);
		expect(offersFor('openai/gpt-4o-mini')).toEqual([]);
	});

	it('suggests nothing when the price or the tier of the current model is not known', () => {
		expect(offersFor('openai/gpt-unknown')).toEqual([]);
		expect(offersFor('openai/gpt-oss-120b')).toEqual([]);
		expect(getCheaperModelOffers([], SUGGESTED_MODELS, prices)).toEqual([]);
		expect(
			getCheaperModelOffers(['openai/gpt-5.5'], SUGGESTED_MODELS, { 'openai/gpt-5.5': null }),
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

	// The agreed mapping, with models.dev list prices and families from December 2026.
	// The editor shows the first offer.
	it.each([
		['openai/gpt-6.3-astra', { input: 8, output: 40, family: 'gpt-astra' }, []],
		['anthropic/claude-fable-5-2', { input: 8, output: 40, family: 'claude-fable' }, []],
		['openai/gpt-6.2-sol', { input: 2, output: 10, family: 'gpt-sol' }, ['qwen4-max 43%']],
		[
			'anthropic/claude-sonnet-5-5',
			{ input: 2, output: 10, family: 'claude-sonnet' },
			['qwen4-max 43%'],
		],
		[
			'anthropic/claude-opus-5-5',
			{ input: 4, output: 20, family: 'claude-opus' },
			['kimi-k3.1-pro 50%', 'qwen4-max 71%'],
		],
		[
			'google/gemini-4-carbon',
			{ input: 4, output: 20, family: 'gemini' },
			['kimi-k3.1-pro 50%', 'qwen4-max 71%'],
		],
		[
			'openai/gpt-5.5',
			{ input: 5, output: 30, family: 'gpt' },
			['kimi-k3.1-pro 64%', 'qwen4-max 80%'],
		],
		[
			'openai/gpt-5.6',
			{ input: 5, output: 30, family: 'gpt-sol' },
			['kimi-k3.1-pro 64%', 'qwen4-max 80%'],
		],
		['google/gemini-4-hydrogen', { input: 1.5, output: 7.5, family: 'gemini' }, ['qwen4-max 25%']],
		['xai/grok-4.7', { input: 2, output: 6, family: 'grok' }, ['qwen4-max 25%']],
		[
			'anthropic/claude-haiku-4-5',
			{ input: 1, output: 5, family: 'claude-haiku' },
			['qwen3.8-flash 88%'],
		],
		[
			'google/gemini-3.8-flash',
			{ input: 0.75, output: 3.75, family: 'gemini-flash' },
			['qwen3.8-flash 84%'],
		],
		['openai/gpt-6-luna', { input: 0.1, output: 0.5, family: 'gpt-luna' }, []],
		['anthropic/claude-haiku-5-5', { input: 0.1, output: 0.5, family: 'claude-haiku' }, []],
		['openai/gpt-6.1-terra', { input: 1, output: 5, family: 'gpt-terra' }, []],
		[
			'google/gemini-4-argon',
			{ input: 4, output: 20, family: 'gemini' },
			['kimi-k3.1-pro 50%', 'qwen4-max 71%'],
		],
	])('maps %s to %j', (id, price, expected) => {
		expect(
			getCheaperModelOffers([id], SUGGESTED_MODELS, { [id]: price }).map(
				(offer) => `${offer.candidate.model} ${offer.savingsPercent}%`,
			),
		).toEqual(expected);
	});

	it.each([
		['openai/gpt-6.2-sol-healthcare', { input: 2, output: 10, family: 'gpt-sol' }],
		['openai/gpt-7-sol-law', { input: 5, output: 30, family: 'gpt-sol' }],
		['openai/gpt-daybreak-blue-latest', { input: 5, output: 30, family: 'gpt-sol' }],
		['google/gemini-3.1-pro-preview-customtools', { input: 2, output: 12, family: 'gemini-pro' }],
	])('suggests nothing for the special-purpose model %s', (id, price) => {
		expect(getCheaperModelOffers([id], SUGGESTED_MODELS, { [id]: price })).toEqual([]);
	});

	it.each([
		["={{ $('My Model').params.model }}", true],
		['={{ $node["My Model"].json.a }}', true],
		["={{ $items('My Model') }}", true],
		["return $('My Model').first();", true],
		["={{ $('My Model 2').params.model }}", false],
		['Use My Model', false],
	])('refersToNode finds a reference by name in %s: %s', (text, expected) => {
		expect(refersToNode({ rows: [{ text, count: 1, empty: null }] }, 'My Model')).toBe(expected);
	});
});
