import {
	type CallToolResult,
	type Tool,
	type ToolAnnotations,
	ToolSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {
	type Action,
	getActionToolName,
	getMcpToolName,
	getProxyToolName,
	type IntegrationToolDto,
	type IntegrationToolsDto,
	isMcpToolExposed,
	type ResolvedIntegration,
	type ToolKind,
	TOOL_NAME_SEPARATOR,
	type UpdateToolSettingsBody,
} from '@n8n/connectors-manifest';

import type { Config } from '../config';
import type { Connection, Store } from '../db/store';
import { badRequest, errorMessage, notFound, ToolError } from '../errors';
import type { Executor } from '../execution/executor';
import { type UpstreamMcpPool, UpstreamSignInError } from '../execution/upstream-mcp';
import type { RegistryService } from '../registry/registry.service';
import type { ConnectLinkService } from './connect-link.service';
import type { ConnectionService } from './connection.service';

/** One tool of an integration, with what is needed to run it. */
export interface ToolEntry {
	integration: ResolvedIntegration;
	key: string;
	kind: ToolKind;
	toolName: string;
	title: string;
	description: string;
	/** `null` for upstream MCP tools known only by name. */
	inputSchema: Tool['inputSchema'] | null;
	annotations?: ToolAnnotations;
	readOnly: boolean | null;
	detailsKnown: boolean;
	action?: Action;
	upstreamName?: string;
}

interface IntegrationTools {
	entries: ToolEntry[];
	connection: Connection | undefined;
	mcpError: string | null;
	/** `false` when the MCP server's tools are unknown, because nobody connected it yet. */
	toolsKnown: boolean;
}

/** A service that matches a search, but whose tools are unknown until the user connects it. */
export interface ServiceMatch {
	integration: string;
	integrationTitle: string;
	description: string;
	connected: false;
	note: string;
}

export interface SearchResult {
	name: string;
	integration: string;
	integrationTitle: string;
	title: string;
	description: string;
	inputSchema: Tool['inputSchema'] | null;
	annotations?: ToolAnnotations;
	connected: boolean;
	/** Set when the service has connections, but the user turned all of them off. */
	turnedOff?: true;
}

export type ConnectedService = { integration: string; integrationTitle: string } & (
	| { active: false; note: string }
	| {
			active: true;
			connection: string;
			lastTest: Connection['lastTestStatus'];
			enabledActions: number;
			disabledTools: number;
	  }
);

export const PROXY_INPUT_SCHEMA: Tool['inputSchema'] = {
	type: 'object',
	required: ['path'],
	properties: {
		method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], default: 'GET' },
		path: {
			type: 'string',
			description: 'Path relative to the API URL, with a leading slash, for example /user',
		},
		query: { type: 'object', description: 'Query parameters' },
		body: { type: 'object', description: 'JSON body. Not sent for GET requests' },
	},
};

const MAX_SEARCH_RESULTS = 25;

function slugPart(slug: string): string {
	return slug.replaceAll('-', '_');
}

function textResult(value: unknown, isError = false): CallToolResult {
	const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
	return { content: [{ type: 'text', text: text ?? '' }], isError };
}

function tokenize(value: string): string[] {
	return value
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((token) => token.length >= 2);
}

function serviceMatches(integration: ResolvedIntegration, tokens: string[]): boolean {
	if (tokens.length === 0) return true;
	const { slug, title, description } = integration.manifest;
	const text = `${slug} ${title} ${description}`.toLowerCase();
	return tokens.some((token) => text.includes(token));
}

/** Scores how well a tool matches the query words. 0 means no match. */
function score(entry: ToolEntry, tokens: string[]): number {
	const name = `${entry.toolName} ${entry.title}`.toLowerCase();
	const integration =
		`${entry.integration.manifest.slug} ${entry.integration.manifest.title}`.toLowerCase();
	const description = entry.description.toLowerCase();
	let total = 0;
	for (const token of tokens) {
		if (name.includes(token)) total += 3;
		if (integration.includes(token)) total += 2;
		if (description.includes(token)) total += 1;
	}
	return total;
}

/**
 * The tools that a user's agents can use: listing, switches, search and calls.
 * Tool calls always use the active connection of the integration.
 */
export class ToolService {
	constructor(
		private readonly store: Store,
		private readonly config: Config,
		private readonly registry: RegistryService,
		private readonly connections: ConnectionService,
		private readonly executor: Executor,
		private readonly upstream: UpstreamMcpPool,
		private readonly connectLinks: ConnectLinkService,
	) {}

