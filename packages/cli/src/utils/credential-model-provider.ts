import { INSTANCE_AI_MODEL_CREDENTIAL_TYPES } from '@n8n/api-types';

/** Credential types we support and their model provider mapping. */
export const CREDENTIAL_TO_MODEL_PROVIDER: Record<string, string> = {
	openAiApi: 'openai',
	anthropicApi: 'anthropic',
	googlePalmApi: 'google',
	groqApi: 'groq',
	deepSeekApi: 'deepseek',
	mistralCloudApi: 'mistral',
	xAiApi: 'xai',
	openRouterApi: 'openrouter',
	openCodeApi: 'openai',
	openCodeGoApi: 'openai',
	cohereApi: 'cohere',
	// An OpenAI-compatible gateway, so it takes the routes of an OpenAI credential with a custom URL
	customModelEndpointApi: 'openai',
	aws: 'aws-bedrock',
	awsAssumeRole: 'aws-bedrock',
	googleVertexAiApi: 'google-vertex',
	azureOpenAiApi: 'azure-openai',
	azureEntraCognitiveServicesOAuth2Api: 'azure-openai',
} satisfies Record<(typeof INSTANCE_AI_MODEL_CREDENTIAL_TYPES)[number], string>;
