import {
	BRAVE_SEARCH_CREDENTIAL_TYPE,
	isBraveSearchCredentialType,
	type INSTANCE_AI_MODEL_CREDENTIAL_TYPES,
	type INSTANCE_AI_SEARCH_CREDENTIAL_TYPES,
	type InstanceAiSandboxProvider,
} from '@n8n/api-types';
import type { BaseTextKey } from '@n8n/i18n';
import type { ICredentialDataDecryptedObject } from 'n8n-workflow';

import { SANDBOX_PROVIDER_LABELS } from './constants';

export type InstanceAiModelProvider =
	| 'anthropic'
	| 'openai'
	| 'openrouter'
	| 'aws-bedrock'
	| 'google-vertex'
	| 'azure-openai'
	| 'custom';
export type InstanceAiSearchProvider = 'searxng' | 'brave' | 'disabled';
type ModelCredentialType = (typeof INSTANCE_AI_MODEL_CREDENTIAL_TYPES)[number];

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
	'google-vertex': [],
	'azure-openai': [],
	custom: [],
} as const satisfies Record<InstanceAiModelProvider, readonly string[]>;

/** The custom option shows the fields of this credential type, so it has no fields of its own. */
export const CUSTOM_MODEL_ENDPOINT_CREDENTIAL_TYPE =
	'customModelEndpointApi' satisfies (typeof INSTANCE_AI_MODEL_CREDENTIAL_TYPES)[number];

/** The fields of the AWS credential types that the Assistant reads. The other fields are for other AWS services. */
const AWS_BEDROCK_CREDENTIAL_FIELDS = [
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
];

/** The value of the Vertex `project` field that means "read the project ID field" */
const GOOGLE_VERTEX_CUSTOM_PROJECT = '__custom__';

/** The Microsoft Foundry credential types also have classic Azure OpenAI endpoints, which the Assistant does not use. */
const FOUNDRY_ENDPOINT_TYPE = { endpointType: 'foundry' };

/** How the model step shows the fields of a credential type. A type without an entry shows all its fields. */
export const MODEL_CREDENTIAL_FORMS: Partial<
	Record<
		ModelCredentialType,
		{
			/** The name of the sign-in method, for an option with more than one credential type */
			label?: BaseTextKey;
			/** The fields that the Assistant reads. Only these fields are shown and saved. */
			fields?: readonly string[];
			/** Fields that the credential type leaves optional, but the Assistant needs */
			requiredFields?: readonly string[];
			/** Moves saved values that the form does not show into the fields that it shows */
			toFormData?: (saved: ICredentialDataDecryptedObject) => ICredentialDataDecryptedObject;
			/** Values that the form saves without a field, because the Assistant supports only these */
			fixedValues?: Readonly<Record<string, string>>;
		}
	>
> = {
	aws: {
		label: 'instanceAi.onboarding.model.signIn.awsKeys',
		fields: AWS_BEDROCK_CREDENTIAL_FIELDS,
		requiredFields: ['accessKeyId', 'secretAccessKey'],
	},
	awsAssumeRole: {
		label: 'instanceAi.onboarding.model.signIn.awsRole',
		fields: AWS_BEDROCK_CREDENTIAL_FIELDS,
	},
	// The project list needs a saved credential, so the form asks for the project ID.
	// A project that was selected from the list is saved in `project`.
	googleVertexAiApi: {
		fields: ['region', 'email', 'privateKey', 'projectId'],
		toFormData: ({ project, ...saved }) =>
			typeof project === 'string' && project && project !== GOOGLE_VERTEX_CUSTOM_PROJECT
				? { ...saved, projectId: project }
				: saved,
	},
	azureOpenAiApi: {
		label: 'instanceAi.onboarding.model.apiKey',
		fields: ['foundryEndpoint', 'apiKey'],
		fixedValues: FOUNDRY_ENDPOINT_TYPE,
	},
	azureEntraCognitiveServicesOAuth2Api: {
		label: 'instanceAi.onboarding.model.signIn.entraId',
		fields: ['foundryEndpoint', 'tenantId', 'clientId', 'clientSecret'],
		fixedValues: FOUNDRY_ENDPOINT_TYPE,
	},
};

export const INSTANCE_AI_MODEL_PROVIDERS: ReadonlyArray<{
	id: InstanceAiModelProvider;
	/** The credential types that the option saves. The first is the default. */
	credentialTypes: readonly [ModelCredentialType, ...ModelCredentialType[]];
	label: string | null;
	/** The placeholder of the API key field. An option without it shows the fields of its credential type instead. */
	placeholder?: string;
	/** The placeholder of the model field, for an option without a model list */
	modelPlaceholder?: string;
	modelHint?: BaseTextKey;
	/** Says what the automatic API format does. An option with it lets the admin select the API format. */
	apiFormatHint?: BaseTextKey;
}> = [
	{
		id: 'anthropic',
		credentialTypes: ['anthropicApi'],
		label: 'Anthropic',
		placeholder: 'sk-ant-…',
		modelHint: 'instanceAi.onboarding.model.anthropicHint',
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
		// Access keys, or an IAM role that n8n assumes
		credentialTypes: ['aws', 'awsAssumeRole'],
		label: 'Amazon Bedrock',
		// The ID of a model or of an inference profile
		modelPlaceholder: 'eu.anthropic.claude-opus-5-5',
		modelHint: 'instanceAi.onboarding.model.bedrockModelHint',
	},
	{
		id: 'google-vertex',
		credentialTypes: ['googleVertexAiApi'],
		label: 'Google Vertex AI',
		modelPlaceholder: 'claude-opus-5-5',
		modelHint: 'instanceAi.onboarding.model.vertexModelHint',
	},
	{
		id: 'azure-openai',
		// An API key, or an app registration in Microsoft Entra ID
		credentialTypes: ['azureOpenAiApi', 'azureEntraCognitiveServicesOAuth2Api'],
		label: 'Microsoft Foundry',
		// The name of a deployment
		modelPlaceholder: 'claude-opus-5-5',
		modelHint: 'instanceAi.onboarding.model.foundryModelHint',
		apiFormatHint: 'instanceAi.onboarding.model.apiFormat.foundryHint',
	},
	{
		id: 'custom',
		credentialTypes: [CUSTOM_MODEL_ENDPOINT_CREDENTIAL_TYPE],
		label: null,
		modelPlaceholder: 'qwen3-coder',
		apiFormatHint: 'instanceAi.onboarding.model.apiFormat.hint',
	},
];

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
	{ id: 'brave', credentialType: BRAVE_SEARCH_CREDENTIAL_TYPE, label: 'Brave Search' },
] as const satisfies ReadonlyArray<{
	id: Exclude<InstanceAiSearchProvider, 'disabled'>;
	credentialType: (typeof INSTANCE_AI_SEARCH_CREDENTIAL_TYPES)[number];
	label: string;
}>;

/** Also accepts the credential type of the Brave Search package, which older credentials can have. */
export function searchProviderForCredentialType(
	credentialType: string | undefined,
): Exclude<InstanceAiSearchProvider, 'disabled'> | undefined {
	if (isBraveSearchCredentialType(credentialType)) return 'brave';
	return INSTANCE_AI_SEARCH_PROVIDERS.find((provider) => provider.credentialType === credentialType)
		?.id;
}
