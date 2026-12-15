import '../../openapi-extend';

import { z } from 'zod';

import { n8nIdSchema } from '../../schemas/id.schema';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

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
	.describe(
		'Message for the promotion commit. If you omit it, the commit uses a generated message.',
	)
	.optional();

/** A selection is a set, so a repeated id is a malformed request. Omitted means none. */
export const promotionSelectedIdsSchema = (field: string) =>
	z
		.array(n8nIdSchema)
		.max(ARRAY_MAX_LENGTH)
		.refine((ids) => new Set(ids).size === ids.length, { message: `${field} contains duplicates` })
		.optional();

/** The `revision` of the reviewed preview. Promote and Apply use it to stop when the preview changed. */
export const expectedPreviewRevisionSchema = z
	.string()
	.regex(/^[0-9a-f]{64}$/)
	.optional()
	.openapi({
		description:
			'The `revision` of the reviewed preview. The operation builds the preview again. ' +
			'When it differs, the operation returns status `preview-changed` and changes nothing.',
	});

export const confirmPromoteMissingDependenciesSchema = z
	.boolean()
	.optional()
	.openapi({
		description:
			'Promotes without the dependencies in `missingDependencies`. ' +
			'Without it, a Promote that has missing dependencies returns status `missing-dependencies` and pushes nothing. ' +
			'Without `expectedPreviewRevision`, it covers every missing dependency when the Promote runs, including those that are not in the reviewed result.',
	});
