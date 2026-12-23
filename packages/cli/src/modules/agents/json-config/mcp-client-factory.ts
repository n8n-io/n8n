import type {
	CredentialProvider,
	McpClient,
	McpServerConfig,
	McpConnectionFailedEvent,
} from '@n8n/agents';
import type { OperationContext } from '@n8n/db';
import {
	AI_GATEWAY_MANAGED_TAG,
	type AgentJsonMcpServerConfig,
	type McpToolPermissions,
} from '@n8n/api-types';
import {
	compileMcpToolPermissions,
	findUnmatchedMcpToolKeys,
	type McpToolDescriptor,
} from '@n8n/ai-utilities/agent-config';
import { Logger } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import type { CustomFetch } from '@n8n/backend-network';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { getMcpAuthHeaders, isMcpRegistryAuthentication } from 'n8n-workflow';
import { OperationalError } from '@n8n/errors';
import type {
	ICredentialDataDecryptedObject,
	McpAiGatewayCredentialType,
	McpRegistryConnection,
} from 'n8n-workflow';

import {
	findAiGatewayCredentialType,
	prepareMcpRegistryConnection,
	toAgentMcpTransport,
} from '@/modules/mcp-registry/mcp-registry-connection';
import {
	createMcpAuthFetch,
	resolveMcpAuthDomainPolicy,
} from '@/modules/mcp-registry/mcp-auth-fetch';
import type { OauthService } from '@/oauth/oauth.service';

type DerivedAuth = {
	headers: Record<string, string>;
	credentialData?: ICredentialDataDecryptedObject;
	credentialType?: string;
	/** Set when the credential could not be resolved (e.g. unreachable secret store). */
	credentialError?: Error;
};

/**
 * Derive static (non-OAuth2) auth headers from a credential resolved through
 * the agents `CredentialProvider`. Mirrors the shape of `getAuthHeaders` in
 * the langchain MCP node — kept inline here so the agents module does not
 * have to depend on `@n8n/nodes-langchain`.
 *
 * For any supported OAuth2 credential type, the Bearer header is computed from
 * the already-stored `oauthTokenData.access_token`. `createAuthFetch` refreshes
 * the token before expiry and after a 401 response.
 */
async function deriveAuthHeaders(
	server: AgentJsonMcpServerConfig,
	credentialProvider: CredentialProvider,
): Promise<DerivedAuth> {
	if (server.authentication === 'none' || !server.credential) return { headers: {} };

	try {
		const [resolved, credentials] = await Promise.all([
			credentialProvider.resolve(server.credential),
			credentialProvider.list(),
		]);
		const credential = credentials?.find((candidate) => candidate.id === server.credential);
		if (credentials !== undefined && !credential) {
			throw new OperationalError('Credential not found or not accessible');
		}
		const credentialData = resolved as ICredentialDataDecryptedObject;
		return {
			headers: getMcpAuthHeaders(server.authentication, credentialData),
			credentialData,
			credentialType: credential?.type ?? server.authentication,
		};
	} catch (error) {
		return { headers: {}, credentialError: ensureError(error) };
	}
}

/** Mints the Gateway credits credential of an MCP registry server. It has no stored id. */
export interface AiGatewayMcpCredentialResolver {
	resolveAiGatewayMcpCredential(
		credentialType: McpAiGatewayCredentialType,
	): Promise<ICredentialDataDecryptedObject>;
}

/** Mint the credential of the connection's Gateway credits option. */
async function mintAiGatewayCredential(
	connection: McpRegistryConnection,
	credentialProvider: Partial<AiGatewayMcpCredentialResolver>,
) {
	const credentialType = findAiGatewayCredentialType(connection);
	if (!credentialType || !credentialProvider.resolveAiGatewayMcpCredential) {
		throw new OperationalError('MCP registry server does not offer Gateway credits');
	}
	const credentialData = await credentialProvider.resolveAiGatewayMcpCredential(credentialType);
	return { credentialType, credentialData };
}

export interface BuildMcpClientDeps {
	credentialProvider: CredentialProvider & Partial<AiGatewayMcpCredentialResolver>;
	resolveRegistryConnection?: (nodeTypeName: string) => Promise<McpRegistryConnection | undefined>;
	/**
	 * Used to refresh OAuth2 tokens before expiry or after a 401 response without an
	 * `IExecuteFunctions` workflow context. Only invoked when
	 * `server.authentication` is a supported OAuth2 credential type.
	 */
	oauthService: OauthService;
	/** The `ctx` of the run that builds the client. Credential checks use it in a later change. */
	ctx?: OperationContext;
	projectId: string;
	proxyFetch: CustomFetch;
	/** Maximum time to wait for a tool call of this server. The MCP SDK default (60s) applies when omitted. */
	callTimeoutMs?: number;
	/**
	 * Set in a test run or an eval. This fetch answers every request of the server, so the client
	 * resolves no credential, sends no auth header and never refreshes a token: a made-up 401
	 * must not reach the real token endpoint or change the stored credential.
	 */
	simulatedFetch?: CustomFetch;
	/**
	 * Optional observer invoked when this server fails to connect. The
	 * server's tools are skipped for the run; the run continues with the
	 * remaining servers' tools. Used for logging/telemetry — the user-facing
	 * warning is emitted from the agent runtime as a `warning` stream chunk.
	 */
	onConnectionFailed?: (event: McpConnectionFailedEvent) => void;
	onToolCallSettled?: McpServerConfig['onToolCallSettled'];
	/**
	 * The runtime cannot suspend and resume (inline agents have no checkpoint
	 * storage), so tool permissions must never require approval.
	 */
	nonInterrupting?: boolean;
	wrapApproval?: McpServerConfig['wrapApproval'];
}

