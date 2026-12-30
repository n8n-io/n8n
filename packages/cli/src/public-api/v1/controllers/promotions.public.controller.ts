import {
	ApplyPackageDto,
	ApplyPackageResultDto,
	ApplySelectionDto,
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
	PromotePackageDto,
	PromotePackageResultDto,
	PromoteSelectionRequestDto,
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

const tags = ['Promotions'];

/** Promotions is a preview feature, so every endpoint carries the Beta note of the n8n packages API. */
const BETA_NOTE = '**Beta** — Breaking changes are possible before the next major release.';

const REVIEW_NOTE =
	'When reviews are on, GitLab opens a merge request if the instance or environment requires approval. Generic Git always pushes to the base branch.';

const PAGING_NOTE =
	'GitLab returns up to 100 results per page. Follow `nextCursor` even on short pages. If the response is too large, retry with a smaller `limit` and no cursor.';

const BUSY_NOTE =
	'HTTP 423 means another operation is running on the environment. Retry when it finishes.';

const REMOVAL_NOTE =
	'For Promote, close any open reviews that include the linked project first. n8n pushes a commit that removes the project from the base branch. The provider needs push access. If the host rejects the push, the operation still succeeds. Check `warnings` and remove any remaining files manually. Other Git errors stop the operation. If the push succeeds but the operation fails, retry the request.';

const PROMOTE_NOTE =
	'Check `status`. For `preview-changed`, review the changes again. For `missing-dependencies`, review `missingDependencies` and set `confirmMissingDependencies` to push without them. Only `promoted` means n8n pushed changes. See `counts` and `git.branchName` for the result.';

const APPLY_NOTE =
	"To apply only what you reviewed, send `expectedSource` with the environment ID, branch name, and full commit SHA. Send the preview's `revision` as `expectedPreviewRevision`.\n\n" +
	'Check `status`. For `source-changed` or `preview-changed`, get a new preview. For `blocked`, inspect `check` for missing dependencies, permissions, and conflicts. Keep `environmentId` and `git` for the continue request. Only `applied` includes counts.';

const CONTINUE_NOTE =
	'Send `expectedSource` with `environmentId`, `branchName`, and the full `commitSha` from the blocked result. Include `expectedPreviewRevision` to limit confirmations to the reviewed changes.\n\n' +
	"Resolve all dependencies marked `blocking: true`. To proceed without the others, set `confirmMissingDependencies`. You can't publish affected workflows until the dependencies are available.\n\n" +
	'If `status` is `source-changed` or `preview-changed`, get a new preview. For `blocked`, see `check` for remaining issues. Only `applied` includes counts.';

const DETAILS_NOTE =
	'Send `commitSha` and up to 50 resource keys from the preview to compare the branch at that commit with the current instance. If `revision` differs, the resource changed since the preview.\n\n' +
	"`missingKeys` lists unavailable resources, including credentials you can't read. Only users who can update a credential see its expressions and settings. If you can't read a data table, its local content is `null` and `columnsHidden` is `true`.";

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
	@ApiSummary('Beta: Get promotion settings')
	@ApiDescription(
		BETA_NOTE +
			"\n\nSee whether reviews and project environments are on and when promotions need approval. Instance owners and admins can always approve. Project admins and editors can approve reviews for their projects if they didn't contribute to the promotion.",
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
	@ApiSummary('Beta: Update promotion settings')
	@ApiDescription(
		BETA_NOTE +
			'\n\nSend only the settings you want to change. Turning reviews off sends all promotions directly to the base branch. ' +
			REVIEW_NOTE +
			'\n\nDelete all project environments before turning them off. Otherwise, n8n returns HTTP 409 and saves nothing.',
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
			'\n\nFor GitLab, n8n checks API access before saving the provider and uses `n8n` as the Git username. For Git with a token, supply `auth.username`. For SSH, add the returned public key to the repository as a deploy key.',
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
	@ApiDescription(BETA_NOTE + '\n\nGet a provider by ID to see its configuration.')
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
	@ApiSummary('Beta: Get a promotion provider')
	@ApiDescription(BETA_NOTE + '\n\nReturns the public configuration without secrets.')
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
			"\n\nInclude `auth` to replace credentials for every environment that uses this provider. You can't change the authentication method. Changing the GitLab API destination also requires `auth`. n8n verifies the new credentials and host settings before saving.\n\n" +
			'If the provider changed during the update (HTTP 409), reload it and retry. Wait for active operations to finish before changing the base URL (HTTP 423).',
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
	@ApiDescription(BETA_NOTE + '\n\nRemove this provider from all environments first.')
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
	@ApiSummary('Beta: List GitLab repositories')
	@ApiDescription(
		BETA_NOTE +
			'\n\nLists repositories where the token owner has at least the Developer role. Promotions also require write access to the branch. Use `remoteUrl` to configure an environment.\n\n' +
			'Search matches names and namespaces by relevance. Without a search, results follow repository ID order. ' +
			PAGING_NOTE,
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
	@ApiSummary('Beta: List GitLab branches')
	@ApiDescription(
		BETA_NOTE +
			'\n\nUse the URL-encoded `fullPath` or `remote.repositoryPath` as `repositoryId`. You can also use the GitLab project ID. The response identifies the default branch.\n\n' +
			PAGING_NOTE,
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
			"\n\nChoose an existing provider and supply settings for one direction. GitLab environments use the provider's base URL and the repository path. Generic Git stores the full remote URL.\n\n" +
			'The instance can have one environment per direction. For `scope=projects`, enable project environments first and use a dedicated provider. A shared provider returns HTTP 409.',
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
			'\n\nFilter by `scope` and `direction`, or use `providerId` to see which environments a provider change would affect. Each result includes linked team projects.',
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
	@ApiSummary('Beta: Get a promotion environment')
	@ApiDescription(BETA_NOTE + '\n\nIncludes the provider summary and local checkout status.')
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
			'\n\nChange the name, provider, remote, or settings. Direction and scope are fixed. Send the full `remote` or `settings` object to replace it. Promote settings require `createBranchOnPromotion`.\n\n' +
			'Changing the repository or provider type closes reviews in n8n. The merge requests stay open on the Git host.\n\n' +
			"If the provider changed during the update, reload and retry (HTTP 409). Project environments can't share a provider (HTTP 409). Wait for active operations to finish before changing the remote, provider, or branch (HTTP 423).",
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
			'\n\nRemoves project links and the local checkout. If no other environment uses the provider, n8n also deletes the provider and its credentials. Reviews close in n8n. Merge requests stay open on the Git host.\n\n' +
			REMOVAL_NOTE +
			'\n\n' +
			BUSY_NOTE,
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
	@ApiSummary('Beta: Connect a promotion environment')
	@ApiDescription(
		BETA_NOTE +
			'\n\nClones the configured branch on this instance. This step is optional and safe to repeat. Other operations connect automatically.\n\n' +
			BUSY_NOTE,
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
	@ApiSummary('Beta: Disconnect a promotion environment')
	@ApiDescription(
		BETA_NOTE +
			'\n\nRemoves the local checkout and asks other main instances to remove theirs. The environment, credentials, and trusted SSH host keys stay in place.\n\n' +
			BUSY_NOTE,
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
	@ApiDescription(BETA_NOTE)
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
	@ApiSummary('Beta: List missing projects on the Apply branch')
	@ApiDescription(
		BETA_NOTE +
			'\n\nReturns team projects whose IDs are missing on this instance. A personal project with the same ID counts as a match. If the branch has no package, `git` is `null`.\n\n' +
			'Use `POST /projects` with the returned ID and project details to create each empty project. You become its admin. For a project environment, link the project before applying changes.',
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
	@ApiSummary('Beta: List team projects on the Apply branch')
	@ApiDescription(
		BETA_NOTE +
			'\n\n`missing` means no project on this instance has that ID. Create it with `POST /projects` before linking it. A project environment can link only to a package with exactly one project. If the branch has no package, `git` is `null`.',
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
	@ApiSummary('Beta: Link a team project to a promotion environment')
	@ApiDescription(
		BETA_NOTE +
			'\n\nChoose an unlinked project environment. Each project can have one environment per direction. Other directions use the instance default.\n\n' +
			'**Apply** requires a branch that contains only this project. Linking leaves Git unchanged.\n\n' +
			'**Promote** removes the project from the default repository, if present. Close any open reviews for that project first. n8n pushes the removal directly to the default base branch without approval. The provider needs push access. If the host rejects the push, n8n saves the link and returns `warnings`. The next default promotion includes the removal. Other Git errors stop the link. If the push succeeds but the link fails, retry the request.\n\n' +
			'Wait for operations on either environment to finish (HTTP 423).',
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
	@ApiSummary('Beta: Unlink a team project from a promotion environment')
	@ApiDescription(
		BETA_NOTE +
			'\n\nThe project returns to the default environment for this direction. Unlinking an Apply environment leaves Git unchanged.\n\n' +
			REMOVAL_NOTE +
			'\n\nProject environments must be on and you need `project:update`. If the project has no link, the request succeeds. A link to a different environment in this direction returns HTTP 409. ' +
			BUSY_NOTE,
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
	@ApiSummary('Beta: Promote team projects to Git')
	@ApiDescription(
		BETA_NOTE +
			'\n\nInstance owners and admins can push team projects to the instance Promote environment. Projects with their own Promote environment and personal projects are excluded. n8n rejects workflows moved to personal projects and workflows or folders moved between team projects while the original project still exists.\n\n' +
			REVIEW_NOTE +
			'\n\nTo stop if missing dependencies or warnings change, send the `revision` from `getPromoteCheck` as `expectedPreviewRevision`.\n\n' +
			PROMOTE_NOTE +
			'\n\n' +
			BUSY_NOTE,
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotePackageResultDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async promotePackage(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('promotionEnvironmentId', promotionEnvironmentIdParamSchema)
		promotionEnvironmentId: string,
		@Body input: PromotePackageDto,
	): Promise<PromotePackageResultDto> {
		return await (await this.promotionsService()).promote(promotionEnvironmentId, req.user, input);
	}

	@Get('/environments/:promotionEnvironmentId/promote/check')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:promote')
	@GlobalScope('promotions:promote')
	@ApiSummary('Beta: Check dependencies before promoting team projects')
	@ApiDescription(
		BETA_NOTE +
			'\n\nPreview dependencies that would be missing from the branch. This check skips projects with their own Promote environment. Use IDs for workflow and data table references so n8n can check them.\n\n' +
			'`missingDependencies` lists credentials, sub-workflows, and error workflows from excluded projects. Review these before setting `confirmMissingDependencies`. `warnings` lists missing references and inaccessible data tables. Warnings need no confirmation.\n\n' +
			'Use `consumers` to find affected workflows. Send `revision` as `expectedPreviewRevision` to stop the promotion if either list changes.',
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
			'\n\nInstance owners and admins can update team projects from the latest commit on the instance Apply branch. Projects with their own Apply environment are excluded.\n\n' +
			'This can remove workflows and folders missing from the branch. Deleting entire projects requires confirmation. Existing variable values, including empty strings, stay unchanged. n8n checks project permissions and blocks moves between projects.\n\n' +
			APPLY_NOTE +
			'\n\n' +
			BUSY_NOTE,
	)
	@ApiTags(tags)
	@ApiResponse(200, ApplyPackageResultDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(422)
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async applyPackage(
		req: PublicApiRequest,
		_res: Response,
		@Param('promotionEnvironmentId', promotionEnvironmentIdParamSchema)
		promotionEnvironmentId: string,
		@Body input: ApplyPackageDto,
	): Promise<ApplyPackageResultDto> {
		return await (await this.promotionsService()).apply(
			promotionEnvironmentId,
			req.user,
			input,
			req.publicApiClient,
			req.ctx,
		);
	}

	@Post('/environments/:promotionEnvironmentId/apply/continue')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:apply')
	@GlobalScope('promotions:apply')
	@ApiSummary('Beta: Continue a blocked instance Apply')
	@ApiDescription(
		BETA_NOTE +
			'\n\nWith `confirmDestructiveChanges`, n8n deletes team projects missing from the branch and all their contents. Projects with their own Apply environment are excluded. Without `expectedPreviewRevision`, n8n can also delete projects created since your review. Removing columns or changing their type deletes all values in them.\n\n' +
			CONTINUE_NOTE +
			'\n\n' +
			BUSY_NOTE,
	)
	@ApiTags(tags)
	@ApiResponse(200, ApplyPackageResultDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(422)
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async continueApplyPackage(
		req: PublicApiRequest,
		_res: Response,
		@Param('promotionEnvironmentId', promotionEnvironmentIdParamSchema)
		promotionEnvironmentId: string,
		@Body input: ContinueApplyPackageDto,
	): Promise<ApplyPackageResultDto> {
		return await (await this.promotionsService()).continueApply(
			promotionEnvironmentId,
			req.user,
			input,
			req.publicApiClient,
			req.ctx,
		);
	}

	// -- Change preview ------------------------------------------------------

	@Get('/environments/:promotionEnvironmentId/changes')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:apply')
	@GlobalScope('promotions:apply')
	@ApiSummary('Beta: Preview changes to the instance before applying')
	@ApiDescription(
		BETA_NOTE +
			'\n\nInstance owners and admins can review changes from the latest commit. Projects with their own Apply environment are excluded. The preview marks missing team projects and all their contents as `deleted`. It also shows workflows and folders that would disappear from retained projects.\n\n' +
			'Review `check` for conflicts and missing dependencies. Project deletions require `confirmDestructiveChanges` on the continue request. Use `revision` and `commitSha` to apply only what you reviewed.',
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
	@ApiSummary('Beta: Compare resources in the instance Apply preview')
	@ApiDescription(
		BETA_NOTE +
			'\n\n' +
			DETAILS_NOTE +
			'\n\nVariable values require `variable:list`. Otherwise, `valueHidden` is `true`.',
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
	@ApiSummary('Beta: Preview project changes for Promote or Apply')
	@ApiDescription(
		BETA_NOTE +
			"\n\nCompare a team project with its environment's branch. Use `promote` to preview changes to Git or `apply` to preview changes to this instance. Your API key and role need `promotions:promote` or `promotions:apply` for the chosen direction.\n\n" +
			'Choose workflows, folders, and credentials marked `selectable`. The project details are always included. Check `dependencies` to see which resources come with each workflow. Use `consumers` to filter project-wide issues to your selection.\n\n' +
			'**Promote** — Check `blocker` for an open review. Move workflows marked `movedToProject` or `movedFromProject` back before promoting. Confirm missing dependencies before pushing. Warnings require no confirmation.\n\n' +
			"**Apply** — Review `check` for conflicts and missing dependencies. A dependency's `condition` tells you whether selecting a workflow causes or resolves the issue.\n\n" +
			'Send `revision` as `expectedPreviewRevision` to proceed only if the preview stays the same.',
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
	@ApiSummary('Beta: Compare resources in a project preview')
	@ApiDescription(
		BETA_NOTE +
			'\n\n' +
			DETAILS_NOTE +
			'\n\nApply shows variable values and lists only local variables you can read. Promote hides values unless you have `variable:list`. Use the same permissions as for the preview.',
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
	@ApiSummary('Beta: Promote selected workflows, folders, and credentials')
	@ApiDescription(
		BETA_NOTE +
			"\n\nPush the selected changes to the project's Promote branch or the instance default. n8n always pushes project details, even if you omit all three ID lists. Selected folders include their parents. Credentials must belong to this project. Secret values stay on the instance.\n\n" +
			'Archived workflows stay archived. Selecting a deleted workflow removes it from the branch. Move workflows back to their original project before promoting them. If the branch already matches the selection, n8n returns HTTP 400 with `Nothing to promote`.\n\n' +
			REVIEW_NOTE +
			'\n\nTo promote only what you reviewed, call `getPromotionChanges` with `direction=promote`. Send its `revision` as `expectedPreviewRevision`.\n\n' +
			PROMOTE_NOTE +
			'\n\n' +
			BUSY_NOTE,
	)
	@ApiTags(tags)
	@ApiResponse(200, PromotePackageResultDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async promoteProjectSelection(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('projectId', projectIdParamSchema) projectId: string,
		@Body input: PromoteSelectionRequestDto,
	): Promise<PromotePackageResultDto> {
		return await (await this.promotionsService()).promoteProjectSelection(
			projectId,
			req.user,
			input,
		);
	}

	// -- Selective apply -----------------------------------------------------

	@Post('/projects/:projectId/apply')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:apply')
	@ProjectScope('promotions:apply')
	@ApiSummary('Beta: Apply selected workflows, folders, and credentials')
	@ApiDescription(
		BETA_NOTE +
			"\n\nImport from the project's Apply branch or the instance default. n8n always updates project details, even if you omit all three ID lists.\n\n" +
			'Selecting a workflow missing from the branch removes it from the project. Selected workflows and folders include their parent folders. n8n blocks moves between projects. Selected credentials must already exist in the project. Their secrets and settings stay unchanged.\n\n' +
			APPLY_NOTE +
			'\n\n' +
			BUSY_NOTE,
	)
	@ApiTags(tags)
	@ApiResponse(200, ApplyPackageResultDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(422)
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async applyProjectSelection(
		req: PublicApiRequest,
		_res: Response,
		@Param('projectId', projectIdParamSchema) projectId: string,
		@Body input: ApplySelectionDto,
	): Promise<ApplyPackageResultDto> {
		return await (await this.promotionsService()).applyProjectSelection(
			projectId,
			req.user,
			input,
			req.publicApiClient,
			req.ctx,
		);
	}

	@Post('/projects/:projectId/apply/continue')
	@Licensed(LICENSE_FEATURES.PROMOTIONS)
	@ApiKeyScope('promotions:apply')
	@ProjectScope('promotions:apply')
	@ApiSummary('Beta: Continue applying selected project changes')
	@ApiDescription(
		BETA_NOTE +
			'\n\nResend the same `workflowIds`, `folderIds`, and `credentialIds`. Set `confirmDestructiveChanges` only if you accept the loss of values in removed or retyped columns.\n\n' +
			CONTINUE_NOTE +
			'\n\n' +
			BUSY_NOTE,
	)
	@ApiTags(tags)
	@ApiResponse(200, ApplyPackageResultDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(422)
	@ApiErrorResponse(423)
	@ApiErrorResponse(503)
	async continueApplyProjectSelection(
		req: PublicApiRequest,
		_res: Response,
		@Param('projectId', projectIdParamSchema) projectId: string,
		@Body input: ContinueApplySelectionDto,
	): Promise<ApplyPackageResultDto> {
		return await (await this.promotionsService()).continueApplyProjectSelection(
			projectId,
			req.user,
			input,
			req.publicApiClient,
			req.ctx,
		);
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
			'\n\nLists reviews in your Inbox by most recent activity. Filter by `state` for open or closed reviews. Instance owners and admins see all reviews. Other users see reviews for projects where they have `promotions:readReviews`.\n\n' +
			'The first page refreshes open reviews from the Git host. Later pages can shift if reviews change. Check `remoteError` if merge request details are missing. If reviews are off, n8n returns HTTP 403.',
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
	@ApiSummary('Beta: Get a promotion review')
	@ApiDescription(
		BETA_NOTE +
			"\n\nFetches the latest merge request details from the Git host. Returns HTTP 404 if the review isn't in your Inbox.",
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