	private actionEntry(integration: ResolvedIntegration, action: Action): ToolEntry {
		return {
			integration,
			key: `action:${action.name}`,
			kind: 'action',
			toolName: getActionToolName(integration.manifest.slug, action.name),
			title: action.title,
			description: action.description,
			inputSchema: {
				type: 'object',
				properties: action.input.properties,
				...(action.input.required ? { required: action.input.required } : {}),
			},
			annotations: { title: action.title, ...(action.annotations ?? {}) },
			readOnly: action.annotations?.readOnlyHint ?? null,
			detailsKnown: true,
			action,
		};
	}

	private mcpEntry(integration: ResolvedIntegration, tool: Tool | string): ToolEntry {
		const name = typeof tool === 'string' ? tool : tool.name;
		const base = {
			integration,
			key: `mcp:${name}`,
			kind: 'mcp' as const,
			toolName: getMcpToolName(integration.manifest.slug, name),
			upstreamName: name,
		};
		if (typeof tool === 'string') {
			return {
				...base,
				title: name,
				description: `A tool of the ${integration.manifest.title} MCP server. Connect ${integration.manifest.title} to see its details.`,
				inputSchema: null,
				readOnly: null,
				detailsKnown: false,
			};
		}
		return {
			...base,
			title: tool.title ?? tool.annotations?.title ?? name,
			description: tool.description ?? '',
			inputSchema: tool.inputSchema,
			annotations: tool.annotations,
			readOnly: tool.annotations?.readOnlyHint ?? null,
			detailsKnown: true,
		};
	}

	/** Lists every tool of an integration, enabled or not. */
	async listTools(userId: string, integration: ResolvedIntegration): Promise<IntegrationTools> {
		const { manifest } = integration;
		const connection = this.store.findActiveConnection(userId, manifest.slug);
		const entries = manifest.actions.map((action) => this.actionEntry(integration, action));
		let mcpError: string | null = null;

		const binding = manifest.mcp;
		let toolsKnown = true;
		if (binding) {
			let upstreamTools: Tool[] | undefined;
			if (connection && binding.auth.includes(connection.authMethodId)) {
				try {
					const access = this.connections.getUpstreamAccess(connection);
					upstreamTools = await this.upstream.listTools(
						access.key,
						access.binding,
						access.credentials,
					);
					// The tools are the same for every user, so everyone can find them before they connect.
					this.store.saveUpstreamTools(manifest.slug, binding.url, upstreamTools);
				} catch (error) {
					mcpError = errorMessage(error);
				}
			}
			upstreamTools ??= this.cachedTools(manifest.slug, binding.url);
			if (upstreamTools) {
				for (const tool of upstreamTools) {
					if (isMcpToolExposed(binding, tool.name)) entries.push(this.mcpEntry(integration, tool));
				}
			} else {
				// Without a connection or a cached list, only the names in the manifest are known.
				for (const name of binding.include ?? []) {
					if (isMcpToolExposed(binding, name)) entries.push(this.mcpEntry(integration, name));
				}
				toolsKnown = binding.include !== undefined;
			}
		}

		if (manifest.proxy?.enabled) {
			entries.push({
				integration,
				key: 'proxy',
				kind: 'proxy',
				toolName: getProxyToolName(manifest.slug),
				title: `${manifest.title} HTTP request`,
				description: manifest.proxy.description ?? `Call any ${manifest.title} API endpoint.`,
				inputSchema: PROXY_INPUT_SCHEMA,
				annotations: { title: `${manifest.title} HTTP request`, readOnlyHint: false },
				readOnly: false,
				detailsKnown: true,
			});
		}

		return { entries, connection, mcpError, toolsKnown };
	}

	private cachedTools(integrationSlug: string, mcpUrl: string): Tool[] | undefined {
		const cached = this.store.findUpstreamTools(integrationSlug, mcpUrl);
		if (!cached) return undefined;
		const tools = cached.flatMap((tool) => {
			const parsed = ToolSchema.safeParse(tool);
			return parsed.success ? [parsed.data] : [];
		});
		return tools.length > 0 ? tools : undefined;
	}

	private requireIntegration(slug: string): ResolvedIntegration {
		const integration = this.registry.getIntegration(slug);
		if (!integration) throw notFound('Integration');
		return integration;
	}

	async getIntegrationTools(userId: string, slug: string): Promise<IntegrationToolsDto> {
		const integration = this.requireIntegration(slug);
		const { entries, connection, mcpError } = await this.listTools(userId, integration);
		const disabled = this.store.listDisabledTools(userId, slug);
		const tools: IntegrationToolDto[] = entries.map((entry) => ({
			key: entry.key,
			toolName: entry.toolName,
			kind: entry.kind,
			title: entry.title,
			description: entry.description,
			readOnly: entry.readOnly,
			enabled: !disabled.has(entry.key),
			detailsKnown: entry.detailsKnown,
		}));
		return {
			integrationSlug: slug,
			connected: connection !== undefined,
			activeConnectionId: connection?.id ?? null,
			connectionCount: this.store.countConnections(userId, slug),
			tools,
			mcpError,
		};
	}

