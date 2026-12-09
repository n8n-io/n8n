import type { CredentialProvider, FetchFn, ModelConfig, ResolvedCredential } from '@n8n/agents';

/**
 * A `CredentialProvider` that can also mint the n8n Connect (AI Gateway)
 * synthetic credential for a model slot, keyed by the model's provider prefix
 * (e.g. `openai`). `AgentsCredentialProvider` implements this; keeping the
 * capability on the provider avoids threading a resolver through the build path.
 */
export interface AiGatewayModelCredentialResolver {
	resolveAiGatewayModelCredential(provider: string): Promise<ResolvedCredential>;
	/** Create a model `fetch` that keeps the minted AI Gateway token current. */
	createAiGatewayTokenRefreshFetch(baseFetch: FetchFn): FetchFn;
}

/**
 * A `CredentialProvider` that can build a `community/<model>` model from the
 * installed chat model node that reads the credential, in the provider's project.
 */
export interface ChatModelNodeResolver {
	resolveChatModelNode(model: string, credentialId: string): Promise<ModelConfig>;
}

export type AgentCredentialProvider = CredentialProvider &
	Partial<AiGatewayModelCredentialResolver> &
	Partial<ChatModelNodeResolver>;
