type GetModelCost = typeof import('../catalog').getModelCost;

// The test setup replaces `getModelCost` with a stub, so these tests load the real function.
let getModelCost: GetModelCost;

const priced = (input: number, output: number) => ({ input, output });

// The catalog is cached for the whole file, so every test reads the catalog of the first fetch. The
// mock is made again before each test because the test config resets mocks.
const catalogResponse = () => ({
	ok: true,
	json: async () =>
		await Promise.resolve({
			openai: {
				id: 'openai',
				name: 'OpenAI',
				npm: '@ai-sdk/openai',
				models: {
					'gpt-5.5': { id: 'gpt-5.5', name: 'GPT-5.5', cost: priced(1.25, 10) },
					'unpriced-model': { id: 'unpriced-model', name: 'Unpriced' },
				},
			},
			openrouter: {
				id: 'openrouter',
				name: 'OpenRouter',
				npm: '@openrouter/ai-sdk-provider',
				models: {
					'anthropic/claude-sonnet-5': {
						id: 'anthropic/claude-sonnet-5',
						name: 'Claude Sonnet 5',
						cost: priced(3, 15),
					},
				},
			},
			anthropic: {
				id: 'anthropic',
				name: 'Anthropic',
				npm: '@ai-sdk/anthropic',
				models: {
					'claude-sonnet-5': {
						id: 'claude-sonnet-5',
						name: 'Claude Sonnet 5',
						cost: priced(3, 15),
					},
				},
			},
		}),
});

let fetchMock: typeof globalThis.fetch;

describe('getModelCost', () => {
	beforeAll(async () => {
		({ getModelCost } = await vi.importActual<typeof import('../catalog')>('../catalog'));
	});

	beforeEach(() => {
		fetchMock = vi.fn().mockResolvedValue(catalogResponse());
	});

	it('prices a model by its provider and its name', async () => {
		expect(await getModelCost('openai/gpt-5.5', fetchMock)).toEqual(priced(1.25, 10));
	});

	it('keeps a vendor segment that the provider lists itself', async () => {
		expect(await getModelCost('openrouter/anthropic/claude-sonnet-5', fetchMock)).toEqual(
			priced(3, 15),
		);
	});

	it('prices a vendor-prefixed name from an endpoint as the model of that vendor', async () => {
		// A gateway or an OpenAI-compatible endpoint lists `openai/gpt-5.5` on the `openai` provider.
		expect(await getModelCost('openai/openai/gpt-5.5', fetchMock)).toEqual(priced(1.25, 10));
		expect(await getModelCost('openai/anthropic/claude-sonnet-5', fetchMock)).toEqual(
			priced(3, 15),
		);
	});

	it.each([
		['a vendor that the catalog does not have', 'openai/acme/gpt-5.5'],
		['a model that the vendor does not have', 'openai/openai/not-a-model'],
		['a model without a price', 'openai/openai/unpriced-model'],
		['a model that no one lists', 'openai/not-a-model'],
		['a vendor that names an object property', 'openai/constructor/x'],
		['a vendor that names the prototype', 'openai/__proto__/x'],
		['a provider that names the prototype', '__proto__/gpt-5.5'],
		['a model that names an object property', 'openai/toString'],
	])('gives no price for %s', async (_name, modelId) => {
		expect(await getModelCost(modelId, fetchMock)).toBeUndefined();
	});
});
