import { z } from 'zod';

import { n8nIdSchema } from '../../schemas/id.schema';
import { Z } from '../../zod-class';
import {
	promotionApplyCheckSchema,
	promotionApplyWarningSchema,
	promotionDependencyWarningSchema,
	promotionMissingDependencySchema,
} from './promotion-apply-check.dto';
import {
	confirmPromoteMissingDependenciesSchema,
	expectedPreviewRevisionSchema,
	promotionCommitMessageSchema,
	promotionSelectedIdsSchema,
} from './promotion-common.dto';
import { promotionReviewResultSchema } from './promotion-review.dto';

export class PromotePackageDto extends Z.class(
	{
		commitMessage: promotionCommitMessageSchema,
		force: z.boolean().optional(),
		expectedPreviewRevision: expectedPreviewRevisionSchema.meta({
			description:
				'The `revision` of the reviewed Promote check. The Promote reads the check again. ' +
				'When it differs, the Promote returns 409 with status `preview-changed` and pushes nothing.',
		}),
		confirmMissingDependencies: confirmPromoteMissingDependenciesSchema,
	},
	{ strict: true },
) {}

/** The Git part of an operation result. A new transport returns its own instead. */
export const promotionGitResultSchema = z.object({
	commitSha: z.string(),
	/**
	 * For Promote, the branch it pushed to. That is the configured base branch for a
	 * direct push, or the new promotion branch once branching lands. For Apply, the
	 * branch the package came from.
	 */
	branchName: z.string(),
});

const count = () => z.number().int().nonnegative();

/** What ended up in the exported package, after folders and auto-inclusion. */
export const promotePackageCountsSchema = z.object({
	workflows: count(),
	folders: count(),
	credentials: count(),
	dataTables: count(),
	variables: count(),
	tags: count(),
});

/** A side step that failed while the main change succeeded. `linkUrl` is an http(s) URL that n8n wrote. */
export const promotionPromoteWarningSchema = z.object({
	message: z.string(),
	linkUrl: z.string().optional(),
});
export type PromotionPromoteWarning = z.infer<typeof promotionPromoteWarningSchema>;

/** Describes the instance that handled the request, not any other instance. */
const promotedResultSchema = z
	.object({
		status: z.literal('promoted'),
		environmentId: n8nIdSchema,
		counts: promotePackageCountsSchema,
		git: promotionGitResultSchema,
		/** Set when the push opened a review for the promotion branch. */
		review: promotionReviewResultSchema.optional(),
		/** The push succeeded, but a follow-up step did not. The admin can finish it on the host. */
		warnings: z.array(promotionPromoteWarningSchema).optional(),
		missingDependencies: z.array(promotionMissingDependencySchema).meta({
			description: 'The confirmed missing dependencies. The branch does not hold them.',
		}),
	})
	.meta({ id: 'PromotionPromotedResult' });

export type PromotedResult = z.infer<typeof promotedResultSchema>;

/** The body of a completed Promote. */
export const PromotedResultDto = {
	name: 'PromotedResultDto',
	schema: promotedResultSchema,
	parse: (value: unknown) => promotedResultSchema.parse(value),
};

/** The projects or the branch changed after the reviewed preview. Nothing was pushed. */
const promotePreviewChangedResultSchema = z
	.object({ status: z.literal('preview-changed'), environmentId: n8nIdSchema })
	.meta({ id: 'PromotionPromotePreviewChangedResult' });

/** Nothing was pushed. */
const promoteMissingDependenciesResultSchema = z
	.object({
		status: z.literal('missing-dependencies'),
		environmentId: n8nIdSchema,
		missingDependencies: z.array(promotionMissingDependencySchema).min(1),
		dependencyWarnings: z.array(promotionDependencyWarningSchema),
	})
	.meta({ id: 'PromotionPromoteMissingDependenciesResult' });

/**
 * Each outcome of a Promote, of a project or of the instance. The public API returns only
 * `promoted` as a success. It returns the other outcomes in `meta.result` of an error.
 */
export const promotePackageResultSchema = z.discriminatedUnion('status', [
	promotedResultSchema,
	promotePreviewChangedResultSchema,
	promoteMissingDependenciesResultSchema,
]);

