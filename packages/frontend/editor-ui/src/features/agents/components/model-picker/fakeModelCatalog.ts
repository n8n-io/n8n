import { isAgentModelProvider } from '../../model-providers';
import catalog from './fakeModelCatalog.json';
import type { AgentModelProvider } from '../../model-providers';
import type { ModelPickerConnection, ModelPickerModel } from './modelPicker.utils';

/**
 * The providers the n8n AI gateway serves today. The live list comes from the
 * gateway service. Both the new picker's Gateway credits and the "Current picker"
 * scenario's stand-in gateway use this copy.
 */
export const STAND_IN_GATEWAY_PROVIDERS: AgentModelProvider[] = [
	'google',
	'openai',
	'anthropic',
	'moonshotai',
	'alibaba',
	'minimax',
];

// ponytail: a static catalogue stands in for the model catalog, so the picker
// needs no backend. It is the catalogue of the earlier HTML prototype (v5):
// about 1,100 models, including image, video, speech, embedding and rerank
// models, dated snapshots and OpenRouter variants. Each model lists only the
// agent providers that really serve it: a maker's own key runs that maker's
// models, while gateways and clouds (OpenRouter, Vercel, Bedrock, Vertex,
// Foundry, Groq, NVIDIA) carry many makers. Replace it with `useModelCatalog()`
// when the real catalog reports one entry for each model.
export const FAKE_MODEL_CATALOG: ModelPickerModel[] = catalog.map((model) => ({
	...model,
	providers: model.providers.filter(isAgentModelProvider),
}));

/**
 * Prototype scenario: Gateway credits for each provider the gateway serves, and a set
 * of demo credentials, some providers with several and some with one. Gateway credits
 * are one credential of a provider, as in the product, and they share one balance.
 * Groq and a few others have none, so the walkthrough can connect a new provider.
 */
export const FAKE_MODEL_CONNECTIONS: ModelPickerConnection[] = [
	...STAND_IN_GATEWAY_PROVIDERS.map<ModelPickerConnection>((provider) => ({
		id: `gateway:${provider}`,
		name: 'Gateway credits',
		kind: 'gateway',
		providers: [provider],
		balance: '$1.48',
	})),
	{
		id: 'anthropic-account',
		name: 'Anthropic account',
		kind: 'credential',
		providers: ['anthropic'],
	},
	{ id: 'anthropic-team', name: 'Anthropic · Team', kind: 'credential', providers: ['anthropic'] },
	{
		id: 'anthropic-production',
		name: 'Anthropic · Production',
		kind: 'credential',
		providers: ['anthropic'],
	},
	{
		id: 'openrouter-account',
		name: 'OpenRouter account',
		kind: 'credential',
		providers: ['openrouter'],
	},
	{
		id: 'openrouter-team',
		name: 'OpenRouter · Team',
		kind: 'credential',
		providers: ['openrouter'],
	},
	{ id: 'openai-account', name: 'OpenAI account', kind: 'credential', providers: ['openai'] },
	{ id: 'openai-team', name: 'OpenAI · Team', kind: 'credential', providers: ['openai'] },
	{
		id: 'google-account',
		name: 'Google Gemini account',
		kind: 'credential',
		providers: ['google'],
	},
	{ id: 'xai-account', name: 'xAI account', kind: 'credential', providers: ['xai'] },
	{ id: 'deepseek-account', name: 'DeepSeek account', kind: 'credential', providers: ['deepseek'] },
	{ id: 'mistral-account', name: 'Mistral account', kind: 'credential', providers: ['mistral'] },
	{ id: 'mistral-eu', name: 'Mistral · EU', kind: 'credential', providers: ['mistral'] },
	{
		id: 'aws-bedrock-production',
		name: 'AWS Bedrock · Production',
		kind: 'credential',
		providers: ['aws-bedrock'],
	},
];
