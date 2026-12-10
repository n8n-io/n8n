import type { BuiltTool, McpClient } from '@n8n/agents';
import { limitAiResponseBody } from '@n8n/ai-utilities';
import { classifyMcpTool } from '@n8n/ai-utilities/agent-config';
import {
	AI_GATEWAY_MANAGED_TAG,
	type AgentJsonMcpServerConfig,
	type McpServerConnector,
	type McpServerConnectorConnection,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import {
	ConnectorToolPort,
	type ConnectorDiscovery,
	type ConnectorTool,
	type ConnectorToolCallResult,
	type ConnectorToolCheck,
	type ConnectorToolRefusal,
} from '@n8n/backend-module-mcp-servers';
import { OutboundHttp, type CustomFetch } from '@n8n/backend-network';
import { CredentialsFinderService } from '@n8n/backend-services';
import { CredentialsRepository, type User } from '@n8n/db';
import { OnShutdown } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { isRecord } from '@n8n/utils/is-record';

import { findUsableMcpCredential } from '@/modules/mcp-registry/mcp-credential-access';
import { McpRegistryService } from '@/modules/mcp-registry/registry/mcp-registry.service';
import { OauthService } from '@/oauth/oauth.service';
import { createAiMcpFetch } from '@/utils/ai-proxy-fetch';

/** A connection that nobody used for this long closes. The next call opens a new one. */
const CONNECTION_IDLE_MS = 5 * 60_000;
const SWEEP_INTERVAL_MS = 60_000;
const LIST_TIMEOUT_MS = 15_000;
/** Below the 50 s that the runtime waits for a tool, so the client gets the error. */
const CALL_TIMEOUT_MS = 45_000;

interface OpenConnection {
	client: Promise<McpClient>;
	lastUsedAt: number;
}

type ListedTools = { ok: true; tools: BuiltTool[] } | { ok: false; message: string };

/** Discovery lists every tool, so the setup can show the blocked ones too. */
const DISCOVERY_PERMISSIONS: McpServerConnector['toolPermissions'] = {
	categories: { read: 'always_allow', write: 'always_allow' },
};

function isUnknownArray(value: unknown): value is unknown[] {
	return Array.isArray(value);
}

function upstreamName(tool: BuiltTool): string {
	return tool.mcpToolName ?? tool.name;
}

function toConnectorTool(tool: BuiltTool): ConnectorTool {
	const schema = isRecord(tool.inputSchema) ? tool.inputSchema : {};
	const name = upstreamName(tool);
	return {
		name,
		description: tool.description ?? '',
		inputSchema: { ...schema, type: 'object' },
		...(tool.mcpAnnotations && { annotations: { ...tool.mcpAnnotations } }),
		category: classifyMcpTool({ name, annotations: tool.mcpAnnotations }),
	};
}

/** The raw MCP result of a tool handler, for the runtime to pass on. */
function toCallResult(output: unknown): ConnectorToolCallResult {
	if (!isRecord(output) || !isUnknownArray(output.content)) {
		return { status: 'error', message: 'The MCP server sent a result without content.' };
	}
	return {
		status: 'success',
		result: {
			content: output.content,
			...(isRecord(output.structuredContent) && { structuredContent: output.structuredContent }),
			...(output.isError === true && { isError: true }),
		},
	};
}

async function withDeadline<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() => reject(new Error(`The MCP server did not answer within ${timeoutMs / 1000} seconds`)),
			timeoutMs,
		);
	});
	try {
		return await Promise.race([promise, timeout]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Calls the MCP server of a connector through the MCP client of agents, with the credential of
 * the connector. A connection stays open between requests, so a call does not sign in and list
 * the tools again. Calls run as the credential, in the project of the server.
 */
@Service()
export class ConnectorToolAdapter extends ConnectorToolPort {
	private readonly connections = new Map<string, OpenConnection>();

	private sweepTimer?: ReturnType<typeof setInterval>;

	constructor(
		private readonly logger: Logger,
		private readonly credentialsFinder: CredentialsFinderService,
		private readonly credentialsRepository: CredentialsRepository,
		private readonly registry: McpRegistryService,
		private readonly oauthService: OauthService,
		private readonly outboundHttp: OutboundHttp,
	) {
		super();
	}

	async check(
		user: User,
		projectId: string,
		connector: McpServerConnector,
	): Promise<ConnectorToolCheck> {
		const nodeTypeName = connector.metadata?.nodeTypeName;
		if (nodeTypeName && !(await this.registry.getConnection(nodeTypeName))) {
			return { ok: false, message: 'The MCP registry does not have this connector.' };
		}
		const credentialId = connector.credential;
		if (!credentialId) {
			return connector.authentication === 'none'
				? { ok: true }
				: { ok: false, message: 'The connector needs a credential.' };
		}
		if (credentialId === AI_GATEWAY_MANAGED_TAG) return { ok: true };
		if (!(await findUsableMcpCredential(this.credentialsFinder, credentialId, user))) {
			return { ok: false, message: 'The credential is missing, or you cannot use it.' };
		}
		if (await this.unavailableReason(projectId, connector)) {
			return {
				ok: false,
				message: 'The credential is not available in the project of the server.',
			};
		}
		return { ok: true };
	}

	async unavailableReason(
		projectId: string,
		connector: McpServerConnector,
	): Promise<ConnectorToolRefusal | null> {
		const credentialId = connector.credential;
		if (!credentialId || credentialId === AI_GATEWAY_MANAGED_TAG) return null;
		// Calls run without a person, so a credential that resolves per person cannot work.
		const [usable, resolvable] = await Promise.all([
			this.credentialsRepository.findCredentialsUsableInProject(projectId, [credentialId]),
			this.credentialsRepository.hasResolvableCredential([credentialId]),
		]);
		return usable.some((credential) => credential.id === credentialId) && !resolvable
			? null
			: 'credential_unavailable';
	}

	async credentialName(projectId: string, connector: McpServerConnector): Promise<string | null> {
		const credentialId = connector.credential;
		if (!credentialId || credentialId === AI_GATEWAY_MANAGED_TAG) return null;
		const [credential] = await this.credentialsRepository.findCredentialsUsableInProject(
			projectId,
			[credentialId],
		);
		return credential?.name ?? null;
	}

	async discover(
		user: User,
		projectId: string,
		connection: McpServerConnectorConnection,
	): Promise<ConnectorDiscovery> {
		const connector: McpServerConnector = {
			...connection,
			name: 'discovery',
			toolPermissions: DISCOVERY_PERMISSIONS,
		};
		const check = await this.check(user, projectId, connector);
		if (!check.ok) return { status: 'disconnected', message: check.message };
		let client: McpClient | undefined;
		try {
			client = await this.build(projectId, connector);
			const tools = await withDeadline(client.listTools(), LIST_TIMEOUT_MS);
			const failures = client.getConnectionFailures();
			if (failures.length > 0) {
				return {
					status: 'disconnected',
					message: failures.map((failure) => failure.error).join('; '),
				};
			}
			// The client has one server, the connector.
			const [instructions] = Object.values(client.getServerInstructions());
			return {
				status: 'connected',
				tools: tools.map(toConnectorTool),
				...(instructions && { instructions }),
			};
		} catch (error) {
			return { status: 'disconnected', message: ensureError(error).message };
		} finally {
			await client?.close().catch(() => undefined);
		}
	}

	async callTool(
		key: string,
		projectId: string,
		connector: McpServerConnector,
		toolName: string,
		input: Record<string, unknown>,
	): Promise<ConnectorToolCallResult> {
		const listed = await this.listBuiltTools(key, projectId, connector);
		if (!listed.ok) return { status: 'disconnected', message: listed.message };
		// A blocked tool is not in the list, so it cannot run.
		const tool = listed.tools.find((candidate) => upstreamName(candidate) === toolName);
		if (!tool?.handler) return { status: 'unknown_tool' };
		try {
			return toCallResult(await tool.handler(input, { toolName }));
		} catch (error) {
			return { status: 'error', message: ensureError(error).message };
		}
	}

	@OnShutdown()
	async closeAll(): Promise<void> {
		clearInterval(this.sweepTimer);
		this.sweepTimer = undefined;
		await Promise.all([...this.connections.keys()].map(async (key) => await this.close(key)));
	}

	private async listBuiltTools(
		key: string,
		projectId: string,
		connector: McpServerConnector,
	): Promise<ListedTools> {
		try {
			const client = await this.open(key, projectId, connector);
			const tools = await withDeadline(client.listTools(), LIST_TIMEOUT_MS);
			const failures = client.getConnectionFailures();
			if (failures.length === 0) return { ok: true, tools };
			await this.close(key);
			return { ok: false, message: failures.map((failure) => failure.error).join('; ') };
		} catch (error) {
			await this.close(key);
			return { ok: false, message: ensureError(error).message };
		}
	}

	private async open(
		key: string,
		projectId: string,
		connector: McpServerConnector,
	): Promise<McpClient> {
		const now = Date.now();
		this.closeIdle(now);
		const open = this.connections.get(key);
		if (open) {
			open.lastUsedAt = now;
			return await open.client;
		}
		const client = this.build(projectId, connector);
		this.connections.set(key, { client, lastUsedAt: now });
		this.startSweeping();
		return await client;
	}

	private async build(projectId: string, connector: McpServerConnector): Promise<McpClient> {
		const [{ buildMcpClientForServer }, { AgentsCredentialProvider }, { CredentialsService }] =
			await Promise.all([
				import('@/modules/agents/json-config/mcp-client-factory.js'),
				import('@/modules/agents/adapters/agents-credential-provider.js'),
				import('@/credentials/credentials.service.js'),
			]);
		const server: AgentJsonMcpServerConfig = {
			name: connector.name,
			url: connector.url,
			transport: connector.transport,
			authentication: connector.authentication,
			...(connector.credential && { credential: connector.credential }),
			...(connector.metadata && { metadata: connector.metadata }),
			toolPermissions: connector.toolPermissions,
		};
		return await buildMcpClientForServer(server, {
			// No person: the credential must be usable in the project, as for a published agent.
			credentialProvider: new AgentsCredentialProvider(
				Container.get(CredentialsService),
				projectId,
			),
			oauthService: this.oauthService,
			projectId,
			proxyFetch: this.limitedFetch(),
			resolveRegistryConnection: async (nodeTypeName) =>
				await this.registry.getConnection(nodeTypeName),
			// An AI client cannot approve a call in n8n.
			nonInterrupting: true,
			callTimeoutMs: CALL_TIMEOUT_MS,
		});
	}

	/** Bounds each response of the MCP server, so one large result cannot fill the memory. */
	private limitedFetch(): CustomFetch {
		const fetch = createAiMcpFetch(this.outboundHttp);
		return async (input, init) => limitAiResponseBody(await fetch(input, init));
	}

	private startSweeping() {
		if (this.sweepTimer) return;
		this.sweepTimer = setInterval(() => this.closeIdle(Date.now()), SWEEP_INTERVAL_MS);
		this.sweepTimer.unref();
	}

	private closeIdle(now: number) {
		for (const [key, open] of this.connections) {
			if (now - open.lastUsedAt > CONNECTION_IDLE_MS) void this.close(key);
		}
		if (this.connections.size === 0 && this.sweepTimer) {
			clearInterval(this.sweepTimer);
			this.sweepTimer = undefined;
		}
	}

	private async close(key: string): Promise<void> {
		const open = this.connections.get(key);
		if (!open) return;
		this.connections.delete(key);
		try {
			await (await open.client).close();
		} catch (error) {
			this.logger.debug('Could not close the connection of a connector', {
				error: ensureError(error).message,
			});
		}
	}
}
