import type { PromotionDirection, PromotionProviderType } from '@n8n/api-types';
import { promotionProviderTypeSchema, supportsPromotionReviews } from '@n8n/api-types';
import { ProjectRepository } from '@n8n/db';
import { Service } from '@n8n/di';

import { BadRequestError, NotFoundError } from '@n8n/errors';

import type { PromotionEnvironment } from './database/entities/promotion-environment.entity';
import { PromotionEnvironmentProjectRepository } from './database/repositories/promotion-environment-project.repository';
import { PromotionEnvironmentRepository } from './database/repositories/promotion-environment.repository';
import { promotionHostBaseUrl, resolvePromotionGitRemote } from './git-hosts/git-host-remote';
import { resolveStoredConfig } from './promotion-config-settings';
import { PromotionSettingsService } from './promotion-settings.service';
import type { PromotionOperationInput, ResolvedPromotionConfig } from './promotions.types';

/**
 * Turns a route into the immutable snapshot an operation runs on. Resolution
 * reads nothing but configuration: it never exports, imports, or claims ownership
 * of content. The snapshot holds the effective settings, after instance policies.
 * It also decides which projects an environment covers.
 */
@Service()
export class PromotionEnvironmentResolver {
	constructor(
		private readonly environmentRepository: PromotionEnvironmentRepository,
		private readonly linkRepository: PromotionEnvironmentProjectRepository,
		private readonly projectRepository: ProjectRepository,
		private readonly promotionSettings: PromotionSettingsService,
	) {}

	/**
	 * Explicit routing. An operation passes its direction, so an environment of the
	 * other direction is rejected rather than used.
	 */
	async resolveForEnvironment(
		environmentId: string,
		direction?: PromotionDirection,
	): Promise<PromotionOperationInput> {
		const environment = await this.environmentRepository.findByIdWithProvider(environmentId, {});
		if (!environment) throw new NotFoundError('Promotion environment not found');
		return await this.toOperationInput(environment, direction);
	}

	/**
	 * A project's effective environment for one direction. Its own environment for
	 * that direction wins while project environments are on; otherwise the instance
	 * environment for that direction applies.
	 */
	async resolveForProject(
		projectId: string,
		direction: PromotionDirection,
	): Promise<PromotionOperationInput> {
		const project = await this.projectRepository.findOneBy({ id: projectId });
		if (!project) throw new NotFoundError('Project not found');
		if (project.type !== 'team') {
			throw new BadRequestError('Only team projects can use a promotion environment');
		}

		const link = (await this.promotionSettings.isProjectEnvironmentsEnabled())
			? await this.linkRepository.findForProject(projectId, direction)
			: null;
		const environment =
			link?.environment ??
			(await this.environmentRepository.findInstanceEnvironment(direction, {}));
		if (!environment) {
			throw new NotFoundError(
				`No ${direction} promotion environment is configured for this instance`,
			);
		}
		return await this.toOperationInput(environment, direction);
	}

	/** The instance environment for a direction, or null when the instance has none. */
	async resolveInstanceEnvironment(
		direction: PromotionDirection,
	): Promise<PromotionOperationInput | null> {
		const environment = await this.environmentRepository.findInstanceEnvironment(direction, {});
		return environment ? await this.toOperationInput(environment, direction) : null;
	}

	/**
	 * The team projects with their own environment for a direction, which the instance
	 * environment does not cover. Empty while project environments are off.
	 */
	async findProjectIdsWithOwnEnvironment(direction: PromotionDirection): Promise<Set<string>> {
		if (!(await this.promotionSettings.isProjectEnvironmentsEnabled())) return new Set();
		return new Set(await this.linkRepository.findProjectIdsWithOwnEnvironment(direction));
	}

	/**
	 * The team projects that the instance environment covers for a direction: all of
	 * them while project environments are off, else those without their own environment.
	 */
	async findInstanceEnvironmentProjectIds(direction: PromotionDirection): Promise<string[]> {
		const withOwnEnvironment = await this.findProjectIdsWithOwnEnvironment(direction);
		const teamProjectIds = await this.projectRepository.findTeamProjectIds();
		return teamProjectIds.filter((id) => !withOwnEnvironment.has(id));
	}

	/**
	 * Reads the joined row into plain values, so the transport never sees a live
	 * entity, and rejects a stored payload this version cannot read.
	 */
	private async toOperationInput(
		environment: PromotionEnvironment,
		direction?: PromotionDirection,
	): Promise<PromotionOperationInput> {
		if (direction && environment.direction !== direction) {
			throw new BadRequestError(
				`The promotion environment is for ${environment.direction}, not ${direction}`,
			);
		}
		const { provider } = environment;

		const providerType = promotionProviderTypeSchema.safeParse(provider.type);
		if (!providerType.success) {
			throw new BadRequestError('The stored provider type is not supported');
		}

		const remote = resolvePromotionGitRemote(provider, environment.remote);

		const stored = resolveStoredConfig(environment);
		if (!stored) {
			throw new BadRequestError('The stored promotion environment cannot be read');
		}
		const config = await this.applyApprovalPolicy(stored, providerType.data);

		return Object.freeze({
			environmentId: environment.id,
			environmentName: environment.name,
			scope: environment.scope,
			providerId: provider.id,
			providerType: providerType.data,
			authType: provider.authType,
			encryptedAuth: provider.auth,
			hostBaseUrl: promotionHostBaseUrl(provider),
			remote,
			config,
		});
	}

	/**
	 * The instance review settings override the stored setting of a Promote environment.
	 * Reviews off push to the base branch. "Always required" pushes to a new branch. A provider
	 * that does not support reviews always pushes to the base branch, because a new branch gets
	 * no review. The stored setting stays, so the environment uses it again with "When
	 * configured", or when its provider supports reviews.
	 */
	private async applyApprovalPolicy(
		config: ResolvedPromotionConfig,
		providerType: PromotionProviderType,
	): Promise<ResolvedPromotionConfig> {
		if (config.direction !== 'promote') return config;
		const policy = supportsPromotionReviews(providerType)
			? await this.promotionSettings.getReviewPolicy()
			: 'off';
		if (policy === 'perEnvironment') return config;
		const createBranchOnPromotion = policy === 'alwaysRequired';
		if (config.settings.createBranchOnPromotion === createBranchOnPromotion) return config;
		return { ...config, settings: { ...config.settings, createBranchOnPromotion } };
	}
}
