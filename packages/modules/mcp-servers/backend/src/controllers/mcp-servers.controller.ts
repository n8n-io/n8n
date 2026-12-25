import {
	CreateMcpServerDto,
	MCP_SERVER_ACTION_SCOPES,
	McpServerDraftVersionQueryDto,
	McpServerHistoryQueryDto,
	McpServerSlugQueryDto,
	NameMcpServerVersionDto,
	PublishMcpServerDto,
	RestoreMcpServerVersionDto,
	UpdateMcpServerDto,
} from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	Body,
	Delete,
	Get,
	Patch,
	Post,
	ProjectScope,
	Query,
	RestController,
} from '@n8n/decorators';

import type { Response } from 'express';

import { McpServerHistoryService } from '../services/mcp-server-history.service';
import { McpServerPublishService } from '../services/mcp-server-publish.service';
import { McpServerToolsService } from '../services/mcp-server-tools.service';
import { CustomMcpServersGate } from '../services/custom-mcp-servers-gate';
import { McpServersService } from '../services/mcp-servers.service';
import { setDraftVersionHeader } from './draft-version-header';

type ServerRequest = AuthenticatedRequest<{ projectId: string; serverId: string }>;
type VersionRequest = AuthenticatedRequest<{
	projectId: string;
	serverId: string;
	versionId: string;
}>;

/**
 * The builder API of the servers of one project. Each route checks its scope with
 * `@ProjectScope` and then the flag, so a route without both is an open one.
 */
@RestController('/projects/:projectId/mcp-servers')
export class McpServersController {
	constructor(
		private readonly service: McpServersService,
		private readonly toolsService: McpServerToolsService,
		private readonly publishService: McpServerPublishService,
		private readonly history: McpServerHistoryService,
		private readonly gate: CustomMcpServersGate,
	) {}

	@Get('/')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.list)
	async list(req: ServerRequest) {
		await this.gate.assertEnabled();
		return await this.service.list(req.params.projectId, req.user);
	}

	@Post('/')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.create)
	async create(req: ServerRequest, _res: unknown, @Body dto: CreateMcpServerDto) {
		await this.gate.assertEnabled();
		return await this.service.create(req.params.projectId, dto, {
			userId: req.user.id,
			source: 'ui',
		});
	}

	// Before `/:serverId`, which would match this path too.
	@Get('/slug-available')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.create)
	async slugAvailable(_req: ServerRequest, _res: unknown, @Query query: McpServerSlugQueryDto) {
		await this.gate.assertEnabled();
		return await this.service.slugAvailability(query.slug);
	}

	/** Slug check for renaming an existing server, gated by `update` instead of `create`. */
	@Get('/:serverId/slug-available')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.update)
	async serverSlugAvailable(
		req: ServerRequest,
		_res: unknown,
		@Query query: McpServerSlugQueryDto,
	) {
		await this.gate.assertEnabled();
		const { projectId, serverId } = req.params;
		return await this.service.slugAvailability(query.slug, { projectId, serverId });
	}

	/** One server with its tools. Each tool says if it is broken, and why. */
	@Get('/:serverId')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.read)
	async get(req: ServerRequest) {
		await this.gate.assertEnabled();
		const { projectId, serverId } = req.params;
		const server = await this.service.get(projectId, serverId);
		const [tools, toolDraftsAvailable] = await Promise.all([
			this.toolsService.listTools(projectId, server.id),
			this.toolsService.draftsAvailable(req.user),
		]);
		return { ...server, tools, toolDraftsAvailable };
	}

	@Patch('/:serverId')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.update)
	async update(req: ServerRequest, res: Response, @Body dto: UpdateMcpServerDto) {
		await this.gate.assertEnabled();
		const server = await this.service.update(req.params.projectId, req.params.serverId, dto, {
			userId: req.user.id,
			source: 'ui',
		});
		// The same header as the tool writes, so a client reads the draft one way.
		setDraftVersionHeader(res, server.draftVersionId);
		return server;
	}

	/** The changes of the draft since the last publish, and what blocks a publish. */
	@Get('/:serverId/changeset')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.changeset)
	async changeset(req: ServerRequest) {
		await this.gate.assertEnabled();
		return await this.publishService.changeset(req.params.projectId, req.params.serverId);
	}

	/** Publishes the draft that the dialog showed as the next version. */
	@Post('/:serverId/publish')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.publish)
	async publish(req: ServerRequest, _res: unknown, @Body dto: PublishMcpServerDto) {
		await this.gate.assertEnabled();
		return await this.service.publish(req.params.projectId, req.params.serverId, dto, {
			userId: req.user.id,
			source: 'ui',
		});
	}

	@Post('/:serverId/unpublish')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.unpublish)
	async unpublish(req: ServerRequest) {
		await this.gate.assertEnabled();
		return await this.service.unpublish(req.params.projectId, req.params.serverId, {
			userId: req.user.id,
			source: 'ui',
		});
	}

	@Post('/:serverId/revert')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.revert)
	async revert(req: ServerRequest, res: Response, @Query query: McpServerDraftVersionQueryDto) {
		await this.gate.assertEnabled();
		const server = await this.service.revert(
			req.params.projectId,
			req.params.serverId,
			req.user,
			query.draftVersionId,
		);
		setDraftVersionHeader(res, server.draftVersionId);
		return server;
	}

	@Get('/:serverId/versions')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.versions)
	async versions(req: ServerRequest, _res: unknown, @Query query: McpServerHistoryQueryDto) {
		await this.gate.assertEnabled();
		return await this.history.versions(req.params.projectId, req.params.serverId, query.offset);
	}

	@Get('/:serverId/publish-events')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.publishEvents)
	async publishEvents(req: ServerRequest, _res: unknown, @Query query: McpServerHistoryQueryDto) {
		await this.gate.assertEnabled();
		return await this.history.publishEvents(
			req.params.projectId,
			req.params.serverId,
			query.offset,
		);
	}

	@Patch('/:serverId/versions/:versionId')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.nameVersion)
	async nameVersion(req: VersionRequest, _res: unknown, @Body dto: NameMcpServerVersionDto) {
		await this.gate.assertEnabled();
		const { projectId, serverId, versionId } = req.params;
		await this.history.nameVersion(projectId, serverId, versionId, dto);
	}

	@Post('/:serverId/versions/:versionId/restore')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.restoreVersion)
	async restoreVersion(req: VersionRequest, res: Response, @Body dto: RestoreMcpServerVersionDto) {
		await this.gate.assertEnabled();
		const { projectId, serverId, versionId } = req.params;
		const server = await this.service.restoreVersion(
			projectId,
			serverId,
			versionId,
			dto.draftVersionId,
			req.user,
		);
		setDraftVersionHeader(res, server.draftVersionId);
		return server;
	}

	@Delete('/:serverId')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.delete)
	async delete(req: ServerRequest) {
		await this.gate.assertEnabled();
		await this.service.delete(req.params.projectId, req.params.serverId, {
			userId: req.user.id,
			source: 'ui',
		});
	}
}
