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
				'Send the `revision` from the promotion check. If the results change, n8n returns `preview-changed` and pushes nothing.',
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
const promotedResultSchema = z.object({
	status: z.literal('promoted'),
	environmentId: n8nIdSchema,
	counts: promotePackageCountsSchema,
	git: promotionGitResultSchema,
	/** Set when the push opened a review for the promotion branch. */
	review: promotionReviewResultSchema.optional(),
	/** The push succeeded, but a follow-up step did not. The admin can finish it on the host. */
	warnings: z.array(promotionPromoteWarningSchema).optional(),
	missingDependencies: z.array(promotionMissingDependencySchema).meta({
		description: 'Dependencies you agreed to leave off the branch.',
	}),
});

export type PromotedResult = z.infer<typeof promotedResultSchema>;

/** The result of a Promote, of a project or of the instance. Read `status` before the other fields. */
export const promotePackageResultSchema = z.discriminatedUnion('status', [
	promotedResultSchema.meta({ id: 'PromotionPromotedResult' }),
	/** The projects or the branch changed after the reviewed preview. Nothing was pushed. */
	z
		.object({ status: z.literal('preview-changed'), environmentId: n8nIdSchema })
		.meta({ id: 'PromotionPromotePreviewChangedResult' }),
	/** Nothing was pushed. */
	z
		.object({
			status: z.literal('missing-dependencies'),
			environmentId: n8nIdSchema,
			missingDependencies: z.array(promotionMissingDependencySchema).min(1),
			dependencyWarnings: z.array(promotionDependencyWarningSchema),
		})
		.meta({ id: 'PromotionPromoteMissingDependenciesResult' }),
]);

export const PromotePackageResultDto = {
	name: 'PromotePackageResultDto',
	schema: promotePackageResultSchema,
	parse: (value: unknown) => promotePackageResultSchema.parse(value),
};

export type PromotePackageResultDto = z.infer<typeof promotePackageResultSchema>;

/** What the import changed. Partial results are visible here too. */
export const applyPackageCountsSchema = z.object({
	projects: z.object({ created: count(), updated: count(), skipped: count(), deleted: count() }),
	folders: z.object({
		created: count(),
		updated: count().meta({
			description: 'Folders moved or renamed to match the branch.',
		}),
		skipped: count(),
		moved: count().meta({
			description: 'Folders moved to another parent. Included in `updated`.',
		}),
		renamed: count().meta({
			description: 'Renamed folders. Included in `updated`.',
		}),
		removed: count(),
	}),
	workflows: z.object({
		created: count(),
		updated: count(),
		skipped: count(),
		moved: count().meta({
			description: 'Workflows moved within the project. Included in `updated`.',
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

const confirmApplyMissingDependenciesSchema = z.boolean().optional().meta({
	description:
		'Continue without missing dependencies marked `blocking: false`. Without `expectedPreviewRevision`, you also confirm dependencies that went missing after your review.',
});

const confirmDestructiveChangesSchema = z.boolean().optional().meta({
	description:
		'Allow column removals and type changes. Both delete all values in those columns. An instance Apply also deletes team projects missing from the branch and all their contents, unless they have their own Apply environment. Without `expectedPreviewRevision`, you also confirm changes since your review, including deletion of new projects.',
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
		description: 'Folder IDs to create, move, or rename to match the branch.',
	}),
	credentialIds: promotionSelectedIdsSchema('credentialIds').meta({
		description:
			'IDs of existing project credentials. Apply updates their names, descriptions, and expressions. Secrets and settings stay unchanged. A missing credential blocks Apply.',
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

export const applyPackageResultSchema = z.discriminatedUnion('status', [
	applyPackageIdentitySchema
		.extend({
			status: z.literal('applied'),
			counts: applyPackageCountsSchema,
			warnings: z.array(promotionApplyWarningSchema),
			missingDependencies: z.array(promotionMissingDependencySchema).meta({
				description: 'Dependencies you agreed to leave unresolved on this instance.',
			}),
		})
		.meta({ id: 'PromotionAppliedResult' }),
	applyPackageIdentitySchema
		.extend({
			status: z.literal('blocked'),
			check: promotionApplyCheckSchema,
		})
		.meta({ id: 'PromotionApplyBlockedResult' }),
	applyPackageIdentitySchema
		.extend({ status: z.literal('source-changed') })
		.meta({ id: 'PromotionApplySourceChangedResult' }),
	/** This instance changed after the reviewed preview. Nothing was imported. */
	applyPackageIdentitySchema
		.extend({ status: z.literal('preview-changed') })
		.meta({ id: 'PromotionApplyPreviewChangedResult' }),
]);

export const ApplyPackageResultDto = {
	name: 'ApplyPackageResultDto',
	schema: applyPackageResultSchema,
	parse: (value: unknown) => applyPackageResultSchema.parse(value),
};

export type ApplyPackageResultDto = z.infer<typeof applyPackageResultSchema>;