	async updateSettings(userId: string, body: UpdateToolSettingsBody): Promise<IntegrationToolsDto> {
		this.requireIntegration(body.integrationSlug);
		for (const change of body.changes) {
			if (!/^(action:|mcp:).+|^proxy$/.test(change.key)) {
				throw badRequest(`Invalid tool key "${change.key}"`);
			}
			this.store.setToolEnabled(userId, body.integrationSlug, change.key, change.enabled);
		}
		return await this.getIntegrationTools(userId, body.integrationSlug);
	}

	/**
	 * Searches the enabled tools of the catalog, or of the connected services only. Services
	 * whose tools are unknown until they are connected match by their name and description.
	 */
	async search(
		userId: string,
		options: { query: string; scope: 'all' | 'connected'; integration?: string; limit: number },
	): Promise<{ results: SearchResult[]; services: ServiceMatch[] }> {
		const tokens = tokenize(options.query);
		const integrations = this.registry
			.getCatalog()
			.integrations.filter((i) => !options.integration || i.manifest.slug === options.integration);

		const matches: Array<{
			entry: ToolEntry;
			connected: boolean;
			turnedOff: boolean;
			score: number;
		}> = [];
		const services: ServiceMatch[] = [];
		for (const integration of integrations) {
			const { slug } = integration.manifest;
			const connected = this.store.findActiveConnection(userId, slug) !== undefined;
			if (options.scope === 'connected' && !connected) continue;
			const turnedOff = !connected && this.store.countConnections(userId, slug) > 0;
			const { entries, toolsKnown } = await this.listTools(userId, integration);
			if (!toolsKnown && !turnedOff && serviceMatches(integration, tokens)) {
				const { title } = integration.manifest;
				services.push({
					integration: slug,
					integrationTitle: title,
					description: integration.manifest.description,
					connected: false,
					note: `${title} has more tools that are listed after the user connects it. Call connect to get a link for the user.`,
				});
			}
			const disabled = this.store.listDisabledTools(userId, integration.manifest.slug);
			for (const entry of entries) {
				if (disabled.has(entry.key)) continue;
				// An empty query lists everything in scope.
				const value = tokens.length === 0 ? 1 : score(entry, tokens);
				if (value > 0) matches.push({ entry, connected, turnedOff, score: value });
			}
		}

		matches.sort((a, b) => b.score - a.score);
		const results = matches
			.slice(0, Math.min(options.limit, MAX_SEARCH_RESULTS))
			.map(({ entry, connected, turnedOff }) => ({
				name: entry.toolName,
				integration: entry.integration.manifest.slug,
				integrationTitle: entry.integration.manifest.title,
				title: entry.title,
				description: entry.description,
				inputSchema: entry.inputSchema,
				...(entry.annotations ? { annotations: entry.annotations } : {}),
				connected,
				...(turnedOff ? { turnedOff: true as const } : {}),
			}));
		return { results, services };
	}

	/**
	 * Integrations that have connections, for the `list_connections` meta-tool.
	 * `active: false` means that the user turned the integration off.
	 */
	listConnected(userId: string): ConnectedService[] {
		return this.registry.getCatalog().integrations.flatMap((integration): ConnectedService[] => {
			const { manifest } = integration;
			const connection = this.store.findActiveConnection(userId, manifest.slug);
			if (!connection) {
				if (this.store.countConnections(userId, manifest.slug) === 0) return [];
				return [
					{
						integration: manifest.slug,
						integrationTitle: manifest.title,
						active: false,
						note: `The user turned ${manifest.title} off. Its tools do not run.`,
					},
				];
			}
			const disabled = this.store.listDisabledTools(userId, manifest.slug);
			const disabledActions = manifest.actions.filter((a) => disabled.has(`action:${a.name}`));
			return [
				{
					integration: manifest.slug,
					integrationTitle: manifest.title,
					active: true,
					connection: connection.name,
					lastTest: connection.lastTestStatus,
					enabledActions: manifest.actions.length - disabledActions.length,
					disabledTools: disabled.size,
				},
			];
		});
	}

