export const AGENT_MODEL_PROVIDERS = [
	'openai',
	'anthropic',
	'google',
	'google-vertex',
	'azure-openai',
	'aws-bedrock',
	'xai',
	'groq',
	'openrouter',
	'deepseek',
	'cohere',
	'mistral',
	'vercel',
	'nvidia',
	'moonshotai',
	'alibaba',
	'minimax',
	'ollama',
] as const;

/** Provider prefix of a model that an installed chat model node supplies. */
export const CHAT_MODEL_NODE_PROVIDER = 'community';

/**
 * Canonical `provider/model-name` validation shared by API schemas and editor parsing.
 * An installed chat model node gets its model ids from its provider, so after `community/`
 * the id can have any printable characters, for example `community/Llama 3 70B`. The id cannot
 * start or end with a space.
 * The pattern has no flags, because JSON Schema keeps only its source. The character ranges
 * leave out the ASCII and Latin-1 control characters.
 */
export const AGENT_MODEL_STRING_REGEX =
	/^(?:[A-Za-z0-9-]+\/(?:[A-Za-z0-9._:@-]+\/)*[A-Za-z0-9._:@-]+|community\/[!-~\u00A1-\uFFFF](?:[ -~\u00A0-\uFFFF]*[!-~\u00A1-\uFFFF])?)$/;

export type AgentModelProvider = (typeof AGENT_MODEL_PROVIDERS)[number];

const AGENT_MODEL_PROVIDER_SET = new Set<string>(AGENT_MODEL_PROVIDERS);

export function isAgentModelProvider(provider: string): provider is AgentModelProvider {
	return AGENT_MODEL_PROVIDER_SET.has(provider);
}

/**
 * The n8n credential types that can drive each model provider, in preference
 * order. Single source of truth: the model picker, the n8n Connect support gate
 * and the model catalog all answer "which credential type serves this provider?"
 * from here. Deriving it separately (e.g. by parsing a gateway URL path) makes
 * the answer depend on unrelated naming schemes agreeing by coincidence.
 */
export const AGENT_MODEL_PROVIDER_CREDENTIAL_TYPES = {
	openai: ['openAiApi'],
	anthropic: ['anthropicApi'],
	ollama: ['ollamaApi'],
	google: ['googlePalmApi'],
	'google-vertex': ['googleVertexAiApi'],
	'azure-openai': ['azureOpenAiApi', 'azureEntraCognitiveServicesOAuth2Api'],
	'aws-bedrock': ['aws'],
	xai: ['xAiApi'],
	groq: ['groqApi'],
	openrouter: ['openRouterApi'],
	deepseek: ['deepSeekApi'],
	cohere: ['cohereApi'],
	mistral: ['mistralCloudApi'],
	vercel: ['vercelAiGatewayApi'],
	nvidia: ['nvidiaApi'],
	moonshotai: ['moonshotApi'],
	alibaba: ['alibabaCloudApi'],
	minimax: ['minimaxApi'],
} as const satisfies Record<AgentModelProvider, readonly [string, ...string[]]>;

/** Credential types for a provider prefix, or `[]` when it is not a model provider. */
export function getAgentModelProviderCredentialTypes(provider: string): readonly string[] {
	return isAgentModelProvider(provider) ? AGENT_MODEL_PROVIDER_CREDENTIAL_TYPES[provider] : [];
}

/** A model offered in the agent model picker. Mirrors the catalog's `ModelInfo` shape. */
export interface AgentCatalogModel {
	id: string;
	name: string;
	releaseDate?: string;
	reasoning?: boolean;
	toolCall: boolean;
	cost?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
	limits?: { context?: number; output?: number };
	/** Pickers list models with a priority first, highest first. Reported by the models API. */
	priority?: number;
}

/**
 * Why a provider's model list is unavailable, when the user can fix it:
 * - `endpoint_type_unsupported`: the credential uses an endpoint type that
 *   agents do not support (a Classic Azure OpenAI credential).
 * - `project_missing`: the credential has no project to list deployments from.
 * - `project_not_found`: the provider does not know the credential's project.
 */
export type AgentModelsUnavailableReason =
	| 'endpoint_type_unsupported'
	| 'project_missing'
	| 'project_not_found';

/** Response of `GET /agents/v2/catalog/models/:provider`. */
export interface AgentProviderModelsResponse {
	provider: string;
	/** The provider default verified for the selected credential, when available. */
	defaultModelId?: string;
	/**
	 * True when the list was confirmed against the provider's own model API
	 * (only models the credential can actually call). False means the static
	 * catalog fallback, which may include models the provider has retired.
	 */
	verified: boolean;
	/**
	 * True when the provider's model list could not be retrieved at all (e.g. the
	 * n8n Connect gateway was unreachable), as opposed to a list that is genuinely
	 * empty. Lets the picker say "couldn't load" instead of "no models available".
	 */
	unavailable?: boolean;
	/** Set with `unavailable` when the user can fix the cause. */
	unavailableReason?: AgentModelsUnavailableReason;
	models: AgentCatalogModel[];
}

/**
 * An installed chat model node that an agent runs with a `community/<model>` model id.
 * The credential type of the agent selects the node.
 * Response item of `GET /agents/v2/catalog/chat-model-nodes`.
 */
export type AgentChatModelNode = {
	nodeType: string;
	displayName: string;
	credentialTypes: string[];
};
