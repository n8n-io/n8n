import { z } from 'zod';

import { Z } from '../../zod-class';

export const promotionRequireApprovalSchema = z.enum(['whenConfigured', 'alwaysRequired']);
export type PromotionRequireApproval = z.infer<typeof promotionRequireApprovalSchema>;

const requireApproval = promotionRequireApprovalSchema.meta({
	description:
		"For GitLab, `whenConfigured` uses each environment's review setting. `alwaysRequired` opens a merge request for every promotion when reviews are on. Generic Git always pushes to the base branch.",
});

const reviewsEnabled = z.boolean().meta({
	description:
		'Turn reviews on or off. If off, all promotions push to the base branch regardless of `requireApproval` or environment settings. Defaults to `true`.',
});

const projectEnvironments = z.boolean().meta({
	description: 'Whether projects can use their own promotion environments.',
});

export class PromotionSettingsPublicDto extends Z.class({
	reviewsEnabled,
	requireApproval,
	projectEnvironments,
}) {}

/** Only the settings to change, so a change never overwrites a newer value of another setting. */
export class UpdatePromotionSettingsDto extends Z.class(
	{
		reviewsEnabled: reviewsEnabled.optional(),
		requireApproval: requireApproval.optional(),
		projectEnvironments: projectEnvironments.optional(),
	},
	{ strict: true },
) {}

export type PromotionSettings = {
	reviewsEnabled: boolean;
	requireApproval: PromotionRequireApproval;
	projectEnvironments: boolean;
};

/** The review rule that the server applies to every promote. */
export type PromotionReviewPolicy = 'off' | 'perEnvironment' | 'alwaysRequired';

export const toPromotionReviewPolicy = ({
	reviewsEnabled,
	requireApproval,
}: Pick<PromotionSettings, 'reviewsEnabled' | 'requireApproval'>): PromotionReviewPolicy => {
	if (!reviewsEnabled) return 'off';
	return requireApproval === 'alwaysRequired' ? 'alwaysRequired' : 'perEnvironment';
};
