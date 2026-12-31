import { z } from 'zod';

import { n8nIdSchema } from '../../schemas/id.schema';

/** Prefix for timestamped branches created when createBranchOnPromotion is enabled. */
export const PROMOTION_BRANCH_PREFIX = 'n8n-promotion/';

/** The longest display name that a provider or environment accepts. */
export const PROMOTION_DISPLAY_NAME_MAX_LENGTH = 128;

/**
 * Display name of a provider or environment. Both are `varchar(128)`, so cap
 * the length here to reject over-long text with a 400 instead of a 500.
 * Names do not have to be unique.
 */
export const promotionDisplayNameSchema = z
	.string()
	.trim()
	.min(1)
	.max(PROMOTION_DISPLAY_NAME_MAX_LENGTH);

/** The longest commit message that Promote accepts. */
export const PROMOTION_COMMIT_MESSAGE_MAX_LENGTH = 1000;

export const promotionCommitMessageSchema = z
	.string()
	.trim()
	.min(1)
	.max(PROMOTION_COMMIT_MESSAGE_MAX_LENGTH)
	.describe('Git commit message. By default, n8n generates one.')
	.optional();

/** A selection is a set, so a repeated id is a malformed request. Omitted means none. */
export const promotionSelectedIdsSchema = (field: string) =>
	z
		.array(n8nIdSchema)
		.refine((ids) => new Set(ids).size === ids.length, { error: `${field} contains duplicates` })
		.optional();

/** The `revision` of the reviewed preview. Promote and Apply use it to stop when the preview changed. */
export const expectedPreviewRevisionSchema = z
	.string()
	.regex(/^[0-9a-f]{64}$/)
	.optional()
	.meta({
		description:
			'Send the reviewed `revision`. If the preview changes, n8n returns `preview-changed` and makes no changes.',
	});

export const confirmPromoteMissingDependenciesSchema = z.boolean().optional().meta({
	description:
		'Push without missing dependencies. Otherwise, n8n returns `missing-dependencies` and pushes nothing. Without `expectedPreviewRevision`, you also confirm dependencies that went missing after your review.',
});
