import { z } from 'zod';

import { Z } from '../../zod-class';

export const promotionRequireApprovalSchema = z.enum(['whenConfigured', 'alwaysRequired']);
export type PromotionRequireApproval = z.infer<typeof promotionRequireApprovalSchema>;

const requireApproval = promotionRequireApprovalSchema.meta({
	description:
		'Whether a promote needs a review. `whenConfigured`: each Promote environment with a `gitlab` provider uses its own review setting. `alwaysRequired`: every promote with a `gitlab` provider pushes a new branch and opens a merge request. A `git` provider has no reviews, so a promote with a `git` provider always pushes to the base branch.',
});

const reviewsEnabled = z.boolean().meta({
	description:
		'Whether promotion reviews are on. `false`: every promote pushes to the base branch, whatever the Promote environment and `requireApproval` say. The default is `true`.',
});

const projectEnvironments = z.boolean().meta({
	description: 'Whether project environments are on for this instance.',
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
