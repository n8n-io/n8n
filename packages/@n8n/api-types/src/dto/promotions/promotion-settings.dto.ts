import '../../openapi-extend';
import {
	promotionProjectAccessSchema,
	type PromotionProjectAccessSettings,
} from '@n8n/permissions';
import { z } from 'zod';

import { Z } from '../../zod-class';

const ACCESS_OPTIONS =
	'`instanceAdmins`: only instance owners and admins. `projectAdmins`: also project admins, in their projects. `projectAdminsAndEditors`: also project admins and editors, in their projects.';

// Rebuilt from the options with this package's zod, which `openapi-extend` extends. The schema
// from `@n8n/permissions` can resolve to another zod copy that has no `.openapi()`.
const accessSchema = z.enum(promotionProjectAccessSchema.options);

const whoCanPromote = accessSchema.openapi({
	description: `Who can promote a project and see its promotion reviews. ${ACCESS_OPTIONS}`,
});
const whoCanApprove = accessSchema.openapi({
	description: `Who can see and approve the promotion reviews of a project. ${ACCESS_OPTIONS}`,
});
const whoCanApply = accessSchema.openapi({
	description: `Who can apply changes into a project. ${ACCESS_OPTIONS}`,
});

export const promotionRequireApprovalSchema = z.enum(['whenConfigured', 'alwaysRequired']);
export type PromotionRequireApproval = z.infer<typeof promotionRequireApprovalSchema>;

const requireApproval = promotionRequireApprovalSchema.openapi({
	description:
		'Whether a promote needs a review. `whenConfigured`: each Promote environment with a `gitlab` provider uses its own review setting. `alwaysRequired`: every promote with a `gitlab` provider pushes a new branch and opens a merge request. A `git` provider has no reviews, so a promote with a `git` provider always pushes to the base branch.',
});

const reviewsEnabled = z.boolean().openapi({
	description:
		'Whether promotion reviews are on. `false`: every promote pushes to the base branch, whatever the Promote environment and `requireApproval` say. The default is `true`.',
});

const projectEnvironments = z.boolean().openapi({
	description: 'Whether project environments are on for this instance.',
});

export class PromotionSettingsPublicDto extends Z.class({
	whoCanPromote,
	whoCanApprove,
	whoCanApply,
	reviewsEnabled,
	requireApproval,
	projectEnvironments,
}) {}

/** Only the settings to change, so a change never overwrites a newer value of another setting. */
export class UpdatePromotionSettingsDto extends Z.class(
	{
		whoCanPromote: whoCanPromote.optional(),
		whoCanApprove: whoCanApprove.optional(),
		whoCanApply: whoCanApply.optional(),
		reviewsEnabled: reviewsEnabled.optional(),
		requireApproval: requireApproval.optional(),
		projectEnvironments: projectEnvironments.optional(),
	},
	{ strict: true },
) {}

export type PromotionSettings = PromotionProjectAccessSettings & {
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
