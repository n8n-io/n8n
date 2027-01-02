import {
	ActivateWorkflowPublicDto,
	CreatedWorkflowPublicDto,
	CreateWorkflowPublicDto,
	DeletedWorkflowPublicDto,
	DependencyListPublicDto,
	DeprecatedWorkflowVersionPublicDto,
	GetWorkflowQueryDto,
	PUBLIC_API_IGNORED_NODE_FIELDS,
	ListDependenciesQueryDto,
	ListWorkflowHistoryQueryDto,
	DEFAULT_WORKFLOW_LIST_SORT_FIELD,
	DEFAULT_WORKFLOW_LIST_SORT_ORDER,
	isWorkflowListSortField,
	isWorkflowListSortOrder,
	ListWorkflowsQueryDto,
	type WorkflowListSortField,
	type WorkflowListSortOrder,
	PublishWorkflowPublicDto,
	RetrievedWorkflowPublicDto,
	RunWorkflowPublicDto,
	StartedWorkflowRunPublicDto,
	TagIdsPublicDto,
	TransferWorkflowPublicDto,
	UpdatedWorkflowPublicDto,
	UpdateWorkflowPublicDto,
	UpdateWorkflowQueryDto,
	WorkflowListPublicDto,
	WorkflowPublicDto,
	type WorkflowPublicationDetails,
	WorkflowPublicationStatusPublicDto,
	WorkflowPublishBlockedErrorPublicDto,
	WorkflowPublishForbiddenErrorPublicDto,
	WorkflowPublishPublicDto,
	WorkflowTagsPublicDto,
	WorkflowVersionHistoryListPublicDto,
	WorkflowVersionPublicDto,
	workflowIdParamSchema,
	workflowVersionIdParamSchema,
} from '@n8n/api-types';
import {
	EventService,
	decodeCursor,
	encodeNextCursor,
	resolveOffsetPagination,
} from '@n8n/backend-services';
import { LICENSE_FEATURES } from '@n8n/constants';
import type {
	AuthenticatedRequest,
	Folder,
	SharedWorkflow,
	TagEntity,
	WorkflowEntity,
	WorkflowHistory,
	WorkflowPublishHistory,
} from '@n8n/db';
import {
	ApiDescription,
	ApiErrorResponse,
	ApiHidden,
	ApiKeyScope,
	ApiResponse,
	ApiSummary,
	ApiTags,
	Body,
	Delete,
	Deprecated,
	Get,
	Licensed,
	Param,
	Post,
	ProjectScope,
	PublicApiController,
	Put,
	Query,
} from '@n8n/decorators';
import type { Response } from 'express';
import { PROJECT_ROOT } from 'n8n-workflow';

import { FolderNotFoundError } from '@/errors/folder-not-found.error';
import { ResponseError, BadRequestError, NotFoundError, UnexpectedError } from '@n8n/errors';
import { SharedWorkflowNotFoundError } from '@/errors/shared-workflow-not-found.error';
import { WorkflowHistoryVersionNotFoundError } from '@/errors/workflow-history-version-not-found.error';
import { RedactionEnforcementService } from '@/modules/redaction/redaction-enforcement.service';
import { WorkflowDependencyQueryService } from '@/modules/workflow-index/workflow-dependency-query.service';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import { toDependencyListPublicDto } from '@/public-api/v1/shared/dependency.mapper';
import { toPublicProject } from '@/public-api/v1/shared/project.mapper';
import { CustomFieldValuesProxyService } from '@/services/custom-field-values-proxy.service';
import { TagService } from '@/services/tag.service';
import { WorkflowCreationService } from '@/workflows/workflow-creation.service';
import { createWorkflowEntityFromPayload } from '@/workflows/workflow-entity-mapper';
import {
	TRIGGER_EVENT_REQUIRED_MESSAGE,
	WorkflowExecutionService,
} from '@/workflows/workflow-execution.service';
import { WorkflowPublicationStatusService } from '@/workflows/publication/workflow-publication-status.service';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { WorkflowHistoryService } from '@/workflows/workflow-history/workflow-history.service';
import { WorkflowService } from '@/workflows/workflow.service';
import { EnterpriseWorkflowService } from '@/workflows/workflow.service.ee';
import type { PublicApiRequest } from '@/public-api/public-api-client';
import type { WorkflowRequest } from '@/workflows/workflow.request';

const ACTIVATE_DEACTIVATE_DEPRECATED_SINCE = new Date('2026-07-23T00:00:00Z');
const OLD_VERSION_PATH_DEPRECATED_SINCE = new Date('2026-08-26T00:00:00Z');
const WORKFLOW_RUN_DEPRECATED_SINCE = new Date('2026-12-14T00:00:00Z');

const UPDATE_CONFLICT_DESCRIPTION =
	'Conflict, e.g. re-publication blocked by an open workflow review (then `reason` and ' +
	'`workflowReviewRequestId` are present), re-publication of a version without an approved ' +
	'review when the instance or the project requires one (then `reason` is `review_required` ' +
	'and `versionId` names the draft), or a webhook path conflict. A blocked re-publication ' +
	'still saves the update as a draft. To save without publishing, set `publishIfActive=false`.';

const UPDATE_PUBLISH_FORBIDDEN_DESCRIPTION =
	'The update would re-publish the workflow, but the API key lacks `workflow:activate` or the ' +
	'caller lacks `workflow:publish` on the project. The update is still saved as a draft, named ' +
	'by `versionId`, and the published version stays live.';

