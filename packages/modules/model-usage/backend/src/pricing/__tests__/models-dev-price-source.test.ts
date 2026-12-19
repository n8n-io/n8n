import type { Logger } from '@n8n/backend-common';
import type { OutboundHttp } from '@n8n/backend-network';
import type { Mock } from 'vitest';

import { ModelsDevPriceSource } from '../models-dev-price-source';
import type { PriceLookup } from '../price-source';
import { describePriceSourceContract } from './price-source.contract';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** A part of the models.dev response. Prices are in USD for one million tokens. */
function modelsDevResponse(gpt4oInput = 2.5) {
	return {
		openai: {
			id: 'openai',
			name: 'OpenAI',
			models: {
				'gpt-4o': {
					id: 'gpt-4o',
					name: 'GPT-4o',
					cost: { input: gpt4oInput, output: 10, cache_read: 1.25 },
				},
				'gpt-without-price': { id: 'gpt-without-price', name: 'No price' },
			},
		},
		anthropic: {
			id: 'anthropic',
			name: 'Anthropic',
			models: {
				'claude-opus-4-5': {
					id: 'claude-opus-4-5',
					name: 'Claude Opus 4.5',
					cost: { input: 5, output: 25, cache_read: 0.5, cache_write: 6.25 },
				},
				'claude-old': {
					id: 'claude-old',
					name: 'Claude Old',
					status: 'deprecated',
					cost: { input: 1, output: 1 },
				},
			},
		},
		azure: {
			id: 'azure',
			name: 'Azure',
			models: { 'gpt-4o': { id: 'gpt-4o', name: 'GPT-4o', cost: { input: 3, output: 12 } } },
		},
		'amazon-bedrock': {
			id: 'amazon-bedrock',
			name: 'Amazon Bedrock',
			models: {
				'anthropic.claude-haiku-4-5-20251001-v1:0': {
					id: 'anthropic.claude-haiku-4-5-20251001-v1:0',
					name: 'Claude Haiku 4.5',
					cost: { input: 1, output: 5 },
				},
			},
		},
		'google-vertex': {
			id: 'google-vertex',
			name: 'Vertex',
			models: {
				'claude-opus-4': {
					id: 'claude-opus-4',
					name: 'Claude Opus 4',
					cost: { input: 15, output: 75 },
				},
			},
		},
		ollama: {
			id: 'ollama',
			name: 'Ollama',
			models: { llama3: { id: 'llama3', name: 'Llama 3', cost: { input: 1, output: 1 } } },
		},
	};
}

function call(provider: string, model: string): PriceLookup {
	return { provider, model, inputTokens: 100, finishedAt: new Date() };
}

function createSource(fetch: Mock) {
	const logger = { warn: vi.fn(), scoped: vi.fn() };
	logger.scoped.mockReturnValue(logger);
	const outboundHttp = { transport: () => ({ asCustomFetch: () => fetch }) };

	const source = new ModelsDevPriceSource(
		logger as unknown as Logger,
		outboundHttp as unknown as OutboundHttp,
	);
	return { source, logger };
}

function respondWith(body: unknown) {
	return async () => new Response(JSON.stringify(body));
}

async function loadedSource(body: unknown = modelsDevResponse()) {
	const { source } = createSource(vi.fn(respondWith(body)));
	await source.loadIfDue();
	return source;
}

describePriceSourceContract('ModelsDevPriceSource', {
	empty: () => createSource(vi.fn(async () => await new Promise<never>(() => {}))).source,
	loaded: loadedSource,
	knownCall: call('openai', 'gpt-4o'),
	unknownCall: call('openai', 'gpt-unknown'),
});

