import { isRecord } from '@n8n/utils/is-record';
import type { INodeCredentials } from 'n8n-workflow';

import type { LlmUsageCredential } from './types';

/**
 * Provider names that client libraries report, mapped to the host IDs of the model catalog.
 * Each host has its own prices and model IDs, so hosts are never merged into one name.
 */
const PROVIDER_ALIASES: Readonly<Record<string, string>> = {
	google_genai: 'google',
	google_vertexai: 'google-vertex',
	vertexai: 'google-vertex',
	azure: 'azure-openai',
	azure_openai: 'azure-openai',
	amazon_bedrock: 'aws-bedrock',
	'amazon-bedrock': 'aws-bedrock',
	bedrock: 'aws-bedrock',
	mistralai: 'mistral',
	moonshot: 'moonshotai',
	dashscope: 'alibaba',
};

/**
 * The host of each LLM credential type. Many providers answer in the OpenAI format, so a
 * node's credential names the provider better than the response does.
 */
const PROVIDER_BY_CREDENTIAL: Readonly<Record<string, string>> = {
	openAiApi: 'openai',
	azureOpenAiApi: 'azure-openai',
	azureEntraCognitiveServicesOAuth2Api: 'azure-openai',
	anthropicApi: 'anthropic',
	googlePalmApi: 'google',
	googleVertexAiApi: 'google-vertex',
	moonshotApi: 'moonshotai',
	minimaxApi: 'minimax',
	alibabaCloudApi: 'alibaba',
	mistralCloudApi: 'mistral',
	deepSeekApi: 'deepseek',
	xAiApi: 'xai',
	groqApi: 'groq',
	cohereApi: 'cohere',
	nvidiaApi: 'nvidia',
	openRouterApi: 'openrouter',
	ollamaApi: 'ollama',
	perplexityApi: 'perplexity',
	vercelAiGatewayApi: 'vercel',
	lemonadeApi: 'lemonade',
	huggingFaceApi: 'huggingface',
};

/** One provider name for pricing and identity. AI SDK names carry a transport, as in `openai.chat`. */
export function normalizeProvider(name: string): string {
	const lower = name.toLowerCase().split('.')[0];
	return Object.hasOwn(PROVIDER_ALIASES, lower) ? PROVIDER_ALIASES[lower] : lower;
}

/** The provider that a node credential type belongs to, when it is an LLM credential. */
export function providerFromCredential(credentialType: string | undefined): string | undefined {
	if (credentialType === undefined || !Object.hasOwn(PROVIDER_BY_CREDENTIAL, credentialType)) {
		return undefined;
	}
	return PROVIDER_BY_CREDENTIAL[credentialType];
}

/** The provider of the first LLM credential among a node's credential types. */
export function providerFromCredentials(credentialTypes: string[]): string | undefined {
	return credentialTypes.map(providerFromCredential).find((provider) => provider !== undefined);
}

/**
 * The node credential that pays for a call: the slot of `credentialType` when the caller knows
 * it, else the node's only LLM credential. Undefined when the choice is not clear.
 */
export function credentialFromNode(
	credentials: INodeCredentials | undefined,
	credentialType?: string,
): LlmUsageCredential | undefined {
	if (!credentials) return undefined;

	let slotType = credentialType;
	if (slotType === undefined) {
		const llmSlotTypes = Object.keys(credentials).filter((type) => providerFromCredential(type));
		if (llmSlotTypes.length === 1) slotType = llmSlotTypes[0];
	}
	const slot =
		slotType !== undefined && Object.hasOwn(credentials, slotType)
			? credentials[slotType]
			: undefined;

	if (slot?.__aiGatewayManaged) return { managedBy: 'aiGateway' };
	return slot?.id ? { id: slot.id } : undefined;
}

/** Checks a credential that arrives untyped, such as one that a host sets on a model config. */
export function isLlmUsageCredential(value: unknown): value is LlmUsageCredential {
	if (!isRecord(value)) return false;
	return (
		typeof value.id === 'string' ||
		value.managedBy === 'aiGateway' ||
		value.managedBy === 'assistant'
	);
}