const PUBLISH_CONFLICT_DESCRIPTION =
	'Conflict, e.g. publication blocked by an open workflow review (then `reason` and ' +
	'`workflowReviewRequestId` are present), publication of a version without an approved ' +
	'review when the instance or the project requires one (then `reason` is `review_required` ' +
	'and `versionId` is present), or a webhook path conflict.';

function toPublicJson(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function parseTagNames(tags: string): string[] {
	return tags.split(',').map((tag) => tag.trim());
}

function readWorkflowListCursorSort(decoded: object): {
	sortBy: WorkflowListSortField;
	sortOrder: WorkflowListSortOrder;
} {
	const hasSortBy = Object.hasOwn(decoded, 'sortBy');
	const hasSortOrder = Object.hasOwn(decoded, 'sortOrder');
	// A cursor from before sorting stored no field. Those pages used id ascending.
	if (!hasSortBy && !hasSortOrder) {
		return {
			sortBy: DEFAULT_WORKFLOW_LIST_SORT_FIELD,
			sortOrder: DEFAULT_WORKFLOW_LIST_SORT_ORDER,
		};
	}

	const sortBy = Reflect.get(decoded, 'sortBy');
	const sortOrder = Reflect.get(decoded, 'sortOrder');
	if (
		typeof sortBy !== 'string' ||
		typeof sortOrder !== 'string' ||
		!isWorkflowListSortField(sortBy) ||
		!isWorkflowListSortOrder(sortOrder)
	) {
		throw new BadRequestError('An invalid cursor was provided');
	}

	return { sortBy, sortOrder };
}

function toPublicTag(tag: TagEntity) {
	return {
		id: tag.id,
		name: tag.name,
		createdAt: tag.createdAt.toISOString(),
		updatedAt: tag.updatedAt.toISOString(),
	};
}

function toPublicFolder(folder: Folder) {
	return {
		id: folder.id,
		name: folder.name,
		parentFolderId: folder.parentFolderId,
		createdAt: folder.createdAt.toISOString(),
		updatedAt: folder.updatedAt.toISOString(),
	};
}

function toPublicParentFolderRef(folder: Folder | null) {
	return folder ? { id: folder.id } : null;
}

function toPublicSharedWorkflow(sharedWorkflow: SharedWorkflow) {
	return {
		role: sharedWorkflow.role,
		workflowId: sharedWorkflow.workflowId,
		projectId: sharedWorkflow.projectId,
		project: toPublicProject(sharedWorkflow.project),
		createdAt: sharedWorkflow.createdAt.toISOString(),
		updatedAt: sharedWorkflow.updatedAt.toISOString(),
	};
}

/** List rows come back without the joined project, so they map a share row without one. */
function toPublicListSharedWorkflow(sharedWorkflow: SharedWorkflow) {
	return {
		role: sharedWorkflow.role,
		workflowId: sharedWorkflow.workflowId,
		projectId: sharedWorkflow.projectId,
		createdAt: sharedWorkflow.createdAt.toISOString(),
		updatedAt: sharedWorkflow.updatedAt.toISOString(),
	};
}

function toPublicActiveVersionWithoutHistory(activeVersion: WorkflowHistory) {
	return {
		versionId: activeVersion.versionId,
		workflowId: activeVersion.workflowId,
		nodes: activeVersion.nodes,
		connections: activeVersion.connections,
		nodeGroups: activeVersion.nodeGroups,
		authors: activeVersion.authors,
		name: activeVersion.name,
		description: activeVersion.description,
		autosaved: activeVersion.autosaved,
		createdAt: activeVersion.createdAt.toISOString(),
		updatedAt: activeVersion.updatedAt.toISOString(),
	};
}

function toPublicWorkflowVersion(version: WorkflowHistory) {
	return {
		versionId: version.versionId,
		workflowId: version.workflowId,
		nodes: version.nodes,
		connections: version.connections,
		nodeGroups: version.nodeGroups,
		authors: version.authors,
		name: version.name,
		description: version.description,
		createdAt: version.createdAt.toISOString(),
		updatedAt: version.updatedAt.toISOString(),
	};
}

function toPublicWorkflowPublishHistory(entry: WorkflowPublishHistory) {
	return {
		id: entry.id,
		workflowId: entry.workflowId,
		versionId: entry.versionId,
		event: entry.event,
		userId: entry.userId,
		createdAt: entry.createdAt.toISOString(),
	};
}

function toPublicActiveVersion(activeVersion: WorkflowHistory) {
	return {
		...toPublicActiveVersionWithoutHistory(activeVersion),
		workflowPublishHistory: activeVersion.workflowPublishHistory.map(
			toPublicWorkflowPublishHistory,
		),
	};
}

/** Update only loads the publish history when it republished, so both shapes reach the client. */
function toPublicUpdatedActiveVersion(activeVersion: WorkflowHistory) {
	return activeVersion.workflowPublishHistory
		? toPublicActiveVersion(activeVersion)
		: toPublicActiveVersionWithoutHistory(activeVersion);
}

function toPublicPublicationStatus(publication: WorkflowPublicationDetails) {
	return {
		status: publication.status,
		versionId: publication.versionId,
		liveVersionId: publication.liveVersionId,
		pendingVersionId: publication.pendingVersionId,
		errorMessage: publication.errorMessage,
		triggers: publication.triggers.map(({ nodeId, status, errorMessage }) => ({
			nodeId,
			status,
			errorMessage,
		})),
	};
}

@PublicApiController('/workflows')
export class WorkflowsPublicController {
	constructor(
		private readonly workflowHistoryService: WorkflowHistoryService,
		private readonly workflowFinderService: WorkflowFinderService,
		private readonly workflowCreationService: WorkflowCreationService,
		private readonly workflowService: WorkflowService,
		private readonly enterpriseWorkflowService: EnterpriseWorkflowService,
		private readonly eventService: EventService,
		private readonly tagService: TagService,
		private readonly redactionEnforcementService: RedactionEnforcementService,
		private readonly workflowDependencyQueryService: WorkflowDependencyQueryService,
		private readonly workflowExecutionService: WorkflowExecutionService,
		private readonly workflowPublicationStatusService: WorkflowPublicationStatusService,
		private readonly customFieldValues: CustomFieldValuesProxyService,
	) {}

	@Get('/')
	@ApiKeyScope('workflow:list')
	@ApiSummary('Retrieve all workflows')
	@ApiDescription('Retrieve all workflows from your instance.')
	@ApiTags(['Workflow'])
	@ApiResponse(200, WorkflowListPublicDto)
	async getWorkflows(
		req: PublicApiRequest,
		_res: Response,
		@Query query: ListWorkflowsQueryDto,
	): Promise<WorkflowListPublicDto> {
		let { offset, limit } = query;
		let sortBy = query.sortBy;
		let sortOrder = query.sortOrder;

		if (query.cursor) {
			try {
				const decoded = decodeCursor(query.cursor);
				if (typeof decoded !== 'object' || decoded === null) {
					throw new BadRequestError('An invalid cursor was provided');
				}
				if ('offset' in decoded) {
					offset = decoded.offset;
				}
				limit = decoded.limit ?? limit;

				const cursorSort = readWorkflowListCursorSort(decoded);
				if (
					(sortBy !== undefined && sortBy !== cursorSort.sortBy) ||
					(sortOrder !== undefined && sortOrder !== cursorSort.sortOrder)
				) {
					throw new BadRequestError('sortBy and sortOrder must match the cursor');
				}
				sortBy = cursorSort.sortBy;
				sortOrder = cursorSort.sortOrder;
			} catch (error) {
				if (error instanceof BadRequestError) {
					throw error;
				}
				throw new BadRequestError('An invalid cursor was provided');
			}
		}

		const effectiveSortBy = sortBy ?? DEFAULT_WORKFLOW_LIST_SORT_FIELD;
		const effectiveSortOrder = sortOrder ?? DEFAULT_WORKFLOW_LIST_SORT_ORDER;

		const { workflows, count } = await this.workflowFinderService.findWorkflowsForUser(
			req.user,
			['workflow:read'],
			{
				filters: {
					name: query.name,
					active: query.active,
					isArchived: query.isArchived,
					tagNames: query.tags ? parseTagNames(query.tags) : undefined,
					projectId: query.projectId,
					customFields: this.customFieldValues.isEnabled() ? query.customFields : undefined,
				},
				offset,
				limit,
				sortBy: `${effectiveSortBy}:${effectiveSortOrder}`,
				includePinnedData: !query.excludePinnedData,
				includeTags: true,
				includeActiveVersion: true,
				includeParentFolder: query.includeParentFolder,
			},
		);

		this.eventService.emit('user-retrieved-all-workflows', {
			userId: req.user.id,
			publicApi: req.publicApiClient,
		});

		const data = workflows.map((workflow) => ({
			id: workflow.id,
			name: workflow.name,
			// oxlint-disable-next-line typescript/no-deprecated
			active: workflow.active,
			activeVersionId: workflow.activeVersionId,
			createdAt: workflow.createdAt.toISOString(),
			updatedAt: workflow.updatedAt.toISOString(),
			isArchived: workflow.isArchived,
			versionId: workflow.versionId,
			triggerCount: workflow.triggerCount,
			nodes: workflow.nodes,
			connections: workflow.connections,
			nodeGroups: workflow.nodeGroups,
			settings: toPublicJson(workflow.settings),
			staticData: toPublicJson(workflow.staticData),
			meta: toPublicJson(workflow.meta),
			...(query.excludePinnedData ? {} : { pinData: toPublicJson(workflow.pinData) }),
			...(workflow.tags ? { tags: workflow.tags.map(toPublicTag) } : {}),
			shared: workflow.shared.map(toPublicListSharedWorkflow),
			...(query.includeParentFolder
				? { parentFolder: toPublicParentFolderRef(workflow.parentFolder) }
				: {}),
			activeVersion: workflow.activeVersion
				? toPublicActiveVersionWithoutHistory(workflow.activeVersion)
				: null,
		}));

		return {
			data: await this.customFieldValues.addTo('workflow', data),
			nextCursor: encodeNextCursor({
				offset,
				limit,
				numberOfTotalRecords: count,
				cursorState: { sortBy: effectiveSortBy, sortOrder: effectiveSortOrder },
			}),
		};
	}

	@Post('/')
	@ApiKeyScope('workflow:create')
	@ApiSummary('Create a workflow')
	@ApiDescription('Create a workflow in your instance.')
	@ApiTags(['Workflow'])
	@ApiResponse(200, CreatedWorkflowPublicDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(422)
	async createWorkflow(
		req: PublicApiRequest,
		_res: Response,
		@Body body: CreateWorkflowPublicDto,
	): Promise<CreatedWorkflowPublicDto> {
		const { projectId, parentFolderId, shared: _shared, customFields, ...rest } = body;

		const workflow = createWorkflowEntityFromPayload(rest);

		await this.redactionEnforcementService.assertNewPolicyAllowed(body.settings.redactionPolicy);

		const createdWorkflow = await this.workflowCreationService.createWorkflow(
			req.user,
			workflow,
			{
				projectId,
				parentFolderId: parentFolderId ?? undefined,
				publicApi: req.publicApiClient,
				source: 'api',
				customFields,
			},
			req.ctx,
		);

		return await this.customFieldValues.addToOne('workflow', {
			...this.toWorkflowPublicDto(createdWorkflow),
			parentFolder: createdWorkflow.parentFolder
				? toPublicFolder(createdWorkflow.parentFolder)
				: null,
		});
	}

	@Get('/:workflowId')
	@ApiKeyScope('workflow:read')
	@ProjectScope('workflow:read')
	@ApiSummary('Retrieve a workflow')
	@ApiDescription('Retrieve a workflow.')
	@ApiTags(['Workflow'])
	@ApiResponse(200, RetrievedWorkflowPublicDto)
	@ApiErrorResponse(404)
	async getWorkflow(
		req: PublicApiRequest,
		_res: Response,
		@Param('workflowId', workflowIdParamSchema) workflowId: string,
		@Query query: GetWorkflowQueryDto,
	): Promise<RetrievedWorkflowPublicDto> {
		const workflow = await this.workflowFinderService.findWorkflowForUser(
			workflowId,
			req.user,
			['workflow:read'],
			{
				includeTags: true,
				includeActiveVersion: true,
				includeParentFolder: true,
			},
		);

		if (!workflow) {
			throw new NotFoundError('Not Found');
		}

		this.eventService.emit('user-retrieved-workflow', {
			userId: req.user.id,
			publicApi: req.publicApiClient,
		});

		return await this.customFieldValues.addToOne('workflow', {
			...this.toWorkflowPublicDto(workflow, { excludePinnedData: query.excludePinnedData }),
			parentFolder: workflow.parentFolder ? toPublicFolder(workflow.parentFolder) : null,
		});
	}

	@Put('/:workflowId')
	@ApiKeyScope('workflow:update')
	@ProjectScope('workflow:update')
	@ApiSummary('Update a workflow')
	@ApiDescription(
		'Update a workflow. If the workflow is published, the updated version will be ' +
			'automatically re-published unless `publishIfActive` is set to `false`. Because that ' +
			're-publication puts a new version live, it additionally requires the `workflow:activate` ' +
			'API key scope and the `workflow:publish` project permission. A caller without either can ' +
			'still save: the new version is stored as a draft and the response is a `403` naming the ' +
			'missing permission, leaving the published version live. Saving an unpublished workflow, ' +
			'or saving with `publishIfActive=false`, only needs `workflow:update`.',
	)
	@ApiTags(['Workflow'])
	@ApiResponse(200, UpdatedWorkflowPublicDto)
	@ApiErrorResponse(400, {
		description:
			'The request body is invalid, or the update changes a node that uses a credential the caller cannot access.',
	})
	@ApiErrorResponse(403, {
		dto: WorkflowPublishForbiddenErrorPublicDto,
		description: UPDATE_PUBLISH_FORBIDDEN_DESCRIPTION,
	})
	@ApiErrorResponse(404)
	@ApiErrorResponse(422)
	@ApiErrorResponse(409, {
		dto: WorkflowPublishBlockedErrorPublicDto,
		description: UPDATE_CONFLICT_DESCRIPTION,
	})
	async updateWorkflow(
		req: PublicApiRequest,
		_res: Response,
		@Param('workflowId', workflowIdParamSchema) workflowId: string,
		@Body body: UpdateWorkflowPublicDto,
		@Query query: UpdateWorkflowQueryDto,
	): Promise<UpdatedWorkflowPublicDto> {
		const { parentFolderId, shared: _shared, customFields, ...rest } = body;

		// null moves the workflow to the project root, absent leaves the current folder untouched
		const resolvedParentFolderId = parentFolderId === null ? PROJECT_ROOT : parentFolderId;

		let updatedWorkflow: WorkflowEntity;
		try {
			// Credential tamper protection is enforced centrally in WorkflowService.update
			updatedWorkflow = await this.workflowService.update(
				req.user,
				createWorkflowEntityFromPayload(rest),
				workflowId,
				{
					parentFolderId: resolvedParentFolderId,
					forceSave: true, // Skip version conflict check for public API
					publicApi: req.publicApiClient,
					publishIfActive: query.publishIfActive,
					readOnlyNodeEdits: 'reject',
					unsentNodeFields: PUBLIC_API_IGNORED_NODE_FIELDS,
					// A save can publish, so the key's publish scope has to be enforced too
					apiKeyScopes: req.tokenGrant?.apiKeyScopes ?? [],
					source: 'api',
					customFields,
				},
				req.ctx,
			);
		} catch (error) {
			if (error instanceof FolderNotFoundError) throw new NotFoundError(error.message);
			if (error instanceof ResponseError) throw error;
			if (error instanceof PolicyViolationError) throw error;
			if (error instanceof Error) throw new BadRequestError(error.message);
			throw error;
		}

		return await this.customFieldValues.addToOne(
			'workflow',
			this.toUpdatedWorkflowPublicDto(updatedWorkflow),
		);
	}

	@Delete('/:workflowId')
	@ApiKeyScope('workflow:delete')
	@ProjectScope('workflow:delete')
	@ApiSummary('Delete a workflow')
	@ApiDescription('Delete a workflow.')
	@ApiTags(['Workflow'])
	@ApiResponse(200, DeletedWorkflowPublicDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	async deleteWorkflow(
		req: PublicApiRequest,
		_res: Response,
		@Param('workflowId', workflowIdParamSchema) workflowId: string,
	): Promise<DeletedWorkflowPublicDto> {
		const workflow = await this.workflowService.deleteForPublicApi(
			req.user,
			workflowId,
			req.publicApiClient,
			req.ctx,
		);

		if (!workflow) {
			// the user cannot see this workflow, or it does not exist
			throw new NotFoundError('Not Found');
		}

		return this.toDeletedWorkflowPublicDto(workflow);
	}

	@Post('/:workflowId/archive')
	@ApiKeyScope('workflow:delete')
	@ProjectScope('workflow:delete')
	@ApiSummary('Archive a workflow')
	@ApiDescription(
		'Soft-deletes a workflow by archiving it. Idempotent: archiving an already ' +
			'archived workflow returns 200 with the current workflow.',
	)
	@ApiTags(['Workflow'])
	@ApiResponse(200, WorkflowPublicDto)
	@ApiErrorResponse(404)
	async archiveWorkflow(
		req: PublicApiRequest,
		_res: Response,
		@Param('workflowId', workflowIdParamSchema) workflowId: string,
	): Promise<WorkflowPublicDto> {
		const workflow = await this.workflowService.archiveForPublicApi(
			req.user,
			workflowId,
			req.publicApiClient,
			req.ctx,
		);

		if (!workflow) {
			throw new NotFoundError('Workflow not found');
		}

		return this.toWorkflowPublicDto(workflow);
	}

	@Post('/:workflowId/unarchive')
	@ApiKeyScope('workflow:delete')
	@ProjectScope('workflow:delete')
	@ApiSummary('Unarchive a workflow')
	@ApiDescription('Restores an archived workflow.')
	@ApiTags(['Workflow'])
	@ApiResponse(200, WorkflowPublicDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	async unarchiveWorkflow(
		req: PublicApiRequest,
		_res: Response,
		@Param('workflowId', workflowIdParamSchema) workflowId: string,
	): Promise<WorkflowPublicDto> {
		const workflow = await this.workflowService.unarchiveForPublicApi(
			req.user,
			workflowId,
			req.publicApiClient,
			req.ctx,
		);

		if (!workflow) {
			throw new NotFoundError('Workflow not found');
		}

		return this.toWorkflowPublicDto(workflow);
	}

	@Put('/:workflowId/transfer')
	@ApiKeyScope('workflow:move')
	@ProjectScope('workflow:move')
	@ApiSummary('Transfer a workflow to another project')
	@ApiDescription('Transfer a workflow to another project.')
	@ApiTags(['Workflow'])
	@ApiResponse(204)
	@ApiErrorResponse(404)
	async transferWorkflow(
		req: PublicApiRequest,
		_res: Response,
		@Param('workflowId', workflowIdParamSchema) workflowId: string,
		@Body body: TransferWorkflowPublicDto,
	): Promise<void> {
		await this.enterpriseWorkflowService.transferWorkflow(
			req.user,
			workflowId,
			body.destinationProjectId,
			undefined,
			undefined,
			{ publicApi: req.publicApiClient, source: 'api' },
			req.ctx,
		);
	}

	/** Every public workflow field except the relations each route loads differently. */
	private toWorkflowFieldsPublicDto(
		workflow: WorkflowEntity,
		options: { excludePinnedData?: boolean } = {},
	): Omit<WorkflowPublishPublicDto, 'activeVersion'> {
		return {
			id: workflow.id,
			name: workflow.name,
			description: workflow.description,
			// oxlint-disable-next-line typescript/no-deprecated
			active: workflow.active,
			activeVersionId: workflow.activeVersionId,
			createdAt: workflow.createdAt.toISOString(),
			updatedAt: workflow.updatedAt.toISOString(),
			isArchived: workflow.isArchived,
			versionId: workflow.versionId,
			versionCounter: workflow.versionCounter,
			sourceWorkflowId: workflow.sourceWorkflowId,
			triggerCount: workflow.triggerCount,
			nodes: workflow.nodes,
			connections: workflow.connections,
			nodeGroups: workflow.nodeGroups,
			settings: toPublicJson(workflow.settings),
			staticData: toPublicJson(workflow.staticData),
			meta: toPublicJson(workflow.meta),
			...(options.excludePinnedData ? {} : { pinData: toPublicJson(workflow.pinData) }),
			...(workflow.tags ? { tags: workflow.tags.map(toPublicTag) } : {}),
		};
	}

	private toWorkflowPublishPublicDto(
		workflow: WorkflowEntity,
		options: { excludePinnedData?: boolean } = {},
	): WorkflowPublishPublicDto {
		return {
			...this.toWorkflowFieldsPublicDto(workflow, options),
			activeVersion: workflow.activeVersion ? toPublicActiveVersion(workflow.activeVersion) : null,
		};
	}

	private toUpdatedWorkflowPublicDto(workflow: WorkflowEntity): UpdatedWorkflowPublicDto {
		return {
			...this.toWorkflowFieldsPublicDto(workflow),
			activeVersion: workflow.activeVersion
				? toPublicUpdatedActiveVersion(workflow.activeVersion)
				: null,
		};
	}

	private toDeletedWorkflowPublicDto(workflow: WorkflowEntity): DeletedWorkflowPublicDto {
		return {
			...this.toWorkflowFieldsPublicDto(workflow),
			shared: workflow.shared.map(toPublicSharedWorkflow),
			...(workflow.activeVersion
				? { activeVersion: toPublicActiveVersion(workflow.activeVersion) }
				: {}),
		};
	}

	/** Builds the public response shape for a single workflow, from the internal entity n8n stores. */
	private toWorkflowPublicDto(
		workflow: WorkflowEntity,
		options: { excludePinnedData?: boolean } = {},
	): WorkflowPublicDto {
		return {
			...this.toWorkflowPublishPublicDto(workflow, options),
			shared: workflow.shared.map(toPublicSharedWorkflow),
		};
	}

	@Post('/:workflowId/publish')
	@ApiKeyScope('workflow:activate')
	@ProjectScope('workflow:publish')
	@ApiSummary('Publish a workflow')
	@ApiDescription(
		'Publish a workflow. In n8n v1, this action was termed activating a workflow. n8n can ' +
			'activate the triggers in the background. To check that the triggers are active, call ' +
			'`GET /workflows/{workflowId}/publication-status`.',
	)
	@ApiTags(['Workflow'])
	@ApiResponse(200, WorkflowPublishPublicDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409, {
		dto: WorkflowPublishBlockedErrorPublicDto,
		description: PUBLISH_CONFLICT_DESCRIPTION,
	})
	async publishWorkflow(
		req: PublicApiRequest,
		_res: Response,
		@Param('workflowId', workflowIdParamSchema) workflowId: string,
		@Body body: PublishWorkflowPublicDto,
	): Promise<WorkflowPublishPublicDto> {
		const workflow = await this.workflowService.activateWorkflow(
			req.user,
			workflowId,
			{
				versionId: body.versionId,
				name: body.name,
				description: body.description,
				source: 'api',
				publicApi: req.publicApiClient,
			},
			req.ctx,
		);

		return this.toWorkflowPublishPublicDto(workflow);
	}

	@Post('/:workflowId/unpublish')
	@ApiKeyScope('workflow:deactivate')
	@ProjectScope('workflow:unpublish')
	@ApiSummary('Unpublish a workflow')
	@ApiDescription(
		'Unpublish a workflow. In n8n v1, this action was termed deactivating a workflow.',
	)
	@ApiTags(['Workflow'])
	@ApiResponse(200, WorkflowPublicDto)
	@ApiErrorResponse(404)
	async unpublishWorkflow(
		req: PublicApiRequest,
		_res: Response,
		@Param('workflowId', workflowIdParamSchema) workflowId: string,
	): Promise<WorkflowPublicDto> {
		const workflow = await this.workflowService.deactivateWorkflow(
			req.user,
			workflowId,
			{ source: 'api', publicApi: req.publicApiClient },
			req.ctx,
		);

		return this.toWorkflowPublicDto(workflow);
	}

	@Post('/:workflowId/activate')
	@Deprecated({ since: ACTIVATE_DEACTIVATE_DEPRECATED_SINCE })
	@ApiKeyScope('workflow:activate')
	@ProjectScope('workflow:publish')
	@ApiSummary('Publish a workflow')
	@ApiDescription(
		'Deprecated: use POST /workflows/{id}/publish instead. Publish a workflow. In n8n v1, ' +
			'this action was termed activating a workflow.',
	)
	@ApiTags(['Workflow'])
	@ApiResponse(200, WorkflowPublishPublicDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409, {
		dto: WorkflowPublishBlockedErrorPublicDto,
		description: PUBLISH_CONFLICT_DESCRIPTION,
	})
	async activateWorkflow(
		req: PublicApiRequest,
		res: Response,
		@Param('workflowId', workflowIdParamSchema) workflowId: string,
		@Body body: ActivateWorkflowPublicDto,
	): Promise<WorkflowPublishPublicDto> {
		return await this.publishWorkflow(req, res, workflowId, body);
	}

	@Post('/:workflowId/deactivate')
	@Deprecated({ since: ACTIVATE_DEACTIVATE_DEPRECATED_SINCE })
	@ApiKeyScope('workflow:deactivate')
	@ProjectScope('workflow:unpublish')
	@ApiSummary('Deactivate a workflow')
	@ApiDescription('Deprecated: use POST /workflows/{id}/unpublish instead. Deactivate a workflow.')
	@ApiTags(['Workflow'])
	@ApiResponse(200, WorkflowPublicDto)
	@ApiErrorResponse(404)
	async deactivateWorkflow(
		req: PublicApiRequest,
		res: Response,
		@Param('workflowId', workflowIdParamSchema) workflowId: string,
	): Promise<WorkflowPublicDto> {
		return await this.unpublishWorkflow(req, res, workflowId);
	}

	@Get('/:workflowId/history')
	@ApiKeyScope('workflow:read')
	@ProjectScope('workflow:read')
	@ApiSummary('Retrieve workflow version history')
	@ApiDescription(
		'Returns a paginated list of workflow versions (version IDs and metadata) for a workflow.',
	)
	@ApiTags(['Workflow'])
	@ApiResponse(200, WorkflowVersionHistoryListPublicDto)
	@ApiErrorResponse(404)
	async getWorkflowHistory(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('workflowId', workflowIdParamSchema) workflowId: string,
		@Query query: ListWorkflowHistoryQueryDto,
	): Promise<WorkflowVersionHistoryListPublicDto> {
		const { offset, limit } = resolveOffsetPagination(query);

		try {
			const versions = await this.workflowHistoryService.getList(
				req.user,
				workflowId,
				limit + 1,
				offset,
			);
			const hasMore = versions.length > limit;
			const data = hasMore ? versions.slice(0, limit) : versions;

			return {
				data: data.map((version) => ({
					...version,
					createdAt: version.createdAt.toISOString(),
					updatedAt: version.updatedAt.toISOString(),
				})),
				nextCursor: encodeNextCursor({
					offset,
					limit,
					numberOfTotalRecords: hasMore ? offset + limit + 1 : offset + data.length,
				}),
			};
		} catch (error) {
			if (error instanceof SharedWorkflowNotFoundError) {
				throw new NotFoundError('Not Found');
			}
			throw error;
		}
	}

	@Get('/:workflowId/versions/:workflowVersionId')
	@ApiKeyScope('workflow:read')
	@ProjectScope('workflow:read')
	@ApiSummary('Retrieve a workflow version')
	@ApiDescription('Retrieve a single version of a workflow from its version history.')
	@ApiTags(['Workflow'])
	@ApiResponse(200, WorkflowVersionPublicDto)
	@ApiErrorResponse(404)
	async getWorkflowVersion(
		req: PublicApiRequest,
		_res: Response,
		@Param('workflowId', workflowIdParamSchema) workflowId: string,
		@Param('workflowVersionId', workflowVersionIdParamSchema) workflowVersionId: string,
	): Promise<WorkflowVersionPublicDto> {
		let version: WorkflowHistory;
		try {
			version = await this.workflowHistoryService.getVersion(
				req.user,
				workflowId,
				workflowVersionId,
				{
					publishHistory: 'none',
				},
			);
		} catch (error) {
			if (error instanceof SharedWorkflowNotFoundError) {
				throw new NotFoundError('Workflow not found');
			}
			if (error instanceof WorkflowHistoryVersionNotFoundError) {
				throw new NotFoundError('Version not found');
			}
			throw error;
		}

		this.eventService.emit('user-retrieved-workflow-version', {
			userId: req.user.id,
			publicApi: req.publicApiClient,
		});

		return toPublicWorkflowVersion(version);
	}

	@Get('/:workflowId/tags')
	@ApiKeyScope('workflowTags:list')
	@ProjectScope('workflow:read')
	@ApiSummary('Get workflow tags')
	@ApiDescription('Get workflow tags.')
	@ApiTags(['Workflow'])
	@ApiResponse(200, WorkflowTagsPublicDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	async getWorkflowTags(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('workflowId', workflowIdParamSchema) workflowId: string,
	): Promise<WorkflowTagsPublicDto> {
		const workflow = await this.workflowFinderService.findWorkflowForUser(workflowId, req.user, [
			'workflow:read',
		]);

		if (!workflow) {
			throw new NotFoundError('Not Found');
		}

		const tags = await this.tagService.getAllByWorkflowId(workflowId);

		return tags.map(toPublicTag);
	}

	@Put('/:workflowId/tags')
	@ApiKeyScope('workflowTags:update')
	@ProjectScope('workflow:update')
	@ApiSummary('Update tags of a workflow')
	@ApiDescription('Update tags of a workflow.')
	@ApiTags(['Workflow'])
	@ApiResponse(200, WorkflowTagsPublicDto)
	@ApiErrorResponse(404)
	async updateWorkflowTags(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('workflowId', workflowIdParamSchema) workflowId: string,
		@Body body: TagIdsPublicDto,
	): Promise<WorkflowTagsPublicDto> {
		const tagIds = body.map((tag) => tag.id);
		const tags = await this.workflowService.updateWorkflowTags(req.user, workflowId, tagIds);

		return tags.map(toPublicTag);
	}

	@Get('/:workflowId/dependencies')
	@ApiKeyScope('workflow:read')
	@ProjectScope('workflow:read')
	@ApiSummary('List workflow dependencies')
	@ApiDescription(
		'List the credentials, data tables, sub-workflows and error workflow that the workflow uses, ' +
			'and the workflows and agents that use the workflow.',
	)
	@ApiTags(['Workflow'])
	@ApiResponse(200, DependencyListPublicDto)
	@ApiErrorResponse(404)
	async getWorkflowDependencies(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('workflowId', workflowIdParamSchema) workflowId: string,
		@Query query: ListDependenciesQueryDto,
	): Promise<DependencyListPublicDto> {
		const pagination = resolveOffsetPagination(query);
		const workflow = await this.workflowFinderService.findWorkflowHeadForUser(
			workflowId,
			req.user,
			['workflow:read'],
		);
		if (!workflow) {
			throw new NotFoundError('Not Found');
		}

		// Custom MCP servers have no API key scope yet, so a key with `workflow:read` does not see them.
		const result = await this.workflowDependencyQueryService.getResourceDependencies(
			[workflowId],
			'workflow',
			req.user,
			{ includeMcpServers: false },
		);

		return toDependencyListPublicDto(result[workflowId], pagination);
	}

	@Get('/:workflowId/publication-status')
	@ApiKeyScope('workflow:read')
	@ProjectScope('workflow:read')
	@ApiSummary('Retrieve the publication status of a workflow')
	@ApiDescription(
		'Retrieve the result of the latest publication of a workflow. n8n activates the triggers of a ' +
			'published workflow in the background, so `POST /workflows/{workflowId}/publish` can return ' +
			'before the triggers are active. Use this endpoint to find out if the triggers are active, ' +
			'and which triggers failed. If the instance publishes workflows synchronously, this endpoint ' +
			'returns `404`, and a failed publication returns an error from the publish endpoint.',
	)
	@ApiTags(['Workflow'])
	@ApiResponse(200, WorkflowPublicationStatusPublicDto)
	@ApiErrorResponse(404)
	async getWorkflowPublicationStatus(
		req: PublicApiRequest,
		_res: Response,
		@Param('workflowId', workflowIdParamSchema) workflowId: string,
	): Promise<WorkflowPublicationStatusPublicDto> {
		const publication = await this.workflowPublicationStatusService.getStatusForUser(
			req.user,
			workflowId,
		);

		return toPublicPublicationStatus(publication);
	}

	@Post('/:workflowId/run')
	@Licensed(LICENSE_FEATURES.PUBLIC_API_WORKFLOW_RUN)
	@ApiHidden()
	@Deprecated({ since: WORKFLOW_RUN_DEPRECATED_SINCE })
	@ApiKeyScope('workflow:execute')
	@ProjectScope('workflow:execute')
	@ApiSummary('Run a workflow with existing run data')
	@ApiDescription(
		'Start a manual execution of the latest saved version of a workflow. n8n reuses the given ' +
			'run data and runs the nodes up to the destination node. The call returns when the ' +
			'execution starts. It does not wait for the execution to finish. The user must also ' +
			'have the `workflow:execute` project scope.',
	)
	@ApiTags(['Workflow'])
	@ApiResponse(200, StartedWorkflowRunPublicDto)
	@ApiErrorResponse(400, {
		description:
			'The request body is invalid, or `destinationNode.nodeName` is not a node in the workflow.',
	})
	@ApiErrorResponse(403, {
		description:
			'The API key or the user does not have the required permission, the instance is in read-only mode, or the licence does not include this feature.',
	})
	@ApiErrorResponse(404)
	@ApiErrorResponse(409, { description: TRIGGER_EVENT_REQUIRED_MESSAGE })
	async runWorkflow(
		req: PublicApiRequest,
		_res: Response,
		@Param('workflowId', workflowIdParamSchema) workflowId: string,
		@Body body: RunWorkflowPublicDto,
	): Promise<StartedWorkflowRunPublicDto> {
		const workflow = await this.workflowFinderService.findWorkflowForUser(workflowId, req.user, [
			'workflow:execute',
		]);

		if (!workflow) {
			throw new NotFoundError('Not Found');
		}

		const destinationNodeExists = workflow.nodes.some(
			(node) => node.name === body.destinationNode.nodeName,
		);
		if (!destinationNodeExists) {
			throw new BadRequestError(
				`The workflow has no node named "${body.destinationNode.nodeName}"`,
			);
		}

		const runPayload: WorkflowRequest.ManualRunPayload = {
			runData: body.runData,
			destinationNode: body.destinationNode,
			dirtyNodeNames: body.dirtyNodeNames,
		};
		const result = await this.workflowExecutionService.executeManually({
			workflowData: workflow,
			payload: runPayload,
			user: req.user,
			waitForWebhook: false,
			telemetryMetadata: { origin: { caller: 'public_api' } },
		});

		// `waitForWebhook: false` makes the service throw instead of waiting, so this cannot happen.
		if (!('executionId' in result)) {
			throw new UnexpectedError('Manual run waited for a webhook although waiting was turned off');
		}

		await this.workflowService.emitWorkflowExecuted(req.user, workflow, result.executionId);

		return { executionId: result.executionId };
	}

	/**
	 * Keep this route as the last registered route in the controller, so that it does not shadow other routes.
	 */
	@Get('/:workflowId/:workflowVersionId')
	@Deprecated({ since: OLD_VERSION_PATH_DEPRECATED_SINCE })
	@ApiKeyScope('workflow:read')
	@ProjectScope('workflow:read')
	@ApiSummary('Retrieves a specific version of a workflow')
	@ApiDescription(
		'Deprecated: use GET /workflows/{workflowId}/versions/{workflowVersionId} instead. ' +
			'Retrieves a specific version of a workflow from workflow history.',
	)
	@ApiTags(['Workflow'])
	@ApiResponse(200, DeprecatedWorkflowVersionPublicDto)
	@ApiErrorResponse(404)
	async getDeprecatedWorkflowVersion(
		req: PublicApiRequest,
		_res: Response,
		@Param('workflowId', workflowIdParamSchema) workflowId: string,
		@Param('workflowVersionId', workflowVersionIdParamSchema) workflowVersionId: string,
	): Promise<DeprecatedWorkflowVersionPublicDto> {
		try {
			const version = await this.workflowHistoryService.getVersion(
				req.user,
				workflowId,
				workflowVersionId,
				{ publishHistory: 'none' },
			);

			this.eventService.emit('user-retrieved-workflow-version', {
				userId: req.user.id,
				publicApi: req.publicApiClient,
			});

			return toPublicWorkflowVersion(version);
		} catch (error) {
			throw new NotFoundError('Version not found');
		}
	}
}
