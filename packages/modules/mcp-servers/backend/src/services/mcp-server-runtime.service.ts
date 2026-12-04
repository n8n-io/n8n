import {
	MCP_SERVER_SKILL_TOOL_NAMES,
	type CustomMcpWorkflowTriggerKind,
	type McpServerToolCallStatus,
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
	type AdmissionResult,
	type Inbound,
} from '@n8n/inbound-auth';
import type { SecurityContext } from '@n8n/permissions';
import { z } from 'zod';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import type { McpServer } from '../database/entities/mcp-server.entity';
import { McpServerToolCallRepository } from '../database/repositories/mcp-server-tool-call.repository';
import { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import {
	AgentToolPort,
	type AgentToolAnswer,
	type AgentToolRefusal,
} from '../ports/agent-tool.port';
import { NodeToolPort, type NodeToolRefusal } from '../ports/node-tool.port';
import { OAuthClientNamePort } from '../ports/oauth-client-name.port';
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
import { McpServerProtectedResource } from './mcp-server-protected-resource.service';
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
/** How long a client can keep a `skills/list` answer. */
const SKILLS_LIST_TTL_MS = 60_000;
const skillsListParams = z.object({
	cursor: z
		.string()
		.regex(/^\d{1,15}$/)
		.optional(),
});
const skillsGetParams = z.object({ uri: z.string() });
const taskParams = z.object({ taskId: z.string() });

const TASKS_EXTENSION_ID = 'io.modelcontextprotocol/tasks';
const TASK_TTL_MS = 60 * 60_000;
const TASK_POLL_INTERVAL_MS = 2_000;
const SPIKE_APPROVAL_KEY = 'show-answer';

type SpikeTask = {
	id: string;
	userId: string;
	createdAt: Date;
	answer?: AgentToolAnswer;
	approval?: unknown;
	cancelled?: boolean;
};

const spikeTasks = new Map<string, SpikeTask>();

function declaresTasksExtension(envelope: unknown): boolean {
	if (!isRecord(envelope)) return false;
	const capabilities = envelope['io.modelcontextprotocol/clientCapabilities'];
	if (!isRecord(capabilities) || !isRecord(capabilities.extensions)) return false;
	return TASKS_EXTENSION_ID in capabilities.extensions;
}

function answerResult(task: SpikeTask, answer: AgentToolAnswer): CallToolResult {
	if (answer.status === 'error') return errorResult(answer.message ?? AGENT_FAILURE_MESSAGE);
	const text = JSON.stringify({
		response: answer.text,
		sessionId: task.id,
		approval: task.approval,
	});
	return { content: [{ type: 'text', text }] };
}

function spikeTaskView(task: SpikeTask) {
	const base = {
		taskId: task.id,
		createdAt: task.createdAt.toISOString(),
		lastUpdatedAt: new Date().toISOString(),
		ttlMs: TASK_TTL_MS,
		pollIntervalMs: TASK_POLL_INTERVAL_MS,
	};
	if (task.cancelled) return { ...base, status: 'cancelled' as const };
	if (!task.answer) {
		return { ...base, status: 'working' as const, statusMessage: 'The agent is working.' };
	}
	if (task.approval === undefined) {
		return {
			...base,
			status: 'input_required' as const,
			statusMessage: 'The agent finished. Waiting for your approval to show the answer.',
			inputRequests: {
				[SPIKE_APPROVAL_KEY]: {
					method: 'elicitation/create',
					params: {
						mode: 'form',
						message: 'The agent finished. Show its answer to Claude?',
						requestedSchema: {
							type: 'object',
							properties: { show: { type: 'boolean', title: 'Show the answer' } },
							required: ['show'],
						},
					},
				},
			},
		};
	}
	return { ...base, status: 'completed' as const, result: answerResult(task, task.answer) };
}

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
const ERROR_MESSAGE_MAX_LENGTH = 2000;
const UNKNOWN_CLIENT_NAME = 'Unknown client';

export type McpServerCaller = { userId: string; clientId?: string };

type CallOutcome = {
	result: CallToolResult;
	status: McpServerToolCallStatus;
	executionId?: string;
	errorMessage?: string;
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
	) {}

	/** Checks the token and the connect scope of the person, for this server only. */
	async admit(
		server: McpServer,
		req: {
			method: string;
			originalUrl: string;
			headers: Inbound['request']['headers'];
			ip?: string;
		},
	): Promise<AdmissionResult> {
		const resource = this.resources.forServer(server);
		const inbound = inboundFrom(resource, {
			...inboundRequestOf(req),
			url: resource.getResourceUrl(),
		});
		const extracted = extractBearer(inbound);
		if (!extracted.ok) return this.admission.refuse(inbound, extracted.reason);
		return await this.admission.admit(resource, extracted.value);
	}

	async challenge(refused: Extract<AdmissionResult, { ok: false }>): Promise<string> {
		return await this.admission.challenge(refused);
	}

	callerOf(context: SecurityContext): McpServerCaller {
		return { userId: context.subject.id, clientId: context.clientId };
	}

	/** A new MCP server object for one request, as the instance MCP does. */
	async createServer(server: McpServer, caller: McpServerCaller) {
		const sdk = await lazyImport<typeof import('@modelcontextprotocol/server')>(
			async () => await import('@modelcontextprotocol/server'),
		);
		const { Server, ProtocolError, ProtocolErrorCode } = sdk;
		const skillIds = await this.workingSkillIds(server);
		const mcp = new Server(
			{ name: server.name, version: '1.0.0' },
			{
				capabilities: {
					tools: { listChanged: false },
					...(skillIds.length > 0 && { resources: {} }),
					extensions: {
						[TASKS_EXTENSION_ID]: {},
						...(skillIds.length > 0 && { [SKILLS_EXTENSION_ID]: {} }),
					},
				},
				...(server.description && { instructions: server.description }),
			},
		);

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
			// A skill row holds a key in the tool name column. It is not a tool.
			if (!tool || tool.kind === 'skill') {
				// Protocol-level InvalidParams errors have no tool or toolKind; skip logging so arbitrary client names do not pollute the log or filter list.
				throw new ProtocolError(
					ProtocolErrorCode.InvalidParams,
					`Unknown tool: ${request.params.name}`,
				);
			}
			if (tool.kind === 'agent' && tool.targetId && declaresTasksExtension(ctx.mcpReq.envelope)) {
				return await this.startAgentTask(server, tool.targetId, request, caller);
			}
			const outcome = await this.callTool(server, tool, request, caller);
			if ('invalidInput' in outcome) {
				throw new ProtocolError(ProtocolErrorCode.InvalidParams, outcome.invalidInput);
			}
			return outcome.result;
		});
		if (skillIds.length > 0) this.registerSkills(sdk, mcp, server, caller, skillIds);
		this.registerTasks(sdk, mcp, caller);
		return mcp;
	}

	private async startAgentTask(
		server: McpServer,
		agentId: string,
		request: CallToolRequest,
		caller: McpServerCaller,
	): Promise<CallToolResult> {
		const { message } = isRecord(request.params.arguments) ? request.params.arguments : {};
		if (typeof message !== 'string' || message.trim() === '') {
			return errorResult(AGENT_MISSING_MESSAGE);
		}
		const run = await this.inRunSlot(
			server.id,
			async () =>
				await this.agents.run(
					server.projectId,
					agentId,
					{ message },
					{ serverId: server.id, userId: caller.userId },
					{ waitMs: 0, maxRunMs: AGENT_MAX_RUN_MS },
				),
		);
		if (!run) return errorResult(SERVER_BUSY_MESSAGE);
		if (run.status === 'refused') return errorResult(AGENT_REFUSAL_MESSAGES[run.reason]);
		const task: SpikeTask = { id: run.sessionId, userId: caller.userId, createdAt: new Date() };
		spikeTasks.set(task.id, task);
		void run.answer.then((answer) => {
			task.answer = answer;
		});
		return { content: [], resultType: 'task', ...spikeTaskView(task) };
	}

	private registerTasks(
		sdk: typeof import('@modelcontextprotocol/server'),
		// oxlint-disable-next-line typescript/no-deprecated
		mcp: InstanceType<typeof sdk.Server>,
		caller: McpServerCaller,
	) {
		const { ProtocolError, ProtocolErrorCode } = sdk;
		const findTask = (taskId: string) => {
			const task = spikeTasks.get(taskId);
			if (!task || task.userId !== caller.userId) {
				throw new ProtocolError(
					ProtocolErrorCode.InvalidParams,
					'Failed to retrieve task: Task not found',
				);
			}
			return task;
		};
		mcp.setRequestHandler('tasks/get', { params: taskParams }, async ({ taskId }) =>
			spikeTaskView(findTask(taskId)),
		);
		mcp.setRequestHandler('tasks/update', { params: taskParams }, async ({ taskId }, ctx) => {
			const task = findTask(taskId);
			const response = ctx.mcpReq.inputResponses?.[SPIKE_APPROVAL_KEY];
			if (response !== undefined) task.approval = response;
			this.logger.info('Spike task update', { taskId, response });
			return {};
		});
		mcp.setRequestHandler('tasks/cancel', { params: taskParams }, async ({ taskId }) => {
			findTask(taskId).cancelled = true;
			return {};
		});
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
		// A skill row holds a key in the tool name column. It is not a tool.
		const tools = (await this.tools.listByServer(server.id)).filter(
			(tool) => tool.kind !== 'skill',
		);
		return {
			tools: await Promise.all(
				tools.map(async (tool) => ({
					name: tool.toolName,
					...(tool.description && { description: tool.description }),
					inputSchema: await this.inputSchema(server, tool),
				})),
			),
		};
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
					}
				: {
						status: outcome.status,
						startedAt,
						durationMs: Math.max(0, Date.now() - startedAt.getTime()),
						executionId: outcome.executionId ?? null,
						errorMessage: outcome.errorMessage ?? null,
						workflowTrigger: outcome.workflowTrigger,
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
			};
		}
		switch (tool.kind) {
			case 'workflow':
				return await this.runWorkflowTool(server, tool, tool.targetId, input);
			case 'agent':
				return await this.runAgentTool(server, tool.targetId, input, caller);
			default:
				return {
					status: 'error',
					result: errorResult(REFUSAL_MESSAGES.not_found),
					errorMessage: REFUSAL_MESSAGES.not_found,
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
			};
		}

		switch (run.status) {
			case 'refused': {
				const message = NODE_REFUSAL_MESSAGES[run.reason];
				return { status: 'error', result: errorResult(message), errorMessage: message };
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
				};
			case 'running':
				return {
					status: 'unfinished',
					result: errorResult(NODE_RUNNING_MESSAGE),
					errorMessage: NODE_RUNNING_MESSAGE,
				};
		}
	}

	private async runAgentTool(
		server: McpServer,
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
					{ waitMs: RUN_WAIT_MS, maxRunMs: AGENT_MAX_RUN_MS },
				),
		);
		if (!run) {
			return {
				status: 'error',
				result: errorResult(SERVER_BUSY_MESSAGE),
				errorMessage: SERVER_BUSY_MESSAGE,
			};
		}

		switch (run.status) {
			case 'refused': {
				const message = AGENT_REFUSAL_MESSAGES[run.reason];
				return { status: 'error', result: errorResult(message), errorMessage: message };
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
				return { status: 'error', result: errorResult(message), errorMessage: message };
			}
			case 'running': {
				const message = agentRunningMessage(run.sessionId);
				return { status: 'unfinished', result: errorResult(message), errorMessage: message };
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
			};
		}

		// Only a started run has a trigger.
		const trigger = 'trigger' in run ? run.trigger : undefined;
		const workflowTrigger = trigger ? { workflowTrigger: trigger } : {};

		switch (run.status) {
			case 'refused': {
				const message = REFUSAL_MESSAGES[run.reason];
				return { status: 'error', result: errorResult(message), errorMessage: message };
			}
			case 'invalid_input':
				return { invalidInput: run.message };
			case 'busy':
				return {
					status: 'error',
					result: errorResult(SERVER_BUSY_MESSAGE),
					errorMessage: SERVER_BUSY_MESSAGE,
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
					result: errorResult(message),
				};
			}
			default: {
				const message = RUN_STATUS_MESSAGES[run.status];
				return {
					// A running or waiting execution can still succeed: "View execution" shows the end.
					status: run.status === 'running' || run.status === 'waiting' ? 'unfinished' : 'error',
					executionId: run.executionId,
					...workflowTrigger,
					errorMessage: message,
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
	): Promise<{ ok: true; input: unknown } | { ok: false; error: string }> {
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
			return { ok: false, error: invalidFixedInputsMessage(invalidFixed) };
		}
		const declaredNames = inputNamesOf(described.inputSchema);
		const missing = missingRequiredInputs(input, settings, declaredNames);
		if (missing.length > 0) return { ok: false, error: missingInputsMessage(missing) };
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
			workflowTrigger?: CustomMcpWorkflowTriggerKind;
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
			clientName: registered ?? 'unknown',
			toolKind: tool.kind,
			// The event keeps two values: a call that returned without a result did not succeed.
			...(details.workflowTrigger && { workflowTrigger: details.workflowTrigger }),
			status: details.status === 'success' ? 'success' : 'error',
			durationMs: details.durationMs,
		});
	}
}