export type PromotePackageResultDto = z.infer<typeof promotePackageResultSchema>;

/** What the import changed. Partial results are visible here too. */
export const applyPackageCountsSchema = z.object({
	projects: z.object({ created: count(), updated: count(), skipped: count(), deleted: count() }),
	folders: z.object({
		created: count(),
		updated: count().meta({
			description: 'Existing folders that Apply moved or renamed to match the branch.',
		}),
		skipped: count(),
		moved: count().meta({
			description:
				'Updated folders that Apply moved under another parent of their project. Included in `updated`.',
		}),
		renamed: count().meta({
			description: 'Updated folders that Apply gave the name on the branch. Included in `updated`.',
		}),
		removed: count(),
	}),
	workflows: z.object({
		created: count(),
		updated: count(),
		skipped: count(),
		moved: count().meta({
			description:
				'Updated workflows that Apply also moved to another folder of their project. Included in `updated`.',
		}),
		archived: count(),
		deleted: count(),
		publishing: z.object({
			published: count(),
			unpublished: count(),
			unchanged: count(),
			blocked: count(),
			failed: count(),
		}),
	}),
	credentials: z.object({ matched: count(), stubbed: count(), updated: count() }),
	dataTables: z.object({ matched: count(), created: count(), updated: count() }),
	variables: z.object({
		matched: count(),
		created: count(),
		updated: count(),
		stubbed: count(),
		missing: count(),
	}),
	tags: z.object({
		matched: count(),
		created: count(),
		renamed: count(),
		reconciled: count(),
		skipped: count(),
	}),
});

const expectedSourceSchema = z
	.object({
		environmentId: n8nIdSchema,
		branchName: z.string().min(1),
		commitSha: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
	})
	.strict();

/** Apply may pin the reviewed source and preview. Without them, the branch tip is applied. */
export class ApplyPackageDto extends Z.class(
	{
		expectedSource: expectedSourceSchema.optional(),
		expectedPreviewRevision: expectedPreviewRevisionSchema,
	},
	{ strict: true },
) {}

const confirmApplyMissingDependenciesSchema = z
	.boolean()
	.optional()
	.meta({
		description:
			'Continues without the entries of `check.missingDependencies` that have `blocking: false`. ' +
			'Without it, such an entry returns 422 with status `blocked`. ' +
			'Without `expectedPreviewRevision`, it covers every such entry when Continue runs, including those that are not in the reviewed result.',
	});

const confirmDestructiveChangesSchema = z
	.boolean()
	.optional()
	.meta({
		description:
			'Also applies destructive data table changes, which a `destructive-change` conflict reports: ' +
			'removed or retyped columns. The values in those columns are removed. ' +
			'Rows and other columns are kept. ' +
			'On a full apply, also deletes the team projects that a `project-deletion` conflict reports, ' +
			'with everything in them. ' +
			'Without `expectedPreviewRevision`, the confirmation covers every such change and deletion ' +
			'when Continue runs, including those that are not in the reviewed result.',
	});

/** Continue must name the source that the paused Apply reported. */
export class ContinueApplyPackageDto extends Z.class(
	{
		expectedSource: expectedSourceSchema,
		expectedPreviewRevision: expectedPreviewRevisionSchema,
		confirmDestructiveChanges: confirmDestructiveChangesSchema,
		confirmMissingDependencies: confirmApplyMissingDependenciesSchema,
	},
	{ strict: true },
) {}

/**
 * The selection of a project Apply. Apply always applies the project details, so a request
 * without workflows and folders applies only the project.
 */
const applySelectionShape = {
	workflowIds: promotionSelectedIdsSchema('workflowIds'),
	folderIds: promotionSelectedIdsSchema('folderIds').meta({
		description:
			'Folders of the project on the branch. Apply creates a selected folder, or moves and renames it to match the branch.',
	}),
	credentialIds: promotionSelectedIdsSchema('credentialIds').meta({
		description:
			'Credentials of the project on the branch. Apply updates only the name, description and expressions of a selected credential, so its secrets stay. A credential that does not exist in the project blocks Apply.',
	}),
};

export class ApplySelectionDto extends Z.class(
	{
		...applySelectionShape,
		expectedSource: expectedSourceSchema.optional(),
		expectedPreviewRevision: expectedPreviewRevisionSchema,
	},
	{ strict: true },
) {}

