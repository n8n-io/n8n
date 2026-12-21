import {
	AddMcpServerAgentToolDto,
	AddMcpServerNodeToolDto,
	AddMcpServerSkillsDto,
	AddMcpServerToolsDto,
	DraftMcpServerAgentToolDto,
	DraftMcpServerToolDto,
	DraftMcpServerWorkflowToolDto,
	MCP_SERVER_ACTION_SCOPES as scopes,
	MCP_SERVER_HTTP_REQUEST_NODE_TYPES,
	mcpServerDraftVersionIdSchema,
	type McpServerNodeTool,
	McpServerSkillCandidatesQueryDto,
	UpdateMcpServerNodeToolDto,
	UpdateMcpServerToolDto,
} from '@n8n/api-types';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '@n8n/errors';
import { z } from 'zod';

import { OperationError } from '../../operation';
import { serverOperation, target } from './access';

const draft = { ...target, draftVersionId: mcpServerDraftVersionIdSchema };
const tool = { ...target, toolId: z.guid() };
const toolDraft = { ...draft, toolId: tool.toolId };

const workflows = serverOperation({
	name: 'list_custom_mcp_server_workflow_candidates',
	description:
		'Find workflows to add as tools. If more is true, narrow the query. Set includeUnusable to see why a workflow is unavailable.',
	risk: 'read',
	scope: scopes.toolCandidates,
	input: z.strictObject({
		...target,
		query: z.string().trim().max(128).optional(),
		limit: z.int().min(1).max(100).default(25),
		includeUnusable: z.boolean().optional(),
	}),
	run: async ({ tools }, { projectId, serverId, ...query }) =>
		await tools.findCandidates(projectId, serverId, query),
});

const agents = serverOperation({
	name: 'list_custom_mcp_server_agent_candidates',
	description: 'List available agents and reasons why other agents cannot be tools.',
	risk: 'read',
	scope: scopes.toolCandidates,
	input: z.strictObject(target),
	run: async ({ tools, user }, { projectId, serverId }) =>
		await tools.listAgentCandidates(user, projectId, serverId),
});

const skills = serverOperation({
	name: 'list_custom_mcp_server_skill_candidates',
	description: 'Find project and instance skills for a custom MCP server.',
	risk: 'read',
	scope: scopes.skillCandidates,
	input: McpServerSkillCandidatesQueryDto.schema.extend(target).strict(),
	run: async ({ tools, user }, { projectId, serverId, search }) =>
		await tools.findSkillCandidates(user, projectId, serverId, { query: search }),
});

const get = serverOperation({
	name: 'get_custom_mcp_server_tool',
	description:
		'Read a tool and its input and output fields. Fixed values, node configuration and skill content stay in the editor.',
	risk: 'read',
	scope: scopes.readTool,
	input: z.strictObject(tool),
	run: async ({ tools, user }, { projectId, serverId, toolId }) => {
		const {
			node: _node,
			skill: _skill,
			inputs,
			...detail
		} = await tools.getToolDetail(user, projectId, serverId, toolId);
		return {
			...detail,
			inputs: inputs.map((field) =>
				field.mode === 'fixed'
					? { name: field.name, type: field.type, mode: field.mode, label: field.label }
					: field,
			),
		};
	},
});

function addOptions({
	draftVersionId,
	...text
}: Omit<AddMcpServerToolsDto, 'workflowIds' | 'draftSource'>) {
	return {
		draftVersionId,
		allowDraft: false,
		...text,
		...(Object.keys(text).length ? { draftSource: 'ai' as const } : {}),
	};
}

const addWorkflows = serverOperation({
	name: 'add_custom_mcp_server_workflow_tools',
	description:
		'Add published workflows to the server draft. Supply custom tool text only when adding one workflow.',
	risk: 'write',
	scope: scopes.addTools,
	input: AddMcpServerToolsDto.schema.omit({ draftSource: true }).extend(draft),
	run: async ({ tools, actor }, { projectId, serverId, workflowIds, ...options }) =>
		await tools.addWorkflowTools(projectId, serverId, workflowIds, actor, addOptions(options)),
});

const addAgent = serverOperation({
	name: 'add_custom_mcp_server_agent_tool',
	description: 'Add a published agent as a tool to the custom MCP server draft.',
	risk: 'write',
	scope: scopes.addTools,
	input: AddMcpServerAgentToolDto.schema.omit({ draftSource: true }).extend(draft),
	run: async ({ tools, actor, user }, { projectId, serverId, agentId, ...options }) =>
		await tools.addAgentTool(user, projectId, serverId, agentId, actor, addOptions(options)),
});

const addSkills = serverOperation({
	name: 'add_custom_mcp_server_skills',
	description: 'Add skills to the custom MCP server draft. To remove a skill, remove its tool.',
	risk: 'write',
	scope: scopes.addSkills,
	input: AddMcpServerSkillsDto.schema.extend(draft),
	run: async ({ tools, actor, user }, { projectId, serverId, skillIds, draftVersionId }) =>
		await tools.addSkills(user, projectId, serverId, skillIds, actor, draftVersionId),
});

