import {
	AppliedResultDto,
	ApplyConflictErrorDto,
	ApplyPackageDto,
	ApplySelectionDto,
	ApplyUnprocessableErrorDto,
	ContinueApplyPackageDto,
	ContinueApplySelectionDto,
	CreatePromotionEnvironmentDto,
	CreatePromotionProviderDto,
	ListPromotionEnvironmentsQueryDto,
	ListPromotionProvidersQueryDto,
	ListPromotionRepositoriesQueryDto,
	ListPromotionBranchesQueryDto,
	ListPromotionReviewsQueryDto,
	MAX_ITEMS_PER_PAGE,
	MAX_PROMOTION_DISCOVERY_ITEMS_PER_PAGE,
	PromoteConflictErrorDto,
	PromotedResultDto,
	PromotePackageDto,
	PromoteSelectionRequestDto,
	PromoteUnprocessableErrorDto,
	PromotionCheckoutPublicDto,
	PromotionEnvironmentListPublicDto,
	PromotionEnvironmentProjectListPublicDto,
	PromotionEnvironmentProjectPublicDto,
	PromotionEnvironmentWarningsPublicDto,
	PromotionEnvironmentPublicDto,
	PromotionMissingProjectListPublicDto,
	PromotionApplyPackageProjectListPublicDto,
	PromotionInstanceApplyPreviewDto,
	PromotionPreviewDto,
	PromotionPromoteCheckDto,
	PromotionProviderCreatedPublicDto,
	PromotionProviderListPublicDto,
	PromotionProviderPublicDto,
	PromotionRepositoryListPublicDto,
	PromotionResourceDetailsDto,
	PromotionResourceDetailsRequestDto,
	PromotionReviewListPublicDto,
	PromotionReviewPublicDto,
	PromotionBranchListPublicDto,
	PromotionSettingsPublicDto,
	UpdatePromotionEnvironmentDto,
	UpdatePromotionProviderDto,
	UpdatePromotionSettingsDto,
	projectIdParamSchema,
	promotionDirectionParamSchema,
	promotionEnvironmentIdParamSchema,
	promotionDirectionSchema,
	promotionProviderIdParamSchema,
	promotionRepositoryIdParamSchema,
	promotionReviewIdParamSchema,
	type AppliedResult,
	type PromotedResult,
	type PromotionDirection,
} from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	ApiDescription,
	ApiErrorResponse,
	ApiKeyScope,
	ApiResponse,
	ApiSummary,
	ApiTags,
	Body,
	Delete,
	Get,
	GlobalScope,
	Licensed,
	Param,
	Patch,
	Post,
	ProjectScope,
	PublicApiController,
	Put,
	Query,
	RateLimitAccess,
} from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { Response } from 'express';

import {
	BadRequestError,
	ForbiddenError,
	NotFoundError,
	ServiceUnavailableError,
} from '@n8n/errors';
import { encodeNextCursor, resolveOffsetPagination } from '@n8n/backend-services';
import type { PublicApiRequest } from '@/public-api/public-api-client';

import { toAppliedResult, toPromotedResult } from './promotions.mapper';

const tags = ['Promotions'];

/** Promotions is a preview feature, so every endpoint carries the Beta note of the n8n packages API. */
const BETA_NOTE = '**Beta** — breaking changes may still occur without major version bump.\n\n';

const PROMOTE_409_DESCRIPTION =
	'Nothing was pushed. The content changed after the reviewed preview, or the request conflicts with the current state. For a changed preview, `meta.result.status` is `preview-changed`.';

const PROMOTE_422_DESCRIPTION =
	'Nothing was pushed. The Promote has missing dependencies that the request does not confirm. `meta.result.status` is `missing-dependencies`.';

const APPLY_409_DESCRIPTION =
	'The Apply conflicts with the current state. When the branch or this instance changed after the review, nothing was imported and `meta.result.status` is `source-changed` or `preview-changed`.';

const APPLY_422_DESCRIPTION =
	'The Apply cannot process the package. When the check found blockers, nothing was imported, `meta.result.status` is `blocked` and `meta.result.check` has the blockers.';

const REVIEW_NOTE =
	'When reviews are on and approval is always required, GitLab pushes to a new branch and opens a merge request. Generic Git always pushes to the base branch, even if the saved setting says to create a branch. ';

/**
 * Providers hold credentials. An environment points at a remote for one direction
 * and holds the settings of that direction.
 */
@PublicApiController('/promotions')
export class PromotionsPublicController {
	constructor(private readonly moduleRegistry: ModuleRegistry) {}

	// -- Settings ------------------------------------------------------------

