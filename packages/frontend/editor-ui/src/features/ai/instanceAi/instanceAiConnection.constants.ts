import type {
	INSTANCE_AI_MODEL_CREDENTIAL_TYPES,
	INSTANCE_AI_SEARCH_CREDENTIAL_TYPES,
	InstanceAiSandboxProvider,
} from '@n8n/api-types';

import { SANDBOX_PROVIDER_LABELS } from './constants';

export type InstanceAiModelProvider =
	| 'anthropic'
	| 'openai'
	| 'openrouter'
	| 'aws-bedrock'
	| 'custom';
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
	'aws-bedrock': [],
	custom: [],
} as const satisfies Record<InstanceAiModelProvider, readonly string[]>;

/** The custom option shows the fields of this credential type, so it has no fields of its own. */
export const CUSTOM_MODEL_ENDPOINT_CREDENTIAL_TYPE =
	'customModelEndpointApi' satisfies (typeof INSTANCE_AI_MODEL_CREDENTIAL_TYPES)[number];

/** Bedrock signs in with access keys, or with an IAM role that n8n assumes. The first is the default. */
export const AWS_BEDROCK_CREDENTIAL_TYPES = [
	'aws',
	'awsAssumeRole',
] as const satisfies ReadonlyArray<(typeof INSTANCE_AI_MODEL_CREDENTIAL_TYPES)[number]>;

/** The fields of the AWS credential types that the Assistant reads. The other fields are for other AWS services. */
export const AWS_BEDROCK_CREDENTIAL_FIELDS: ReadonlySet<string> = new Set([
	'region',
	'accessKeyId',
	'secretAccessKey',
	'temporaryCredentials',
	'sessionToken',
	'useSystemCredentialsForRole',
	'stsAccessKeyId',
	'stsSecretAccessKey',
	'stsSessionToken',
	'roleArn',
	'externalId',
	'roleSessionName',
	'customEndpoints',
	'bedrockRuntimeEndpoint',
]);

export const INSTANCE_AI_MODEL_PROVIDERS = [
	{
		id: 'anthropic',
		credentialTypes: ['anthropicApi'],
		label: 'Anthropic',
		placeholder: 'sk-ant-…',
	},
	{
		id: 'openai',
		credentialTypes: ['openAiApi'],
		label: 'OpenAI',
		placeholder: 'sk-…',
	},
	{
		id: 'openrouter',
		credentialTypes: ['openRouterApi'],
		label: 'OpenRouter',
		placeholder: 'sk-or-…',
	},
	{
		id: 'aws-bedrock',
		credentialTypes: AWS_BEDROCK_CREDENTIAL_TYPES,
		label: 'Amazon Bedrock',
		placeholder: undefined,
	},
	{
		id: 'custom',
		credentialTypes: [CUSTOM_MODEL_ENDPOINT_CREDENTIAL_TYPE],
		label: null,
		placeholder: undefined,
	},
] as const satisfies ReadonlyArray<{
	id: InstanceAiModelProvider;
	/** The credential types that the option saves. The first is the default. */
	credentialTypes: ReadonlyArray<(typeof INSTANCE_AI_MODEL_CREDENTIAL_TYPES)[number]>;
	label: string | null;
	/** The placeholder of the API key field. Options with credential fields of their own have no such field. */
	placeholder?: string;
}>;

/** The model option that saves this credential type. */
export function modelProviderForCredentialType(type: string | undefined) {
	return INSTANCE_AI_MODEL_PROVIDERS.find(({ credentialTypes }) =>
		credentialTypes.some((credentialType) => credentialType === type),
	)?.id;
}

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
