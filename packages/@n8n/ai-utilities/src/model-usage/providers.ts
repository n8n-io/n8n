import { isRecord } from '@n8n/utils/is-record';
import type { INodeCredentials } from 'n8n-workflow';

import type { ModelUsageCredential } from './types';

/**
 * Provider names that client libraries report, mapped to the host IDs of the model catalog.
 * Each host has its own prices and model IDs, so hosts are never merged into one name.
 */
const PROVIDER_ALIASES: ReadonlyMap<string, string> = new Map([
	['google_genai', 'google'],
	['google_vertexai', 'google-vertex'],
	['vertexai', 'google-vertex'],
	['azure', 'azure-openai'],
	['azure_openai', 'azure-openai'],
	['amazon_bedrock', 'aws-bedrock'],
	['amazon-bedrock', 'aws-bedrock'],
	['bedrock', 'aws-bedrock'],
	['mistralai', 'mistral'],
	['moonshot', 'moonshotai'],
	['dashscope', 'alibaba'],
]);

/**
 * The host of each model credential type. Many providers answer in the OpenAI format, so a
 * node's credential names the provider better than the response does.
 */
const PROVIDER_BY_CREDENTIAL: ReadonlyMap<string, string> = new Map([
	['openAiApi', 'openai'],
	['azureOpenAiApi', 'azure-openai'],
	['azureEntraCognitiveServicesOAuth2Api', 'azure-openai'],
	['anthropicApi', 'anthropic'],
	['googlePalmApi', 'google'],
	['googleVertexAiApi', 'google-vertex'],
	['moonshotApi', 'moonshotai'],
	['minimaxApi', 'minimax'],
	['alibabaCloudApi', 'alibaba'],
	['mistralCloudApi', 'mistral'],
	['deepSeekApi', 'deepseek'],
	['xAiApi', 'xai'],
	['groqApi', 'groq'],
	['cohereApi', 'cohere'],
	['nvidiaApi', 'nvidia'],
	['openRouterApi', 'openrouter'],
	['ollamaApi', 'ollama'],
	['perplexityApi', 'perplexity'],
	['vercelAiGatewayApi', 'vercel'],
	['lemonadeApi', 'lemonade'],
	['huggingFaceApi', 'huggingface'],
	// Not catalog hosts, so their calls stay unpriced. Both use the OpenAI client, so without
	// these entries the calls would show as `openai` and get OpenAI prices.
	['databricksOAuth2Api', 'databricks'],
	['customModelEndpointApi', 'custom-endpoint'],
]);

/** One provider name for pricing and identity. AI SDK names carry a transport, as in `openai.chat`. */
export function normalizeProvider(name: string): string {
	const lower = name.toLowerCase().split('.')[0];
	return PROVIDER_ALIASES.get(lower) ?? lower;
}

/** The provider that a node credential type belongs to, when it is a model credential. */
export function providerFromCredential(credentialType: string | undefined): string | undefined {
	return credentialType === undefined ? undefined : PROVIDER_BY_CREDENTIAL.get(credentialType);
}

/** The provider of the first model credential among a node's credential types. */
export function providerFromCredentials(credentialTypes: string[]): string | undefined {
	return credentialTypes.map(providerFromCredential).find((provider) => provider !== undefined);
}

/**
 * The node credential that pays for a call: the slot of `credentialType` when the caller knows
 * it, else the node's only model credential, else the node's only credential (AWS for Bedrock, a
 * Google service account for Vertex). Undefined when the choice is not clear.
 */
export function credentialFromNode(
	credentials: INodeCredentials | undefined,
	credentialType?: string,
): ModelUsageCredential | undefined {
	if (!credentials) return undefined;

	let slotType = credentialType;
	if (slotType === undefined) {
		const slotTypes = Object.keys(credentials);
		const modelSlotTypes = slotTypes.filter((type) => providerFromCredential(type));
		if (modelSlotTypes.length === 1) slotType = modelSlotTypes[0];
		else if (modelSlotTypes.length === 0 && slotTypes.length === 1) slotType = slotTypes[0];
	}
	const slot =
		slotType !== undefined && Object.hasOwn(credentials, slotType)
			? credentials[slotType]
			: undefined;

	if (slot?.__aiGatewayManaged) return { managedBy: 'aiGateway' };
	return slot?.id ? { id: slot.id } : undefined;
}

/** Checks a credential that arrives untyped, such as one that a host sets on a model config. */
export function isModelUsageCredential(value: unknown): value is ModelUsageCredential {
	if (!isRecord(value)) return false;
	return (
		typeof value.id === 'string' ||
		value.managedBy === 'aiGateway' ||
		value.managedBy === 'assistant'
	);
}