	@Get('/settings')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:manageEnvironments')
	@GlobalScope('promotions:manageEnvironments')
	@ApiSummary('Beta: Get the promotion settings')
	@ApiDescription(
		BETA_NOTE +
			'Returns whether promotion reviews are on, whether every promote needs a review, and whether project environments are on. Instance owners and admins can always approve. Project admins and project editors can promote and apply in their own projects, and approve the reviews of their projects in which they made no promotion run.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionSettingsPublicDto)
	@ApiErrorResponse(503)
	async getPromotionSettings(): Promise<PromotionSettingsPublicDto> {
		return await (await this.settingsService()).get();
	}

	@Patch('/settings')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:manageEnvironments')
	@GlobalScope('promotions:manageEnvironments')
	@ApiSummary('Beta: Update the promotion settings')
	@ApiDescription(
		BETA_NOTE +
			'Changes whether promotion reviews are on, whether every promote needs a review, and whether project environments are on. Send only the settings to change. A setting that you leave out keeps its value. When reviewsEnabled is false, every promote pushes to the base branch, whatever the Promote environment and requireApproval say. ' +
			REVIEW_NOTE +
			'To turn project environments off, delete the project environments first. Otherwise the request returns 409 and saves nothing.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionSettingsPublicDto)
	@ApiErrorResponse(409)
	@ApiErrorResponse(503)
	async updatePromotionSettings(
		req: AuthenticatedRequest,
		_res: Response,
		@Body({ required: true }) body: UpdatePromotionSettingsDto,
	): Promise<PromotionSettingsPublicDto> {
		return await (await this.settingsService()).update(req.user, body, req.ctx);
	}

	// -- Providers -----------------------------------------------------------

	@Post('/providers')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:manageProviders')
	@GlobalScope('promotions:manageProviders')
	@ApiSummary('Beta: Create a promotion provider')
	@ApiDescription(
		BETA_NOTE +
			'Creates a provider and its authentication material. A Git host provider validates authenticated API access before it saves. For GitLab, the service uses n8n as the Git transport username. Its auth.username is optional. The service ignores any supplied username. Plain Git token authentication requires auth.username. An SSH provider returns the generated public key; add it to the remote as a deploy key.',
	)
	@ApiTags(tags)
	@ApiResponse(201, PromotionProviderCreatedPublicDto)
	@ApiErrorResponse(503)
	async createPromotionProvider(
		req: AuthenticatedRequest,
		_res: Response,
		@Body input: CreatePromotionProviderDto,
	): Promise<PromotionProviderCreatedPublicDto> {
		return await (await this.providersService()).create(input, req.user, req.ctx);
	}

	@Get('/providers')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:readProviders')
	@GlobalScope('promotions:readProviders')
	@ApiSummary('Beta: List promotion providers')
	@ApiDescription(
		BETA_NOTE + 'Returns a cursor-paginated list of providers, without their public configuration.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionProviderListPublicDto)
	@ApiErrorResponse(503)
	async getPromotionProviders(
		_req: AuthenticatedRequest,
		_res: Response,
		@Query query: ListPromotionProvidersQueryDto,
	): Promise<PromotionProviderListPublicDto> {
		const { offset, limit } = this.resolvePage(query);
		const { data, count } = await (await this.providersService()).list(offset, limit);
		return {
			data,
			nextCursor:
				limit === 0 ? null : encodeNextCursor({ offset, limit, numberOfTotalRecords: count }),
		};
	}

	@Get('/providers/:promotionProviderId')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:readProviders')
	@GlobalScope('promotions:readProviders')
	@ApiSummary('Beta: Retrieve a promotion provider')
	@ApiDescription(
		BETA_NOTE + 'Returns the provider with its public configuration. Secrets are never returned.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionProviderPublicDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async getPromotionProvider(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionProviderId', promotionProviderIdParamSchema)
		promotionProviderId: string,
	): Promise<PromotionProviderPublicDto> {
		return await (await this.providersService()).findOne(promotionProviderId);
	}

	@Put('/providers/:promotionProviderId')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:manageProviders')
	@GlobalScope('promotions:manageProviders')
	@ApiSummary('Beta: Update a promotion provider')
	@ApiDescription(
		BETA_NOTE +
			'Renames the provider, and replaces its credentials when `auth` is sent. A Git host provider can also update its base URL. A different API destination requires `auth` in the same request. Changed credentials and host settings are validated before they save. If another request changes the credentials or configuration before this update saves, the update returns 409. Reload the provider and try again. For GitLab, the service uses n8n as the Git transport username. Its auth.username is optional. The service ignores any supplied username. Plain Git token authentication requires auth.username. New credentials apply to every environment that uses this provider. The authentication method cannot change. A change of the base URL returns 423 while another operation runs on an environment that uses this provider.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionProviderPublicDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async updatePromotionProvider(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionProviderId', promotionProviderIdParamSchema)
		promotionProviderId: string,
		@Body input: UpdatePromotionProviderDto,
	): Promise<PromotionProviderPublicDto> {
		return await (await this.providersService()).update(
			promotionProviderId,
			input,
			req.user,
			req.ctx,
		);
	}

	@Delete('/providers/:promotionProviderId')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:manageProviders')
	@GlobalScope('promotions:manageProviders')
	@ApiSummary('Beta: Delete a promotion provider')
	@ApiDescription(BETA_NOTE + 'A provider used by an environment cannot be deleted.')
	@ApiTags(tags)
	@ApiResponse(204)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(503)
	async deletePromotionProvider(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionProviderId', promotionProviderIdParamSchema)
		promotionProviderId: string,
	): Promise<void> {
		await (await this.providersService()).delete(promotionProviderId, req.user, req.ctx);
	}

	@Get('/providers/:promotionProviderId/repositories')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:manageProviders')
	@GlobalScope('promotions:manageProviders')
	@ApiSummary('Beta: List repositories of a promotion provider')
	@ApiDescription(
		BETA_NOTE +
			'Lists repositories where the GitLab token identity has at least the Developer role. The token also needs Git write scope for promotions. Protected branches can restrict pushes. Use remoteUrl as an environment remote. Search matches names and namespaces in similarity order. Unfiltered results use ascending repository ID order. The limit is an upper bound. GitLab returns at most 100 items per page. Follow nextCursor even when a page has fewer items than the requested limit. A saved environment is not required. Invalid credentials return an error, not an empty list. If a response is too large, restart the list with a smaller limit and no cursor.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionRepositoryListPublicDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async getPromotionProviderRepositories(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionProviderId', promotionProviderIdParamSchema) promotionProviderId: string,
		@Query query: ListPromotionRepositoriesQueryDto,
	): Promise<PromotionRepositoryListPublicDto> {
		const { offset, limit } = this.resolveDiscoveryPage(query);
		const { data, hasNextPage } = await (await this.providersService()).listRepositories(
			promotionProviderId,
			{ offset, limit, search: query.search },
		);
		return {
			data,
			nextCursor: hasNextPage
				? encodeNextCursor({ offset, limit, numberOfTotalRecords: offset + limit + 1 })
				: null,
		};
	}