	/** Finds the integration and tool key of a tool name such as `github__mcp__search_code`. */
	private parseToolName(name: string): { integration: ResolvedIntegration; key: string } {
		const index = name.indexOf(TOOL_NAME_SEPARATOR);
		const integration =
			index > 0
				? this.registry
						.getCatalog()
						.integrations.find((i) => slugPart(i.manifest.slug) === name.slice(0, index))
				: undefined;
		if (!integration) {
			throw new ToolError(`Unknown tool "${name}". Use search_tools to find tool names.`);
		}
		const rest = name.slice(index + TOOL_NAME_SEPARATOR.length);
		const mcpPrefix = `mcp${TOOL_NAME_SEPARATOR}`;
		if (rest.startsWith(mcpPrefix))
			return { integration, key: `mcp:${rest.slice(mcpPrefix.length)}` };
		if (rest === 'http_request' && integration.manifest.proxy?.enabled) {
			return { integration, key: 'proxy' };
		}
		return { integration, key: `action:${rest}` };
	}

	private async run(
		userId: string,
		integration: ResolvedIntegration,
		key: string,
		args: Record<string, unknown>,
	): Promise<{ result: CallToolResult; connection: Connection }> {
		const { manifest } = integration;
		if (this.store.listDisabledTools(userId, manifest.slug).has(key)) {
			throw new ToolError(
				'The user disabled this tool in n8n Connectors. Do not try to use it. Tell the user if the task needs it.',
			);
		}

		const connection = this.store.findActiveConnection(userId, manifest.slug);
		if (!connection && this.store.countConnections(userId, manifest.slug) > 0) {
			throw new ToolError(
				`The user turned ${manifest.title} off in n8n Connectors. Do not try to use it. ` +
					`Tell the user if the task needs it. They can turn it on at ${this.config.publicUrl}/connections`,
			);
		}
		if (!connection) {
			const link = this.connectLinks.create(userId, manifest.slug);
			throw new ToolError(
				`${manifest.title} is not connected. Ask the user to open this link to connect it: ${link.url} ` +
					'Then call the tool again. Do not ask the user for API keys or tokens in the chat.',
			);
		}
		if (key === 'proxy') {
			if (!manifest.proxy?.enabled)
				throw new ToolError(`${manifest.title} has no HTTP request tool.`);
			const { auth } = this.connections.getAuth(connection);
			return { result: textResult(await this.executor.runProxy(auth, args)), connection };
		}

		if (key.startsWith('action:')) {
			const action = manifest.actions.find((a) => `action:${a.name}` === key);
			if (!action) throw new ToolError(`${manifest.title} has no tool "${key.slice(7)}".`);
			if (action.auth && !action.auth.includes(connection.authMethodId)) {
				throw new ToolError('This tool does not accept the auth method of the connection.');
			}
			const { auth } = this.connections.getAuth(connection);
			return { result: textResult(await this.executor.runAction(auth, action, args)), connection };
		}

		const upstreamName = key.slice('mcp:'.length);
		const binding = manifest.mcp;
		if (!binding || !isMcpToolExposed(binding, upstreamName)) {
			throw new ToolError(`${manifest.title} has no MCP tool "${upstreamName}".`);
		}
		const access = this.connections.getUpstreamAccess(connection);
		try {
			const result = await this.upstream.callTool(
				access.key,
				access.binding,
				access.credentials,
				upstreamName,
				args,
			);
			return { result, connection };
		} catch (error) {
			if (!(error instanceof UpstreamSignInError)) throw error;
			const link = this.connectLinks.create(userId, manifest.slug);
			throw new ToolError(
				`The sign-in to ${manifest.title} expired. Ask the user to open this link to connect it again: ` +
					`${link.url} Then call the tool again.`,
			);
		}
	}

	/** Runs a tool and records the call. Errors become tool results, so the agent can react. */
	async call(
		userId: string,
		agentName: string,
		name: string,
		args: Record<string, unknown>,
	): Promise<CallToolResult> {
		const started = performance.now();
		let result: CallToolResult;
		let error: string | null = null;
		let integrationSlug: string | null = null;
		let connectionId: string | null = null;

		try {
			const parsed = this.parseToolName(name);
			integrationSlug = parsed.integration.manifest.slug;
			const outcome = await this.run(userId, parsed.integration, parsed.key, args);
			result = outcome.result;
			connectionId = outcome.connection.id;
			if (result.isError) error = 'The upstream tool returned an error';
		} catch (caught) {
			error = errorMessage(caught);
			// Unexpected errors can contain internal details, so the agent gets a generic message.
			result = textResult(
				caught instanceof ToolError ? error : 'The tool failed unexpectedly.',
				true,
			);
			if (!(caught instanceof ToolError)) console.error(`Tool "${name}" failed:`, caught);
		}

		this.store.logToolCall({
			userId,
			agentName,
			tool: name,
			integrationSlug,
			connectionId,
			status: error ? 'error' : 'success',
			durationMs: performance.now() - started,
			error,
		});
		return result;
	}
}
