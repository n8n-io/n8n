import {
	AGENT_MODEL_PROVIDER_CREDENTIAL_TYPES,
	type AgentChatModelNode,
	type AgentCatalogModel,
	type AgentModelProvider,
	type AgentModelsUnavailableReason,
} from '@n8n/api-types';

export {
	AGENT_MODEL_PROVIDERS,
	isAgentModelProvider,
	type AgentModelProvider,
} from '@n8n/api-types';

export interface AgentModelOption {
	provider: AgentModelProvider;
	model: string;
	name: string;
	description?: string | null;
	createdAt?: string | null;
	metadata: {
		functionCalling: boolean;
		available: boolean;
	};
	/** The catalog entry: prices, context window and modalities, when known. */
	details?: AgentCatalogModel;
}

export interface AgentModelsForProvider {
	models: AgentModelOption[];
	/** The list could not be retrieved, as opposed to being genuinely empty. */
	unavailable?: boolean;
	/** Set with `unavailable` when the user can fix the cause. */
	unavailableReason?: AgentModelsUnavailableReason;
}

export type AgentModelsByProvider = Partial<Record<AgentModelProvider, AgentModelsForProvider>>;
export type AgentCredentialsByProvider = Partial<Record<AgentModelProvider, string | null>>;

export interface AgentModelSelection {
	provider: AgentModelProvider;
	model: string;
}

/**
 * Presentation only. The provider's credential types live in
 * `AGENT_MODEL_PROVIDER_CREDENTIAL_TYPES` (`@n8n/api-types`) so the backend's
 * n8n Connect gate and this picker cannot drift apart.
 */
export const AGENT_MODEL_PROVIDER_DEFINITIONS = {
	openai: { displayName: 'OpenAI' },
	anthropic: { displayName: 'Anthropic' },
	ollama: { displayName: 'Ollama' },
	google: { displayName: 'Google' },
	'google-vertex': { displayName: 'Google Vertex AI' },
	'azure-openai': { displayName: 'Microsoft Foundry' },
	'aws-bedrock': { displayName: 'AWS Bedrock', isAggregator: true },
	xai: { displayName: 'xAI' },
	groq: { displayName: 'Groq' },
	openrouter: { displayName: 'OpenRouter', isAggregator: true },
	deepseek: { displayName: 'DeepSeek' },
	cohere: { displayName: 'Cohere' },
	mistral: { displayName: 'Mistral' },
	vercel: { displayName: 'Vercel AI Gateway', isAggregator: true },
	nvidia: { displayName: 'NVIDIA' },
	moonshotai: { displayName: 'Moonshot' },
	alibaba: { displayName: 'Qwen Cloud' },
	minimax: { displayName: 'MiniMax' },
} satisfies Record<
	AgentModelProvider,
	{
		displayName: string;
		isAggregator?: boolean;
	}
>;

export function getProviderCredentialTypes(
	provider: AgentModelProvider,
): readonly [string, ...string[]] {
	return AGENT_MODEL_PROVIDER_CREDENTIAL_TYPES[provider];
}

/** The model prefix of an installed chat model node. The credential of the agent selects the node. */
export const CHAT_MODEL_NODE_PROVIDER = 'community';

/** An installed chat model node in the model picker, with the models of its selected credential. */
export type InstalledChatModelGroup = AgentChatModelNode & {
	credentialId: string | null;
	/** The credentials of the node that the agent can use. */
	credentials: Array<{ id: string; name: string }>;
	models: Array<{ id: string; name: string }>;
	isLoading: boolean;
	/** The node could not list its models, as opposed to listing none. */
	unavailable: boolean;
};

/** Menu and picker ids of an installed chat model node start with this prefix and the node type. */
export const INSTALLED_PROVIDER_PREFIX = 'installed:';

/** The node type of an installed provider id, or `undefined` for a built-in provider. */
export function installedNodeTypeOf(provider: string): string | undefined {
	return provider.startsWith(INSTALLED_PROVIDER_PREFIX)
		? provider.slice(INSTALLED_PROVIDER_PREFIX.length)
		: undefined;
}

export type InstalledChatModelSelection = {
	/** `null` when the saved credential is gone, so its type cannot select the node. */
	nodeType: string | null;
	model: string;
	credentialId: string;
};
