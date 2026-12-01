import type { CredentialProvider, FetchFn, ResolvedCredential } from '@n8n/agents';

import type { AiGatewayMcpCredentialResolver } from './json-config/mcp-client-factory';
import type { AiGatewaySearchCredentialResolver } from './json-config/web-search-credential';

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

/** A credential provider with the Gateway credits resolvers that it may offer. */
export type AgentCredentialProvider = CredentialProvider &
	Partial<AiGatewayModelCredentialResolver> &
	Partial<AiGatewayMcpCredentialResolver> &
	Partial<AiGatewaySearchCredentialResolver>;