	@Get('/providers/:promotionProviderId/repositories/:repositoryId/branches')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:manageProviders')
	@GlobalScope('promotions:manageProviders')
	@ApiSummary('Beta: List branches of a promotion repository')
	@ApiDescription(
		BETA_NOTE +
			'Lists branches of the selected GitLab repository and identifies its default branch. Pass the URL-encoded fullPath from repository discovery, or the repositoryPath of a saved GitLab environment, as repositoryId. GitLab project IDs are also accepted, but environments do not store them. Supports branch search and cursor pagination. The limit is an upper bound. GitLab returns at most 100 items per page. Follow nextCursor even when a page has fewer items than the requested limit. A saved environment is not required. Invalid credentials and inaccessible repositories return errors, not empty lists. If a response is too large, restart the list with a smaller limit and no cursor.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionBranchListPublicDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async getPromotionProviderRepositoryBranches(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionProviderId', promotionProviderIdParamSchema) promotionProviderId: string,
		@Param('repositoryId', promotionRepositoryIdParamSchema) repositoryId: string,
		@Query query: ListPromotionBranchesQueryDto,
	): Promise<PromotionBranchListPublicDto> {
		const { offset, limit } = this.resolveDiscoveryPage(query);
		const { data, hasNextPage } = await (await this.providersService()).listBranches(
			promotionProviderId,
			repositoryId,
			{ offset, limit, search: query.search },
		);
		return {
			data,
			nextCursor: hasNextPage
				? encodeNextCursor({ offset, limit, numberOfTotalRecords: offset + limit + 1 })
				: null,
		};
	}

	// -- Environments --------------------------------------------------------

	@Post('/environments')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:manageEnvironments')
	@GlobalScope('promotions:manageEnvironments')
	@ApiSummary('Beta: Create a promotion environment')
	@ApiDescription(
		BETA_NOTE +
			'Creates an environment for one direction on an existing provider. The settings must match the direction. A GitLab remote URL must belong to the saved provider. The environment stores only the repository path and derives remoteUrl from the current provider base URL. Plain Git environments keep the full remote URL. The instance can have one environment for each direction. An environment with scope projects needs its own provider, which no other environment can use. Otherwise the request returns 409. An environment with scope projects also needs project environments on. Otherwise the request returns 403.',
	)
	@ApiTags(tags)
	@ApiResponse(201, PromotionEnvironmentPublicDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(503)
	async createPromotionEnvironment(
		req: AuthenticatedRequest,
		_res: Response,
		@Body input: CreatePromotionEnvironmentDto,
	): Promise<PromotionEnvironmentPublicDto> {
		return await (await this.environmentsService()).create(input, req.user, req.ctx);
	}

	@Get('/environments')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:readEnvironments')
	@GlobalScope('promotions:readEnvironments')
	@ApiSummary('Beta: List promotion environments')
	@ApiDescription(
		BETA_NOTE +
			'Returns a cursor-paginated list of environments. Filter by `scope` and `direction` for the instance environments, or by `providerId` to see which environments a provider edit affects. Each environment lists its linked team projects in `projects`.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionEnvironmentListPublicDto)
	@ApiErrorResponse(503)
	async getPromotionEnvironments(
		_req: AuthenticatedRequest,
		_res: Response,
		@Query query: ListPromotionEnvironmentsQueryDto,
	): Promise<PromotionEnvironmentListPublicDto> {
		const { offset, limit } = this.resolvePage(query);
		const { data, count } = await (await this.environmentsService()).list(offset, limit, {
			scope: query.scope,
			direction: query.direction,
			providerId: query.providerId,
		});
		return {
			data,
			nextCursor:
				limit === 0 ? null : encodeNextCursor({ offset, limit, numberOfTotalRecords: count }),
		};
	}

	@Get('/environments/:promotionEnvironmentId')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:readEnvironments')
	@GlobalScope('promotions:readEnvironments')
	@ApiSummary('Beta: Retrieve a promotion environment')
	@ApiDescription(
		BETA_NOTE +
			'Returns the environment with its provider summary and the state of its local checkout.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionEnvironmentPublicDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async getPromotionEnvironment(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionEnvironmentId', promotionEnvironmentIdParamSchema)
		promotionEnvironmentId: string,
	): Promise<PromotionEnvironmentPublicDto> {
		return await (await this.environmentsService()).findOne(promotionEnvironmentId);
	}

	@Put('/environments/:promotionEnvironmentId')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:manageEnvironments')
	@GlobalScope('promotions:manageEnvironments')
	@ApiSummary('Beta: Update a promotion environment')
	@ApiDescription(
		BETA_NOTE +
			'Updates the name, provider, remote, or settings. A remote replaces the whole saved remote, and settings replace the whole saved settings. The settings must match the direction of the environment, so `createBranchOnPromotion` is always required for Promote. GitLab environments store a repository path and derive remoteUrl from the provider. Plain Git environments keep the full remote URL. A new provider type or repository closes the open promotion reviews of the environment in n8n. Their merge requests stay open on the Git host. If the provider changes during the update, the update returns 409. Reload the environment and try again. An environment with scope projects cannot share its provider with any other environment. A change that would share it also returns 409. Direction and scope cannot change. A change of the remote, provider, or branch returns 423 while another operation runs on the environment.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionEnvironmentPublicDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async updatePromotionEnvironment(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionEnvironmentId', promotionEnvironmentIdParamSchema)
		promotionEnvironmentId: string,
		@Body input: UpdatePromotionEnvironmentDto,
	): Promise<PromotionEnvironmentPublicDto> {
		return await (await this.environmentsService()).update(
			promotionEnvironmentId,
			input,
			req.user,
			req.ctx,
		);
	}

	@Delete('/environments/:promotionEnvironmentId')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:manageEnvironments')
	@GlobalScope('promotions:manageEnvironments')
	@ApiSummary('Beta: Delete a promotion environment')
	@ApiDescription(
		BETA_NOTE +
			'Deletes the environment with its project links and local checkout. Also deletes its provider and the stored credentials, unless another environment uses the provider. This needs no provider scope. For a Promote environment with a linked project, n8n first removes the project from the base branch of its repository with a commit. The provider credentials need push access to that base branch. When the Git host rejects the push, for example on a protected branch, the delete still succeeds, and `warnings` says that the files of the project are still in the repository. Remove them by hand if needed. Other Git errors stop the delete as for a Promote (400 or 503), and nothing changes. Otherwise nothing in the Git repository changes, and the response has no `warnings`. The open promotion reviews of the environment close in n8n. Their merge requests stay open on the Git host. Another operation on the same environment returns 423. While open promotion reviews of a Promote environment hold a linked project, the delete returns 409. Close them first. When n8n pushed the removal but cannot delete the environment after it, the request returns 503 or 500 with a message that says so. Delete the environment again.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionEnvironmentWarningsPublicDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(423)
	@ApiErrorResponse(500)
	@ApiErrorResponse(503)
	async deletePromotionEnvironment(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionEnvironmentId', promotionEnvironmentIdParamSchema)
		promotionEnvironmentId: string,
	): Promise<PromotionEnvironmentWarningsPublicDto> {
		return await (await this.environmentsService()).delete(
			promotionEnvironmentId,
			req.user,
			req.ctx,
		);
	}

	// -- Local checkouts -----------------------------------------------------

	@Post('/environments/:promotionEnvironmentId/connect')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:manageEnvironments')
	@GlobalScope('promotions:manageEnvironments')
	@ApiSummary('Beta: Connect an environment')
	@ApiDescription(
		BETA_NOTE +
			'Prepares the environment on the instance that handles the request. For a Git provider, this clones the configured branch into local storage. Safe to call repeatedly. This call is optional: other operations prepare the environment when they need it. Another operation on the same environment returns 423.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionCheckoutPublicDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async connectPromotionCheckout(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionEnvironmentId', promotionEnvironmentIdParamSchema)
		promotionEnvironmentId: string,
	): Promise<PromotionCheckoutPublicDto> {
		return await (await this.promotionsService()).clone(promotionEnvironmentId, req.user);
	}

	@Post('/environments/:promotionEnvironmentId/disconnect')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:manageEnvironments')
	@GlobalScope('promotions:manageEnvironments')
	@ApiSummary("Beta: Remove an environment's local checkout")
	@ApiDescription(
		BETA_NOTE +
			'Removes the local checkout on this instance, asks the other main instances to remove theirs, and keeps the environment, its credentials, and the trusted SSH host keys. Another operation on the same environment returns 423.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionCheckoutPublicDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async disconnectPromotionCheckout(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionEnvironmentId', promotionEnvironmentIdParamSchema)
		promotionEnvironmentId: string,
	): Promise<PromotionCheckoutPublicDto> {
		return await (await this.promotionsService()).disconnect(promotionEnvironmentId);
	}

	// -- Project links -------------------------------------------------------

	@Get('/environments/:promotionEnvironmentId/projects')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:readEnvironments')
	@GlobalScope('promotions:readEnvironments')
	@ApiSummary('Beta: List projects linked to a promotion environment')
	@ApiDescription(BETA_NOTE.trim())
	@ApiTags(tags)
	@ApiResponse(200, PromotionEnvironmentProjectListPublicDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async getPromotionEnvironmentProjects(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionEnvironmentId', promotionEnvironmentIdParamSchema)
		promotionEnvironmentId: string,
	): Promise<PromotionEnvironmentProjectListPublicDto> {
		return await (await this.environmentsService()).listProjects(promotionEnvironmentId);
	}

	// No pagination. The list comes from one read of the Apply branch, so there is no second page to fetch.
	@Get('/environments/:promotionEnvironmentId/missing-projects')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:readEnvironments')
	@GlobalScope('promotions:readEnvironments')
	@ApiSummary('Beta: List package projects that are missing on this instance')
	@ApiDescription(
		BETA_NOTE +
			'Reads the package at the Apply branch tip and returns its team projects whose IDs do not exist on this instance. Projects are matched by ID, not by name. An ID that a personal project uses counts as existing. Create each project with `POST /projects`, using the returned id, name, icon, description, and customTelemetryTags. The new project is empty, and the caller becomes its project admin. For a project Apply environment, link the new project with `POST /promotions/environments/{promotionEnvironmentId}/projects/{projectId}`. Then use the project Apply flow to apply its resources. An empty `data` means that no setup is needed. `git` is null when the branch has no package yet. Requires an Apply environment.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionMissingProjectListPublicDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async getPromotionEnvironmentMissingProjects(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionEnvironmentId', promotionEnvironmentIdParamSchema)
		promotionEnvironmentId: string,
	): Promise<PromotionMissingProjectListPublicDto> {
		return await (await this.promotionsService()).listMissingProjects(promotionEnvironmentId);
	}

	@Get('/environments/:promotionEnvironmentId/apply/package-projects')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:readEnvironments')
	@GlobalScope('promotions:readEnvironments')
	@ApiSummary('Beta: List the team projects in the package of an Apply environment')
	@ApiDescription(
		BETA_NOTE +
			'Reads the package at the Apply branch tip and returns its team projects. `missing` is true when no project on this instance has the ID of the project. A project Apply environment can link a project only when its package holds exactly one project. Link it with `POST /promotions/environments/{promotionEnvironmentId}/projects/{projectId}`. When `missing` is true, create the project with `POST /projects` first. `git` is null when the branch has no package yet. Requires an Apply environment.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionApplyPackageProjectListPublicDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async getPromotionEnvironmentApplyPackageProjects(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionEnvironmentId', promotionEnvironmentIdParamSchema)
		promotionEnvironmentId: string,
	): Promise<PromotionApplyPackageProjectListPublicDto> {
		return await (await this.promotionsService()).listPackageProjects(promotionEnvironmentId);
	}

	@Post('/environments/:promotionEnvironmentId/projects/:projectId')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:manageEnvironments')
	@GlobalScope('promotions:manageEnvironments')
	@ApiSummary('Beta: Link a project to a promotion environment')
	@ApiDescription(
		BETA_NOTE +
			'Links a team project to a project-scoped environment. A project can have one environment for each direction. A new link needs an environment without a linked project, else it returns 409. A direction without a project environment uses the default environment. Another operation on the environment returns 423. When n8n cannot check the lock, the link returns 503. A link to an Apply environment reads the Apply branch of its repository. The repository must hold this project and no other project, else the link fails with 400. Another operation on the default Apply environment returns 423. A link to an Apply environment writes nothing to Git. A link to a Promote environment first removes the project from the repository of the default Promote environment, when that repository holds the project. n8n commits the removal to the base branch and pushes it. This commit does not use a promotion branch (`createBranchOnPromotion`) and does not wait for an approval. Another operation on the default Promote environment returns 423. The provider credentials need push access to the base branch of the default Promote environment. When the Git host refuses the push, for example on a protected branch or through a server hook, n8n still saves the link and returns `warnings`: the repository of the default Promote environment still holds the project, and the next Promote of the default environment includes its removal. Other Git errors are those of a Promote (400 or 503), and nothing is saved. Open promotion reviews of the default Promote environment that hold the project return 409. Close them first. When n8n pushed the commit but did not save the link, the request returns 503 or 500 and the message says so. Send the request again.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionEnvironmentProjectPublicDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(403)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(423)
	@ApiErrorResponse(500)
	@ApiErrorResponse(503)
	async addProjectToPromotionEnvironment(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionEnvironmentId', promotionEnvironmentIdParamSchema)
		promotionEnvironmentId: string,
		@Param('projectId', projectIdParamSchema) projectId: string,
	): Promise<PromotionEnvironmentProjectPublicDto> {
		return await (await this.environmentsService()).addProject(
			{ user: req.user, environmentId: promotionEnvironmentId, projectId },
			req.ctx,
		);
	}

	@Delete('/environments/:promotionEnvironmentId/projects/:projectId')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:manageEnvironments')
	@GlobalScope('promotions:manageEnvironments')
	@ApiSummary('Beta: Unlink a project from a promotion environment')
	@ApiDescription(
		BETA_NOTE +
			'Unlinks a team project from a project-scoped environment. The project then uses the default environment of that direction. For a Promote environment, n8n first removes the project from the base branch of its repository with a commit. The provider credentials need push access to that base branch. When the Git host rejects the push, for example on a protected branch, the unlink still succeeds, and `warnings` says that the files of the project are still in the repository. Remove them by hand if needed. Other Git errors stop the unlink as for a Promote (400 or 503), and nothing changes. An unlink from an Apply environment changes nothing in Git. A project that is not linked returns 200 without `warnings`. While project environments are off, the request returns 403. Without `project:update` on the project, the request returns 403. When the project is linked to another environment of that direction, the request returns 409. Open promotion reviews of a Promote environment that hold the project return 409. Close them first. For a Promote unlink, another operation on the project environment returns 423. When n8n pushed the removal but cannot unlink the project after it, the request returns 503 or 500 with a message that says so. Remove the project again.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionEnvironmentWarningsPublicDto)
	@ApiErrorResponse(403)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(423)
	@ApiErrorResponse(500)
	@ApiErrorResponse(503)
	async removeProjectFromPromotionEnvironment(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionEnvironmentId', promotionEnvironmentIdParamSchema)
		promotionEnvironmentId: string,
		@Param('projectId', projectIdParamSchema) projectId: string,
	): Promise<PromotionEnvironmentWarningsPublicDto> {
		return await (await this.environmentsService()).removeProject(
			{ user: req.user, environmentId: promotionEnvironmentId, projectId },
			req.ctx,
		);
	}

	// -- Package operations --------------------------------------------------

	@Post('/environments/:promotionEnvironmentId/promote')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:promote')
	@GlobalScope('promotions:promote')
	@ApiSummary('Beta: Promote all team projects')
	@ApiDescription(
		BETA_NOTE +
			'Exports every team project, commits it, and pushes to the configured base branch or a new timestamped branch. ' +
			REVIEW_NOTE +
			"While project environments are on, each team project that promotes to its own environment is left out. The response reports the target branch in `git.branchName`. Personal projects are ignored. A workflow on the branch that moved to a personal project is refused with 400, because the destination would delete it. A workflow or folder on the branch that moved to another team project is refused with 400 while its old project still exists, because Apply can't move it between projects. Promote does not write a credential of a personal project to the branch. A credential, sub-workflow or error workflow of a personal project that a promoted workflow uses is a missing dependency: the branch does not hold it after the Promote. When the Promote has missing dependencies, send confirmMissingDependencies to promote without them. Without it, response 422 with status `missing-dependencies` returns them in `meta.result.missingDependencies`, and nothing is pushed. Optionally send expectedPreviewRevision with the `revision` of the Promote check, so that the confirmation covers exactly the reviewed lists. Response 409 with status `preview-changed` means the lists changed since that check, and nothing was pushed. Status `promoted` includes counts and git, and lists the confirmed entries in `missingDependencies`. Response 200 means that the Promote completed. When it stops with 409 or 422 and `meta.code` is `promotions-not-completed`, `meta.result` has the status and the details. Requires a Promote environment with instance scope. Only instance owners and admins can promote all team projects. Another operation on the same environment returns 423.",
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotedResultDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409, { dto: PromoteConflictErrorDto, description: PROMOTE_409_DESCRIPTION })
	@ApiErrorResponse(422, {
		dto: PromoteUnprocessableErrorDto,
		description: PROMOTE_422_DESCRIPTION,
	})
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async promotePackage(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionEnvironmentId', promotionEnvironmentIdParamSchema)
		promotionEnvironmentId: string,
		@Body input: PromotePackageDto,
	): Promise<PromotedResult> {
		const result = await (await this.promotionsService()).promote(
			promotionEnvironmentId,
			req.user,
			input,
		);
		return toPromotedResult(result);
	}

	@Get('/environments/:promotionEnvironmentId/promote/check')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:promote')
	@GlobalScope('promotions:promote')
	@ApiSummary('Beta: Check the dependencies of a Promote of all team projects')
	@ApiDescription(
		BETA_NOTE +
			'Lists what the workflows of the team projects use and the branch does not hold after a Promote of all team projects. It changes nothing. While project environments are on, each team project that promotes to its own environment is left out. `missingDependencies` lists the credentials, sub-workflows and error workflows of personal projects and of left-out team projects, which a promotion does not carry. `warnings` lists the references to a credential, workflow, variable or data table that does not exist on this instance, or to a data table that you cannot access. Each entry gives its name, its type and the workflows that use it in `consumers`. It never gives the owner of the dependency. It gives the project only for a dependency of a left-out team project, in the `other-project` group. `accessible` tells whether you can read it. An entry does not stop the Promote, but the Promote needs confirmMissingDependencies when `missingDependencies` is not empty. A warning needs no confirmation. References in expressions are not checked. `revision` changes when one of the two lists changes. Send it as expectedPreviewRevision with the Promote. Requires a Promote environment with instance scope.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionPromoteCheckDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async getPromoteCheck(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionEnvironmentId', promotionEnvironmentIdParamSchema)
		promotionEnvironmentId: string,
	): Promise<PromotionPromoteCheckDto> {
		return await (await this.promotionsService()).checkPromote(promotionEnvironmentId, req.user);
	}

	@Post('/environments/:promotionEnvironmentId/apply')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:apply')
	@GlobalScope('promotions:apply')
	@ApiSummary('Beta: Apply a package to the instance')
	@ApiDescription(
		BETA_NOTE +
			'Checks the full package at the configured branch tip. While project environments are on, projects that apply from their own environment are left out. Optionally send expectedSource with the environmentId, branchName, and full commitSha from the reviewed change preview; 409 with status `source-changed` means the branch moved since that review and nothing was imported. Optionally send expectedPreviewRevision with the `revision` of the reviewed preview; 409 with status `preview-changed` means this instance changed since that review and nothing was imported. Returns status `blocked` before import writes if bindings need setup, if the import conflicts with this instance, if the apply would delete team projects that the package does not hold, or if a dependency is missing: an entry of `check.missingDependencies` with `blocking: true`, or an entry with `blocking: false` that Continue did not confirm. `check.missingDependencies` lists every credential, variable, data table, sub-workflow and error workflow that the applied workflows use and that is not usable on this instance after the Apply. The group `needs-action` holds what you can resolve, and the group `outside-access` holds what is in a project that you cannot access, or what the branch does not hold in a project (reason `not-on-branch`). Resolve an entry with `blocking: true` before you apply again. To apply without an entry with `blocking: false`, send `confirmMissingDependencies: true` with Continue. Apply never creates a credential of another project. The workflow keeps its reference to the credential. Retain environmentId and git for Continue. Status `applied` includes counts, warnings and `missingDependencies`: the confirmed entries, which are still missing on this instance. Response 200 means that the Apply completed. When it stops with 409 or 422 and `meta.code` is `promotions-not-completed`, `meta.result` has the status and the details. Existing target variable values, including empty strings, are preserved. Workflows and folders move within their project to match the branch, and folders take the name on the branch. Apply cannot move a workflow or folder between projects. It returns a `moved` conflict in `blocked` with both projects, unless both projects apply from their own environment. For a personal project, the conflict gives only the ID. Requires an Apply environment with instance scope. Only instance owners and admins can apply the whole instance. Apply returns `blocked` for a folder or workflow that the role in the project cannot create or change. Granular API-key write scopes are not passed to the importer. Another operation on the same environment returns 423.',
	)
	@ApiTags(tags)
	@ApiResponse(200, AppliedResultDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409, { dto: ApplyConflictErrorDto, description: APPLY_409_DESCRIPTION })
	@ApiErrorResponse(422, {
		dto: ApplyUnprocessableErrorDto,
		description: APPLY_422_DESCRIPTION,
	})
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async applyPackage(
		req: PublicApiRequest,
		_res: Response,
		@Param('promotionEnvironmentId', promotionEnvironmentIdParamSchema)
		promotionEnvironmentId: string,
		@Body input: ApplyPackageDto,
	): Promise<AppliedResult> {
		const result = await (await this.promotionsService()).apply(
			promotionEnvironmentId,
			req.user,
			input,
			req.publicApiClient,
			req.ctx,
		);
		return toAppliedResult(result);
	}

	@Post('/environments/:promotionEnvironmentId/apply/continue')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:apply')
	@GlobalScope('promotions:apply')
	@ApiSummary('Beta: Continue Apply after binding setup')
	@ApiDescription(
		BETA_NOTE +
			'Rechecks the configured source and current target bindings. While project environments are on, projects that apply from their own environment are left out. Send expectedSource with the environmentId, branchName, and full commitSha from the reviewed Apply result. Send `confirmDestructiveChanges: true` to also apply destructive data table changes and delete the reported team projects. Send `confirmMissingDependencies: true` to continue without the entries of `check.missingDependencies` that have `blocking: false`. Without it, an Apply that has such an entry returns 422 with status `blocked` and changes nothing. An entry with `blocking: true` stops the Apply with or without the confirmation. Apply never creates a credential of another project. The workflow keeps its reference to the credential, and the credential stays missing. The two confirmations are independent. Send expectedPreviewRevision to confirm only what the reviewed preview showed. Response 409 with status `source-changed` or `preview-changed` requires a new Apply review. Response 422 with status `blocked` returns every blocker again, without import writes. Status `applied` includes counts, warnings and `missingDependencies`: the confirmed entries, which are still missing on this instance. Response 200 means that the Apply completed. When it stops with 409 or 422 and `meta.code` is `promotions-not-completed`, `meta.result` has the status and the details. Existing target variable values are preserved. Requires the same instance environment and permissions as Apply. Apply returns `blocked` for a folder or workflow that the role in the project cannot create or change. Granular API-key write scopes are not passed to the importer. No server session or exactly-once guarantee is provided. Another operation on the same environment returns 423.',
	)
	@ApiTags(tags)
	@ApiResponse(200, AppliedResultDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409, { dto: ApplyConflictErrorDto, description: APPLY_409_DESCRIPTION })
	@ApiErrorResponse(422, {
		dto: ApplyUnprocessableErrorDto,
		description: APPLY_422_DESCRIPTION,
	})
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async continueApplyPackage(
		req: PublicApiRequest,
		_res: Response,
		@Param('promotionEnvironmentId', promotionEnvironmentIdParamSchema)
		promotionEnvironmentId: string,
		@Body input: ContinueApplyPackageDto,
	): Promise<AppliedResult> {
		const result = await (await this.promotionsService()).continueApply(
			promotionEnvironmentId,
			req.user,
			input,
			req.publicApiClient,
			req.ctx,
		);
		return toAppliedResult(result);
	}

	// -- Change preview ------------------------------------------------------

	@Get('/environments/:promotionEnvironmentId/changes')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:apply')
	@GlobalScope('promotions:apply')
	@ApiSummary('Beta: Preview the Apply of the whole instance')
	@ApiDescription(
		BETA_NOTE +
			'Shows what applying the branch tip of an instance Apply environment changes on this instance, for every project of the package. While project environments are on, projects that apply from their own environment are left out. The preview lists no change or deletion for them. `resources` and `dependencies` have the same shape as the project change preview. Resources are not selectable: Apply applies the whole package. A team project that the package does not hold is listed as `deleted`, with the folders, workflows, credentials, data tables and variables that it owns. Workflows and folders that a kept project no longer holds are listed as `deleted` too. `check` lists what blocks the Apply. `check.missingDependencies` lists every credential, variable, data table, sub-workflow and error workflow that the applied workflows use and that is not usable on this instance after the Apply. The group `needs-action` holds what you can resolve, and the group `outside-access` holds what is in a project that you cannot access, or what the branch does not hold in a project (reason `not-on-branch`). A `project-deletion` conflict needs `confirmDestructiveChanges` on Continue. Send `revision` as expectedPreviewRevision and `commitSha` in expectedSource to apply only what this preview shows. Requires an Apply environment with instance scope. Only instance owners and admins can see it.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionInstanceApplyPreviewDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async getInstanceApplyChanges(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionEnvironmentId', promotionEnvironmentIdParamSchema)
		promotionEnvironmentId: string,
	): Promise<PromotionInstanceApplyPreviewDto> {
		return await (await this.changeService()).getInstanceApplyPreview(
			req.user,
			promotionEnvironmentId,
		);
	}

	@Post('/environments/:promotionEnvironmentId/changes/details')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:apply')
	@GlobalScope('promotions:apply')
	@RateLimitAccess('read')
	@ApiSummary('Beta: Read the content of resources in the whole-instance Apply preview')
	@ApiDescription(
		BETA_NOTE +
			'Returns the content before and after the change for up to 50 resources of the whole-instance Apply preview. Send the `commitSha` and the resource `key` values from the preview. The branch side is read at that commit. The instance side is read now, so a `revision` that differs from the preview means the resource changed after the preview. A data table that a deleted project owns but no workflow uses has its current content as `before`. When the user cannot read a data table on this instance, that side is `null`, and `columnsHidden` is true. `missingKeys` lists requested resources that neither side holds anymore, such credentials and variables, which have no content to show, and credentials that the user cannot read. Credential files carry metadata. The response includes credential expressions and settings only when the user can update the credential. Variable values are left out, and `valueHidden` is true, unless the user has the variable:list scope.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionResourceDetailsDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async getInstanceApplyChangeDetails(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionEnvironmentId', promotionEnvironmentIdParamSchema)
		promotionEnvironmentId: string,
		@Body input: PromotionResourceDetailsRequestDto,
	): Promise<PromotionResourceDetailsDto> {
		return await (await this.changeService()).getInstanceApplyDetails(
			req.user,
			promotionEnvironmentId,
			input,
		);
	}

	@Get('/projects/:projectId/changes/:direction')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope({ anyOf: ['promotions:promote', 'promotions:apply'] })
	@ApiSummary('Beta: Preview the changes of a project in one direction')
	@ApiDescription(
		BETA_NOTE +
			'Compares a team project on this instance with the branch of its promotion environment for that direction. For `promote` the preview is what a promotion sends to the branch, and the key needs the promotions:promote scope. Instance owners and admins can always promote. Project admins and editors can promote their project. A custom project role with the promotions:promote scope can promote its project. For `apply` the preview is what applying the branch changes on this instance, and the key needs the promotions:apply scope. Instance owners and admins can always apply. Project admins and editors can apply into their project. A custom project role with the promotions:apply scope can apply into its project. `resources` lists the changed projects, folders, workflows, credentials, data tables, variables and tags, each with its `key`, `type`, `id`, `change` and the `parentKey` of the project or folder that holds it. It also lists unchanged resources that give context, such as parent folders. Select the workflows and folders where `selectable` is true by `workflowIds` and `folderIds`; the project itself is always included. `dependencies` links each workflow to the resources it uses; selecting the workflow sends a dependency when `included` is true. A deleted promote workflow with `movedToProject`, or an added one with `movedFromProject`, moved between projects; promoting it is refused until it moves back. `blocker` is set when an open review holds the changes of a Promote. For `promote`, `missingDependencies` lists the credentials, sub-workflows and error workflows of other projects that the workflows of this project use, and that the branch does not hold after the Promote. `warnings` lists the references to a credential, workflow, variable or data table that does not exist on this instance, or to a data table that you cannot access. The two lists cover the whole project, so use `consumers` to find the entries of a selection. An entry never gives the owner of the dependency. It gives the project in `project` only when you can access that project. A Promote of workflows that have an entry in `missingDependencies` needs confirmMissingDependencies. A warning needs no confirmation. For `apply`, `check` lists what blocks the Apply. `check.missingDependencies` lists every credential, variable, data table, sub-workflow and error workflow that a workflow of the project on the branch uses and that is not usable on this instance after the Apply. The list covers every workflow of the project on the branch, so use `consumers` to find the entries of a selection. An entry with `condition` depends on the selection: it holds only when the selection includes (`target-selected`) or does not include (`target-not-selected`) the workflow with the `id` of the entry. The group `needs-action` holds what you can resolve, and the group `outside-access` holds what is in a project that you cannot access, or what the branch does not hold in a project (reason `not-on-branch`). `revision` identifies this preview: send it as expectedPreviewRevision with Promote or Apply. `commitSha` is the commit the preview was read from.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionPreviewDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async getPromotionChanges(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('projectId', projectIdParamSchema) projectId: string,
		@Param('direction', promotionDirectionParamSchema) direction: string,
	): Promise<PromotionPreviewDto> {
		const parsedDirection = this.parseDirectionWithKeyScope(req, direction);
		return await (await this.changeService()).getPreview(req.user, projectId, parsedDirection);
	}

	@Post('/projects/:projectId/changes/:direction/details')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope({ anyOf: ['promotions:promote', 'promotions:apply'] })
	@RateLimitAccess('read')
	@ApiSummary('Beta: Read the content of changed resources')
	@ApiDescription(
		BETA_NOTE +
			'Returns the content before and after the change for up to 50 resources of a change preview. Send the `commitSha` and the resource `key` values from the preview. The branch side is read at that commit. The instance side is read now, so a `revision` that differs from the preview means the resource changed after the preview. When the user cannot read a data table on this instance, that side is `null`, and `columnsHidden` is true. `missingKeys` lists requested resources that neither side holds anymore, and credentials that the user cannot read. Credential files carry metadata. The response includes credential expressions and settings only when the user can update the credential. On Apply, variable values are shown. The instance side holds only the variables that the role of the user can list. On Promote, variable values are left out, and `valueHidden` is true, unless the role of the user has the variable:list scope. The key and the role of the user need the same access as the preview for that direction.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionResourceDetailsDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async getPromotionChangeDetails(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('projectId', projectIdParamSchema) projectId: string,
		@Param('direction', promotionDirectionParamSchema) direction: string,
		@Body input: PromotionResourceDetailsRequestDto,
	): Promise<PromotionResourceDetailsDto> {
		const parsedDirection = this.parseDirectionWithKeyScope(req, direction);
		return await (await this.changeService()).getDetails(
			req.user,
			projectId,
			parsedDirection,
			input,
		);
	}

	// -- Selective promote ---------------------------------------------------

	@Post('/projects/:projectId/promote')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:promote')
	@ProjectScope('promotions:promote')
	@ApiSummary("Beta: Promote a selection of a project's workflows and folders")
	@ApiDescription(
		BETA_NOTE +
			"Promotes a chosen set of a team project's workflows and folders to the branch of the project's Promote environment. The project's own details (name, icon, description and telemetry tags) are always written, so a request without workflowIds and folderIds promotes only the project. A selected folder is written with the folders above it; a renamed or moved folder moves the workflows inside it on the branch, without changing their content. Status 400 with 'Nothing to promote' means the branch already matches the selection. Send ids only; the server reads each one now, so the push carries the current state. Live and archived workflows the project owns are exported, so an archived id stays on the branch as archived; an id whose workflow is gone from the instance leaves the branch, matching the project's change list. A workflow that moved into or out of the project since the branch was written is refused with 400; move it back first. A deletion the branch does not hold under this project rejects the whole request before any write. Requires a Promote environment to resolve for the project (its own Promote environment, otherwise the instance Promote environment). Optionally send expectedPreviewRevision with the revision of the reviewed Promote preview. Response 409 with status `preview-changed` means the project on this instance or its branch changed since that review, and nothing was pushed. Promote does not write a credential of another project, or of a personal project, to the branch. A credential, sub-workflow or error workflow that a selected workflow uses is a missing dependency when a personal project owns it, or when another team project owns it and the branch does not hold it. When the selection has missing dependencies, send confirmMissingDependencies to promote without them. Without it, response 422 with status `missing-dependencies` returns them in `meta.result.missingDependencies`, and nothing is pushed. With expectedPreviewRevision, the confirmation covers exactly the lists of the reviewed preview. Status `promoted` includes counts and git, and lists the confirmed entries in `missingDependencies`. Response 200 means that the Promote completed. When it stops with 409 or 422 and `meta.code` is `promotions-not-completed`, `meta.result` has the status and the details. " +
			REVIEW_NOTE +
			'Instance owners and admins can always promote. Project admins and editors can promote their project. A custom project role with the promotions:promote scope can promote its project. Another operation on the same environment returns 423.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotedResultDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409, { dto: PromoteConflictErrorDto, description: PROMOTE_409_DESCRIPTION })
	@ApiErrorResponse(422, {
		dto: PromoteUnprocessableErrorDto,
		description: PROMOTE_422_DESCRIPTION,
	})
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async promoteProjectSelection(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('projectId', projectIdParamSchema) projectId: string,
		@Body input: PromoteSelectionRequestDto,
	): Promise<PromotedResult> {
		const result = await (await this.promotionsService()).promoteProjectSelection(
			projectId,
			req.user,
			input,
		);
		return toPromotedResult(result);
	}

	// -- Selective apply -----------------------------------------------------

	@Post('/projects/:projectId/apply')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:apply')
	@ProjectScope('promotions:apply')
	@ApiSummary("Beta: Apply a selection of a project's workflows and folders")
	@ApiDescription(
		BETA_NOTE +
			"Applies selected changes from the project's Apply branch. The project's name, icon, description and telemetry tags always come from the branch, so a request without workflowIds and folderIds applies only the project. The server imports the selected workflow IDs present on the branch for this project. It removes a selected workflow owned by this project when the branch does not hold it. Duplicate or invalid IDs reject the whole request. Unselected content stays unchanged. A selected workflow or folder is created, or moved within the project to match the branch, together with the folders above it, and those folders take the name on the branch; other folders stay as they are. Optionally send expectedSource with the environmentId, branchName, and full commitSha from the reviewed change preview. Response 409 with status `source-changed` means the source changed since that review and nothing was imported. Optionally send expectedPreviewRevision with the revision of the reviewed Apply preview. Response 409 with status `preview-changed` means this instance changed since that review and nothing was imported. Status `blocked` returns the blockers before import writes: bindings that need setup, conflicts with this instance, and missing dependencies (an entry of `check.missingDependencies` with `blocking: true`, or an entry with `blocking: false` that Continue did not confirm). `check.missingDependencies` lists every credential, variable, data table, sub-workflow and error workflow that the applied workflows use and that is not usable on this instance after the Apply. The group `needs-action` holds what you can resolve, and the group `outside-access` holds what is in a project that you cannot access, or what the branch does not hold in a project (reason `not-on-branch`). Resolve an entry with `blocking: true` before you apply again. To apply without an entry with `blocking: false`, send `confirmMissingDependencies: true` with Continue. Apply never creates a credential of another project. The workflow keeps its reference to the credential. Apply cannot move a selected workflow or a folder of this project between projects. It returns a `moved` conflict in `blocked` with both projects. For a personal project, the conflict gives only the ID. Retain environmentId and git for Continue. Status `applied` includes counts, warnings and `missingDependencies`: the confirmed entries, which are still missing on this instance. Response 200 means that the Apply completed. When it stops with 409 or 422 and `meta.code` is `promotions-not-completed`, `meta.result` has the status and the details. Requires an Apply environment for the project: its own Apply environment, otherwise the instance Apply environment. The importer checks user write permissions. Instance owners and admins can always apply. Project admins and editors can apply into their project. A custom project role with the promotions:apply scope can apply into its project. Another operation on the same environment returns 423.",
	)
	@ApiTags(tags)
	@ApiResponse(200, AppliedResultDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409, { dto: ApplyConflictErrorDto, description: APPLY_409_DESCRIPTION })
	@ApiErrorResponse(422, {
		dto: ApplyUnprocessableErrorDto,
		description: APPLY_422_DESCRIPTION,
	})
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async applyProjectSelection(
		req: PublicApiRequest,
		_res: Response,
		@Param('projectId', projectIdParamSchema) projectId: string,
		@Body input: ApplySelectionDto,
	): Promise<AppliedResult> {
		const result = await (await this.promotionsService()).applyProjectSelection(
			projectId,
			req.user,
			input,
			req.publicApiClient,
			req.ctx,
		);
		return toAppliedResult(result);
	}

	@Post('/projects/:projectId/apply/continue')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:apply')
	@ProjectScope('promotions:apply')
	@ApiSummary('Beta: Continue applying a selection after binding setup')
	@ApiDescription(
		BETA_NOTE +
			"Rechecks the project's Apply source and the current bindings for the selection. Resend the full selection: workflowIds and folderIds. Send the required expectedSource with the environmentId, branchName, and full commitSha from the reviewed Apply result. Optionally send expectedPreviewRevision with the revision of the reviewed Apply preview. Send `confirmDestructiveChanges: true` to also apply destructive data table changes. Send `confirmMissingDependencies: true` to continue without the entries of `check.missingDependencies` that have `blocking: false`. Without it, an Apply that has such an entry returns 422 with status `blocked` and changes nothing. An entry with `blocking: true` stops the Apply with or without the confirmation. Apply never creates a credential of another project. The workflow keeps its reference to the credential, and the credential stays missing. The two confirmations are independent. With expectedPreviewRevision, they cover only what the reviewed preview showed. The server does not keep a session. Response 409 with status `source-changed` or `preview-changed` requires a new Apply review. Response 422 with status `blocked` returns every blocker again, before import writes. Status `applied` includes counts, warnings and `missingDependencies`: the confirmed entries, which are still missing on this instance. Response 200 means that the Apply completed. When it stops with 409 or 422 and `meta.code` is `promotions-not-completed`, `meta.result` has the status and the details. Unselected content stays unchanged. Requires the same Apply environment and permissions as the initial selection apply. The importer checks user write permissions. Another operation on the same environment returns 423.",
	)
	@ApiTags(tags)
	@ApiResponse(200, AppliedResultDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409, { dto: ApplyConflictErrorDto, description: APPLY_409_DESCRIPTION })
	@ApiErrorResponse(422, {
		dto: ApplyUnprocessableErrorDto,
		description: APPLY_422_DESCRIPTION,
	})
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async continueApplyProjectSelection(
		req: PublicApiRequest,
		_res: Response,
		@Param('projectId', projectIdParamSchema) projectId: string,
		@Body input: ContinueApplySelectionDto,
	): Promise<AppliedResult> {
		const result = await (await this.promotionsService()).continueApplyProjectSelection(
			projectId,
			req.user,
			input,
			req.publicApiClient,
			req.ctx,
		);
		return toAppliedResult(result);
	}

	/** The route accepts a key with either scope. The direction decides which one this call needs. */
	private parseDirectionWithKeyScope(req: AuthenticatedRequest, value: string) {
		const direction = parseDirection(value);
		const requiredScope = direction === 'apply' ? 'promotions:apply' : 'promotions:promote';
		if (!(req.tokenGrant?.apiKeyScopes?.includes(requiredScope) ?? false)) {
			throw new ForbiddenError(`The ${direction} direction requires the ${requiredScope} scope`);
		}
		return direction;
	}

	// -- Reviews -------------------------------------------------------------

	@Get('/reviews')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:readReviews')
	@ApiSummary('Beta: List promotion reviews')
	@ApiDescription(
		BETA_NOTE +
			'Returns the promotion reviews that the Inbox of the key owner shows. Instance owners and admins see all reviews. Other users see the reviews of the projects where their project role can read reviews, through the project admin or project editor role, or through a custom project role with the promotions:readReviews scope. Only instance owners and admins see a review of a whole-instance promotion. `state` selects the open or the closed reviews, as the Inbox tabs do. The list starts with the newest activity. The first page reads all open reviews from the Git host and records their new states. The next pages read only their own reviews and record no state, so paging does not move a review. An approval or a close between two pages can still move a review. `title`, `webUrl`, `headCommitSha` and `hasConflicts` come from the Git host. `remoteError` tells why they are missing. Returns 403 when the instance does not use promotion reviews.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionReviewListPublicDto)
	@ApiErrorResponse(503)
	async getPromotionReviews(
		req: AuthenticatedRequest,
		_res: Response,
		@Query query: ListPromotionReviewsQueryDto,
	): Promise<PromotionReviewListPublicDto> {
		return await (await this.reviewsService()).listPage(req.user, query);
	}

	@Get('/reviews/:promotionReviewId')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:readReviews')
	@ApiSummary('Beta: Retrieve a promotion review')
	@ApiDescription(
		BETA_NOTE +
			'Returns one promotion review with the same fields as the list. Reads the merge request from the Git host now. Returns 404 when the Inbox of the key owner does not show the review.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotionReviewPublicDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async getPromotionReview(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionReviewId', promotionReviewIdParamSchema) promotionReviewId: string,
	): Promise<PromotionReviewPublicDto> {
		return await (await this.reviewsService()).getForUser(req.user, promotionReviewId);
	}

	// -- Module access -------------------------------------------------------

	private assertModuleActive() {
		if (!this.moduleRegistry.isActive('promotions')) {
			throw new ServiceUnavailableError('Promotions module is not enabled');
		}
	}

	private async settingsService() {
		this.assertModuleActive();
		const { PromotionSettingsService } = await import(
			'@/modules/promotions.ee/promotion-settings.service.js'
		);
		return Container.get(PromotionSettingsService);
	}

	private async providersService() {
		this.assertModuleActive();
		const { PromotionProvidersService } = await import(
			'@/modules/promotions.ee/promotion-providers.service.js'
		);
		return Container.get(PromotionProvidersService);
	}

	private async environmentsService() {
		this.assertModuleActive();
		const { PromotionEnvironmentsService } = await import(
			'@/modules/promotions.ee/promotion-environments.service.js'
		);
		return Container.get(PromotionEnvironmentsService);
	}

	private async promotionsService() {
		this.assertModuleActive();
		const { PromotionsService } = await import('@/modules/promotions.ee/promotions.service.js');
		return Container.get(PromotionsService);
	}

	private async reviewsService() {
		this.assertModuleActive();
		const { PromotionReviewInboxService } = await import(
			'@/modules/promotions.ee/promotion-review-inbox.service.js'
		);
		return Container.get(PromotionReviewInboxService);
	}

	private async changeService() {
		this.assertModuleActive();
		const { PromotionChangeService } = await import(
			'@/modules/promotions.ee/promotion-change.service.js'
		);
		return Container.get(PromotionChangeService);
	}

	private resolvePage(query: { cursor?: string; limit: number }) {
		const page = resolveOffsetPagination(query);
		if (!query.cursor) return page;
		// A cursor is unsigned base64 the client can forge, so recheck the bounds the
		// raw query params already enforce.
		if (
			!Number.isInteger(page.offset) ||
			page.offset < 0 ||
			!Number.isInteger(page.limit) ||
			page.limit < 1
		) {
			throw new BadRequestError('An invalid cursor was provided');
		}
		return { offset: page.offset, limit: Math.min(page.limit, MAX_ITEMS_PER_PAGE) };
	}

	private resolveDiscoveryPage(query: { cursor?: string; limit: number }) {
		const page = this.resolvePage(query);
		const limit = Math.min(page.limit, MAX_PROMOTION_DISCOVERY_ITEMS_PER_PAGE);
		// GitLab uses page numbers, so the offset must start a complete page.
		if (
			!Number.isSafeInteger(page.offset) ||
			(query.cursor && page.limit > MAX_PROMOTION_DISCOVERY_ITEMS_PER_PAGE) ||
			page.offset % limit !== 0
		) {
			throw new BadRequestError('An invalid cursor was provided');
		}
		return { offset: page.offset, limit };
	}
}

/** An unknown direction addresses nothing, so it is a 404 rather than a 400. */
function parseDirection(value: string): PromotionDirection {
	const parsed = promotionDirectionSchema.safeParse(value);
	if (!parsed.success) throw new NotFoundError(`Unknown promotion direction: ${value}`);
	return parsed.data;
}
