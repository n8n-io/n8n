import {
	AddMcpServerAgentToolDto,
	AddMcpServerNodeToolDto,
	AddMcpServerSkillsDto,
	AddMcpServerToolsDto,
	CreateMcpServerDto,
	MCP_SERVER_ACTION_SCOPES,
	McpServerSkillCandidatesQueryDto,
	mcpServerSlugFromName,
	PublishMcpServerDto,
	UpdateMcpServerDto,
	UpdateMcpServerNodeToolDto,
	UpdateMcpServerToolDto,
} from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
import type { InstanceAiCustomMcpServerService } from '@n8n/instance-ai';
import type { Scope } from '@n8n/permissions';

/** The project checks of the Assistant run, from `createProjectScopeHelpers`. */
export interface CustomMcpServerProjectAccess {
	/** The given project, or the project of the conversation, or the personal project, after the scope check. */
	resolveProjectId(scopes: Scope[], projectId?: string): Promise<string>;
	/** Throws when a conversation bound to a project writes to another project. */
	assertInBoundProject(projectId: string | undefined): void;
}

/**
 * The CLI side of the Assistant tool `custom-mcp-servers`. It calls the module services that the
 * REST controllers call, after the same flag check and the same project scope. Both read the scope
 * from `MCP_SERVER_ACTION_SCOPES`. Each event has the source "assistant". The host wires the
 * service only when the flag variant of the instance is `test`.
 */
@Service()
export class InstanceAiCustomMcpServersAdapterService {
	constructor(private readonly moduleRegistry: ModuleRegistry) {}

