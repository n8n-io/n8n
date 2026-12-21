import {
	MCP_SERVER_RESOURCE_TOOL_NAMES,
	MCP_SERVER_SKILL_TOOL_NAMES,
	mcpServerSchema,
	type PreviewMcpServerAppDto,
	type McpServerFileDto,
	type CustomMcpWorkflowTriggerKind,
	type McpServerToolCallStatus,
	type McpServerToolErrorReason,
	type McpServerToolRefusalReason,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import {
	CacheService,
	EventService,
	InstanceWriteAccessService,
	ProjectScopeService,
} from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { ForbiddenError } from '@n8n/errors';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { isRecord } from '@n8n/utils/is-record';
import { lazyImport } from '@n8n/utils/lazy-import';
import { Service } from '@n8n/di';
import {
	extractBearer,
	inboundFrom,
	inboundRequestOf,
	ResourceAdmission,
	SYSTEM_TRUSTED_SOURCE_ID,
	type AdmissionResult,
	type Inbound,
} from '@n8n/inbound-auth';
import type { SecurityContext } from '@n8n/permissions';
import { z } from 'zod/v3';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import {
	McpServerRepository,
	type McpServerRecord,
} from '../database/repositories/mcp-server.repository';
import { McpServerToolCallRepository } from '../database/repositories/mcp-server-tool-call.repository';
import { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import { McpServerDraftChangedError } from '../errors/mcp-server-draft-changed.error';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';
import { McpServerToolNotFoundError } from '../errors/mcp-server-tool-not-found.error';
import { AgentToolPort, type AgentToolRefusal } from '../ports/agent-tool.port';
import { McpServerFilePort } from '../ports/file.port';
import { NodeToolPort, type NodeToolRefusal } from '../ports/node-tool.port';
import { OAuthClientNamePort } from '../ports/oauth-client-name.port';
import { OAuthClientUsagePort } from '../ports/oauth-client-usage.port';
import { SkillPort } from '../ports/skill.port';
import {
	WorkflowToolPort,
	type WorkflowToolInputSchema,
	type WorkflowToolRefusal,
} from '../ports/workflow-tool.port';
import {
	applyFixedInputs,
	applyInputSettings,
	invalidFixedInputs,
	missingRequiredInputs,
	readInputSettings,
} from '../utils/mcp-server-tool-data';
import {
	declaresSkillsExtension,
	readSkillArguments,
	SKILL_TOOLS,
	SKILLS_EXTENSION_ID,
	toSkillFileText,
	toSkillList,
} from '../utils/mcp-server-skill-tools';
import {
	APPS_EXTENSION_ID,
	appDeclaresTool,
	appResource,
	appToolMeta,
	appUri,
	supportsApps,
} from '../utils/mcp-server-app-runtime';
import { readNodeTool } from '../utils/mcp-server-node-tool';
import {
	RESOURCE_TOOLS,
	parseFileUri,
	readResourceArguments,
	servedMimeType,
	servedText,
	toFileResource,
	toListCursor,
} from '../utils/mcp-server-resource-tools';
import { inputNamesOf } from '../utils/mcp-server-tool-draft';
import {
	McpServerProtectedResource,
	type McpServerServed,
} from './mcp-server-protected-resource.service';
import { McpServerRunCap } from './mcp-server-run-cap.service';

// The type imports and `lazyImport` both resolve the CommonJS declarations of the SDK, so the
// controller can pass the `Server` of `createServer` to the SDK handler.
type CallToolRequest = import('@modelcontextprotocol/server').CallToolRequest;
type CallToolResult = import('@modelcontextprotocol/server').CallToolResult;
type ListToolsResult = import('@modelcontextprotocol/server').ListToolsResult;
type JSONObject = import('@modelcontextprotocol/server').JSONObject;
type JSONValue = import('@modelcontextprotocol/server').JSONValue;
type ToolInputSchema = ListToolsResult['tools'][number]['inputSchema'];

/**
 * How long a tool call waits for its run. The MCP SDK clients time out a request after 60
 * seconds by default, so the call answers before that. The run goes on after the wait.
 */
const RUN_WAIT_MS = 50_000;

/** Skills on one `skills/list` page. A server holds at most 100 skills. */
const SKILLS_PAGE_SIZE = 50;
/** Apps and files on one `resources/list` page. */
const RESOURCES_PAGE_SIZE = 100;
/** How long a client can keep a `skills/list` answer. */
const SKILLS_LIST_TTL_MS = 60_000;
const skillsListParams = z.object({
	cursor: z
		.string()
		.regex(/^\d{1,15}$/)
		.optional(),
});
const skillsGetParams = z.object({ uri: z.string() });

/** An input schema that accepts any object, for a tool that cannot run. */
const ANY_INPUT: WorkflowToolInputSchema = { type: 'object', additionalProperties: true };

export const SERVER_BUSY_MESSAGE = 'The server is busy. Try again in a moment.';

export const PREVIEW_READ_ONLY_MESSAGE =
	'This n8n instance is protected (read-only), so the Test URL cannot run tools. Use the Production URL.';

/** The only node whose error text is written for the users of a workflow, as in Apps. */
const STOP_AND_ERROR_NODE_TYPE = 'n8n-nodes-base.stopAndError';
const GENERIC_FAILURE_MESSAGE =
	'The workflow of this tool failed. A builder of the server can see the details in its executions.';
const UNEXPECTED_FAILURE_MESSAGE = 'The tool call failed. Check the server logs for details.';

const REFUSAL_MESSAGES: Record<WorkflowToolRefusal, string> = {
	not_found: 'The workflow of this tool no longer exists. Ask a builder of the server to fix it.',
	moved:
		'The workflow of this tool moved to another project. Ask a builder of the server to fix it.',
	not_published: 'The workflow of this tool is not published. Publish it to use this tool.',
	no_supported_trigger:
		'The workflow of this tool has no supported trigger (When Executed by Another Workflow, Webhook, Form Trigger, Chat Trigger, or Schedule Trigger). Add one to use this tool.',
	incompatible_nodes:
		'The workflow of this tool has a node that cannot run as a tool. Remove the node to use this tool.',
	not_callable:
		'The workflow of this tool does not allow calls from other workflows of its project. Change its settings to use this tool.',
};

const AGENT_MAX_RUN_MS = 5 * 60_000;

const AGENT_INPUT: ToolInputSchema = {
	type: 'object',
	properties: {
		message: { type: 'string', description: 'The message to the agent.' },
		sessionId: {
			type: 'string',
			description:
				'The sessionId from an earlier result of this tool. Send it to continue that conversation without having to repeat previous messages. Omit it to start a new conversation.',
		},
	},
	required: ['message'],
};

const AGENT_REFUSAL_MESSAGES: Record<AgentToolRefusal, string> = {
	not_found: 'The agent of this tool no longer exists. Ask a builder of the server to fix it.',
	moved: 'The agent of this tool moved to another project. Ask a builder of the server to fix it.',
	not_published: 'The agent of this tool is not published. Publish it to use this tool.',
	agents_disabled: 'Agents are turned off on this n8n instance, so this tool cannot run.',
};

const AGENT_FAILURE_MESSAGE =
	'The agent of this tool failed. A builder of the server can see the details in the sessions of the agent.';
const AGENT_NEW_SESSION_NOTE =
	'The sessionId you sent was not found, so this call started a new conversation. To continue this conversation, send the sessionId from this result.';
const AGENT_MISSING_MESSAGE = 'Send a "message" with the text for the agent.';

const NODE_REFUSAL_MESSAGES: Record<NodeToolRefusal, string> = {
	node_unavailable:
		'The node of this tool cannot run as a tool. Ask a builder of the server to fix it.',
	credential_unavailable:
		'The credential of this tool is not available. Ask a builder of the server to fix it.',
};

const NODE_RUNNING_MESSAGE = 'The node is still running. Its result is not available to this call.';

const RUN_STATUS_MESSAGES = {
	running: 'The workflow is still running. Its result is not available to this call.',
	waiting: 'The workflow waits for input. Its result is not available to this call.',
	canceled: 'The workflow run was canceled.',
	unknown: 'The workflow run ended without a result.',
} as const;

const CLIENT_NAME_MAX_LENGTH = 255;

/** Callbacks of one runtime request, for the request metrics. */
export interface RuntimeSignals {
	/** A `tools/call` named a tool that the server does not have. */
	onUnknownTool?: () => void;
	/** The server sent a JSON-RPC error response. The SDK sends it in a 200 response. */
	onRpcErrorCode?: (code: number) => void;
}

/** The byte size of the text that goes back to the client. The text is already serialized. */
function resultBytes(result: CallToolResult): number {
	let bytes = 0;
	for (const item of result.content ?? []) {
		if (item.type === 'text') bytes += Buffer.byteLength(item.text, 'utf8');
	}
	return bytes;
}
const ERROR_MESSAGE_MAX_LENGTH = 2000;
const UNKNOWN_CLIENT_NAME = 'Unknown client';

export type McpServerCaller = { userId: string; clientId?: string };

/** Older clients send capabilities only at initialize. Never use this hint for admission. */
function appSupportKey({ server, target }: McpServerServed, caller: McpServerCaller) {
	if (!caller.clientId || !server.apps?.length) return undefined;
	return `mcp-apps:${server.id}:${target}:${caller.userId}:${caller.clientId}`;
}

/** The parts of an HTTP request that the admission reads. */
type RuntimeHttpRequest = {
	method: string;
	originalUrl: string;
	headers: Inbound['request']['headers'];
	ip?: string;
};

export type ParsedInitializeParams = {
	protocolVersion: string;
	clientName?: string;
	clientVersion?: string;
	capabilities: string[];
	extensions: string[];
};

/**
 * Extracts protocol version, client identity, top-level capability keys, and extension IDs from an
 * MCP `initialize` JSON-RPC request (single object or batch). Never reads capability values.
 */
export function parseInitializeParams(body: unknown): ParsedInitializeParams | null {
	const items = Array.isArray(body) ? body : [body];
	const initRequest = items.find((item) => isRecord(item) && item.method === 'initialize');
	if (!isRecord(initRequest)) return null;

	const params = isRecord(initRequest.params) ? initRequest.params : {};
	const protocolVersion =
		typeof params.protocolVersion === 'string' && params.protocolVersion.trim() !== ''
			? params.protocolVersion.trim()
			: 'unknown';

	const clientInfo = isRecord(params.clientInfo) ? params.clientInfo : undefined;
	const clientName =
		typeof clientInfo?.name === 'string' && clientInfo.name.trim() !== ''
			? clientInfo.name.trim()
			: undefined;
	const clientVersion =
		typeof clientInfo?.version === 'string' && clientInfo.version.trim() !== ''
			? clientInfo.version.trim()
			: undefined;

	const rawCapabilities = isRecord(params.capabilities) ? params.capabilities : undefined;
	const capabilities = rawCapabilities ? Object.keys(rawCapabilities).sort() : [];
	const extensions =
		rawCapabilities && isRecord(rawCapabilities.extensions)
			? Object.keys(rawCapabilities.extensions).sort()
			: [];

	return {
		protocolVersion,
		...(clientName !== undefined && { clientName }),
		...(clientVersion !== undefined && { clientVersion }),
		capabilities,
		extensions,
	};
}

type CallOutcome = {
	result: CallToolResult;
	status: McpServerToolCallStatus;
	executionId?: string;
	errorMessage?: string;
	errorReason?: McpServerToolErrorReason;
	refusalReason?: McpServerToolRefusalReason;
	/** The trigger of the workflow run, for telemetry. */
	workflowTrigger?: CustomMcpWorkflowTriggerKind;
};

function truncateCodePoints(value: string, maxLength: number): string {
	return Array.from(value).slice(0, maxLength).join('');
}

function isJsonValue(value: unknown): value is JSONValue {
	if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) return true;
	if (Array.isArray(value)) return value.every(isJsonValue);
	return isRecord(value) && Object.values(value).every(isJsonValue);
}

function isJsonObject(value: unknown): value is JSONObject {
	return isRecord(value) && isJsonValue(value);
}

/** The port types the schema loosely. The SDK wants JSON values, which the port always gives. */
function toToolInputSchema(schema: WorkflowToolInputSchema): ToolInputSchema {
	const { properties, ...rest } = schema;
	return { ...rest, ...(isJsonObject(properties) && { properties }) };
}

function missingInputsMessage(names: string[]): string {
	const list = names.map((name) => `"${name}"`).join(', ');
	return names.length === 1
		? `The required input ${list} is missing. Send a value for it.`
		: `The required inputs ${list} are missing. Send a value for each.`;
}

function invalidFixedInputsMessage(names: string[]): string {
	const list = names.map((name) => `"${name}"`).join(', ');
	return names.length === 1
		? `The fixed value for input ${list} no longer matches the workflow trigger. Ask a builder of the server to update the tool.`
		: `The fixed values for inputs ${list} no longer match the workflow trigger. Ask a builder of the server to update the tool.`;
}

function agentRunningMessage(sessionId: string): string {
	return `The agent is still working. Its answer is not available to this call. To continue this conversation after the agent finishes, send the sessionId "${sessionId}".`;
}

function successResult(
	server: McpServerRecord,
	tool: McpServerTool,
	output: unknown,
): CallToolResult {
	const text = JSON.stringify(output ?? null);
	const result: CallToolResult = { content: [{ type: 'text', text }] };
	if (server.apps?.some((app) => appDeclaresTool(app, tool.key))) {
		// Use the same JSON values for the app and for the text fallback.
		result.structuredContent = { data: JSON.parse(text) as JSONValue };
	}
	return result;
}

function errorResult(text: string): CallToolResult {
	return { isError: true, content: [{ type: 'text', text }] };
}

/** One request to the runtime endpoint of a server. n8n keeps no session between requests. */
@Service()
export class McpServerRuntimeService {
	constructor(
		private readonly resources: McpServerProtectedResource,
		private readonly admission: ResourceAdmission,
		private readonly tools: McpServerToolRepository,
		private readonly toolCalls: McpServerToolCallRepository,
		private readonly workflows: WorkflowToolPort,
		private readonly clients: OAuthClientNamePort,
		private readonly runCap: McpServerRunCap,
		private readonly events: EventService,
		private readonly agents: AgentToolPort,
		private readonly nodes: NodeToolPort,
		private readonly skills: SkillPort,
		private readonly logger: Logger,
		private readonly clientUsage: OAuthClientUsagePort,
		private readonly files: McpServerFilePort,
		private readonly instanceWriteAccess: InstanceWriteAccessService,
		private readonly servers: McpServerRepository,
		private readonly projectScope: ProjectScopeService,
		private readonly cache: CacheService,
	) {}

	/** The editor calls a tool of one saved app, with the same checks and run limits as the Test URL. */
	async previewAppCall(
		user: User,
		projectId: string,
		serverId: string,
		dto: PreviewMcpServerAppDto,
	): Promise<CallToolResult> {
		if (!mcpServerSchema.shape.id.safeParse(serverId).success) throw new McpServerNotFoundError();
		const server = await this.servers.findInProject(projectId, serverId);
		if (!server) throw new McpServerNotFoundError();
		if (
			!(await this.resources.canConnect({ server, target: 'preview' }, user)) ||
			!(await this.projectScope.hasScopes(user, projectId, [
				'mcpServer:update',
				'workflow:execute',
			]))
		) {
			throw new ForbiddenError('Cannot preview this MCP app.');
		}
		if (server.versionId !== dto.draftVersionId) throw new McpServerDraftChangedError();
		const app = server.apps?.find(({ id }) => id === dto.appId);
		if (!app || !appDeclaresTool(app, dto.toolId)) throw new McpServerToolNotFoundError();
		const tool = await this.tools.findInVersion(server.versionId, dto.toolId);
		if (!tool || tool.kind === 'skill') throw new McpServerToolNotFoundError();
		try {
			const outcome = await this.callTool(server, tool, dto.arguments, { userId: user.id }, true);
			return 'invalidInput' in outcome ? errorResult(outcome.invalidInput) : outcome.result;
		} catch (error) {
			this.logger.error('MCP app preview call failed', { error: ensureError(error).message });
			return errorResult(UNEXPECTED_FAILURE_MESSAGE);
		}
	}

	/** Checks the token and the scopes of the person for this URL of this server. */
	async admit(served: McpServerServed, req: RuntimeHttpRequest): Promise<AdmissionResult> {
		const { resource, inbound } = this.inboundOf(served, req);
		const extracted = extractBearer(inbound);
		if (!extracted.ok) return this.admission.refuse(inbound, extracted.reason);
		return await this.admission.admit(resource, extracted.value);
	}

	/**
	 * Sets "Last used" of the client's grant after the server answered an admitted request.
	 * Only n8n's own authorization server keeps grants. An external trusted source can map
	 * its client ID to a local one, so its requests are skipped.
	 */
	recordClientUse(served: McpServerServed, req: RuntimeHttpRequest, context: SecurityContext) {
		if (context.subjectClaim?.sourceId !== SYSTEM_TRUSTED_SOURCE_ID) return;
		if (context.clientId === undefined) return;
		const extracted = extractBearer(this.inboundOf(served, req).inbound);
		if (!extracted.ok) return;
		this.clientUsage.recordUse({
			userId: context.subject.id,
			clientId: context.clientId,
			accessToken: extracted.value.credential.token,
		});
	}

	private inboundOf(served: McpServerServed, req: RuntimeHttpRequest) {
		const resource = this.resources.forServer(served);
		const inbound = inboundFrom(resource, {
			...inboundRequestOf(req),
			url: resource.getResourceUrl(),
		});
		return { resource, inbound };
	}

	async challenge(refused: Extract<AdmissionResult, { ok: false }>): Promise<string> {
		return await this.admission.challenge(refused);
	}

	callerOf(context: SecurityContext): McpServerCaller {
		return { userId: context.subject.id, clientId: context.clientId };
	}

	/** Tracks an authorized MCP `initialize` request. A failed lookup never fails the request. */
	async trackInitialize(
		server: McpServerRecord,
		caller: McpServerCaller,
		body: unknown,
	): Promise<void> {
		const parsed = parseInitializeParams(body);
		if (!parsed) return;
		const clientName = parsed.clientName ?? (await this.clientName(caller));
		this.events.emit('mcp-server-client-initialized', {
			serverId: server.id,
			userId: caller.userId,
			clientName,
			...(parsed.clientVersion !== undefined && { clientVersion: parsed.clientVersion }),
			protocolVersion: parsed.protocolVersion,
			capabilities: parsed.capabilities,
			extensions: parsed.extensions,
		});
	}

	/**
	 * A new MCP server object for one request, as the instance MCP does. The preview URL serves the
	 * draft: its tools run the drafts of workflows and agents.
	 */
	async createServer(
		{ server, target }: McpServerServed,
		caller: McpServerCaller,
		signals: RuntimeSignals = {},
	) {
		const preview = target === 'preview';
		const sdk = await lazyImport<typeof import('@modelcontextprotocol/server')>(
			async () => await import('@modelcontextprotocol/server'),
		);
		const { Server, ProtocolError, ProtocolErrorCode, isJSONRPCErrorResponse } = sdk;
		const skillIds = await this.workingSkillIds(server);
		const hasFiles = (await this.listFiles(server)).length > 0;
		const apps = server.apps ?? [];
		const hasResources = hasFiles || skillIds.length > 0 || apps.length > 0;
		const extensions = {
			...(skillIds.length > 0 && { [SKILLS_EXTENSION_ID]: {} }),
			...(apps.length > 0 && { [APPS_EXTENSION_ID]: {} }),
		};
		const mcp = new Server(
			{ name: server.name, version: '1.0.0' },
			{
				capabilities: {
					tools: { listChanged: false },
					...(hasResources && { resources: {} }),
					...(Object.keys(extensions).length > 0 && { extensions }),
				},
				...(server.description && { instructions: server.description }),
			},
		);

		// The SDK connects this object to the transport of the request. Every error response, also
		// the ones that the SDK makes itself (unknown method, invalid params), goes through `send`.
		const { onRpcErrorCode } = signals;
		const supportKey = appSupportKey({ server, target }, caller);
		if (onRpcErrorCode || supportKey) {
			const connect = mcp.connect.bind(mcp);
			mcp.connect = async (transport) => {
				const send = transport.send.bind(transport);
				transport.send = async (message, options) => {
					if (isJSONRPCErrorResponse(message)) onRpcErrorCode?.(message.error.code);
					// A legacy host can request tools as soon as it receives the initialize result.
					if (
						supportKey &&
						sdk.isJSONRPCResultResponse(message) &&
						'protocolVersion' in message.result
					) {
						// Only the legacy handshake sets this value. Modern requests have an envelope.
						// oxlint-disable-next-line typescript/no-deprecated
						const supported = supportsApps(mcp.getClientCapabilities());
						try {
							await this.cache.set(supportKey, supported, 60 * 60_000);
						} catch (error) {
							this.logger.warn('Could not cache MCP app support', {
								error: ensureError(error).message,
							});
						}
					}
					await send(message, options);
				};
				await connect(transport);
			};
		}

		// A client without the skills extension reads the skills through tools. A 2025 client
		// gets the tools even when it has the extension, because only a 2026 request says so.
		const skillToolsFor = (envelope: unknown) =>
			skillIds.length > 0 && !declaresSkillsExtension(envelope);

		const declaredAppSupport = (envelope: unknown) => {
			const key = sdk.CLIENT_CAPABILITIES_META_KEY;
			if (!isRecord(envelope) || !Object.hasOwn(envelope, key)) return undefined;
			return supportsApps(envelope[key]);
		};

		// The cached hint is for discovery only. Open views can outlive the hint.
		const appToolsFor = async (envelope: unknown) => {
			if (apps.length === 0) return false;
			const declared = declaredAppSupport(envelope);
			if (declared !== undefined) return declared;
			if (!supportKey) return false;
			return (await this.cache.get<boolean>(supportKey).catch(() => false)) === true;
		};

		mcp.setRequestHandler('tools/list', async (_request, ctx) => {
			const extra = [
				...(skillToolsFor(ctx.mcpReq.envelope) ? SKILL_TOOLS : []),
				...(hasFiles ? RESOURCE_TOOLS : []),
			];
			return await this.listTools(server, preview, extra, await appToolsFor(ctx.mcpReq.envelope));
		});
		mcp.setRequestHandler('tools/call', async (request, ctx) => {
			const tool = await this.tools.findByName(server.versionId, request.params.name);
			const isSkillTool = SKILL_TOOLS.some(({ name }) => name === request.params.name);
			if ((!tool || tool.kind === 'skill') && isSkillTool && skillToolsFor(ctx.mcpReq.envelope)) {
				return await this.callSkillTool(server, caller, skillIds, request);
			}
			const isResourceTool = RESOURCE_TOOLS.some(({ name }) => name === request.params.name);
			if ((!tool || tool.kind === 'skill') && isResourceTool && hasFiles) {
				return await this.callResourceTool(server, caller, request);
			}
			// A skill row holds a key in the tool name column. It is not a tool.
			if (
				!tool ||
				tool.kind === 'skill' ||
				(declaredAppSupport(ctx.mcpReq.envelope) === false &&
					appToolMeta(apps, server.versionId, tool.key)?.ui.visibility.includes('model') === false)
			) {
				// Protocol-level InvalidParams errors have no tool or toolKind; skip logging so arbitrary client names do not pollute the log or filter list.
				signals.onUnknownTool?.();
				throw new ProtocolError(
					ProtocolErrorCode.InvalidParams,
					`Unknown tool: ${request.params.name}`,
				);
			}
			const outcome = await this.callTool(
				server,
				tool,
				request.params.arguments ?? {},
				caller,
				preview,
			);
			if ('invalidInput' in outcome) {
				throw new ProtocolError(ProtocolErrorCode.InvalidParams, outcome.invalidInput);
			}
			return outcome.result;
		});
		if (skillIds.length > 0) this.registerSkills(sdk, mcp, server, skillIds);
		if (hasResources) {
			this.registerResources(sdk, mcp, server, caller, skillIds, hasFiles);
		}
		return mcp;
	}

	/** The files of the server. None while the knowledge module is off. */
	private async listFiles(server: McpServerRecord): Promise<McpServerFileDto[]> {
		if (!this.files.isAvailable()) return [];
		return await this.files.list({ projectId: server.projectId, serverId: server.id });
	}

	/**
	 * `resources/*` for files and apps (listed) and skill files (template only). A read
	 * takes the id of this server, so a client cannot read the file of another server.
	 */
	private registerResources(
		sdk: typeof import('@modelcontextprotocol/server'),
		// oxlint-disable-next-line typescript/no-deprecated
		mcp: InstanceType<typeof sdk.Server>,
		server: McpServerRecord,
		caller: McpServerCaller,
		skillIds: string[],
		hasFiles: boolean,
	) {
		const { ResourceNotFoundError } = sdk;
		const apps = new Map((server.apps ?? []).map((app) => [appUri(server.versionId, app.id), app]));
		mcp.setRequestHandler('resources/list', async (request) => {
			const files = hasFiles ? await this.listFiles(server) : [];
			const resources = [
				...Array.from(apps, ([uri, app]) => ({ ...appResource(uri), name: app.name })),
				...files.map(toFileResource),
			];
			const skip = toListCursor(request.params?.cursor);
			return {
				resources: resources.slice(skip, skip + RESOURCES_PAGE_SIZE),
				...(skip + RESOURCES_PAGE_SIZE < resources.length && {
					nextCursor: String(skip + RESOURCES_PAGE_SIZE),
				}),
			};
		});
		mcp.setRequestHandler('resources/templates/list', async () => ({
			resourceTemplates: [
				...(skillIds.length > 0
					? [
							{
								name: 'skill-file',
								uriTemplate: 'skill://{skillId}/{name}/{+path}',
								description: 'A file of a skill',
							},
						]
					: []),
				...(hasFiles
					? [
							{
								name: 'server-file',
								uriTemplate: 'n8n://files/{fileId}',
								description: 'A reference file of this server',
							},
						]
					: []),
			],
		}));
		mcp.setRequestHandler('resources/read', async (request) => {
			const { uri } = request.params;
			if (uri.startsWith('ui://')) {
				const app = apps.get(uri);
				if (!app) throw new ResourceNotFoundError(uri);
				const { buildMcpAppHtml } = await import('@n8n/mcp-apps/builder');
				return { contents: [{ ...appResource(uri), text: buildMcpAppHtml(app.html) }] };
			}
			const fileId = parseFileUri(uri);
			if (fileId) {
				const read = hasFiles ? await this.readFile(server, fileId) : null;
				if (!read) throw new ResourceNotFoundError(uri);
				this.trackFileRead(server, caller, fileId, 'resource');
				return {
					contents: [{ uri, mimeType: servedMimeType(read.file.fileName), text: servedText(read) }],
				};
			}
			const read =
				skillIds.length > 0 ? await this.skills.readFile(server.projectId, skillIds, uri) : null;
			if (!read) throw new ResourceNotFoundError(uri);
			if (read.isSkillMd) await this.trackSkillRead(server, caller, read.skillId);
			return { contents: [read.contents] };
		});
	}

	private async readFile(server: McpServerRecord, fileId: string) {
		if (!this.files.isAvailable()) return null;
		return await this.files.read({ projectId: server.projectId, serverId: server.id, fileId });
	}

	/** `list_resources` and `read_resource`: the same reads as `resources/list` and `resources/read`. */
	private async callResourceTool(
		server: McpServerRecord,
		caller: McpServerCaller,
		request: CallToolRequest,
	): Promise<CallToolResult> {
		if (request.params.name === MCP_SERVER_RESOURCE_TOOL_NAMES.list) {
			const files = (await this.listFiles(server)).map((file) => {
				const { uri, name, mimeType } = toFileResource(file);
				return { name, uri, mimeType };
			});
			return {
				content: [{ type: 'text', text: JSON.stringify({ files }) }],
				structuredContent: { files },
			};
		}
		const args = readResourceArguments.safeParse(request.params.arguments ?? {});
		if (!args.success) return errorResult('Send the "uri" of a file from list_resources.');
		const fileId = parseFileUri(args.data.uri);
		const read = fileId ? await this.readFile(server, fileId) : null;
		if (!fileId || !read) {
			return errorResult(`This server has no file ${args.data.uri}. Call list_resources.`);
		}
		this.trackFileRead(server, caller, fileId, 'tool');
		return { content: [{ type: 'text', text: servedText(read) }] };
	}

	/** Telemetry only. A failed client name lookup never fails the read. */
	private trackFileRead(
		server: McpServerRecord,
		caller: McpServerCaller,
		fileId: string,
		via: 'resource' | 'tool',
	) {
		void this.clientName(caller).then((clientName) =>
			this.events.emit('mcp-server-file-read', {
				serverId: server.id,
				userId: caller.userId,
				clientName,
				fileId,
				via,
			}),
		);
	}

	/** The skills that the server can serve now, in their order. A broken skill is left out. */
	private async workingSkillIds(server: McpServerRecord): Promise<string[]> {
		const rows = await this.tools.listByVersionAndKind(server.versionId, 'skill');
		const skillIds = rows.flatMap((row) => (row.targetId ? [row.targetId] : []));
		if (skillIds.length === 0) return [];
		const checks = await this.skills.check(server.projectId, skillIds);
		return skillIds.filter((skillId) => checks.get(skillId)?.available);
	}

	/**
	 * The MCP skills extension, with the codec of the instance MCP behind `SkillPort`. Every read
	 * takes the skills of this server, so a client cannot read another skill.
	 */
	private registerSkills(
		sdk: typeof import('@modelcontextprotocol/server'),
		// Only the low-level `Server` takes the custom methods of the skills extension.
		// oxlint-disable-next-line typescript/no-deprecated
		mcp: InstanceType<typeof sdk.Server>,
		server: McpServerRecord,
		skillIds: string[],
	) {
		const { ProtocolError, ProtocolErrorCode } = sdk;
		mcp.setRequestHandler('skills/list', { params: skillsListParams }, async ({ cursor }) => {
			const page = await this.skills.list(
				server.projectId,
				skillIds,
				Number(cursor ?? 0),
				SKILLS_PAGE_SIZE,
			);
			return { ...page, ttlMs: SKILLS_LIST_TTL_MS, cacheScope: 'private' };
		});
		mcp.setRequestHandler('skills/get', { params: skillsGetParams }, async ({ uri }) => {
			const skill = await this.skills.get(server.projectId, skillIds, uri);
			if (!skill) {
				throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown skill: ${uri}`);
			}
			return { skill, ttlMs: 0, cacheScope: 'private' };
		});
	}

	/** `list_skills` and `read_skill`: the same reads as the skills extension. */
	private async callSkillTool(
		server: McpServerRecord,
		caller: McpServerCaller,
		skillIds: string[],
		request: CallToolRequest,
	): Promise<CallToolResult> {
		if (request.params.name === MCP_SERVER_SKILL_TOOL_NAMES.list) {
			const page = await this.skills.list(server.projectId, skillIds, 0, skillIds.length);
			const list = toSkillList(page.skills);
			return {
				content: [{ type: 'text', text: JSON.stringify(list) }],
				structuredContent: list,
			};
		}
		const args = readSkillArguments.safeParse(request.params.arguments ?? {});
		if (!args.success) return errorResult('Send the "uri" of a skill file from list_skills.');
		const read = await this.skills.readFile(server.projectId, skillIds, args.data.uri);
		if (!read) {
			return errorResult(`This server has no skill file ${args.data.uri}. Call list_skills.`);
		}
		if (read.isSkillMd) await this.trackSkillRead(server, caller, read.skillId);
		return { content: [{ type: 'text', text: toSkillFileText(read.contents) }] };
	}

	private async trackSkillRead(server: McpServerRecord, caller: McpServerCaller, skillId: string) {
		this.events.emit('mcp-server-skill-read', {
			serverId: server.id,
			userId: caller.userId,
			clientName: await this.clientName(caller),
			skillId,
		});
	}

	/** The client name only labels an event. A failed lookup must not fail the request. */
	private async clientName(caller: McpServerCaller): Promise<string> {
		const name = caller.clientId
			? await this.clients.getName(caller.clientId).catch(() => undefined)
			: undefined;
		return name ?? 'unknown';
	}

	/** A broken tool stays in the list with its name, so the client sees it and gets the reason on a call. */
	private async listTools(
		server: McpServerRecord,
		preview: boolean,
		extra: ListToolsResult['tools'],
		includeAppOnly: boolean,
	): Promise<ListToolsResult> {
		// A skill row holds a key in the tool name column. It is not a tool.
		const tools = (await this.tools.listByVersion(server.versionId)).filter(
			(tool) => tool.kind !== 'skill',
		);
		const apps = server.apps ?? [];
		const visible = tools
			.map((tool) => ({ tool, meta: appToolMeta(apps, server.versionId, tool.key) }))
			.filter(({ meta }) => includeAppOnly || !meta || meta.ui.visibility.includes('model'));
		const listed = await Promise.all(
			visible.map(async ({ tool, meta }) => ({
				name: tool.toolName,
				...(tool.description && { description: tool.description }),
				inputSchema: await this.inputSchema(server, tool, preview),
				...(meta && { _meta: meta }),
			})),
		);
		// A tool that has the name from before the names were reserved keeps it.
		const names = new Set(tools.map((tool) => tool.toolName));
		const meta = appToolMeta(apps, server.versionId);
		const synthetic = extra.filter((tool) => !names.has(tool.name));
		return {
			tools: [...listed, ...synthetic.map((tool) => (meta ? { ...tool, _meta: meta } : tool))],
		};
	}

	private async inputSchema(
		server: McpServerRecord,
		tool: McpServerTool,
		preview: boolean,
	): Promise<ToolInputSchema> {
		switch (tool.kind) {
			case 'workflow':
				return tool.targetId
					? await this.workflowInputSchema(server, tool, tool.targetId, preview)
					: toToolInputSchema(ANY_INPUT);
			case 'agent':
				return AGENT_INPUT;
			case 'node': {
				const node = readNodeTool(tool.toolData);
				return toToolInputSchema(
					node ? await this.nodes.inputSchema(server.projectId, node) : ANY_INPUT,
				);
			}
			default:
				return toToolInputSchema(ANY_INPUT);
		}
	}

	private async workflowInputSchema(
		server: McpServerRecord,
		tool: McpServerTool,
		workflowId: string,
		preview: boolean,
	): Promise<ToolInputSchema> {
		const described = await this.workflows.describe(
			server.projectId,
			workflowId,
			preview ? { draft: true } : undefined,
		);
		if (!described.callable) return toToolInputSchema(ANY_INPUT);
		return toToolInputSchema(
			applyInputSettings(described.inputSchema, readInputSettings(tool.toolData)),
		);
	}

	private async callTool(
		server: McpServerRecord,
		tool: McpServerTool,
		input: unknown,
		caller: McpServerCaller,
		preview: boolean,
	): Promise<CallOutcome | { invalidInput: string }> {
		const startedAt = new Date();
		let outcome: CallOutcome | { invalidInput: string };
		try {
			outcome = await this.runTool(server, tool, input, caller, preview);
		} catch (error) {
			await this.recordAndTrackCall(server, tool, caller, preview, {
				status: 'error',
				startedAt,
				durationMs: Math.max(0, Date.now() - startedAt.getTime()),
				executionId: null,
				errorMessage: UNEXPECTED_FAILURE_MESSAGE,
				errorReason: 'unexpected',
			});
			throw error;
		}
		const details =
			'invalidInput' in outcome
				? {
						status: 'error' as const,
						startedAt,
						durationMs: Math.max(0, Date.now() - startedAt.getTime()),
						executionId: null,
						errorMessage: outcome.invalidInput,
						errorReason: 'invalid_input' as const,
					}
				: {
						status: outcome.status,
						startedAt,
						durationMs: Math.max(0, Date.now() - startedAt.getTime()),
						executionId: outcome.executionId ?? null,
						errorMessage: outcome.errorMessage ?? null,
						errorReason: outcome.errorReason,
						refusalReason: outcome.refusalReason,
						workflowTrigger: outcome.workflowTrigger,
						resultBytes: resultBytes(outcome.result),
					};
		await this.recordAndTrackCall(server, tool, caller, preview, details);
		return outcome;
	}

	private async runTool(
		server: McpServerRecord,
		tool: McpServerTool,
		input: unknown,
		caller: McpServerCaller,
		preview: boolean,
	): Promise<CallOutcome | { invalidInput: string }> {
		// The Test URL runs drafts as manual runs. A protected instance refuses manual runs.
		if (preview && this.instanceWriteAccess.isReadOnly()) {
			return {
				status: 'error',
				result: errorResult(PREVIEW_READ_ONLY_MESSAGE),
				errorMessage: PREVIEW_READ_ONLY_MESSAGE,
				errorReason: 'refused',
			};
		}
		if (tool.kind === 'node') return await this.runNodeTool(server, tool, input);
		if (!tool.targetId) {
			return {
				status: 'error',
				result: errorResult(REFUSAL_MESSAGES.not_found),
				errorMessage: REFUSAL_MESSAGES.not_found,
				errorReason: 'not_found',
			};
		}
		switch (tool.kind) {
			case 'workflow':
				return await this.runWorkflowTool(server, tool, tool.targetId, input, caller, preview);
			case 'agent':
				return await this.runAgentTool(server, tool, tool.targetId, input, caller, preview);
			default:
				return {
					status: 'error',
					result: errorResult(REFUSAL_MESSAGES.not_found),
					errorMessage: REFUSAL_MESSAGES.not_found,
					errorReason: 'not_found',
				};
		}
	}

	private async runNodeTool(
		server: McpServerRecord,
		tool: McpServerTool,
		input: unknown,
	): Promise<CallOutcome | { invalidInput: string }> {
		const node = readNodeTool(tool.toolData);
		if (!node) {
			return {
				status: 'error',
				result: errorResult(NODE_REFUSAL_MESSAGES.node_unavailable),
				errorMessage: NODE_REFUSAL_MESSAGES.node_unavailable,
				errorReason: 'refused',
				refusalReason: 'node_unavailable',
			};
		}
		const run = await this.inRunSlot(
			server.id,
			async () =>
				await this.nodes.run(server.projectId, node, isRecord(input) ? input : {}, {
					waitMs: RUN_WAIT_MS,
				}),
		);
		if (!run) {
			return {
				status: 'error',
				result: errorResult(SERVER_BUSY_MESSAGE),
				errorMessage: SERVER_BUSY_MESSAGE,
				errorReason: 'busy',
			};
		}

		switch (run.status) {
			case 'refused': {
				const message = NODE_REFUSAL_MESSAGES[run.reason];
				return {
					status: 'error',
					result: errorResult(message),
					errorMessage: message,
					errorReason: 'refused',
					refusalReason: run.reason,
				};
			}
			case 'invalid_input':
				return { invalidInput: run.message };
			case 'success':
				return {
					status: 'success',
					result: successResult(server, tool, run.output),
				};
			case 'error':
				return {
					status: 'error',
					result: errorResult(run.message),
					errorMessage: run.message,
					errorReason: 'run_error',
				};
			case 'running':
				return {
					status: 'unfinished',
					result: errorResult(NODE_RUNNING_MESSAGE),
					errorMessage: NODE_RUNNING_MESSAGE,
					errorReason: 'still_running',
				};
		}
	}

	private async runAgentTool(
		server: McpServerRecord,
		tool: McpServerTool,
		agentId: string,
		input: unknown,
		caller: McpServerCaller,
		preview: boolean,
	): Promise<CallOutcome | { invalidInput: string }> {
		const { message, sessionId } = isRecord(input) ? input : {};
		if (typeof message !== 'string' || message.trim() === '') {
			return { invalidInput: AGENT_MISSING_MESSAGE };
		}
		const requestedSessionId =
			typeof sessionId === 'string' && sessionId.trim() !== '' ? sessionId.trim() : undefined;

		const run = await this.inRunSlot(
			server.id,
			async () =>
				await this.agents.run(
					server.projectId,
					agentId,
					{ message, sessionId: requestedSessionId },
					{ serverId: server.id, userId: caller.userId },
					{
						waitMs: RUN_WAIT_MS,
						maxRunMs: AGENT_MAX_RUN_MS,
						...(preview && { draft: true }),
						onHardStop: (durationMs) => {
							this.events.emit('mcp-server-agent-run-stopped', {
								serverId: server.id,
								userId: caller.userId,
								toolId: tool.key,
								durationMs,
							});
						},
					},
				),
		);
		if (!run) {
			return {
				status: 'error',
				result: errorResult(SERVER_BUSY_MESSAGE),
				errorMessage: SERVER_BUSY_MESSAGE,
				errorReason: 'busy',
			};
		}

		switch (run.status) {
			case 'refused': {
				const message = AGENT_REFUSAL_MESSAGES[run.reason];
				return {
					status: 'error',
					result: errorResult(message),
					errorMessage: message,
					errorReason: 'refused',
					refusalReason: run.reason,
				};
			}
			case 'success': {
				const answer = {
					response: run.text,
					sessionId: run.sessionId,
					...(requestedSessionId &&
						requestedSessionId !== run.sessionId && { sessionNote: AGENT_NEW_SESSION_NOTE }),
				};
				return {
					status: 'success',
					result: successResult(server, tool, answer),
				};
			}
			case 'error': {
				const message = run.message ?? AGENT_FAILURE_MESSAGE;
				return {
					status: 'error',
					result: errorResult(message),
					errorMessage: message,
					errorReason: 'run_error',
				};
			}
			case 'running': {
				const message = agentRunningMessage(run.sessionId);
				return {
					status: 'unfinished',
					result: errorResult(message),
					errorMessage: message,
					errorReason: 'still_running',
				};
			}
		}
	}

	private async runWorkflowTool(
		server: McpServerRecord,
		tool: McpServerTool,
		workflowId: string,
		input: unknown,
		caller: McpServerCaller,
		preview: boolean,
	): Promise<CallOutcome | { invalidInput: string }> {
		const prepared = await this.prepareInputs(server, tool, workflowId, input, preview);
		if (!prepared.ok) {
			return {
				status: 'error',
				result: errorResult(prepared.error),
				errorMessage: prepared.error,
				errorReason: prepared.errorReason,
				...(prepared.refusalReason && { refusalReason: prepared.refusalReason }),
			};
		}

		const run = await this.inRunSlot(
			server.id,
			async () =>
				await this.workflows.run(server.projectId, workflowId, prepared.input, {
					waitMs: RUN_WAIT_MS,
					...(preview && { draft: { userId: caller.userId } }),
				}),
		);
		if (!run) {
			return {
				status: 'error',
				result: errorResult(SERVER_BUSY_MESSAGE),
				errorMessage: SERVER_BUSY_MESSAGE,
				errorReason: 'busy',
			};
		}

		// Only a started run has a trigger.
		const trigger = 'trigger' in run ? run.trigger : undefined;
		const workflowTrigger = trigger ? { workflowTrigger: trigger } : {};

		switch (run.status) {
			case 'refused': {
				const message = REFUSAL_MESSAGES[run.reason];
				return {
					status: 'error',
					result: errorResult(message),
					errorMessage: message,
					errorReason: 'refused',
					refusalReason: run.reason,
				};
			}
			case 'invalid_input':
				return { invalidInput: run.message };
			case 'busy':
				return {
					status: 'error',
					result: errorResult(SERVER_BUSY_MESSAGE),
					errorMessage: SERVER_BUSY_MESSAGE,
					errorReason: 'busy',
				};
			case 'success':
				return {
					status: 'success',
					executionId: run.executionId,
					...workflowTrigger,
					result: successResult(server, tool, run.output),
				};
			case 'error': {
				// Other error texts can name hosts and tables of a private workflow.
				const message =
					run.error.nodeType === STOP_AND_ERROR_NODE_TYPE
						? run.error.message
						: GENERIC_FAILURE_MESSAGE;
				return {
					status: 'error',
					executionId: run.executionId,
					...workflowTrigger,
					errorMessage: message,
					errorReason: 'run_error',
					result: errorResult(message),
				};
			}
			default: {
				const message = RUN_STATUS_MESSAGES[run.status];
				const isUnfinished = run.status === 'running' || run.status === 'waiting';
				return {
					// A running or waiting execution can still succeed: "View execution" shows the end.
					status: isUnfinished ? 'unfinished' : 'error',
					executionId: run.executionId,
					...workflowTrigger,
					errorMessage: message,
					errorReason: isUnfinished ? 'still_running' : 'run_error',
					result: errorResult(message),
				};
			}
		}
	}

	private async inRunSlot<T extends object>(
		serverId: string,
		start: () => Promise<T>,
	): Promise<T | null> {
		const release = this.runCap.tryAcquire(serverId);
		if (!release) return null;
		let run: T;
		try {
			run = await start();
		} catch (error) {
			release();
			throw error;
		}
		// A started run holds its slot until the execution finishes, also after the wait.
		if ('finished' in run && run.finished instanceof Promise) run.finished.then(release, release);
		else release();
		return run;
	}

	/**
	 * Validates fixed values against the published trigger (the draft trigger for the preview),
	 * checks required AI inputs, and merges fixed values into the call arguments. Only inputs that
	 * the trigger still declares count. Without a required or fixed input, no version is loaded.
	 */
	private async prepareInputs(
		server: McpServerRecord,
		tool: McpServerTool,
		workflowId: string,
		input: unknown,
		preview: boolean,
	): Promise<
		| { ok: true; input: unknown }
		| {
				ok: false;
				error: string;
				errorReason: 'invalid_input' | 'refused';
				refusalReason?: 'invalid_fixed_value';
		  }
	> {
		const settings = readInputSettings(tool.toolData);
		const needsDescribe = [...settings.values()].some(
			(setting) => setting.mode === 'fixed' || setting.required,
		);
		if (!needsDescribe) return { ok: true, input };
		const described = await this.workflows.describe(
			server.projectId,
			workflowId,
			preview ? { draft: true } : undefined,
		);
		// A broken tool goes on to the run, which returns the reason.
		if (!described.callable) return { ok: true, input };
		const invalidFixed = invalidFixedInputs(described.inputSchema, settings);
		if (invalidFixed.length > 0) {
			return {
				ok: false,
				error: invalidFixedInputsMessage(invalidFixed),
				errorReason: 'refused',
				refusalReason: 'invalid_fixed_value',
			};
		}
		const declaredNames = inputNamesOf(described.inputSchema);
		const missing = missingRequiredInputs(input, settings, declaredNames);
		if (missing.length > 0) {
			return { ok: false, error: missingInputsMessage(missing), errorReason: 'invalid_input' };
		}
		return { ok: true, input: applyFixedInputs(input, settings, declaredNames) };
	}

	private async recordAndTrackCall(
		server: McpServerRecord,
		tool: McpServerTool,
		caller: McpServerCaller,
		preview: boolean,
		details: {
			status: McpServerToolCallStatus;
			startedAt: Date;
			durationMs: number;
			executionId: string | null;
			errorMessage: string | null;
			errorReason?: McpServerToolErrorReason;
			refusalReason?: McpServerToolRefusalReason;
			workflowTrigger?: CustomMcpWorkflowTriggerKind;
			resultBytes?: number;
		},
	): Promise<void> {
		// The client name only labels the log and event. A failed lookup must not fail the call.
		const registered = caller.clientId
			? await this.clients.getName(caller.clientId).catch(() => undefined)
			: undefined;

		// Recording the log entry only informs builders. A failed write must not fail the tool call.
		try {
			await this.toolCalls.insert({
				serverId: server.id,
				versionId: server.versionId,
				isPreview: preview,
				// The row of this version, so the log keeps the exact tool. Events use the stable key.
				toolId: tool.id,
				toolName: tool.toolName,
				toolKind: tool.kind,
				targetId: tool.targetId,
				userId: caller.userId,
				oauthClientId: caller.clientId ?? null,
				clientName: truncateCodePoints(registered || UNKNOWN_CLIENT_NAME, CLIENT_NAME_MAX_LENGTH),
				status: details.status,
				durationMs: details.durationMs,
				executionId: details.executionId,
				errorMessage: details.errorMessage
					? truncateCodePoints(details.errorMessage, ERROR_MESSAGE_MAX_LENGTH)
					: null,
				startedAt: details.startedAt,
			});
		} catch (error) {
			this.logger.warn('Could not record a custom MCP server tool call', {
				error: ensureError(error).message,
			});
		}

		this.events.emit('mcp-server-tool-called', {
			serverId: server.id,
			userId: caller.userId,
			toolId: tool.key,
			clientName: registered ?? 'unknown',
			isCreator: typeof server.createdById === 'string' && server.createdById === caller.userId,
			toolKind: tool.kind,
			// The preview serves the draft, which has no number.
			versionNumber: preview ? null : server.versionNumber,
			isPreview: preview,
			...(details.workflowTrigger && { workflowTrigger: details.workflowTrigger }),
			status: details.status,
			...(details.errorReason && { errorReason: details.errorReason }),
			...(details.refusalReason && { refusalReason: details.refusalReason }),
			durationMs: details.durationMs,
			...(details.resultBytes !== undefined && { resultBytes: details.resultBytes }),
		});
	}
}
