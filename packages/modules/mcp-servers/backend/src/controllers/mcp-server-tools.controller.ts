import {
	AddMcpServerAgentToolDto,
	AddMcpServerConnectorDto,
	AddMcpServerNodeToolDto,
	AddMcpServerSkillsDto,
	AddMcpServerToolsDto,
	DiscoverMcpServerConnectorDto,
	DraftMcpServerAgentToolDto,
	DraftMcpServerToolDto,
	DraftMcpServerWorkflowToolDto,
	MCP_SERVER_ACTION_SCOPES,
	McpServerSkillCandidatesQueryDto,
	UpdateMcpServerConnectorDto,
	UpdateMcpServerNodeToolDto,
	UpdateMcpServerToolDto,
} from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	Body,
	Delete,
	Get,
	Patch,
	Post,
	ProjectScope,
	Put,
	Query,
	RestController,
} from '@n8n/decorators';

import { CustomMcpServersGate } from '../services/custom-mcp-servers-gate';
import { McpServerToolsService } from '../services/mcp-server-tools.service';

type ToolsRequest = AuthenticatedRequest<{ projectId: string; serverId: string }>;
type ToolRequest = AuthenticatedRequest<{ projectId: string; serverId: string; toolId: string }>;

/**
 * The tools of a server. The write routes and the workflow picker change the server, so they
 * need `update`. Reading one tool's details needs `read` (and enforces workflow and execution
 * visibility inside the service).
 */
@RestController('/projects/:projectId/mcp-servers/:serverId')
export class McpServerToolsController {
	constructor(
		private readonly gate: CustomMcpServersGate,
		private readonly toolsService: McpServerToolsService,
	) {}

