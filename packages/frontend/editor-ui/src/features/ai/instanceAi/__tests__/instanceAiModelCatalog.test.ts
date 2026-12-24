import type { InstanceAiModelCatalogResponse } from '@n8n/api-types';

import { INSTANCE_AI_CURATED_MODELS } from '../instanceAiConnection.constants';
import { getAllInstanceAiModelOptions, getInstanceAiModelOptions } from '../instanceAiModelCatalog';

const catalog: InstanceAiModelCatalogResponse['models'] = {
	anthropic: [
		{ id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
		{ id: 'claude-zeta', name: 'Claude Zeta', releaseDate: '2026-05-01' },
		{ id: 'claude-beta', name: 'Claude Beta', releaseDate: '2026-03-01' },
		{ id: 'claude-delta', name: 'Claude Delta', releaseDate: '2026-03-01' },
		{ id: 'claude-alpha', name: 'Claude Alpha' },
		{ id: 'claude-invalid', name: 'Claude Invalid', releaseDate: 'unknown' },
	],
	openai: [],
	openrouter: [],
};

describe('getInstanceAiModelOptions', () => {
	it('uses curated recommendations immediately without a catalog', () => {
		const options = getInstanceAiModelOptions('anthropic', null, '');

		expect(options.map(({ id }) => id)).toEqual(INSTANCE_AI_CURATED_MODELS.anthropic);
		expect(options.map(({ recommended }) => recommended)).toEqual([true, false]);
	});

	it('enriches and de-duplicates recommendations before newest dynamic models', () => {
		const options = getInstanceAiModelOptions('anthropic', catalog, '');

		expect(options).toEqual([
			{ id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', recommended: true },
			{ id: 'claude-opus-5-5', name: 'claude-opus-5-5', recommended: false },
			{ id: 'claude-zeta', name: 'Claude Zeta', recommended: false },
			{ id: 'claude-beta', name: 'Claude Beta', recommended: false },
			{ id: 'claude-delta', name: 'Claude Delta', recommended: false },
			{ id: 'claude-alpha', name: 'Claude Alpha', recommended: false },
			{ id: 'claude-invalid', name: 'Claude Invalid', recommended: false },
		]);
	});

	it('recommends Sol before Astra and keeps a saved older model selectable', () => {
		const options = getInstanceAiModelOptions('openai', catalog, 'gpt-6.1-sol');

		expect(options).toEqual([
			{ id: 'gpt-6.2-sol', name: 'gpt-6.2-sol', recommended: true },
			{ id: 'gpt-6.3-astra', name: 'gpt-6.3-astra', recommended: false },
			{ id: 'gpt-6.1-sol', name: 'gpt-6.1-sol', recommended: false },
		]);
	});

	it('keeps Claude recommended on OpenRouter and lists Sol before Astra', () => {
		const options = getInstanceAiModelOptions('openrouter', null, '');

		expect(options[0]).toMatchObject({
			id: expect.stringMatching(/^anthropic\/claude-/),
			recommended: true,
		});

		expect(options.filter(({ id }) => id.startsWith('openai/'))).toEqual([
			{ id: 'openai/gpt-6.2-sol', name: 'openai/gpt-6.2-sol', recommended: false },
			{ id: 'openai/gpt-6.3-astra', name: 'openai/gpt-6.3-astra', recommended: false },
		]);
	});

	it('lists Healthcare models last, newest first, and keeps a saved model missing from the catalog', () => {
		const options = getInstanceAiModelOptions(
			'openai',
			{
				...catalog,
				openai: [
					{ id: 'astra-healthcare', name: 'Astra Healthcare', releaseDate: '2026-11-24' },
					{ id: 'luna-healthcare', name: 'Luna Healthcare', releaseDate: '2026-12-11' },
					{ id: 'terra', name: 'Terra', releaseDate: '2026-10-26' },
				],
			},
			'saved-healthcare',
		);

		expect(options.map(({ id }) => id)).toEqual([
			'gpt-6.2-sol',
			'gpt-6.3-astra',
			'terra',
			'luna-healthcare',
			'astra-healthcare',
			'saved-healthcare',
		]);
	});

	it('sorts a saved catalog model by its release date', () => {
		const options = getInstanceAiModelOptions('anthropic', catalog, 'claude-beta');

		expect(options.map(({ id }) => id)).toEqual([
			...INSTANCE_AI_CURATED_MODELS.anthropic,
			'claude-zeta',
			'claude-beta',
			'claude-delta',
			'claude-alpha',
			'claude-invalid',
		]);
	});

	it('does not provide catalog options for custom endpoints', () => {
		expect(getInstanceAiModelOptions('custom', catalog, 'custom-model')).toEqual([]);
	});

	it('combines every provider when the configured provider is masked', () => {
		const options = getAllInstanceAiModelOptions(
			{
				...catalog,
				openai: [{ id: 'gpt-dynamic', name: 'GPT Dynamic', releaseDate: '2026-04-01' }],
				openrouter: [
					{
						id: 'openrouter/dynamic',
						name: 'OpenRouter Dynamic',
						releaseDate: '2026-02-01',
					},
				],
			},
			'saved-env-model',
		);
		const curatedIds = [
			...INSTANCE_AI_CURATED_MODELS.anthropic,
			...INSTANCE_AI_CURATED_MODELS.openai,
			...INSTANCE_AI_CURATED_MODELS.openrouter,
		];

		expect(options.slice(0, curatedIds.length).map(({ id }) => id)).toEqual(curatedIds);
		expect(options.map(({ id }) => id)).toEqual(
			expect.arrayContaining([
				'claude-zeta',
				'gpt-dynamic',
				'openrouter/dynamic',
				'saved-env-model',
			]),
		);
		expect(options.filter(({ recommended }) => recommended).map(({ id }) => id)).toEqual([
			'claude-sonnet-5-5',
		]);
	});
});