export class ContinueApplySelectionDto extends Z.class(
	{
		...applySelectionShape,
		expectedSource: expectedSourceSchema,
		expectedPreviewRevision: expectedPreviewRevisionSchema,
		confirmDestructiveChanges: confirmDestructiveChangesSchema,
		confirmMissingDependencies: confirmApplyMissingDependenciesSchema,
	},
	{ strict: true },
) {}

const applyPackageIdentitySchema = z.object({
	environmentId: n8nIdSchema,
	git: promotionGitResultSchema,
});

const appliedResultSchema = applyPackageIdentitySchema
	.extend({
		status: z.literal('applied'),
		counts: applyPackageCountsSchema,
		warnings: z.array(promotionApplyWarningSchema),
		missingDependencies: z.array(promotionMissingDependencySchema).meta({
			description: 'The confirmed missing dependencies. They are still missing on this instance.',
		}),
	})
	.meta({ id: 'PromotionAppliedResult' });

export type AppliedResult = z.infer<typeof appliedResultSchema>;

/** The body of a completed Apply. */
export const AppliedResultDto = {
	name: 'AppliedResultDto',
	schema: appliedResultSchema,
	parse: (value: unknown) => appliedResultSchema.parse(value),
};

const applyBlockedResultSchema = applyPackageIdentitySchema
	.extend({
		status: z.literal('blocked'),
		check: promotionApplyCheckSchema,
	})
	.meta({ id: 'PromotionApplyBlockedResult' });

const applySourceChangedResultSchema = applyPackageIdentitySchema
	.extend({ status: z.literal('source-changed') })
	.meta({ id: 'PromotionApplySourceChangedResult' });

/** This instance changed after the reviewed preview. Nothing was imported. */
const applyPreviewChangedResultSchema = applyPackageIdentitySchema
	.extend({ status: z.literal('preview-changed') })
	.meta({ id: 'PromotionApplyPreviewChangedResult' });

/**
 * Each outcome of an Apply. The public API returns only `applied` as a success. It returns
 * the other outcomes in `meta.result` of an error.
 */
export const applyPackageResultSchema = z.discriminatedUnion('status', [
	appliedResultSchema,
	applyBlockedResultSchema,
	applySourceChangedResultSchema,
	applyPreviewChangedResultSchema,
]);

export type ApplyPackageResultDto = z.infer<typeof applyPackageResultSchema>;

/** The `meta.code` of an error for a Promote or an Apply that stopped before it changed anything. */
export const PROMOTIONS_NOT_COMPLETED_CODE = 'promotions-not-completed' as const;

const notCompletedMetaSchema = <T extends z.ZodType>(result: T) =>
	z.object({ code: z.literal(PROMOTIONS_NOT_COMPLETED_CODE), result });

/** The Apply results come first, because a Promote `preview-changed` would drop their `git`. */
export const promotionNotCompletedMetaSchema = notCompletedMetaSchema(
	z.union([
		applyBlockedResultSchema,
		applySourceChangedResultSchema,
		applyPreviewChangedResultSchema,
		promotePreviewChangedResultSchema,
		promoteMissingDependenciesResultSchema,
	]),
);

export type PromotionNotCompletedMeta = z.infer<typeof promotionNotCompletedMetaSchema>;

/** `meta` is optional: other causes of the same HTTP status return only a message. */
export class PromoteConflictErrorDto extends Z.class({
	message: z.string(),
	meta: notCompletedMetaSchema(promotePreviewChangedResultSchema).optional(),
}) {}

export class PromoteUnprocessableErrorDto extends Z.class({
	message: z.string(),
	meta: notCompletedMetaSchema(promoteMissingDependenciesResultSchema).optional(),
}) {}

export class ApplyConflictErrorDto extends Z.class({
	message: z.string(),
	meta: notCompletedMetaSchema(
		z.discriminatedUnion('status', [
			applySourceChangedResultSchema,
			applyPreviewChangedResultSchema,
		]),
	).optional(),
}) {}

export class ApplyUnprocessableErrorDto extends Z.class({
	message: z.string(),
	meta: notCompletedMetaSchema(applyBlockedResultSchema).optional(),
}) {}
