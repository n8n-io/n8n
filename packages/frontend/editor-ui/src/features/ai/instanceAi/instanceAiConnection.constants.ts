import type {
	INSTANCE_AI_MODEL_CREDENTIAL_TYPES,
	INSTANCE_AI_SEARCH_CREDENTIAL_TYPES,
	InstanceAiSandboxProvider,
} from '@n8n/api-types';

import { SANDBOX_PROVIDER_LABELS } from './constants';

export type InstanceAiModelProvider = 'anthropic' | 'openai' | 'openrouter' | 'custom';
export type InstanceAiSearchProvider = 'searxng' | 'brave' | 'disabled';

export const INSTANCE_AI_CURATED_MODELS = {
	anthropic: ['claude-opus-5-5', 'claude-sonnet-5-5'],
	openai: ['gpt-6.1-sol', 'gpt-6-astra'],
	// OpenRouter uses dotted versions for Claude (`claude-opus-5.5`, not `claude-opus-5-5`).
	openrouter: [
		'anthropic/claude-opus-5.5',
		'anthropic/claude-sonnet-5.5',
		'openai/gpt-6.1-sol',
		'openai/gpt-6-astra',
		'moonshotai/kimi-k3',
	],
	custom: [],
} as const satisfies Record<InstanceAiModelProvider, readonly string[]>;

/** The custom option shows the fields of this credential type, so it has no fields of its own. */
export const CUSTOM_MODEL_ENDPOINT_CREDENTIAL_TYPE =
	'customModelEndpointApi' satisfies (typeof INSTANCE_AI_MODEL_CREDENTIAL_TYPES)[number];

export const INSTANCE_AI_MODEL_PROVIDERS = [
	{
		id: 'anthropic',
		credentialType: 'anthropicApi',
		label: 'Anthropic',
		placeholder: 'sk-ant-…',
	},
	{
		id: 'openai',
		credentialType: 'openAiApi',
		label: 'OpenAI',
		placeholder: 'sk-…',
	},
	{
		id: 'openrouter',
		credentialType: 'openRouterApi',
		label: 'OpenRouter',
		placeholder: 'sk-or-…',
	},
	{
		id: 'custom',
		credentialType: CUSTOM_MODEL_ENDPOINT_CREDENTIAL_TYPE,
		label: null,
		placeholder: undefined,
	},
] as const satisfies ReadonlyArray<{
	id: InstanceAiModelProvider;
	credentialType: (typeof INSTANCE_AI_MODEL_CREDENTIAL_TYPES)[number];
	label: string | null;
	/** The placeholder of the API key field. The custom option has no such field. */
	placeholder?: string;
}>;

export const INSTANCE_AI_SANDBOX_PROVIDERS = [
	{
		id: 'n8n-sandbox',
		label: SANDBOX_PROVIDER_LABELS['n8n-sandbox'],
		onboardingLabel: 'n8n Sandbox',
	},
	{ id: 'daytona', label: SANDBOX_PROVIDER_LABELS.daytona, onboardingLabel: 'Daytona' },
] as const satisfies ReadonlyArray<{
	id: InstanceAiSandboxProvider;
	label: string;
	onboardingLabel: string;
}>;

export const INSTANCE_AI_SEARCH_PROVIDERS = [
	{ id: 'searxng', credentialType: 'searXngApi', label: 'SearXNG' },
	{ id: 'brave', credentialType: 'braveSearchApi', label: 'Brave Search' },
] as const satisfies ReadonlyArray<{
	id: Exclude<InstanceAiSearchProvider, 'disabled'>;
	credentialType: (typeof INSTANCE_AI_SEARCH_CREDENTIAL_TYPES)[number];
	label: string;
}>;