describe('ModelsDevPriceSource', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('converts the prices for one million tokens to prices for one token', async () => {
		const source = await loadedSource();

		expect(source.lookup(call('anthropic', 'claude-opus-4-5'))).toEqual({
			input: 5 / 1_000_000,
			output: 25 / 1_000_000,
			cacheRead: 0.5 / 1_000_000,
			cacheWrite: 6.25 / 1_000_000,
			// models.dev lists the 5-minute write. The 1-hour write costs 1.6 times that rate.
			cacheWriteLongTtl: 10 / 1_000_000,
		});
	});

	it('gives a model without a cache write price the write premiums over its input price', async () => {
		const source = await loadedSource();

		expect(source.lookup(call('openai', 'gpt-4o'))).toMatchObject({
			cacheWrite: (2.5 * 1.25) / 1_000_000,
			cacheWriteLongTtl: (2.5 * 2) / 1_000_000,
		});
	});

	it('finds the models of Azure and Bedrock under the host IDs of the records', async () => {
		const source = await loadedSource();

		expect(source.lookup(call('azure-openai', 'gpt-4o'))?.input).toBe(3 / 1_000_000);
		expect(
			source.lookup(call('aws-bedrock', 'anthropic.claude-haiku-4-5-20251001-v1:0'))?.input,
		).toBe(1 / 1_000_000);
	});

	it.each([
		['openai', 'gpt-4o-2024-08-06', 2.5],
		['anthropic', 'claude-opus-4-5-20251101', 5],
		['google-vertex', 'claude-opus-4@20250514', 15],
		['aws-bedrock', 'us.anthropic.claude-haiku-4-5-20251001-v1:0', 1],
	])(
		'prices %s model %s from the model without its date or region',
		async (provider, model, input) => {
			const source = await loadedSource();

			expect(source.lookup(call(provider, model))?.input).toBe(input / 1_000_000);
		},
	);

	it.each([
		['ollama', 'llama3'],
		['openai', 'gpt-without-price'],
		['unknown-host', 'gpt-4o'],
	])('gives no prices for %s model %s', async (provider, model) => {
		expect((await loadedSource()).lookup(call(provider, model))).toBeUndefined();
	});

	it('prices a deprecated model, which still runs until the provider shuts it down', async () => {
		const source = await loadedSource();

		expect(source.lookup(call('anthropic', 'claude-old'))).toMatchObject({
			input: 1 / 1_000_000,
			output: 1 / 1_000_000,
		});
	});

	it('starts one load for many lookups', async () => {
		const fetch = vi.fn(respondWith(modelsDevResponse()));
		const { source } = createSource(fetch);

		source.lookup(call('openai', 'gpt-4o'));
		source.lookup(call('openai', 'gpt-4o'));
		source.revision();
		await source.loadIfDue();

		expect(fetch).toHaveBeenCalledTimes(1);
		expect(source.lookup(call('openai', 'gpt-4o'))).toBeDefined();
	});

	it('loads again after a day, and changes the revision only when the priced models change', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const fetch = vi.fn(respondWith(modelsDevResponse()));
		const { source } = createSource(fetch);
		await source.loadIfDue();
		const firstRevision = source.revision();

		vi.advanceTimersByTime(DAY_MS - 1);
		await source.loadIfDue();
		expect(fetch).toHaveBeenCalledTimes(1);

		vi.advanceTimersByTime(1);
		await source.loadIfDue();
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(source.revision()).toBe(firstRevision);

		// A new price for a priced model loads, but prices no stored call again.
		fetch.mockImplementation(respondWith(modelsDevResponse(3)));
		vi.advanceTimersByTime(DAY_MS);
		await source.loadIfDue();
		expect(source.lookup(call('openai', 'gpt-4o'))?.input).toBe(3 / 1_000_000);
		expect(source.revision()).toBe(firstRevision);

		// A model that gets a price can price stored calls.
		const withNewModel = modelsDevResponse(3);
		withNewModel.openai.models['gpt-without-price'] = {
			id: 'gpt-without-price',
			name: 'No price',
			cost: { input: 1, output: 2 },
		} as (typeof withNewModel.openai.models)['gpt-without-price'];
		fetch.mockImplementation(respondWith(withNewModel));
		vi.advanceTimersByTime(DAY_MS);
		await source.loadIfDue();
		expect(source.revision()).not.toBe(firstRevision);
	});

	it('keeps the last good prices after a failed load, and tries again an hour later', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const fetch = vi.fn(respondWith(modelsDevResponse()));
		const { source, logger } = createSource(fetch);
		await source.loadIfDue();
		const revision = source.revision();

		fetch.mockImplementation(async () => new Response('', { status: 503 }));
		vi.advanceTimersByTime(DAY_MS);
		await source.loadIfDue();

		expect(source.revision()).toBe(revision);
		expect(source.lookup(call('openai', 'gpt-4o'))).toBeDefined();
		expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
			'Could not load model prices from models.dev. The prices from the last load stay in use',
			expect.anything(),
		);

		vi.advanceTimersByTime(HOUR_MS - 1);
		await source.loadIfDue();
		expect(fetch).toHaveBeenCalledTimes(2);

		vi.advanceTimersByTime(1);
		await source.loadIfDue();
		expect(fetch).toHaveBeenCalledTimes(3);
		expect(logger.warn).toHaveBeenCalledTimes(1);
	});

	it('keeps the last good prices when a response has no prices', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const fetch = vi.fn(respondWith(modelsDevResponse()));
		const { source, logger } = createSource(fetch);
		await source.loadIfDue();
		const revision = source.revision();

		fetch.mockImplementation(respondWith({}));
		vi.advanceTimersByTime(DAY_MS);
		await source.loadIfDue();

		expect(source.revision()).toBe(revision);
		expect(source.lookup(call('openai', 'gpt-4o'))).toBeDefined();
		expect(logger.warn).toHaveBeenCalledTimes(1);
	});

	it('gives no prices for a model with a negative price', async () => {
		const response = modelsDevResponse();
		response.openai.models['gpt-4o'].cost.input = -1;

		expect((await loadedSource(response)).lookup(call('openai', 'gpt-4o'))).toBeUndefined();
	});

	it('warns that calls are stored without a cost when no prices loaded yet', async () => {
		const { source, logger } = createSource(vi.fn(async () => new Response('', { status: 503 })));

		await source.loadIfDue();

		expect(source.revision()).toBeUndefined();
		expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
			'Could not load model prices from models.dev. Model calls are stored without a cost until a load works',
			expect.anything(),
		);
	});
});
