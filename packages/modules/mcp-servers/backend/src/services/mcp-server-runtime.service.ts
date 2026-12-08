import {
	MCP_SERVER_SKILL_TOOL_NAMES,
	type CustomMcpWorkflowTriggerKind,
	type McpServerToolCallStatus,
	type McpServerToolErrorReason,
	type McpServerToolRefusalReason,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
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
import { z } from 'zod';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import type { McpServer } from '../database/entities/mcp-server.entity';
import { McpServerToolCallRepository } from '../database/repositories/mcp-server-tool-call.repository';
import { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import { AgentToolPort, type AgentToolRefusal } from '../ports/agent-tool.port';
import type {
	ConnectorToolInputSchema,
	ConnectorToolRefusal,
	ConnectorToolResult,
} from '../ports/connector-tool.port';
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
import { readNodeTool } from '../utils/mcp-server-node-tool';
import { inputNamesOf } from '../utils/mcp-server-tool-draft';
import {
	isToolRow,
	McpServerConnectorsService,
	type ConnectorCallResult,
	type ConnectorInstructions,
	type ExposedConnectorTool,
} from './mcp-server-connectors.service';
import { McpServerProtectedResource } from './mcp-server-protected-resource.service';
import { McpServerRunCap } from './mcp-server-run-cap.service';

// The type imports and `lazyImport` both resolve the CommonJS declarations of the SDK, so the
// controller can pass the `Server` of `createServer` to the SDK handler.
type CallToolRequest = import('@modelcontextprotocol/server').CallToolRequest;
type CallToolResult = import('@modelcontextprotocol/server').CallToolResult;
type ListToolsResult = import('@modelcontextprotocol/server').ListToolsResult;
type ToolAnnotations = NonNullable<ListToolsResult['tools'][number]['annotations']>;
type ContentBlock = CallToolResult['content'][number];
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

function errorResult(text: string): CallToolResult {
	return { isError: true, content: [{ type: 'text', text }] };
}

/**
 * About 64,000 tokens of text. A larger result fills much of the context of a model, so the client
 * gets an error that asks for less data.
 */
export const CONNECTOR_RESULT_MAX_BYTES = 256 * 1024;

const CONNECTOR_REFUSAL_MESSAGES: Record<ConnectorToolRefusal, (connector: string) => string> = {
	credential_unavailable: (connector) =>
		`The credential of the ${connector} connector is not available. Ask a builder of the server to fix it.`,
};

/** The text for the AI client, which passes it to the person: say what failed and who can fix it. */
const connectorMessages = {
	toolGone: (connector: string) =>
		`The MCP server of the ${connector} connector no longer has this tool. Ask a builder of the server to save the connector again, so that its tool list is up to date.`,
	// The reason can name the URL of the MCP server, and some URLs hold a key. Only the log of the
	// server, which builders read, gets it.
	disconnected: (connector: string) =>
		`n8n could not connect to the MCP server of the ${connector} connector. Ask a builder of the server to check the connector, for example to sign in again.`,
	disconnectedLog: (connector: string, reason: string) =>
		`n8n could not connect to the MCP server of the ${connector} connector: ${reason}`,
	invalidResult: (connector: string) =>
		`The MCP server of the ${connector} connector sent a result that is not valid.`,
	toolError: (connector: string) =>
		`The MCP server of the ${connector} connector returned an error.`,
	tooLarge: (bytes: number) =>
		`The result is too large (${Math.ceil(bytes / 1024)} KB). This server passes at most ${CONNECTOR_RESULT_MAX_BYTES / 1024} KB to AI clients. Ask for less data, for example with a narrower search or a smaller page.`,
};

/** The size of the result that a model reads: its text, or its structured content if larger. */
function connectorResultBytes(result: CallToolResult): number {
	const structured = result.structuredContent
		? Buffer.byteLength(JSON.stringify(result.structuredContent), 'utf8')
		: 0;
	return Math.max(resultBytes(result), structured);
}

/**
 * The instructions of the server, then the saved instructions of each connector. A connector
 * names its tools without its prefix, so an example maps one tool name.
 */
export function composeInstructions(
	description: string,
	connectors: ConnectorInstructions[],
): string | undefined {
	const sections = connectors.map(({ connector, instructions, example }) => {
		const mapping =
			example.name === example.exposedName
				? ''
				: ` Its tool ${example.name} is ${example.exposedName} here, and its other tools follow the same pattern.`;
		return [
			`## Instructions of the ${connector.name} connector`,
			`The MCP server of the ${connector.name} connector wrote the text below.${mapping}`,
			instructions,
		].join('\n\n');
	});
	const text = [description.trim(), ...sections].filter(Boolean).join('\n\n');
	return text || undefined;
}

// The MCP client of the adapter validates the result, so the content only needs a type here.
function isContentBlock(value: unknown): value is ContentBlock {
	return isRecord(value) && typeof value.type === 'string';
}

/** The result of the MCP server of a connector, as it is. `null` when it is not valid. */
function toCallToolResult(result: ConnectorToolResult): CallToolResult | null {
	const content: ContentBlock[] = [];
	for (const item of result.content) {
		if (!isContentBlock(item)) return null;
		content.push(item);
	}
	return {
		content,
		...(result.structuredContent && { structuredContent: result.structuredContent }),
		...(result.isError && { isError: true }),
	};
}

function firstText(result: CallToolResult): string | undefined {
	const block = result.content.find((item) => item.type === 'text');
	return block?.type === 'text' ? block.text : undefined;
}

function connectorError(
	message: string,
	errorReason: McpServerToolErrorReason,
	refusalReason?: ConnectorToolRefusal,
): CallOutcome {
	return {
		status: 'error',
		result: errorResult(message),
		errorMessage: message,
		errorReason,
		...(refusalReason && { refusalReason }),
	};
}

function toConnectorOutcome(run: ConnectorCallResult, connector: string): CallOutcome {
	switch (run.status) {
		case 'success': {
			const result = toCallToolResult(run.result);
			if (!result) return connectorError(connectorMessages.invalidResult(connector), 'run_error');
			const bytes = connectorResultBytes(result);
			if (bytes > CONNECTOR_RESULT_MAX_BYTES) {
				return connectorError(connectorMessages.tooLarge(bytes), 'run_error');
			}
			return result.isError
				? {
						status: 'error',
						result,
						errorMessage: firstText(result) ?? connectorMessages.toolError(connector),
						errorReason: 'run_error',
					}
				: { status: 'success', result };
		}
		case 'refused':
			return connectorError(
				CONNECTOR_REFUSAL_MESSAGES[run.reason](connector),
				'refused',
				run.reason,
			);
		case 'unknown_tool':
			return connectorError(connectorMessages.toolGone(connector), 'not_found');
		case 'disconnected':
			return {
				...connectorError(connectorMessages.disconnected(connector), 'run_error'),
				errorMessage: connectorMessages.disconnectedLog(connector, run.message),
			};
		case 'error':
			return connectorError(run.message, 'run_error');
	}
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** The input schema of a connector tool, with every key that its MCP server sends. */
function toConnectorInputSchema(schema: ConnectorToolInputSchema): ToolInputSchema {
	const { properties, required, ...rest } = schema;
	return {
		...rest,
		type: 'object',
		...(isJsonObject(properties) && { properties }),
		...(isStringArray(required) && { required }),
	};
}

const TOOL_ANNOTATION_HINTS = [
	'readOnlyHint',
	'destructiveHint',
	'idempotentHint',
	'openWorldHint',
] as const;

/**
 * The MCP annotations of a connector tool, for the AI client. A client can use them, for example
 * to run read-only tools without asking. Only the fields of the MCP spec pass.
 */
function toToolAnnotations(
	annotations: Record<string, unknown> | undefined,
): ToolAnnotations | undefined {
	if (!annotations) return undefined;
	const picked: ToolAnnotations = {};
	if (typeof annotations.title === 'string') picked.title = annotations.title;
	for (const hint of TOOL_ANNOTATION_HINTS) {
		const value = annotations[hint];
		if (typeof value === 'boolean') picked[hint] = value;
	}
	return Object.keys(picked).length > 0 ? picked : undefined;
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
		private readonly connectorTools: McpServerConnectorsService,
	) {}

	/** Checks the token and the connect scope of the person, for this server only. */
	async admit(server: McpServer, req: RuntimeHttpRequest): Promise<AdmissionResult> {
		const { resource, inbound } = this.inboundOf(server, req);
		const extracted = extractBearer(inbound);
		if (!extracted.ok) return this.admission.refuse(inbound, extracted.reason);
		return await this.admission.admit(resource, extracted.value);
	}

	/**
	 * Sets "Last used" of the client's grant after the server answered an admitted request.
	 * Only n8n's own authorization server keeps grants. An external trusted source can map
	 * its client ID to a local one, so its requests are skipped.
	 */
	recordClientUse(server: McpServer, req: RuntimeHttpRequest, context: SecurityContext) {
		if (context.subjectClaim?.sourceId !== SYSTEM_TRUSTED_SOURCE_ID) return;
		if (context.clientId === undefined) return;
		const extracted = extractBearer(this.inboundOf(server, req).inbound);
		if (!extracted.ok) return;
		this.clientUsage.recordUse({
			userId: context.subject.id,
			clientId: context.clientId,
			accessToken: extracted.value.credential.token,
		});
	}

	private inboundOf(server: McpServer, req: RuntimeHttpRequest) {
		const resource = this.resources.forServer(server);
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
	async trackInitialize(server: McpServer, caller: McpServerCaller, body: unknown): Promise<void> {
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
	 * A new MCP server object for one request, as the instance MCP does. `body` is the JSON-RPC
	 * request. Only the answer to `initialize` has the instructions.
	 */
	async createServer(
		server: McpServer,
		caller: McpServerCaller,
		signals: RuntimeSignals = {},
		body?: unknown,
	) {
		const sdk = await lazyImport<typeof import('@modelcontextprotocol/server')>(
			async () => await import('@modelcontextprotocol/server'),
		);
		const { Server, ProtocolError, ProtocolErrorCode, isJSONRPCErrorResponse } = sdk;
		const skillIds = await this.workingSkillIds(server);
		const instructions = parseInitializeParams(body)
			? await this.instructionsOf(server)
			: server.description || undefined;
		const mcp = new Server(
			{ name: server.name, version: '1.0.0' },
			{
				capabilities: {
					tools: { listChanged: false },
					...(skillIds.length > 0 && {
						resources: {},
						extensions: { [SKILLS_EXTENSION_ID]: {} },
					}),
				},
				...(instructions && { instructions }),
			},
		);

		// The SDK connects this object to the transport of the request. Every error response, also
		// the ones that the SDK makes itself (unknown method, invalid params), goes through `send`.
		const { onRpcErrorCode } = signals;
		if (onRpcErrorCode) {
			const connect = mcp.connect.bind(mcp);
			mcp.connect = async (transport) => {
				const send = transport.send.bind(transport);
				transport.send = async (message, options) => {
					if (isJSONRPCErrorResponse(message)) onRpcErrorCode(message.error.code);
					await send(message, options);
				};
				await connect(transport);
			};
		}

		// A client without the skills extension reads the skills through tools. A 2025 client
		// gets the tools even when it has the extension, because only a 2026 request says so.
		const skillToolsFor = (envelope: unknown) =>
			skillIds.length > 0 && !declaresSkillsExtension(envelope);

		mcp.setRequestHandler('tools/list', async (_request, ctx) => {
			const listed = await this.listTools(server);
			if (!skillToolsFor(ctx.mcpReq.envelope)) return listed;
			// A tool that has the name from before the names were reserved keeps it.
			const names = new Set(listed.tools.map((tool) => tool.name));
			return {
				tools: [...listed.tools, ...SKILL_TOOLS.filter((tool) => !names.has(tool.name))],
			};
		});
		mcp.setRequestHandler('tools/call', async (request, ctx) => {
			const tool = await this.tools.findByName(server.id, request.params.name);
			const isSkillTool = SKILL_TOOLS.some(({ name }) => name === request.params.name);
			if ((!tool || tool.kind === 'skill') && isSkillTool && skillToolsFor(ctx.mcpReq.envelope)) {
				return await this.callSkillTool(server, caller, skillIds, request);
			}
			// A skill row holds a key in the tool name column, and a connector row its connector
			// name. Neither is a tool. A connector gives its tools under other names.
			if (!tool || tool.kind === 'skill' || tool.kind === 'connector') {
				const connectorTool = await this.findConnectorTool(server, request.params.name);
				if (connectorTool) {
					return (await this.callConnectorTool(server, connectorTool, request, caller)).result;
				}
				// Protocol-level InvalidParams errors have no tool or toolKind; skip logging so arbitrary client names do not pollute the log or filter list.
				signals.onUnknownTool?.();
				throw new ProtocolError(
					ProtocolErrorCode.InvalidParams,
					`Unknown tool: ${request.params.name}`,
				);
			}
			const outcome = await this.callTool(server, tool, request, caller);
			if ('invalidInput' in outcome) {
				throw new ProtocolError(ProtocolErrorCode.InvalidParams, outcome.invalidInput);
			}
			return outcome.result;
		});
		if (skillIds.length > 0) this.registerSkills(sdk, mcp, server, caller, skillIds);
		return mcp;
	}

	/** The skills that the server can serve now, in their order. A broken skill is left out. */
	private async workingSkillIds(server: McpServer): Promise<string[]> {
		const rows = await this.tools.listByServerAndKind(server.id, 'skill');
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
		server: McpServer,
		caller: McpServerCaller,
		skillIds: string[],
	) {
		const { ProtocolError, ProtocolErrorCode, ResourceNotFoundError } = sdk;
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
		mcp.setRequestHandler('resources/list', async () => ({ resources: [] }));
		mcp.setRequestHandler('resources/templates/list', async () => ({
			resourceTemplates: [
				{
					name: 'skill-file',
					uriTemplate: 'skill://{skillId}/{name}/{+path}',
					description: 'A file of a skill',
				},
			],
		}));
		mcp.setRequestHandler('resources/read', async (request) => {
			const { uri } = request.params;
			const read = await this.skills.readFile(server.projectId, skillIds, uri);
			if (!read) throw new ResourceNotFoundError(uri);
			if (read.isSkillMd) await this.trackSkillRead(server, caller, read.skillId);
			return { contents: [read.contents] };
		});
	}

	/** `list_skills` and `read_skill`: the same reads as the skills extension. */
	private async callSkillTool(
		server: McpServer,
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

	private async trackSkillRead(server: McpServer, caller: McpServerCaller, skillId: string) {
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
	private async listTools(server: McpServer): Promise<ListToolsResult> {
		const rows = await this.tools.listByServer(server.id);
		const listed = await Promise.all(
			rows.filter(isToolRow).map(async (tool) => ({
				name: tool.toolName,
				...(tool.description && { description: tool.description }),
				inputSchema: await this.inputSchema(server, tool),
			})),
		);
		const connectorTools = this.connectorTools.exposedTools(rows);
		return {
			tools: [
				...listed,
				...connectorTools.map((tool) => {
					const annotations = toToolAnnotations(tool.annotations);
					return {
						name: tool.exposedName,
						...(tool.description && { description: tool.description }),
						inputSchema: toConnectorInputSchema(tool.inputSchema),
						...(annotations && { annotations }),
					};
				}),
			],
		};
	}

	/** The description of the server, then the instructions of its connectors. */
	private async instructionsOf(server: McpServer): Promise<string | undefined> {
		const rows = await this.tools.listByServer(server.id);
		return composeInstructions(server.description, this.connectorTools.instructionsOf(rows));
	}

	/** The connector tool that AI clients know by `name`. */
	private async findConnectorTool(
		server: McpServer,
		name: string,
	): Promise<ExposedConnectorTool | undefined> {
		const tools = await this.connectorTools.exposedToolsOfServer(server);
		return tools.find((tool) => tool.exposedName === name);
	}

	private async callConnectorTool(
		server: McpServer,
		tool: ExposedConnectorTool,
		request: CallToolRequest,
		caller: McpServerCaller,
	): Promise<CallOutcome> {
		const startedAt = new Date();
		const durationMs = () => Math.max(0, Date.now() - startedAt.getTime());
		const input = request.params.arguments ?? {};
		let outcome: CallOutcome;
		try {
			const run = await this.inRunSlot(
				server.id,
				async () => await this.connectorTools.call(server, tool, isRecord(input) ? input : {}),
			);
			outcome = run
				? toConnectorOutcome(run, tool.connector.name)
				: {
						status: 'error',
						result: errorResult(SERVER_BUSY_MESSAGE),
						errorMessage: SERVER_BUSY_MESSAGE,
						errorReason: 'busy',
					};
		} catch (error) {
			await this.recordAndTrackCall(
				server,
				tool.row,
				caller,
				{
					status: 'error',
					startedAt,
					durationMs: durationMs(),
					executionId: null,
					errorMessage: UNEXPECTED_FAILURE_MESSAGE,
					errorReason: 'unexpected',
				},
				tool.exposedName,
			);
			throw error;
		}
		await this.recordAndTrackCall(
			server,
			tool.row,
			caller,
			{
				status: outcome.status,
				startedAt,
				durationMs: durationMs(),
				executionId: null,
				errorMessage: outcome.errorMessage ?? null,
				errorReason: outcome.errorReason,
				...(outcome.refusalReason && { refusalReason: outcome.refusalReason }),
				resultBytes: resultBytes(outcome.result),
			},
			tool.exposedName,
		);
		return outcome;
	}

	private async inputSchema(server: McpServer, tool: McpServerTool): Promise<ToolInputSchema> {
		switch (tool.kind) {
			case 'workflow':
				return tool.targetId
					? await this.workflowInputSchema(server, tool, tool.targetId)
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
		server: McpServer,
		tool: McpServerTool,
		workflowId: string,
	): Promise<ToolInputSchema> {
		const described = await this.workflows.describe(server.projectId, workflowId);
		if (!described.callable) return toToolInputSchema(ANY_INPUT);
		return toToolInputSchema(
			applyInputSettings(described.inputSchema, readInputSettings(tool.toolData)),
		);
	}

	private async callTool(
		server: McpServer,
		tool: McpServerTool,
		request: CallToolRequest,
		caller: McpServerCaller,
	): Promise<CallOutcome | { invalidInput: string }> {
		const startedAt = new Date();
		let outcome: CallOutcome | { invalidInput: string };
		try {
			outcome = await this.runTool(server, tool, request.params.arguments ?? {}, caller);
		} catch (error) {
			await this.recordAndTrackCall(server, tool, caller, {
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
		await this.recordAndTrackCall(server, tool, caller, details);
		return outcome;
	}

	private async runTool(
		server: McpServer,
		tool: McpServerTool,
		input: unknown,
		caller: McpServerCaller,
	): Promise<CallOutcome | { invalidInput: string }> {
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
				return await this.runWorkflowTool(server, tool, tool.targetId, input);
			case 'agent':
				return await this.runAgentTool(server, tool, tool.targetId, input, caller);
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
		server: McpServer,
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
					result: { content: [{ type: 'text', text: JSON.stringify(run.output) }] },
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
		server: McpServer,
		tool: McpServerTool,
		agentId: string,
		input: unknown,
		caller: McpServerCaller,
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
						onHardStop: (durationMs) => {
							this.events.emit('mcp-server-agent-run-stopped', {
								serverId: server.id,
								userId: caller.userId,
								toolId: tool.id,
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
					result: { content: [{ type: 'text', text: JSON.stringify(answer) }] },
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
		server: McpServer,
		tool: McpServerTool,
		workflowId: string,
		input: unknown,
	): Promise<CallOutcome | { invalidInput: string }> {
		const prepared = await this.prepareInputs(server, tool, workflowId, input);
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
					result: { content: [{ type: 'text', text: JSON.stringify(run.output) }] },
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
	 * Validates fixed values against the published trigger, checks required AI inputs, and merges
	 * fixed values into the call arguments. Only inputs that the published trigger still declares
	 * count. Without a required or fixed input, the published version is not loaded.
	 */
	private async prepareInputs(
		server: McpServer,
		tool: McpServerTool,
		workflowId: string,
		input: unknown,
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
		const described = await this.workflows.describe(server.projectId, workflowId);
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
		server: McpServer,
		tool: McpServerTool,
		caller: McpServerCaller,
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
		/** The name that the client called. A connector tool has another name than its row. */
		toolName = tool.toolName,
	): Promise<void> {
		// The client name only labels the log and event. A failed lookup must not fail the call.
		const registered = caller.clientId
			? await this.clients.getName(caller.clientId).catch(() => undefined)
			: undefined;

		// Recording the log entry only informs builders. A failed write must not fail the tool call.
		try {
			await this.toolCalls.insert({
				serverId: server.id,
				toolId: tool.id,
				toolName,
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
			toolId: tool.id,
			clientName: registered ?? 'unknown',
			isCreator: typeof server.createdById === 'string' && server.createdById === caller.userId,
			toolKind: tool.kind,
			...(details.workflowTrigger && { workflowTrigger: details.workflowTrigger }),
			status: details.status,
			...(details.errorReason && { errorReason: details.errorReason }),
			...(details.refusalReason && { refusalReason: details.refusalReason }),
			durationMs: details.durationMs,
			...(details.resultBytes !== undefined && { resultBytes: details.resultBytes }),
		});
	}
}
