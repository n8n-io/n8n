import { AGENT_MODEL_PROVIDERS } from '@n8n/api-types';
import type { CatalogV1 } from '@n8n/backend-module-model-catalog';

import {
	filterOfferedAgentModelProviders,
	toAgentCatalogModel,
	toAgentProviderCatalog,
} from '../model-catalog';

describe('toAgentCatalogModel', () => {
	it('maps the catalog fields that the picker reads', () => {
		expect(
			toAgentCatalogModel('claude-sonnet-4-6', {
				name: 'Claude Sonnet 4.6',
				releaseDate: '2026-02',
				contextWindowTokens: 1_000_000,
				capabilities: {
					reasoning: { supported: true },
					toolCalling: { supported: true },
					inputModalities: { text: true, image: true, audio: false },
					outputModalities: { text: true },
				},
				pricing: { input: 3, output: 15, cache: { read: 0.3, write: 3.75 } },
			}),
		).toEqual({
			id: 'claude-sonnet-4-6',
			name: 'Claude Sonnet 4.6',
			releaseDate: '2026-02',
			reasoning: true,
			toolCall: true,
			cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
			limits: { context: 1_000_000 },
			modalities: { input: ['text', 'image'], output: ['text'] },
		});
	});

	it('leaves out what the catalog does not know', () => {
		expect(toAgentCatalogModel('new-model', { pricing: { input: 1 } })).toEqual({
			id: 'new-model',
			name: 'new-model',
			toolCall: false,
		});
	});
});

describe('toAgentProviderCatalog', () => {
	it('offers the picker providers, without deprecated and retired models', () => {
		const providers: CatalogV1['providers'] = {
			openai: {
				name: 'OpenAI',
				models: {
					'gpt-5.5': { name: 'GPT-5.5', status: 'active' },
					'gpt-4o': { name: 'GPT-4o', status: 'deprecated' },
					'gpt-5': { name: 'GPT-5', status: 'retired' },
				},
			},
			'google-vertex-anthropic': { models: { 'claude-opus-5': {} } },
		};

		expect(
			toAgentProviderCatalog({ schemaVersion: 1, revision: 'r', notice: 'n', providers }),
		).toEqual({
			openai: {
				id: 'openai',
				name: 'OpenAI',
				models: { 'gpt-5.5': { id: 'gpt-5.5', name: 'GPT-5.5', toolCall: false } },
			},
		});
	});

	it('is empty when the catalog is not loaded', () => {
		expect(toAgentProviderCatalog(undefined)).toEqual({});
	});
});

describe('filterOfferedAgentModelProviders', () => {
	it('keeps only providers offered by the agents UI', () => {
		const catalog = {
			openai: { id: 'openai', name: 'OpenAI', models: {} },
			groq: { id: 'groq', name: 'Groq', models: {} },
			ollama: { id: 'ollama', name: 'Ollama', models: { 'uninstalled:latest': {} } },
			'google-vertex': {
				id: 'google-vertex',
				name: 'Google Vertex AI',
				models: {
					'gemini-2.5-pro': { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', toolCall: false },
				},
			},
			unsupported: { id: 'unsupported', name: 'Unsupported', models: {} },
			'another-provider': { id: 'another-provider', name: 'Another', models: {} },
		};

		const filtered = filterOfferedAgentModelProviders(catalog);

		expect(filtered).toEqual({
			openai: catalog.openai,
			groq: catalog.groq,
			'google-vertex': catalog['google-vertex'],
		});
	});

	it('preserves the shared provider order', () => {
		const catalog = Object.fromEntries(
			[...AGENT_MODEL_PROVIDERS]
				.reverse()
				.map((provider) => [provider, { id: provider, name: provider, models: {} }]),
		);

		expect(Object.keys(filterOfferedAgentModelProviders(catalog))).toEqual(
			AGENT_MODEL_PROVIDERS.filter((provider) => provider !== 'ollama'),
		);
	});
});