	@Get('/tool-candidates')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.toolCandidates)
	async candidates(req: ToolsRequest) {
		await this.gate.assertEnabled();
		return await this.toolsService.listCandidates(req.params.projectId, req.params.serverId);
	}

	/** The skills of the project and the instance skills. A skill is removed as a tool. */
	@Get('/skill-candidates')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.skillCandidates)
	async skillCandidates(
		req: ToolsRequest,
		_res: unknown,
		@Query query: McpServerSkillCandidatesQueryDto,
	) {
		await this.gate.assertEnabled();
		return await this.toolsService.findSkillCandidates(
			req.user,
			req.params.projectId,
			req.params.serverId,
			{ query: query.search },
		);
	}

	@Post('/skills')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.addSkills)
	async addSkills(req: ToolsRequest, _res: unknown, @Body dto: AddMcpServerSkillsDto) {
		await this.gate.assertEnabled();
		return await this.toolsService.addSkills(
			req.user,
			req.params.projectId,
			req.params.serverId,
			dto.skillIds,
			{ userId: req.user.id, source: 'ui' },
		);
	}

	@Get('/agent-candidates')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.toolCandidates)
	async agentCandidates(req: ToolsRequest) {
		await this.gate.assertEnabled();
		return await this.toolsService.listAgentCandidates(
			req.user,
			req.params.projectId,
			req.params.serverId,
		);
	}

	@Post('/agent-tools')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.addTools)
	async addAgent(req: ToolsRequest, _res: unknown, @Body dto: AddMcpServerAgentToolDto) {
		await this.gate.assertEnabled();
		const { agentId, ...options } = dto;
		return await this.toolsService.addAgentTool(
			req.user,
			req.params.projectId,
			req.params.serverId,
			agentId,
			{ userId: req.user.id, source: 'ui' },
			options,
		);
	}

	@Post('/agent-tool-draft')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.draftTool)
	async draftAgent(req: ToolsRequest, _res: unknown, @Body dto: DraftMcpServerAgentToolDto) {
		await this.gate.assertEnabled();
		return await this.toolsService.draftAgentTool(
			req.user,
			req.params.projectId,
			req.params.serverId,
			dto,
			{ userId: req.user.id, source: 'ui' },
		);
	}

	@Post('/node-tools')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.addTools)
	async addNode(req: ToolsRequest, _res: unknown, @Body dto: AddMcpServerNodeToolDto) {
		await this.gate.assertEnabled();
		return await this.toolsService.addNodeTool(
			req.user,
			req.params.projectId,
			req.params.serverId,
			dto.node,
			{ userId: req.user.id, source: 'ui' },
		);
	}

	@Put('/node-tools/:toolId')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.updateTool)
	async updateNode(req: ToolRequest, _res: unknown, @Body dto: UpdateMcpServerNodeToolDto) {
		await this.gate.assertEnabled();
		return await this.toolsService.updateNodeTool(
			req.user,
			req.params.projectId,
			req.params.serverId,
			req.params.toolId,
			dto.node,
			{ userId: req.user.id, source: 'ui' },
		);
	}

	@Post('/connectors')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.addTools)
	async addConnector(req: ToolsRequest, _res: unknown, @Body dto: AddMcpServerConnectorDto) {
		await this.gate.assertEnabled();
		return await this.toolsService.addConnectorTool(
			req.user,
			req.params.projectId,
			req.params.serverId,
			dto.connector,
			{ userId: req.user.id, source: 'ui' },
		);
	}

	@Post('/connectors/discover')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.addTools)
	async discoverConnector(
		req: ToolsRequest,
		_res: unknown,
		@Body dto: DiscoverMcpServerConnectorDto,
	) {
		await this.gate.assertEnabled();
		return await this.toolsService.discoverConnector(
			req.user,
			req.params.projectId,
			req.params.serverId,
			dto.connection,
		);
	}

	@Put('/connectors/:toolId')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.updateTool)
	async updateConnector(req: ToolRequest, _res: unknown, @Body dto: UpdateMcpServerConnectorDto) {
		await this.gate.assertEnabled();
		return await this.toolsService.updateConnectorTool(
			req.user,
			req.params.projectId,
			req.params.serverId,
			req.params.toolId,
			dto.connector,
			{ userId: req.user.id, source: 'ui' },
		);
	}

	@Get('/tools/:toolId')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.readTool)
	async get(req: ToolRequest) {
		await this.gate.assertEnabled();
		return await this.toolsService.getToolDetail(
			req.user,
			req.params.projectId,
			req.params.serverId,
			req.params.toolId,
		);
	}

	@Post('/tools')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.addTools)
	async add(req: ToolsRequest, _res: unknown, @Body dto: AddMcpServerToolsDto) {
		await this.gate.assertEnabled();
		return await this.toolsService.addWorkflowTools(
			req.params.projectId,
			req.params.serverId,
			dto.workflowIds,
			{ userId: req.user.id, source: 'ui' },
			{
				allowDraft: true,
				...(dto.toolName !== undefined ? { toolName: dto.toolName } : {}),
				...(dto.description !== undefined ? { description: dto.description } : {}),
				...(dto.draftSource !== undefined ? { draftSource: dto.draftSource } : {}),
				...(dto.inputDescriptions !== undefined
					? { inputDescriptions: dto.inputDescriptions }
					: {}),
			},
		);
	}

	/** Drafts the tool name and description for a workflow in the add step before saving. */
	@Post('/tool-draft')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.draftTool)
	async draftWorkflow(req: ToolsRequest, _res: unknown, @Body dto: DraftMcpServerWorkflowToolDto) {
		await this.gate.assertEnabled();
		return await this.toolsService.draftWorkflowTool(
			req.user,
			req.params.projectId,
			req.params.serverId,
			dto,
			{ userId: req.user.id, source: 'ui' },
		);
	}

	@Patch('/tools/:toolId')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.updateTool)
	async update(req: ToolRequest, _res: unknown, @Body dto: UpdateMcpServerToolDto) {
		await this.gate.assertEnabled();
		return await this.toolsService.updateTool(
			req.params.projectId,
			req.params.serverId,
			req.params.toolId,
			dto,
			{ userId: req.user.id, source: 'ui' },
		);
	}

	/**
	 * One model call. Without `field`, the draft writes the name, the description, and the input
	 * descriptions, as after an add.
	 */
	@Post('/tools/:toolId/draft')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.draftTool)
	async draft(req: ToolRequest, _res: unknown, @Body dto: DraftMcpServerToolDto) {
		await this.gate.assertEnabled();
		return await this.toolsService.draftTool(
			req.user,
			req.params.projectId,
			req.params.serverId,
			req.params.toolId,
			{ userId: req.user.id, source: 'ui' },
			dto.field,
			{ persist: dto.persist, inputName: dto.inputName },
		);
	}

	@Delete('/tools/:toolId')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.removeTool)
	async remove(req: ToolRequest) {
		await this.gate.assertEnabled();
		await this.toolsService.removeTool(
			req.params.projectId,
			req.params.serverId,
			req.params.toolId,
			{ userId: req.user.id, source: 'ui' },
		);
	}
}