async function withNodeErrors<T>(node: McpServerNodeTool, run: () => Promise<T>) {
	try {
		return await run();
	} catch (error) {
		// The service can include node parameters or credential IDs in its error messages.
		if (error instanceof BadRequestError) {
			const { url } = node.nodeParameters;
			if (
				MCP_SERVER_HTTP_REQUEST_NODE_TYPES.includes(node.nodeType) &&
				(typeof url !== 'string' || !url.trim() || url.startsWith('='))
			) {
				throw new OperationError(
					'Set a fixed URL in nodeParameters.url for the HTTP Request tool.',
				);
			}
			throw new OperationError(
				'Invalid node tool configuration. Use get_node_types to check the node type, version and required parameters. Check credential access in this project.',
			);
		}
		if (error instanceof NotFoundError || error instanceof ForbiddenError) {
			throw new OperationError('Check the server and tool IDs and your access to this project.');
		}
		if (error instanceof ConflictError) {
			throw new OperationError(
				'Call get_custom_mcp_server and review the current draft before retrying.',
			);
		}
		throw error;
	}
}

const checkNode = serverOperation({
	name: 'check_custom_mcp_server_node_tool',
	description:
		'Validate a node tool and its credential references for a project without saving or running it. Never send secrets.',
	risk: 'read',
	scope: scopes.addTools,
	input: AddMcpServerNodeToolDto.schema
		.pick({ node: true })
		.extend({ projectId: target.projectId }),
	run: async ({ tools, user }, { projectId, node }) => {
		await withNodeErrors(node, async () => await tools.checkNodeTool(user, projectId, node));
		return { valid: true };
	},
});

const addNode = serverOperation({
	name: 'add_custom_mcp_server_node_tool',
	description:
		'Add a node tool to the server draft. Use existing credential references, never secrets.',
	risk: 'write',
	scope: scopes.addTools,
	input: AddMcpServerNodeToolDto.schema.extend(draft),
	run: async ({ tools, actor, user }, { projectId, serverId, node, draftVersionId }) =>
		await withNodeErrors(
			node,
			async () => await tools.addNodeTool(user, projectId, serverId, node, actor, draftVersionId),
		),
});

const updateNode = serverOperation({
	name: 'update_custom_mcp_server_node_tool',
	description:
		'Replace a node tool configuration in the server draft. Supply the entire node and use credential references, never secrets.',
	risk: 'write',
	scope: scopes.updateTool,
	input: UpdateMcpServerNodeToolDto.schema.extend(toolDraft),
	run: async ({ tools, actor, user }, { projectId, serverId, toolId, node, draftVersionId }) =>
		await withNodeErrors(
			node,
			async () =>
				await tools.updateNodeTool(user, projectId, serverId, toolId, node, actor, draftVersionId),
		),
});

const update = serverOperation({
	name: 'update_custom_mcp_server_tool',
	description:
		'Edit workflow or agent tool text, or set workflow input descriptions, requirements and fixed values. Never send secrets.',
	risk: 'write',
	scope: scopes.updateTool,
	input: UpdateMcpServerToolDto.schema.extend(toolDraft),
	run: async ({ tools, actor }, { projectId, serverId, toolId, ...changes }) =>
		await tools.updateTool(projectId, serverId, toolId, changes, actor, 'ai'),
});

const draftWorkflow = serverOperation({
	name: 'draft_custom_mcp_server_workflow_tool',
	description: 'Ask the n8n Assistant for tool text before adding a workflow. Does not save it.',
	risk: 'write',
	scope: scopes.draftTool,
	input: DraftMcpServerWorkflowToolDto.schema.extend(target),
	run: async ({ tools, actor, user }, { projectId, serverId, ...request }) =>
		await tools.draftWorkflowTool(user, projectId, serverId, request, actor),
});

const draftAgent = serverOperation({
	name: 'draft_custom_mcp_server_agent_tool',
	description: 'Ask the n8n Assistant for tool text before adding an agent. Does not save it.',
	risk: 'write',
	scope: scopes.draftTool,
	input: DraftMcpServerAgentToolDto.schema.extend(target),
	run: async ({ tools, actor, user }, { projectId, serverId, ...request }) =>
		await tools.draftAgentTool(user, projectId, serverId, request, actor),
});

const generate = serverOperation({
	name: 'draft_custom_mcp_server_tool',
	description:
		'Ask the n8n Assistant to write tool text and save it in the server draft. Set persist to false for a preview. Supply inputName only for inputDescription.',
	risk: 'write',
	scope: scopes.draftTool,
	input: DraftMcpServerToolDto.schema.safeExtend(toolDraft),
	run: async ({ tools, actor, user }, { projectId, serverId, toolId, field, ...options }) =>
		await tools.draftTool(user, projectId, serverId, toolId, actor, field, options),
});

const remove = serverOperation({
	name: 'remove_custom_mcp_server_tool',
	description: 'Remove a tool or skill from the custom MCP server draft. Keep the source asset.',
	risk: 'destructive',
	scope: scopes.removeTool,
	input: z.strictObject(toolDraft),
	run: async ({ tools, actor }, { projectId, serverId, toolId, draftVersionId }) => {
		await tools.removeTool(projectId, serverId, toolId, actor, draftVersionId);
		return { toolId, removed: true };
	},
});

export const toolActions = [
	workflows,
	agents,
	skills,
	get,
	addWorkflows,
	addAgent,
	addSkills,
	checkNode,
	addNode,
	updateNode,
	update,
	draftWorkflow,
	draftAgent,
	generate,
	remove,
];
