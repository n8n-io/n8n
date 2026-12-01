import type { AgentCredentialProvider } from '@/modules/agents/agent-credential-provider.contracts';
import type { AiGatewayMcpCredentialResolver } from '@/modules/agents/json-config/mcp-client-factory';
import type { AiGatewaySearchCredentialResolver } from '@/modules/agents/json-config/web-search-credential';

export type { AgentCredentialProvider } from '@/modules/agents/agent-credential-provider.contracts';

/**
 * An eval run pins a thread to the credentials its case declared. The Agent
 * Builder lists credentials through its own provider, so without this scope it
 * sees every credential in the shared project, including the ones concurrent
 * cases seeded, and `agent_builder_resolve_llm` answers `ambiguous_credential`.
 *
 * The allowlist is read on every `list` call, not snapshotted: a credential the
 * harness creates on a setup card must show on the next card of the same run.
 * An `undefined` allowlist leaves the list unscoped.
 */
/** A provider with the Gateway credits resolvers that the Agent Builder can call. */
type GatewayCredentialProvider = AgentCredentialProvider &
	Partial<AiGatewayMcpCredentialResolver> &
	Partial<AiGatewaySearchCredentialResolver>;

export function scopeCredentialProvider(
	provider: GatewayCredentialProvider,
	getAllowedCredentialIds: () => string[] | undefined,
): GatewayCredentialProvider {
	// The scope narrows the list only. Gateway credits have no stored credential,
	// so each resolver passes through, or MCP servers and web search fail to mint.
	const gateway = provider.resolveAiGatewayModelCredential?.bind(provider);
	const mcpGateway = provider.resolveAiGatewayMcpCredential?.bind(provider);
	const searchGateway = provider.resolveAiGatewaySearchCredential?.bind(provider);
	return {
		resolve: async (credentialId) => await provider.resolve(credentialId),
		list: async () => {
			const allowedIds = getAllowedCredentialIds();
			const listed = await provider.list();
			if (allowedIds === undefined) return listed;
			const allowed = new Set(allowedIds);
			return listed.filter((credential) => allowed.has(credential.id));
		},
		...(gateway ? { resolveAiGatewayModelCredential: gateway } : {}),
		...(mcpGateway ? { resolveAiGatewayMcpCredential: mcpGateway } : {}),
		...(searchGateway ? { resolveAiGatewaySearchCredential: searchGateway } : {}),
	};
}