	createService(
		user: User,
		options: { threadId?: string; access: CustomMcpServerProjectAccess },
	): InstanceAiCustomMcpServerService | undefined {
		if (!this.moduleRegistry.isActive('mcp-servers')) return undefined;
		const { access, threadId } = options;
		const actor = { userId: user.id, source: 'assistant' as const, threadId };

		const services = async () => {
			const { CustomMcpServersGate, McpServersService, McpServerToolsService } = await import(
				'@n8n/backend-module-mcp-servers'
			);
			// As the REST routes do on each request: the gates of a turn are read once, and an
			// approval can resume after the flag changed.
			await Container.get(CustomMcpServersGate).assertEnabled();
			return {
				servers: Container.get(McpServersService),
				tools: Container.get(McpServerToolsService),
			};
		};
		const readProject = async (scope: Scope, projectId?: string) =>
			await access.resolveProjectId([scope], projectId);
		const writeProject = async (scope: Scope, projectId?: string) => {
			const resolved = await access.resolveProjectId([scope], projectId);
			access.assertInBoundProject(resolved);
			return resolved;
		};

		return {
			list: async (projectId) => {
				const { servers } = await services();
				if (projectId === undefined) return await servers.listForUser(user);
				return await servers.list(
					await readProject(MCP_SERVER_ACTION_SCOPES.list, projectId),
					user,
				);
			},
			get: async ({ serverId, projectId }) => {
				const { servers, tools } = await services();
				const resolved = await readProject(MCP_SERVER_ACTION_SCOPES.read, projectId);
				const server = await servers.getWithChangeset(resolved, serverId);
				const [serverTools, toolDraftsAvailable] = await Promise.all([
					tools.listTools(resolved, server.id),
					tools.draftsAvailable(user),
				]);
				return { ...server, tools: serverTools, toolDraftsAvailable };
			},
			getServer: async ({ serverId, projectId }) => {
				const { servers } = await services();
				return await servers.get(
					await readProject(MCP_SERVER_ACTION_SCOPES.read, projectId),
					serverId,
				);
			},
			getTool: async ({ serverId, projectId }, toolId) => {
				const { servers, tools } = await services();
				const resolved = await readProject(MCP_SERVER_ACTION_SCOPES.read, projectId);
				const [server, tool, toolDraftsAvailable] = await Promise.all([
					servers.get(resolved, serverId),
					tools.getTool(resolved, serverId, toolId),
					tools.draftsAvailable(user),
				]);
				return { server, tool, toolDraftsAvailable };
			},
			// The card of add-tools names the workflows, with the scope of the workflow picker.
			workflowNames: async ({ projectId }, workflowIds) => {
				const { tools } = await services();
				return await tools.workflowNames(
					user,
					await readProject(MCP_SERVER_ACTION_SCOPES.toolCandidates, projectId),
					workflowIds,
				);
			},
			// The flag check first: with the flag off, no card shows for a write that would fail.
			assertCanWrite: async (projectId, change) => {
				await services();
				await writeProject(MCP_SERVER_ACTION_SCOPES[change], projectId);
			},
			create: async ({ projectId, name, slug, description }) => {
				const madeSlug = slug ?? mcpServerSlugFromName(name);
				if (!madeSlug) throw new UserError('The name has no letters or digits, so pass a slug.');
				const dto = CreateMcpServerDto.parse({ name, slug: madeSlug, description });
				const { servers } = await services();
				return await servers.create(
					await writeProject(MCP_SERVER_ACTION_SCOPES.create, projectId),
					dto,
					actor,
				);
			},
			// Each input goes through the DTO of its REST route, as `@Body` does there.
			update: async ({ serverId, projectId }, changes) => {
				const dto = UpdateMcpServerDto.parse(changes);
				const { servers } = await services();
				return await servers.update(
					await writeProject(MCP_SERVER_ACTION_SCOPES.update, projectId),
					serverId,
					dto,
					actor,
				);
			},
			publish: async ({ serverId, projectId }, version) => {
				const { servers } = await services();
				return await servers.publish(
					await writeProject(MCP_SERVER_ACTION_SCOPES.publish, projectId),
					serverId,
					PublishMcpServerDto.parse(version),
					actor,
				);
			},
			unpublish: async ({ serverId, projectId }) => {
				const { servers } = await services();
				return await servers.unpublish(
					await writeProject(MCP_SERVER_ACTION_SCOPES.unpublish, projectId),
					serverId,
					actor,
				);
			},
			revert: async ({ serverId, projectId }, draftVersionId) => {
				const { servers } = await services();
				return await servers.revert(
					await writeProject(MCP_SERVER_ACTION_SCOPES.revert, projectId),
					serverId,
					user,
					draftVersionId,
				);
			},
			delete: async ({ serverId, projectId }) => {
				const { servers } = await services();
				await servers.delete(
					await writeProject(MCP_SERVER_ACTION_SCOPES.delete, projectId),
					serverId,
					actor,
				);
			},
			listToolCandidates: async ({ serverId, projectId }, options) => {
				const { tools } = await services();
				return await tools.findCandidates(
					user,
					await readProject(MCP_SERVER_ACTION_SCOPES.toolCandidates, projectId),
					serverId,
					options,
				);
			},
			addTools: async ({ serverId, projectId }, workflowIds) => {
				const dto = AddMcpServerToolsDto.parse({ workflowIds });
				const { tools } = await services();
				return await tools.addWorkflowTools(
					user,
					await writeProject(MCP_SERVER_ACTION_SCOPES.addTools, projectId),
					serverId,
					dto.workflowIds,
					actor,
					{ allowDraft: true },
				);
			},
			listAgentCandidates: async ({ serverId, projectId }) => {
				const { tools } = await services();
				return await tools.listAgentCandidates(
					user,
					await readProject(MCP_SERVER_ACTION_SCOPES.toolCandidates, projectId),
					serverId,
				);
			},
			addAgentTool: async ({ serverId, projectId }, agentId) => {
				const dto = AddMcpServerAgentToolDto.parse({ agentId });
				const { tools } = await services();
				return await tools.addAgentTool(
					user,
					await writeProject(MCP_SERVER_ACTION_SCOPES.addTools, projectId),
					serverId,
					dto.agentId,
					actor,
				);
			},
			checkNodeTool: async ({ projectId }, node) => {
				const dto = AddMcpServerNodeToolDto.parse({ node });
				const { tools } = await services();
				await tools.checkNodeTool(
					user,
					await writeProject(MCP_SERVER_ACTION_SCOPES.addTools, projectId),
					dto.node,
				);
			},
			addNodeTool: async ({ serverId, projectId }, node) => {
				const dto = AddMcpServerNodeToolDto.parse({ node });
				const { tools } = await services();
				return await tools.addNodeTool(
					user,
					await writeProject(MCP_SERVER_ACTION_SCOPES.addTools, projectId),
					serverId,
					dto.node,
					actor,
				);
			},
			getToolDetail: async ({ serverId, projectId }, toolId) => {
				const { tools } = await services();
				return await tools.getToolDetail(
					user,
					await readProject(MCP_SERVER_ACTION_SCOPES.readTool, projectId),
					serverId,
					toolId,
				);
			},
			updateNodeTool: async ({ serverId, projectId }, toolId, node) => {
				const dto = UpdateMcpServerNodeToolDto.parse({ node });
				const { tools } = await services();
				return await tools.updateNodeTool(
					user,
					await writeProject(MCP_SERVER_ACTION_SCOPES.updateTool, projectId),
					serverId,
					toolId,
					dto.node,
					actor,
				);
			},
			updateTool: async ({ serverId, projectId }, toolId, changes) => {
				const dto = UpdateMcpServerToolDto.parse(changes);
				const { tools } = await services();
				return await tools.updateTool(
					user,
					await writeProject(MCP_SERVER_ACTION_SCOPES.updateTool, projectId),
					serverId,
					toolId,
					dto,
					actor,
					// The Assistant wrote the text, so it counts as an AI draft, not as an edit by the builder.
					'ai',
				);
			},
			generateTool: async ({ serverId, projectId }, toolId, field) => {
				const { tools } = await services();
				return await tools.draftTool(
					user,
					await writeProject(MCP_SERVER_ACTION_SCOPES.draftTool, projectId),
					serverId,
					toolId,
					actor,
					field,
				);
			},
			removeTool: async ({ serverId, projectId }, toolId) => {
				const { tools } = await services();
				await tools.removeTool(
					await writeProject(MCP_SERVER_ACTION_SCOPES.removeTool, projectId),
					serverId,
					toolId,
					actor,
				);
			},
			listSkillCandidates: async ({ serverId, projectId }, options) => {
				const query = McpServerSkillCandidatesQueryDto.parse({ search: options.query });
				const { tools } = await services();
				return await tools.findSkillCandidates(
					user,
					await readProject(MCP_SERVER_ACTION_SCOPES.skillCandidates, projectId),
					serverId,
					{ query: query.search },
				);
			},
			skillNames: async ({ projectId }, skillIds) => {
				const { tools } = await services();
				return await tools.skillNames(
					user,
					await readProject(MCP_SERVER_ACTION_SCOPES.skillCandidates, projectId),
					skillIds,
				);
			},
			addSkills: async ({ serverId, projectId }, skillIds) => {
				const dto = AddMcpServerSkillsDto.parse({ skillIds });
				const { tools } = await services();
				return await tools.addSkills(
					user,
					await writeProject(MCP_SERVER_ACTION_SCOPES.addSkills, projectId),
					serverId,
					dto.skillIds,
					actor,
				);
			},
		};
	}
}
