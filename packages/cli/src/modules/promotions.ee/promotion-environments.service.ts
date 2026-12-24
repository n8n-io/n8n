import type {
	CreatePromotionEnvironmentDto,
	PromotionEnvironmentRemote,
	PromotionDirection,
	PromotionEnvironmentCheckout,
	PromotionEnvironmentProjectListPublicDto,
	PromotionEnvironmentProjectPublicDto,
	PromotionEnvironmentPublicDto,
	PromotionEnvironmentScope,
	PromotionEnvironmentSettings,
	PromotionEnvironmentSummary,
	PromotionEnvironmentWarningsPublicDto,
	UpdatePromotionEnvironmentDto,
} from '@n8n/api-types';
import { isPromotionGitHostType } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { EventService, loginOf } from '@n8n/backend-services';
import {
	ProjectRepository,
	TransactionRunner,
	type OperationContext,
	type Project,
	type User,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { isDeepStrictEqual } from 'node:util';

import {
	BadRequestError,
	ConflictError,
	ForbiddenError,
	InternalServerError,
	NotFoundError,
	ServiceUnavailableError,
} from '@n8n/errors';
import { userHasScopes } from '@/permissions.ee/check-access';

import type { PromotionEnvironment } from './database/entities/promotion-environment.entity';
import type { NamedRef } from './promotion-commit-message';
import type { PromotionProvider } from './database/entities/promotion-provider.entity';
import { PromotionEnvironmentProjectRepository } from './database/repositories/promotion-environment-project.repository';
import {
	PromotionEnvironmentRepository,
	type PromotionEnvironmentFilter,
} from './database/repositories/promotion-environment.repository';
import { PromotionReviewRepository } from './database/repositories/promotion-review.repository';
import { resolveStoredConfig } from './promotion-config-settings';
import {
	repositoryIdentity,
	resolvePromotionGitRemote,
	resolvePromotionRemote,
	storePromotionRemote,
	type PromotionStoredEnvironmentRemote,
} from './git-hosts/git-host-remote';
import {
	assertProjectEnvironmentsAvailable,
	projectEnvironmentsUnavailableError,
} from './project-environments-flag';
import { PromotionCheckoutCleanupService } from './promotion-checkout-cleanup.service';
import { mapPromotionConflicts } from './promotion-conflicts';
import {
	PromotionEnvironmentLockService,
	PromotionLockLostError,
	throwIfLockLost,
} from './promotion-environment-lock.service';
import { PromotionProjectHasOpenReviewsError } from './promotion-project-has-open-reviews.error';
import { PromotionProvidersService } from './promotion-providers.service';
import { PromotionReviewGateService } from './promotion-review-gate.service';
import { PromotionSettingsService } from './promotion-settings.service';
import { PromotionWorkingDirectoryService } from './promotion-working-directory.service';
import { PromotionsGitService } from './promotions-git.service';
import { PromotionsService, type ProjectLeaveOutcome } from './promotions.service';
import { buildCacheDescriptor, checkoutBranchName } from './promotions-git.utils';
import type {
	PromotionOperationInput,
	PromotionReviewCloseReason,
	ResolvedPromotionConfig,
} from './promotions.types';

const AFTER_PUSHED_REMOVAL = {
	unlink: {
		lockLost:
			"n8n removed the project from the repository of this Promote environment, but didn't remove it from the environment, because it couldn't confirm that no other operation is running. Remove the project again.",
		failed:
			"n8n pushed the commit that removes the project from the repository of this Promote environment, but couldn't remove it from the environment. Remove the project again.",
	},
	delete: {
		lockLost:
			"n8n removed the project from the repository of this Promote environment, but didn't remove the environment, because it couldn't confirm that no other operation is running. Remove the environment again.",
		failed:
			"n8n pushed the commit that removes the project from the repository of this Promote environment, but couldn't remove the environment. Remove the environment again.",
	},
};

type ManageProjectLinkOptions = {
	user: User;
	environmentId: string;
	projectId: string;
};

type ReviewTarget = {
	provider: Pick<PromotionProvider, 'type'>;
	remote: PromotionStoredEnvironmentRemote;
};

/**
 * Open reviews stay on the repository they were opened in. A new provider type or a new
 * repository leaves them behind. A new base URL alone does not, because it can name the
 * same host.
 */
function invalidatesOpenReviews(current: ReviewTarget, next: ReviewTarget): boolean {
	if (current.provider.type !== next.provider.type) return true;
	return repositoryIdentity(current.remote) !== repositoryIdentity(next.remote);
}

/**
 * Names the repository in audit events. The remote URL check rejects a username
 * and password, but not a query string. A query string can carry a token, so
 * this removes it.
 */
function repositoryForEvents(remote: PromotionStoredEnvironmentRemote): string {
	if ('repositoryPath' in remote) return remote.repositoryPath;
	// Cut the string instead of parsing it: SCP-style remotes are not URLs.
	return remote.remoteUrl.split(/[?#]/, 1)[0];
}

/**
 * Owns environments and their project links. Provider credentials belong to
 * {@link PromotionProvidersService}, so nothing here accepts or returns them.
 */
@Service()
export class PromotionEnvironmentsService {
	constructor(
		private readonly environmentRepository: PromotionEnvironmentRepository,
		private readonly linkRepository: PromotionEnvironmentProjectRepository,
		private readonly projectRepository: ProjectRepository,
		private readonly providersService: PromotionProvidersService,
		private readonly gitService: PromotionsGitService,
		private readonly workingDirectory: PromotionWorkingDirectoryService,
		private readonly checkoutCleanup: PromotionCheckoutCleanupService,
		private readonly environmentLock: PromotionEnvironmentLockService,
		private readonly reviewRepository: PromotionReviewRepository,
		private readonly txRunner: TransactionRunner,
		private readonly logger: Logger,
		private readonly eventService: EventService,
		private readonly settingsService: PromotionSettingsService,
		private readonly promotionsService: PromotionsService,
		private readonly reviewGate: PromotionReviewGateService,
	) {
		this.logger = this.logger.scoped('promotions');
	}

	async create(
		input: CreatePromotionEnvironmentDto,
		actor: User,
		ctx: OperationContext = {},
	): Promise<PromotionEnvironmentPublicDto> {
		if (input.scope === 'projects') assertProjectEnvironmentsAvailable();
		const provider = await this.providersService.getEntity(input.providerId);
		this.gitService.validateRemoteUrl(input.remote.remoteUrl, provider.authType);
		const remote = storePromotionRemote(provider, input.remote);
		const settings = await this.checkSettings(input.direction, input.settings);

		const environment = await mapPromotionConflicts(
			async () =>
				await this.txRunner.run(ctx, async (trxCtx) => {
					if (
						input.scope === 'projects' &&
						!(await this.settingsService.isProjectEnvironmentsEnabled(trxCtx))
					) {
						throw new ForbiddenError('Project environments are turned off on this instance');
					}
					await this.assertProviderAvailable(provider.id, input.scope, trxCtx);
					return await this.environmentRepository.insertEnvironment(
						{
							name: input.name,
							scope: input.scope,
							providerId: input.providerId,
							remote,
							direction: input.direction,
							settings,
						},
						trxCtx,
					);
				}),
		);

		this.eventService.emit('promotion-environment-created', {
			user: actor,
			environmentId: environment.id,
			environmentName: input.name,
			providerId: provider.id,
			providerName: provider.name,
			providerType: provider.type,
			repository: repositoryForEvents(remote),
			direction: input.direction,
			environmentScope: input.scope,
			...('createBranchOnPromotion' in settings && {
				createBranchOnPromotion: settings.createBranchOnPromotion,
			}),
			...loginOf(ctx),
		});

		return await this.toPublic(Object.assign(environment, { provider }));
	}

	async findOne(id: string): Promise<PromotionEnvironmentPublicDto> {
		return await this.toPublic(await this.getEntity(id));
	}

	/** Leaves out environments whose stored settings this version cannot read. */
	async list(offset: number, limit: number, filter: PromotionEnvironmentFilter) {
		const { data, count } = await this.environmentRepository.listEnvironments(
			{ offset, limit, filter },
			{},
		);
		const projects = await this.linkedProjectsByEnvironment(data);
		return {
			count,
			data: data.flatMap((environment) => {
				const resolved = resolveStoredConfig(environment);
				return resolved
					? [this.toSummary(environment, resolved, projects.get(environment.id) ?? [])]
					: [];
			}),
		};
	}

	/**
	 * Direction and scope cannot change. A settings write replaces the whole
	 * settings object and must match the stored direction. A new provider type or
	 * repository closes the open reviews, because they stay on the old target.
	 */
	async update(
		id: string,
		input: UpdatePromotionEnvironmentDto,
		actor: User,
		ctx: OperationContext = {},
	): Promise<PromotionEnvironmentPublicDto> {
		const current = await this.getEntity(id);

		// A new provider may accept different remote URL forms, so recheck the remote
		// on every reassignment, even when the remote itself did not change.
		const provider = input.providerId
			? await this.providersService.getEntity(input.providerId)
			: current.provider;
		const requested: PromotionEnvironmentRemote =
			input.remote ?? resolvePromotionRemote(current.provider, current.remote);
		this.gitService.validateRemoteUrl(requested.remoteUrl, provider.authType);
		const changesRemote = input.remote !== undefined || provider.id !== current.providerId;
		const remote =
			input.remote === undefined &&
			isPromotionGitHostType(provider.type) &&
			'repositoryPath' in current.remote
				? current.remote
				: changesRemote
					? storePromotionRemote(provider, requested)
					: current.remote;
		const settings =
			input.settings && (await this.checkSettings(current.direction, input.settings));

		// Decide before the write, so only an update that changes the checkout takes the
		// environment lock. Compare values: a request can send the current remote again.
		const changesCheckout =
			(changesRemote && !isDeepStrictEqual(remote, current.remote)) ||
			provider.id !== current.providerId ||
			(settings !== undefined && this.changesCheckoutBranch(current, settings));

		const updateRows = async () =>
			await this.txRunner.run({}, async (trxCtx) => {
				if (provider.id !== current.providerId) {
					await this.assertProviderAvailable(provider.id, current.scope, trxCtx);
				}
				const updated = await this.environmentRepository.updateEnvironment(
					id,
					current.providerId,
					{
						...(input.name !== undefined && { name: input.name }),
						...(changesRemote && { remote }),
						...(input.providerId !== undefined && { providerId: input.providerId }),
						...(settings && { settings }),
					},
					trxCtx,
				);
				if (!updated) {
					throw new ConflictError(
						'The environment changed during the update. Reload it and try again.',
					);
				}
				if (!invalidatesOpenReviews(current, { provider, remote })) return 0;
				return await this.reviewRepository.closeOpenByEnvironmentId(id, new Date(), trxCtx);
			});
		const closed = changesCheckout
			? await this.checkoutCleanup.changeCheckoutSettings(id, updateRows)
			: await updateRows();
		this.logClosedReviews(id, closed, 'environment_target_changed');
		const changedFields = [
			...(input.name !== undefined ? ['name' as const] : []),
			...(input.remote !== undefined ? ['remote' as const] : []),
			...(input.providerId !== undefined && input.providerId !== current.providerId
				? ['provider' as const]
				: []),
			...(input.settings !== undefined ? ['settings' as const] : []),
		];
		if (changedFields.length > 0) {
			this.eventService.emit('promotion-environment-updated', {
				user: actor,
				environmentId: id,
				environmentName: input.name ?? current.name,
				providerId: provider.id,
				providerName: provider.name,
				repository: repositoryForEvents(remote),
				direction: current.direction,
				environmentScope: current.scope,
				changedFields,
				...loginOf(ctx),
			});
		}
		return await this.findOne(id);
	}

	/**
	 * Cascades to this environment's project links and closes its open reviews. Deletes
	 * the provider too, unless another environment uses it.
	 */
	async delete(
		id: string,
		actor: User,
		ctx: OperationContext = {},
	): Promise<PromotionEnvironmentWarningsPublicDto> {
		const {
			id: environmentId,
			name,
			provider,
			remote,
			direction,
			scope,
		} = await this.getEntity(id);
		const { closed, deleted, providerDeleted, projectIds, removal } =
			await this.checkoutCleanup.deleteEnvironment(environmentId, async (signal) => {
				const removal =
					direction === 'promote'
						? await this.removeLinkedProjectsFromRepository(environmentId, name, actor, signal)
						: {};
				const rows = await this.afterRemoval(
					removal,
					AFTER_PUSHED_REMOVAL.delete,
					{ environmentId, userId: actor.id },
					signal,
					async () => await this.deleteEnvironmentRows(environmentId, provider.id),
				);
				return { ...rows, removal };
			});
		this.logClosedReviews(environmentId, closed, 'environment_deleted');
		if (deleted) {
			this.eventService.emit('promotion-environment-deleted', {
				user: actor,
				environmentId,
				environmentName: name,
				providerId: provider.id,
				providerName: provider.name,
				repository: repositoryForEvents(remote),
				direction,
				environmentScope: scope,
				...loginOf(ctx),
			});
			for (const projectId of projectIds) {
				this.eventService.emit('promotion-environment-project-unlinked', {
					user: actor,
					environmentId,
					environmentName: name,
					direction,
					projectId,
					...(removal.commitSha && { commitSha: removal.commitSha }),
					...loginOf(ctx),
				});
			}
			if (providerDeleted) this.providersService.emitDeleted(provider, actor, ctx);
		}
		return removal.warnings ? { warnings: removal.warnings } : {};
	}

	async listProjects(id: string): Promise<PromotionEnvironmentProjectListPublicDto> {
		await this.getEntity(id);
		return { projectIds: await this.linkRepository.findProjectIdsByEnvironment(id) };
	}

	async addProject(
		{ user, environmentId, projectId }: ManageProjectLinkOptions,
		ctx: OperationContext = {},
	): Promise<PromotionEnvironmentProjectPublicDto> {
		if (!(await this.settingsService.isProjectEnvironmentsEnabled())) {
			throw projectEnvironmentsUnavailableError();
		}
		const environment = await this.getEntity(environmentId);
		this.assertLinkableScope(environment.scope);
		await this.assertProjectAccess(user, projectId);
		const project = await this.getTeamProject(projectId);
		const { direction } = environment;

		const existing = await this.linkRepository.findForProject(projectId, direction);
		if (existing?.environmentId === environmentId) return { projectId, environmentId };
		if (existing) {
			throw new ConflictError(`This project already has a ${direction} promotion environment`);
		}
		await this.assertNoOtherProject(environmentId, projectId);

		const {
			result: saved,
			removal,
			warnings,
		} = await this.saveLinkUnderTargetLock(environment, project, user);

		if (saved.created) {
			this.eventService.emit('promotion-environment-project-linked', {
				user,
				environmentId,
				environmentName: environment.name,
				direction,
				projectId,
				...(removal && {
					instanceEnvironmentId: removal.instanceEnvironmentId,
					commitSha: removal.commitSha,
				}),
				...loginOf(ctx),
			});
		}
		return {
			projectId: saved.link.projectId,
			environmentId: saved.link.environmentId,
			...(warnings && { warnings }),
		};
	}

	private async saveLinkUnderTargetLock(
		{ id: environmentId, direction }: PromotionEnvironment,
		project: Project,
		user: User,
	) {
		return await this.environmentLock.run(environmentId, async (signal) => {
			// A delete that finished before the lock answers 404.
			await this.getEntity(environmentId);
			await this.assertNoOtherProject(environmentId, project.id);
			const saveLink = async (instanceSignal?: AbortSignal) => {
				throwIfLockLost(signal);
				if (instanceSignal) throwIfLockLost(instanceSignal);
				const saved = await mapPromotionConflicts(
					async () => await this.linkRepository.linkProject(project.id, environmentId, direction),
				);
				if (!saved) throw new NotFoundError('Promotion environment or project not found');
				return saved;
			};
			return direction === 'promote'
				? await this.promotionsService.moveProjectToProjectEnvironment(project, user, {
						checkBeforeMove: async (current) =>
							await this.assertProjectHasNoOpenReviews(current, project),
						saveLink,
					})
				: {
						result: await this.promotionsService.requireSingleRepositoryProject(
							environmentId,
							project.id,
							signal,
							saveLink,
						),
						removal: null,
					};
		});
	}

	async removeProject(
		{ user, environmentId, projectId }: ManageProjectLinkOptions,
		ctx: OperationContext = {},
	): Promise<PromotionEnvironmentWarningsPublicDto> {
		if (!(await this.settingsService.isProjectEnvironmentsEnabled())) {
			throw projectEnvironmentsUnavailableError();
		}
		const environment = await this.getEntity(environmentId);
		const { direction } = environment;
		await this.assertProjectAccess(user, projectId);

		const existing = await this.linkRepository.findForProject(projectId, direction);
		if (!existing) return {};
		if (existing.environmentId !== environmentId) throw this.linkedElsewhere(direction);

		const project = await this.getTeamProject(projectId);
		const { removed, removal } =
			direction === 'promote'
				? await this.unlinkFromPromoteEnvironment(environment, project, user)
				: {
						removed: await this.linkRepository.unlinkProject(projectId, environmentId),
						removal: {},
					};

		if (removed > 0) {
			this.eventService.emit('promotion-environment-project-unlinked', {
				user,
				environmentId,
				environmentName: environment.name,
				direction,
				projectId,
				...(removal.commitSha && { commitSha: removal.commitSha }),
				...loginOf(ctx),
			});
			return removal.warnings ? { warnings: removal.warnings } : {};
		}

		// The link changed between our read and the delete. A different owner is a
		// conflict; a link that is simply gone stays a no-op.
		const current = await this.linkRepository.findForProject(projectId, direction);
		if (current && current.environmentId !== environmentId) throw this.linkedElsewhere(direction);
		return {};
	}

	async getEntity(id: string): Promise<PromotionEnvironment> {
		const environment = await this.environmentRepository.findByIdWithProvider(id, {});
		if (!environment) throw new NotFoundError('Promotion environment not found');
		return environment;
	}

	async toPublic(environment: PromotionEnvironment): Promise<PromotionEnvironmentPublicDto> {
		const resolved = resolveStoredConfig(environment);
		if (!resolved) {
			throw new BadRequestError('The stored promotion environment cannot be read');
		}
		const projects = await this.linkedProjectsByEnvironment([environment]);
		return {
			...this.toSummary(environment, resolved, projects.get(environment.id) ?? []),
			checkout: await this.checkoutStateFor(environment, resolved),
		};
	}

	/** Ordered by project ID. */
	private async linkedProjectsByEnvironment(
		environments: PromotionEnvironment[],
	): Promise<Map<string, PromotionEnvironmentSummary['projects']>> {
		const byEnvironment = new Map<string, PromotionEnvironmentSummary['projects']>();
		const ids = environments.filter((e) => e.scope === 'projects').map((e) => e.id);
		if (ids.length === 0) return byEnvironment;

		for (const link of await this.linkRepository.findLinksByEnvironmentIds(ids)) {
			const list = byEnvironment.get(link.environmentId) ?? [];
			list.push({ id: link.projectId, name: link.projectName });
			byEnvironment.set(link.environmentId, list);
		}
		return byEnvironment;
	}

	private toSummary(
		environment: PromotionEnvironment,
		resolved: ResolvedPromotionConfig,
		projects: PromotionEnvironmentSummary['projects'],
	): PromotionEnvironmentSummary {
		return {
			id: environment.id,
			name: environment.name,
			scope: environment.scope,
			remote: {
				...resolvePromotionRemote(environment.provider, environment.remote),
				...('repositoryPath' in environment.remote && {
					repositoryPath: environment.remote.repositoryPath,
				}),
			},
			provider: this.providersService.toSummary(environment.provider),
			projects,
			...resolved,
			createdAt: environment.createdAt.toISOString(),
			updatedAt: environment.updatedAt.toISOString(),
		};
	}

	/**
	 * Reads whether this instance holds a usable checkout for the environment. An
	 * operation clones on demand, so the flags describe a local cache only. They do
	 * not say that the environment is connected.
	 */
	private async checkoutStateFor(
		environment: PromotionEnvironment,
		resolved: ResolvedPromotionConfig,
	): Promise<PromotionEnvironmentCheckout> {
		const { repositoryFolder } = this.workingDirectory.paths(environment.id);
		const hasCheckout = await this.gitService.hasCheckout(repositoryFolder);
		if (!hasCheckout) return { hasCheckout: false, matchesEnvironment: false };

		// Read the remote the same way an operation does, so the reported state and the
		// enforced state cannot drift. A remote this version cannot read is not usable.
		let remote: PromotionEnvironmentRemote;
		try {
			remote = resolvePromotionGitRemote(environment.provider, environment.remote);
		} catch {
			return { hasCheckout, matchesEnvironment: false };
		}

		const matchesEnvironment = await this.workingDirectory.matchesDescriptor(
			buildCacheDescriptor({
				environmentId: environment.id,
				providerId: environment.providerId,
				remote,
				config: resolved,
			}),
		);
		return { hasCheckout, matchesEnvironment };
	}

	/** Settings this version cannot read count as a change, because no checkout can match them. */
	private changesCheckoutBranch(
		current: PromotionEnvironment,
		settings: PromotionEnvironmentSettings,
	): boolean {
		const before = resolveStoredConfig(current);
		const after = resolveStoredConfig({ direction: current.direction, settings });
		return !before || !after || checkoutBranchName(before) !== checkoutBranchName(after);
	}

	private async checkSettings(
		direction: PromotionDirection,
		settings: PromotionEnvironmentSettings,
	): Promise<PromotionEnvironmentSettings> {
		const resolved = resolveStoredConfig({ direction, settings });
		if (!resolved) {
			throw new BadRequestError(`The settings do not match the ${direction} direction`);
		}
		await this.gitService.validateBranchName(checkoutBranchName(resolved));
		return resolved.settings;
	}

	/** Locks the provider first, so that two requests cannot both find it unused. */
	private async assertProviderAvailable(
		providerId: string,
		scope: PromotionEnvironmentScope,
		ctx: OperationContext,
	) {
		await this.providersService.lock(providerId, ctx);
		if (await this.environmentRepository.isProviderTaken(providerId, scope, ctx)) {
			throw new ConflictError(
				'A project environment needs its own provider. Another environment uses this provider. Create a new provider.',
			);
		}
	}

	/** Only a `projects` environment can hold explicit project links. */
	private assertLinkableScope(scope: PromotionEnvironmentScope) {
		if (scope !== 'projects') {
			throw new BadRequestError('Only a project-scoped environment can have project links');
		}
	}

	// Manage links only for projects the caller can edit, on top of the route's
	// global `promotions:manageEnvironments` scope.
	private async assertProjectAccess(user: User, projectId: string) {
		const allowed = await userHasScopes(user, ['project:update'], false, { projectId });
		if (!allowed) throw new ForbiddenError('You do not have access to this project');
	}

	private async getTeamProject(projectId: string) {
		const project = await this.projectRepository.findOneBy({ id: projectId });
		if (!project) throw new NotFoundError('Project not found');
		if (project.type !== 'team') {
			throw new BadRequestError('Only team projects can be linked to a promotion environment');
		}
		return project;
	}

	private async assertProjectHasNoOpenReviews(
		{
			environmentId,
			environmentName,
		}: Pick<PromotionOperationInput, 'environmentId' | 'environmentName'>,
		project: { id: string; name: string },
	) {
		const openReviews = await this.reviewGate.findOpenReviewsForProject(project.id, environmentId);
		if (openReviews.length > 0) {
			throw new PromotionProjectHasOpenReviewsError(environmentName, project.name);
		}
	}

	private async assertNoOtherProject(environmentId: string, projectId: string) {
		const linked = await this.linkRepository.findProjectIdsByEnvironment(environmentId);
		if (linked.some((id) => id !== projectId)) {
			throw new ConflictError(
				'This promotion environment already has a linked project. An environment can have one project.',
			);
		}
	}

	private async removeLinkedProjectsFromRepository(
		environmentId: string,
		environmentName: string,
		actor: User,
		signal: AbortSignal,
	): Promise<ProjectLeaveOutcome> {
		const links = await this.linkRepository.findLinksByEnvironmentIds([environmentId]);
		for (const link of links) {
			await this.assertProjectHasNoOpenReviews(
				{ environmentId, environmentName },
				{ id: link.projectId, name: link.projectName },
			);
		}
		let removal: ProjectLeaveOutcome = {};
		for (const link of links) {
			removal = await this.promotionsService.removeProjectFromProjectEnvironment(
				environmentId,
				{ id: link.projectId, name: link.projectName },
				actor,
				signal,
			);
		}
		return removal;
	}

	private async deleteEnvironmentRows(environmentId: string, providerId: string) {
		return await mapPromotionConflicts(
			async () =>
				await this.txRunner.run({}, async (trxCtx) => {
					await this.environmentRepository.lockEnvironmentForDelete(environmentId, trxCtx);
					const projectIds = await this.linkRepository.lockProjectIdsForEnvironmentDelete(
						environmentId,
						trxCtx,
					);
					// Close first: the delete clears the environment of its reviews.
					const closed = await this.reviewRepository.closeOpenByEnvironmentId(
						environmentId,
						new Date(),
						trxCtx,
					);
					const deleted = await this.environmentRepository.deleteEnvironment(environmentId, trxCtx);
					const providerDeleted =
						deleted && (await this.providersService.deleteIfUnused(providerId, trxCtx));
					return { closed, deleted, providerDeleted, projectIds };
				}),
		);
	}

	private async unlinkFromPromoteEnvironment(
		environment: PromotionEnvironment,
		project: NamedRef,
		user: User,
	): Promise<{ removed: number; removal: ProjectLeaveOutcome }> {
		const environmentId = environment.id;
		return await this.environmentLock.run(environmentId, async (signal) => {
			const current = await this.linkRepository.findForProject(project.id, environment.direction);
			if (current?.environmentId !== environmentId) return { removed: 0, removal: {} };
			// A project Promote opens its review under this lease, so none appears before the delete.
			await this.assertProjectHasNoOpenReviews(
				{ environmentId, environmentName: environment.name },
				project,
			);
			const removal = await this.promotionsService.removeProjectFromProjectEnvironment(
				environmentId,
				project,
				user,
				signal,
			);
			const removed = await this.afterRemoval(
				removal,
				AFTER_PUSHED_REMOVAL.unlink,
				{ environmentId, projectId: project.id, userId: user.id },
				signal,
				async () => {
					throwIfLockLost(signal);
					return await this.linkRepository.unlinkProject(project.id, environmentId);
				},
			);
			return { removed, removal };
		});
	}

	private async afterRemoval<T>(
		{ commitSha }: ProjectLeaveOutcome,
		messages: { lockLost: string; failed: string },
		context: { environmentId: string; projectId?: string; userId: string },
		signal: AbortSignal,
		write: () => Promise<T>,
	): Promise<T> {
		try {
			if (commitSha) throwIfLockLost(signal);
			return await write();
		} catch (error) {
			if (!commitSha) throw error;
			this.logger.error('Failed to finish after the project removal was pushed', {
				...context,
				commitSha,
				error,
			});
			if (error instanceof PromotionLockLostError) {
				throw new ServiceUnavailableError(messages.lockLost);
			}
			throw new InternalServerError(messages.failed, error);
		}
	}

	private linkedElsewhere(direction: PromotionDirection) {
		return new ConflictError(`This project uses another ${direction} promotion environment`);
	}

	private logClosedReviews(
		environmentId: string,
		count: number,
		reason: PromotionReviewCloseReason,
	) {
		if (count === 0) return;
		this.logger.info('Closed the open promotion reviews of an environment', {
			environmentId,
			count,
			reason,
		});
	}
}
