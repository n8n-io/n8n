import type { AgentCredentialProvider } from '@/modules/agents/agent-credential-provider.contracts';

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
 *
 * The scope changes only `list`. The wrapper keeps each optional capability of
 * the inner provider, so an eval thread can still use the Gateway credits model,
 * MCP and web search credentials.
 */
export function scopeCredentialProvider(
	provider: AgentCredentialProvider,
	getAllowedCredentialIds: () => string[] | undefined,
): AgentCredentialProvider {
	const scoped: AgentCredentialProvider = {
		resolve: async (credentialId) => await provider.resolve(credentialId),
		list: async () => {
			const allowedIds = getAllowedCredentialIds();
			const listed = await provider.list();
			if (allowedIds === undefined) return listed;
			const allowed = new Set(allowedIds);
			return listed.filter((credential) => allowed.has(credential.id));
		},
	};
	if (provider.resolveAiGatewayModelCredential) {
		scoped.resolveAiGatewayModelCredential =
			provider.resolveAiGatewayModelCredential.bind(provider);
	}
	if (provider.createAiGatewayTokenRefreshFetch) {
		scoped.createAiGatewayTokenRefreshFetch =
			provider.createAiGatewayTokenRefreshFetch.bind(provider);
	}
	if (provider.resolveChatModelNode) {
		scoped.resolveChatModelNode = provider.resolveChatModelNode.bind(provider);
	}
	if (provider.resolveAiGatewayMcpCredential) {
		scoped.resolveAiGatewayMcpCredential = provider.resolveAiGatewayMcpCredential.bind(provider);
	}
	if (provider.resolveAiGatewaySearchCredential) {
		scoped.resolveAiGatewaySearchCredential =
			provider.resolveAiGatewaySearchCredential.bind(provider);
	}
	return scoped;
}