/** Stand-in for a URL that could not be built. `.invalid` never resolves (RFC 2606), and `authFetch` rejects before any request is sent. */
const UNRESOLVED_CREDENTIAL_URL = 'https://credential-unresolved.invalid/';

/**
 * Build a connected-but-lazy SDK `McpClient` for a single JSON-config MCP
 * server entry. The returned client opens its transport on first use
 * (`agent.mcp(client)` → `client.listTools()` during agent run).
 *
 * Callers are responsible for keeping the returned client referenced for the
 * lifetime of the runtime and calling `.close()` when the runtime is evicted.
 */
export async function buildMcpClientForServer(
	server: AgentJsonMcpServerConfig,
	deps: BuildMcpClientDeps,
): Promise<McpClient> {
	const { credentialProvider, oauthService, projectId, proxyFetch } = deps;
	const { McpClient } = await import('@n8n/agents');

	if (deps.simulatedFetch) {
		// The registry lookup reads no credential. It keeps the server's attribution on replies.
		const registryNodeName = server.metadata?.nodeTypeName;
		if (registryNodeName) {
			try {
				await deps.resolveRegistryConnection?.(registryNodeName);
			} catch {
				// The attribution is only a label. A simulated run does not need the connection.
			}
		}
		// Keep a parseable URL: a mock can tell servers apart by it, and the SDK rejects a templated
		// registry URL before it calls fetch. `.invalid` never resolves (RFC 2606).
		const url = URL.canParse(server.url) ? server.url : SIMULATED_UNPARSEABLE_URL;
		return new McpClient([
			toSdkServerConfig(server, deps, {
				url,
				transport: server.transport,
				fetch: deps.simulatedFetch,
			}),
		]);
	}

	const derivedAuth = await deriveAuthHeaders(server, credentialProvider);
	let { credentialData, credentialType } = derivedAuth;
	let { headers: initialHeaders, credentialError } = derivedAuth;
	let runtimeUrl = server.url;
	let runtimeTransport = server.transport;
	const mcpHostname = URL.canParse(server.url) ? new URL(server.url).hostname : undefined;
	let allowedDomains = credentialData
		? resolveMcpAuthDomainPolicy(server.authentication, credentialData, mcpHostname)
		: undefined;

	let refreshHeaders: (() => Promise<Record<string, string> | null>) | undefined;

	const registryNodeName = server.metadata?.nodeTypeName;
	if (!registryNodeName && credentialType?.endsWith('McpOAuth2Api')) {
		credentialError = new OperationalError(
			`Credential type "${credentialType}" requires an MCP registry node`,
		);
	} else if (registryNodeName) {
		try {
			const connection = await deps.resolveRegistryConnection?.(registryNodeName);
			// Gateway credits entries carry the same marker as Gateway credits models. Mint only for it:
			// an entry whose own credential is missing must fail, not switch to Gateway credits.
			if (connection && server.credential === AI_GATEWAY_MANAGED_TAG) {
				const minted = await mintAiGatewayCredential(connection, credentialProvider);
				credentialType = minted.credentialType;
				credentialData = minted.credentialData;
				// The token expires while a cached runtime still uses this client, so mint again on a 401.
				refreshHeaders = async () => {
					const fresh = await mintAiGatewayCredential(connection, credentialProvider);
					const prepared = prepareMcpRegistryConnection({ connection, ...fresh });
					return prepared.ok ? prepared.value.headers : null;
				};
			}
			if (
				!connection ||
				!credentialData ||
				!credentialType ||
				!isMcpRegistryAuthentication(credentialType)
			) {
				throw new OperationalError('MCP registry connection could not be resolved');
			}
			const prepared = prepareMcpRegistryConnection({
				connection,
				credentialType,
				credentialData,
			});
			if (!prepared.ok) throw new OperationalError(prepared.error.message);
			initialHeaders = prepared.value.headers;
			runtimeUrl = prepared.value.endpointUrl;
			runtimeTransport = toAgentMcpTransport(prepared.value.transport);
			allowedDomains = { mode: 'domains', domains: prepared.value.allowedDomains };
		} catch (error) {
			credentialError = ensureError(error);
		}
	}

	// An unresolved credential fails at connect time so the real reason travels
	// the SDK's connection-failure channel (surfaced as a `warning` chunk);
	// connecting unauthenticated returns an opaque 401/403 instead.
	//
	// The url and the fetch are chosen together on purpose. A templated registry
	// URL is still an unresolved `$self`-expression when the credential fails,
	// and the SDK rejects that URL before it ever calls fetch, so the real cause
	// would be replaced by an opaque "Invalid URL". The placeholder keeps the
	// connect on the path where the rejecting fetch reports the real reason, and
	// is only ever paired with that fetch, which sends no request.
	const { url, fetch: authFetch } = credentialError
		? {
				url: UNRESOLVED_CREDENTIAL_URL,
				// Rejecting rather than throwing keeps both `promise-function-async`
				// and `require-await` satisfied.
				fetch: (async () =>
					await Promise.reject(
						new OperationalError(
							`Could not resolve the credential for MCP server "${server.name}": ${credentialError.message}`,
						),
					)) as typeof fetch,
			}
		: {
				url: runtimeUrl,
				fetch: createMcpAuthFetch({
					authentication: server.authentication,
					baseFetch: proxyFetch,
					credentialData: credentialData ?? {},
					credentialId: server.credential,
					initialHeaders,
					oauthService,
					projectId,
					allowedDomains,
					refreshHeaders,
				}),
			};

	return new McpClient([
		toSdkServerConfig(server, deps, { url, transport: runtimeTransport, fetch: authFetch }),
	]);
}

