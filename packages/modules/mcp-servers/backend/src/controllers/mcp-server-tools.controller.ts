import {
	AddMcpServerAgentToolDto,
	AddMcpServerNodeToolDto,
	AddMcpServerSkillsDto,
	AddMcpServerToolsDto,
	DraftMcpServerAgentToolDto,
	DraftMcpServerToolDto,
	DraftMcpServerWorkflowToolDto,
	MCP_SERVER_ACTION_SCOPES,
	McpServerDraftVersionQueryDto,
	McpServerSkillCandidatesQueryDto,
	PreviewMcpServerAppDto,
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

import type { Response } from 'express';

import { CustomMcpServersGate } from '../services/custom-mcp-servers-gate';
import { McpServerDraftsService } from '../services/mcp-server-drafts.service';
import { McpServerRuntimeService } from '../services/mcp-server-runtime.service';
import { McpServerToolsService } from '../services/mcp-server-tools.service';
import { previewPolicy, previewSandbox } from '../utils/mcp-app-preview-sandbox';
import { setDraftVersionHeader } from './draft-version-header';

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
		private readonly drafts: McpServerDraftsService,
		private readonly runtime: McpServerRuntimeService,
	) {}

	@Get('/apps/sandbox', { usesTemplates: true })
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.read)
	async appSandbox(_req: ToolsRequest, res: Response) {
		await this.gate.assertEnabled();
		res.setHeader('Content-Security-Policy', previewPolicy);
		res.setHeader('Cache-Control', 'no-store');
		res.type('html').send(previewSandbox);
	}

	@Post('/apps/preview-call')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.update)
	async previewAppCall(req: ToolsRequest, _res: unknown, @Body dto: PreviewMcpServerAppDto) {
		await this.gate.assertEnabled();
		const { projectId, serverId } = req.params;
		return await this.runtime.previewAppCall(req.user, projectId, serverId, dto);
	}

	/**
	 * Runs a write and sends the new draft version id in the `ETag` header. The client sends it
	 * back as `draftVersionId` with its next save, so its own second save gets no 409.
	 */
	private async write<T>(res: Response, fn: () => Promise<T>): Promise<T> {
		const { result, draftVersionId } = await this.drafts.capture(fn);
		setDraftVersionHeader(res, draftVersionId);
		return result;
	}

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
	async addSkills(req: ToolsRequest, res: Response, @Body dto: AddMcpServerSkillsDto) {
		await this.gate.assertEnabled();
		return await this.write(
			res,
			async () =>
				await this.toolsService.addSkills(
					req.user,
					req.params.projectId,
					req.params.serverId,
					dto.skillIds,
					{ userId: req.user.id, source: 'ui' },
					dto.draftVersionId,
				),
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
	async addAgent(req: ToolsRequest, res: Response, @Body dto: AddMcpServerAgentToolDto) {
		await this.gate.assertEnabled();
		const { agentId, ...options } = dto;
		return await this.write(
			res,
			async () =>
				await this.toolsService.addAgentTool(
					req.user,
					req.params.projectId,
					req.params.serverId,
					agentId,
					{ userId: req.user.id, source: 'ui' },
					options,
				),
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
	async addNode(req: ToolsRequest, res: Response, @Body dto: AddMcpServerNodeToolDto) {
		await this.gate.assertEnabled();
		return await this.write(
			res,
			async () =>
				await this.toolsService.addNodeTool(
					req.user,
					req.params.projectId,
					req.params.serverId,
					dto.node,
					{ userId: req.user.id, source: 'ui' },
					dto.draftVersionId,
				),
		);
	}

	@Put('/node-tools/:toolId')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.updateTool)
	async updateNode(req: ToolRequest, res: Response, @Body dto: UpdateMcpServerNodeToolDto) {
		await this.gate.assertEnabled();
		return await this.write(
			res,
			async () =>
				await this.toolsService.updateNodeTool(
					req.user,
					req.params.projectId,
					req.params.serverId,
					req.params.toolId,
					dto.node,
					{ userId: req.user.id, source: 'ui' },
					dto.draftVersionId,
				),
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
	async add(req: ToolsRequest, res: Response, @Body dto: AddMcpServerToolsDto) {
		await this.gate.assertEnabled();
		return await this.write(
			res,
			async () =>
				await this.toolsService.addWorkflowTools(
					req.params.projectId,
					req.params.serverId,
					dto.workflowIds,
					{ userId: req.user.id, source: 'ui' },
					{
						allowDraft: true,
						draftVersionId: dto.draftVersionId,
						...(dto.toolName !== undefined ? { toolName: dto.toolName } : {}),
						...(dto.description !== undefined ? { description: dto.description } : {}),
						...(dto.draftSource !== undefined ? { draftSource: dto.draftSource } : {}),
						...(dto.inputDescriptions !== undefined
							? { inputDescriptions: dto.inputDescriptions }
							: {}),
					},
				),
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
	async update(req: ToolRequest, res: Response, @Body dto: UpdateMcpServerToolDto) {
		await this.gate.assertEnabled();
		return await this.write(
			res,
			async () =>
				await this.toolsService.updateTool(
					req.params.projectId,
					req.params.serverId,
					req.params.toolId,
					dto,
					{ userId: req.user.id, source: 'ui' },
				),
		);
	}

	/**
	 * One model call. Without `field`, the draft writes the name, the description, and the input
	 * descriptions, as after an add.
	 */
	@Post('/tools/:toolId/draft')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.draftTool)
	async draft(req: ToolRequest, res: Response, @Body dto: DraftMcpServerToolDto) {
		await this.gate.assertEnabled();
		return await this.write(
			res,
			async () =>
				await this.toolsService.draftTool(
					req.user,
					req.params.projectId,
					req.params.serverId,
					req.params.toolId,
					{ userId: req.user.id, source: 'ui' },
					dto.field,
					{ persist: dto.persist, inputName: dto.inputName, draftVersionId: dto.draftVersionId },
				),
		);
	}

	@Delete('/tools/:toolId')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.removeTool)
	async remove(req: ToolRequest, res: Response, @Query query: McpServerDraftVersionQueryDto) {
		await this.gate.assertEnabled();
		await this.write(
			res,
			async () =>
				await this.toolsService.removeTool(
					req.params.projectId,
					req.params.serverId,
					req.params.toolId,
					{ userId: req.user.id, source: 'ui' },
					query.draftVersionId,
				),
		);
	}
}
