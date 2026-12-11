import {
	type AgentKnowledgeCollectionDto,
	CreateKnowledgeCollectionDto,
	type KnowledgeCollectionDto,
	type KnowledgeCollectionTransferPreviewDto,
	TransferKnowledgeCollectionDto,
	TransferPreviewQueryDto,
	UpdateKnowledgeCollectionDto,
} from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	Body,
	Delete,
	Get,
	Param,
	Patch,
	Post,
	ProjectScope,
	Put,
	Query,
	RestController,
} from '@n8n/decorators';
import type { Response } from 'express';

import { KnowledgeCollectionCatalogService } from './knowledge-collection-catalog.service';

/**
 * Collections have no scopes of their own yet, so the agent scopes of the
 * project in the URL decide. To be changed when collections have their own scopes.
 */
@RestController('/projects/:projectId/knowledge/collections')
export class KnowledgeCollectionsController {
	constructor(private readonly catalogService: KnowledgeCollectionCatalogService) {}

	/** In the shape of an agent's list, for an agent that is not saved yet: none is used. */
	@Get('/')
	@ProjectScope('agent:read')
	async list(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('projectId') projectId: string,
	): Promise<AgentKnowledgeCollectionDto[]> {
		return await this.catalogService.listForAgent(req.user, projectId);
	}

	@Post('/')
	@ProjectScope('agent:update')
	async create(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('projectId') projectId: string,
		@Body payload: CreateKnowledgeCollectionDto,
	): Promise<KnowledgeCollectionDto> {
		return await this.catalogService.create(req.user, projectId, payload);
	}

	@Get('/:collectionId')
	@ProjectScope('agent:read')
	async get(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('projectId') projectId: string,
		@Param('collectionId') collectionId: string,
	): Promise<KnowledgeCollectionDto> {
		return await this.catalogService.get(req.user, { projectId, collectionId });
	}

	@Patch('/:collectionId')
	@ProjectScope('agent:update')
	async update(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('projectId') projectId: string,
		@Param('collectionId') collectionId: string,
		@Body payload: UpdateKnowledgeCollectionDto,
	): Promise<KnowledgeCollectionDto> {
		return await this.catalogService.update(req.user, projectId, collectionId, payload);
	}

	@Delete('/:collectionId')
	@ProjectScope('agent:update')
	async delete(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('projectId') projectId: string,
		@Param('collectionId') collectionId: string,
	): Promise<{ success: true }> {
		return await this.catalogService.delete(req.user, projectId, collectionId);
	}

	/** The destination needs `agent:update` too. The service checks it. */
	@Get('/:collectionId/transfer-preview')
	@ProjectScope('agent:update')
	async transferPreview(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('projectId') projectId: string,
		@Param('collectionId') collectionId: string,
		@Query query: TransferPreviewQueryDto,
	): Promise<KnowledgeCollectionTransferPreviewDto> {
		return await this.catalogService.previewTransfer(
			req.user,
			{ projectId, collectionId },
			query.destinationProjectId,
		);
	}

	/** The destination needs `agent:update` too. The service checks it. */
	@Put('/:collectionId/transfer')
	@ProjectScope('agent:update')
	async transfer(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('projectId') projectId: string,
		@Param('collectionId') collectionId: string,
		@Body payload: TransferKnowledgeCollectionDto,
	): Promise<KnowledgeCollectionDto> {
		return await this.catalogService.transfer(
			req.user,
			{ projectId, collectionId },
			payload.destinationProjectId,
		);
	}
}