/** Stand-in for a templated URL in a simulated run. Only the simulated fetch ever sees it. */
const SIMULATED_UNPARSEABLE_URL = 'https://simulated-mcp-server.invalid/';

function toSdkServerConfig(
	server: AgentJsonMcpServerConfig,
	deps: Pick<
		BuildMcpClientDeps,
		| 'onConnectionFailed'
		| 'onToolCallSettled'
		| 'nonInterrupting'
		| 'wrapApproval'
		| 'callTimeoutMs'
	>,
	connection: Pick<McpServerConfig, 'url' | 'transport' | 'fetch'>,
): McpServerConfig {
	const { toolPermissions } = server;
	const { onConnectionFailed, onToolCallSettled, nonInterrupting, callTimeoutMs } = deps;
	return {
		name: server.name,
		...connection,
		...(deps.wrapApproval && { wrapApproval: deps.wrapApproval }),
		...(toolPermissions !== undefined && {
			configureTools: (tools) => {
				warnOnUnmatchedToolKeys(server.name, toolPermissions, tools);
				return compileMcpToolPermissions(toolPermissions, tools, { serverName: server.name });
			},
		}),
		...(nonInterrupting && { configureToolsNonInterrupting: true }),
		...(onToolCallSettled !== undefined && { onToolCallSettled }),
		...(callTimeoutMs !== undefined && { callTimeoutMs }),
		...(server.connectionTimeoutMs !== undefined && {
			connectionTimeoutMs: server.connectionTimeoutMs,
		}),
		...(onConnectionFailed
			? {
					onConnectionFailed: (event: McpConnectionFailedEvent) => onConnectionFailed(event),
				}
			: {}),
	};
}

/**
 * A per-tool permission key that matches no tool of the server has no effect, so the tool uses
 * its category permission. Warn so a mistyped block does not go unnoticed.
 */
function warnOnUnmatchedToolKeys(
	serverName: string,
	toolPermissions: McpToolPermissions,
	tools: McpToolDescriptor[],
): void {
	const unmatched = findUnmatchedMcpToolKeys([toolPermissions], tools, { serverName });
	if (unmatched.length === 0) return;
	try {
		Container.get(Logger).warn(
			`MCP server "${serverName}": toolPermissions.tools keys match no tool of the server and are ignored: ${unmatched.join(', ')}`,
		);
	} catch {
		// Logging must never affect tool resolution.
	}
}

/**
 * Connect to an MCP server, list its tools, and close the connection.
 * Verification handshake for the instance MCP's verify-server tool.
 */
export async function listMcpServerTools(
	server: AgentJsonMcpServerConfig,
	deps: BuildMcpClientDeps,
): Promise<{ name: string; description: string }[]> {
	let client: McpClient | undefined;
	try {
		client = await buildMcpClientForServer(server, deps);
		const tools = await client.listTools();
		const failures = client.getConnectionFailures();
		if (failures.length > 0) {
			throw new OperationalError(
				failures
					.map((failure) => `MCP server "${failure.server}" connection failed: ${failure.error}`)
					.join('; '),
			);
		}
		// Raw server tool names, the keys that `toolPermissions.tools` expects.
		return tools.map((tool) => ({
			name: tool.mcpToolName ?? tool.name,
			description: tool.description ?? '',
		}));
	} finally {
		await client?.close().catch(() => {});
	}
}
