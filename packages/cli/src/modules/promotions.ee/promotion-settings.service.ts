import {
	promotionRequireApprovalSchema,
	toPromotionReviewPolicy,
	type PromotionReviewPolicy,
	type PromotionSettings,
	type UpdatePromotionSettingsDto,
} from '@n8n/api-types';
import { EventService, loginIdOf, RoleService } from '@n8n/backend-services';
import { type OperationContext, SettingsRepository, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { ConflictError } from '@n8n/errors';
import {
	getPromotionScopesOfProjectRoles,
	PROJECT_ADMIN_ROLE_SLUG,
	PROJECT_EDITOR_ROLE_SLUG,
	PROMOTION_PROJECT_ACCESS_SETTING_KEYS,
	PROMOTION_PROJECT_ACCESS_SETTINGS,
	PROMOTION_PROJECT_SCOPES,
	readPromotionProjectAccess,
} from '@n8n/permissions';

import type { UserLike } from '@/types/user-like.types';

import { PromotionEnvironmentRepository } from './database/repositories/promotion-environment.repository';
import { isProjectEnvironmentsAvailable } from './project-environments-flag';

const REVIEWS_ENABLED_KEY = 'promotions.reviewsEnabled';
const REQUIRE_APPROVAL_KEY = 'promotions.requireApproval';
const PROJECT_ENVIRONMENTS_KEY = 'promotions.projectEnvironments';

const PROMOTION_SETTINGS = [
	...PROMOTION_PROJECT_ACCESS_SETTINGS,
	'reviewsEnabled',
	'requireApproval',
	'projectEnvironments',
] as const;
type PromotionSetting = (typeof PROMOTION_SETTINGS)[number];

const SETTING_KEYS = {
	...PROMOTION_PROJECT_ACCESS_SETTING_KEYS,
	reviewsEnabled: REVIEWS_ENABLED_KEY,
	requireApproval: REQUIRE_APPROVAL_KEY,
	projectEnvironments: PROJECT_ENVIRONMENTS_KEY,
} as const satisfies Record<PromotionSetting, string>;

const POLICY_SETTING_NAMES = {
	whoCanPromote: 'promotions_who_can_promote',
	whoCanApprove: 'promotions_who_can_approve',
	whoCanApply: 'promotions_who_can_apply',
	reviewsEnabled: 'promotions_reviews_enabled',
	requireApproval: 'promotions_require_approval',
	projectEnvironments: 'promotions_project_environments',
} as const satisfies Record<PromotionSetting, string>;

/** A missing or unknown value is the default, so an instance needs no stored row. */
const readRequireApproval = (value: string | undefined) => {
	const parsed = promotionRequireApprovalSchema.safeParse(value);
	return parsed.success ? parsed.data : 'whenConfigured';
};

/** Reviews stay on without a stored row, so environments keep their review setting. */
const readReviewsEnabled = (value: string | undefined) => value !== 'false';

/**
 * Project environments are on without a stored row: the settings page has no switch for them.
 * Only an API call can turn them off.
 */
const readProjectEnvironments = (value: string | undefined) => value !== 'false';

@Service()
export class PromotionSettingsService {
	constructor(
		private readonly settingsRepository: SettingsRepository,
		private readonly txRunner: TransactionRunner,
		private readonly roleService: RoleService,
		private readonly eventService: EventService,
		private readonly environmentRepository: PromotionEnvironmentRepository,
	) {}

	async get(): Promise<PromotionSettings> {
		const rows = await this.settingsRepository.findByKeys(Object.values(SETTING_KEYS));
		return {
			...readPromotionProjectAccess(rows),
			reviewsEnabled: readReviewsEnabled(rows.find((r) => r.key === REVIEWS_ENABLED_KEY)?.value),
			requireApproval: readRequireApproval(rows.find((r) => r.key === REQUIRE_APPROVAL_KEY)?.value),
			projectEnvironments: readProjectEnvironments(
				rows.find((r) => r.key === PROJECT_ENVIRONMENTS_KEY)?.value,
			),
		};
	}

	/**
	 * Whether the instance turns reviews off, leaves them to each Promote environment, or
	 * sends every promote to a new branch. A failed read throws, so a promote never pushes
	 * past the review.
	 */
	async getReviewPolicy(): Promise<PromotionReviewPolicy> {
		const rows = await this.settingsRepository.findByKeys([
			REVIEWS_ENABLED_KEY,
			REQUIRE_APPROVAL_KEY,
		]);
		const valueOf = (key: string) => rows.find((r) => r.key === key)?.value;
		return toPromotionReviewPolicy({
			reviewsEnabled: readReviewsEnabled(valueOf(REVIEWS_ENABLED_KEY)),
			requireApproval: readRequireApproval(valueOf(REQUIRE_APPROVAL_KEY)),
		});
	}

	async update(
		actor: UserLike,
		settings: UpdatePromotionSettingsDto,
		ctx: OperationContext = {},
	): Promise<PromotionSettings> {
		const before = await this.get();

		await this.txRunner.run(ctx, async (trxCtx) => {
			if (settings.projectEnvironments !== undefined) {
				// Lock whenever the request carries the switch, so concurrent changes take the row in one order.
				const stored = await this.settingsRepository.getOrCreateWithWriteLock(
					PROJECT_ENVIRONMENTS_KEY,
					'true',
					false,
					trxCtx,
				);
				if (
					!settings.projectEnvironments &&
					readProjectEnvironments(stored.value) &&
					(await this.environmentRepository.hasProjectEnvironments(trxCtx))
				) {
					throw new ConflictError(
						'Delete the project environments before you turn off project environments',
					);
				}
			}
			for (const setting of PROMOTION_SETTINGS) {
				const value = settings[setting];
				// A setting that the request leaves out keeps its value.
				if (value === undefined) continue;
				await this.settingsRepository.upsertByKey(
					SETTING_KEYS[setting],
					String(value),
					false,
					trxCtx,
				);
			}
		});

		const after = await this.get();
		// Report the change once it is saved. If the role update below fails, a retry finds
		// nothing changed and would not report it.
		this.emitChanges(actor, settings, before, after, ctx);
		// Only the who-can settings change the roles. A retry with the same values still syncs,
		// so it repairs a sync that failed.
		if (PROMOTION_PROJECT_ACCESS_SETTINGS.some((s) => settings[s] !== undefined)) {
			await this.syncProjectRoleScopes(after);
		}

		return after;
	}

	/** Has no license check: callers live in the licensed module or behind a licensed route. */
	async isProjectEnvironmentsEnabled(ctx: OperationContext = {}): Promise<boolean> {
		if (!isProjectEnvironmentsAvailable()) return false;
		// In a transaction, hold a read lock until it commits, so turning the setting off waits for it.
		// The locked read inserts a 'true' row when none exists, because a lock needs a row.
		const row = ctx.trx
			? await this.settingsRepository.getOrCreateWithReadLock(
					PROJECT_ENVIRONMENTS_KEY,
					'true',
					false,
					ctx,
				)
			: await this.settingsRepository.findByKeyInContext(PROJECT_ENVIRONMENTS_KEY, ctx);
		return readProjectEnvironments(row?.value);
	}

	/**
	 * Recomputes the promotion scopes of the system project roles from all settings.
	 * The startup role sync uses the same function, so it repairs a sync that failed here.
	 */
	private async syncProjectRoleScopes(settings: PromotionSettings) {
		const granted = getPromotionScopesOfProjectRoles(settings);

		for (const slug of [PROJECT_ADMIN_ROLE_SLUG, PROJECT_EDITOR_ROLE_SLUG] as const) {
			const toRemove = PROMOTION_PROJECT_SCOPES.filter((s) => !granted[slug].includes(s));
			// Remove before adding. A scope that stays granted is never removed.
			if (toRemove.length > 0) await this.roleService.removeScopesFromRole(slug, toRemove);
			if (granted[slug].length > 0) await this.roleService.addScopesToRole(slug, granted[slug]);
		}
	}

	private emitChanges(
		actor: UserLike,
		request: UpdatePromotionSettingsDto,
		before: PromotionSettings,
		after: PromotionSettings,
		ctx: OperationContext,
	) {
		// Only the settings of this request, so a concurrent change by another admin is not
		// reported under this actor.
		const changed = PROMOTION_SETTINGS.filter(
			(s) => request[s] !== undefined && before[s] !== after[s],
		);
		if (changed.length === 0) return;

		const { id, email, firstName, lastName, role } = actor;
		const user = { id, email, firstName, lastName, role };
		const loginId = loginIdOf(ctx);

		for (const setting of changed) {
			this.eventService.emit('instance-policies-updated', {
				user,
				settingName: POLICY_SETTING_NAMES[setting],
				value: after[setting],
				loginId,
			});
		}

		this.eventService.emit('promotion-settings-updated', {
			user,
			before: Object.fromEntries(changed.map((s) => [s, before[s]])),
			after: Object.fromEntries(changed.map((s) => [s, after[s]])),
			loginId,
		});
	}
}
