import { z } from 'zod';

import {
	promotionBindingProjectSchema,
	promotionCredentialDataValueRef,
	promotionDataTableChangeSchema,
	promotionDependencyWarningSchema,
	promotionInstanceProjectSchema,
	promotionMissingDependencySchema,
	promotionPreviewCheckSchema,
} from './promotion-apply-check.dto';
import { promotionProviderTypeSchema } from './promotion-provider.dto';
import { n8nIdSchema } from '../../schemas/id.schema';
import { Z } from '../../zod-class';
import {
	serializedCredentialDataSchema,
	serializedCredentialSchema,
} from '../packages/credential.schema';
import { serializedDataTableSchema } from '../packages/data-table.schema';
import { serializedFolderSchema } from '../packages/folder.schema';
import { serializedProjectSchema } from '../packages/project.schema';
import { serializedTagSchema } from '../packages/tag.schema';
import { serializedVariableSchema } from '../packages/variable.schema';
import { serializedWorkflowSchema } from '../packages/workflow.schema';

export const promotionResourceTypeSchema = z.enum([
	'project',
	'folder',
	'workflow',
	'credential',
	'dataTable',
	'variable',
	'tag',
]);

export type PromotionResourceType = z.infer<typeof promotionResourceTypeSchema>;

/** How the resource changes when the operation runs. `unchanged` resources give context, such as a parent folder. */
export const promotionResourceChangeSchema = z.enum([
	'added',
	'modified',
	'archived',
	'deleted',
	'unchanged',
]);

export type PromotionResourceChange = z.infer<typeof promotionResourceChangeSchema>;

/** Git blob SHAs of the resource file before and after the operation. `null` when that side has no file. */
const revisionSchema = z.object({
	before: z.string().nullable(),
	after: z.string().nullable(),
});

export const promotionResourceSchema = z
	.object({
		/** Stable identity, such as `workflow:<id>` or `variable:project:<projectId>:<name>`. */
		key: z.string(),
		type: promotionResourceTypeSchema,
		id: z.string(),
		name: z.string(),
		previousName: z.string().optional(),
		/** Only for tags on Apply: the local tag with this name that Apply moves to the branch id. */
		previousId: z.string().optional(),
		/** The project or folder that holds the resource. `null` for instance-wide resources. */
		parentKey: z.string().nullable().meta({
			description:
				'The `key` of the project or folder that holds the resource. `null` for instance-wide resources.',
		}),
		previousParentKey: z.string().nullable().optional(),
		change: promotionResourceChangeSchema.meta({
			description:
				'How the operation changes the resource. `unchanged` resources give context, such as a parent folder or a workflow that uses a changed credential.',
		}),
		/**
		 * Whether the user can select the resource directly: a workflow, a project or folder that is
		 * added or modified, or on Promote a credential that the project owns and that is added or
		 * modified. Other dependencies come with the workflows that use them.
		 */
		selectable: z.boolean().meta({
			description:
				'Whether the resource can be selected for Promote or Apply: a workflow, a project or folder that is added or modified, or on Promote a credential that the project owns and that is added or modified. Other credentials, data tables, variables and tags come with the workflows that use them.',
		}),
		/**
		 * Only for deleted workflows on Promote: the project that owns the workflow on this instance now.
		 * Promote refuses the workflow, because the destination would delete it.
		 */
		movedToProject: promotionInstanceProjectSchema.optional(),
		/**
		 * Only for added workflows on Promote: the project that holds the workflow on the branch. It moved
		 * into this project on this instance, and a project promote refuses it.
		 */
		movedFromProject: promotionBindingProjectSchema.optional(),
		/**
		 * Only for workflows of another project on Promote, such as a sub-workflow that a listed
		 * workflow calls: the team project that owns the workflow. Left out when the user cannot read
		 * that project, or when a personal project owns the workflow.
		 */
		ownerProject: promotionBindingProjectSchema.optional().meta({
			description:
				'Promote only. For a workflow of another project, such as a sub-workflow that a listed workflow calls: the team project that owns it. Left out when the caller cannot read that project, or when a personal project owns the workflow.',
		}),
		ownPersonalProject: z.boolean().optional().meta({
			description:
				'Promote only. True for a workflow of another project that your own personal project owns.',
		}),
		revision: revisionSchema,
	})
	.meta({ id: 'PromotionResource' });

export type PromotionResource = z.infer<typeof promotionResourceSchema>;

export const promotionResourceDependencySchema = z.object({
	workflowKey: z.string(),
	resourceKey: z.string(),
	/** False when the operation does not carry the resource with the workflow, as for sub-workflows. */
	included: z.boolean().meta({
		description:
			'Whether selecting the workflow also sends the resource. `false` for sub-workflows, which need their own selection.',
	}),
});

export type PromotionResourceDependency = z.infer<typeof promotionResourceDependencySchema>;

/** Why a promote preview shows no changes. `reviewId` is the open review that holds them. */
export const promotionBlockerSchema = z.object({
	code: z.literal('reviewOpen'),
	reviewId: z.string(),
	viewerCanRead: z.boolean().meta({
		description:
			'Whether the user, or the owner of the API key, can read the open review in the Inbox. Reading it through the API also needs the `promotions:readReviews` key scope. A review of a whole-instance promotion can block a project, and only instance owners and admins can read it.',
	}),
});

export type PromotionBlocker = z.infer<typeof promotionBlockerSchema>;

/**
 * How the environment that the preview reads presents itself: the project's own environment,
 * or else the instance one. `source` identifies it, so Apply can send `source` back.
 */
const promotionPreviewEnvironmentSchema = z.object({
	name: z.string(),
	providerType: promotionProviderTypeSchema,
	createBranchOnPromotion: z.boolean().optional().meta({
		description:
			'Promote only. When true, Promote pushes to a new branch created from `source.branchName`. When false, it pushes to `source.branchName` directly.',
	}),
});

export const promotionPreviewSchema = z.object({
	/** The commit the preview was read from. `null` when the branch has no commit yet. */
	commitSha: z.string().nullable(),
	source: z.object({ environmentId: n8nIdSchema, branchName: z.string() }),
	environment: promotionPreviewEnvironmentSchema,
	resources: z.array(promotionResourceSchema),
	dependencies: z.array(promotionResourceDependencySchema),
	blocker: promotionBlockerSchema.optional().meta({
		description:
			'Set when an open review already holds the changes of this project. The preview then lists no resources. Only a Promote that opens a review on a new branch sets it.',
	}),
	/** Apply only: what stops the Apply of each workflow, from the same plan as the resources. */
	check: promotionPreviewCheckSchema.optional(),
	/**
	 * Promote only: what the workflows of the project use from other projects, and what the branch
	 * does not hold after the Promote.
	 */
	missingDependencies: z.array(promotionMissingDependencySchema).optional().meta({
		description:
			'Promote only. The credentials, sub-workflows and error workflows of other projects that the workflows of this project use, and that are not on the branch after the Promote. Use `consumers` to find the entries of a selection.',
	}),
	/** Promote only: references to something that does not exist on this instance. */
	warnings: z.array(promotionDependencyWarningSchema).optional().meta({
		description:
			'Promote only. References from the workflows of this project to a credential, workflow, variable or data table that does not exist on this instance. A data table that you cannot access is also in this list.',
	}),
	/**
	 * A hash of what this preview shows. Promote and Apply compare it with a fresh preview and
	 * stop when the project or its branch changed after the preview was loaded.
	 */
	revision: z.string().meta({
		description:
			'A hash of what this preview shows. Send it as `expectedPreviewRevision` with Promote or Apply to run only when the preview did not change.',
	}),
});

export type PromotionPreview = z.infer<typeof promotionPreviewSchema>;

export class PromotionPreviewDto extends Z.class(promotionPreviewSchema.shape) {}

/**
 * What an instance Promote leaves out, read before the Promote. An instance Promote has no
 * preview of its changes.
 */
export const promotionPromoteCheckSchema = z.object({
	missingDependencies: z.array(promotionMissingDependencySchema),
	warnings: z.array(promotionDependencyWarningSchema),
	revision: z.string().meta({
		description: 'A hash of the two lists. It changes when one of them changes.',
	}),
});

export type PromotionPromoteCheck = z.infer<typeof promotionPromoteCheckSchema>;

export class PromotionPromoteCheckDto extends Z.class(promotionPromoteCheckSchema.shape) {}

/** The preview of a whole-instance Apply. It always has a commit, a check and a revision. */
export const promotionInstanceApplyPreviewSchema = promotionPreviewSchema
	.omit({ blocker: true, missingDependencies: true, warnings: true })
	.extend({
		commitSha: z.string(),
		check: promotionPreviewCheckSchema,
		revision: z.string().meta({
			description:
				'Send it as `expectedPreviewRevision` to apply only when this instance still matches the preview.',
		}),
	});

export type PromotionInstanceApplyPreview = z.infer<typeof promotionInstanceApplyPreviewSchema>;

export class PromotionInstanceApplyPreviewDto extends Z.class(
	promotionInstanceApplyPreviewSchema.shape,
) {}

export class PromotionResourceDetailsRequestDto extends Z.class(
	{
		/** The commit of the summary. `null` when the branch had no commit yet. */
		commitSha: z
			.string()
			.regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/)
			.nullable()
			.meta({
				description: 'The `commitSha` of the preview. `null` when the preview had none.',
			}),
		keys: z
			.array(z.string().min(1))
			.min(1)
			.max(50)
			.meta({ description: 'The `key` of each resource to read, from the preview.' }),
	},
	{ strict: true },
) {}

const resourceDetailSchema = <Type extends PromotionResourceType, Content extends z.ZodType>(
	type: Type,
	content: Content,
) =>
	z.object({
		key: z.string(),
		type: z.literal(type),
		/**
		 * The content of the resource file on each side. `null` when the side has no file, or
		 * when its file does not match the package format. In the second case, the revision is set.
		 */
		before: content.nullable(),
		after: content.nullable(),
		revision: revisionSchema,
	});

export const promotionResourceDetailSchema = z
	.discriminatedUnion('type', [
		resourceDetailSchema('project', serializedProjectSchema).meta({
			id: 'PromotionProjectResourceDetail',
		}),
		resourceDetailSchema('folder', serializedFolderSchema).meta({
			id: 'PromotionFolderResourceDetail',
		}),
		resourceDetailSchema('workflow', serializedWorkflowSchema).meta({
			id: 'PromotionWorkflowResourceDetail',
		}),
		resourceDetailSchema(
			'credential',
			serializedCredentialSchema.extend({
				// The generator cannot read the recursive schema. Describe it, and keep its validation.
				data: serializedCredentialDataSchema.optional().meta({
					type: 'object',
					additionalProperties: promotionCredentialDataValueRef,
				}),
			}),
		).meta({ id: 'PromotionCredentialResourceDetail' }),
		resourceDetailSchema('dataTable', serializedDataTableSchema)
			.extend({
				/** Column and name changes of a data table that exists on both sides. */
				dataTableChanges: z.array(promotionDataTableChangeSchema).optional(),
				/** True when a side is left out, because the user cannot read the data table. */
				columnsHidden: z.boolean().optional(),
			})
			.meta({ id: 'PromotionDataTableResourceDetail' }),
		resourceDetailSchema('variable', serializedVariableSchema)
			.extend({
				/** True when variable values are left out, because the user cannot list variables. */
				valueHidden: z.boolean().optional(),
			})
			.meta({ id: 'PromotionVariableResourceDetail' }),
		resourceDetailSchema('tag', serializedTagSchema).meta({ id: 'PromotionTagResourceDetail' }),
	])
	.meta({ id: 'PromotionResourceDetail' });

export type PromotionResourceDetail = z.infer<typeof promotionResourceDetailSchema>;

export const promotionResourceDetailsSchema = z.object({
	details: z.array(promotionResourceDetailSchema),
	/** Requested keys that neither side holds anymore. The resource changed after the summary. */
	missingKeys: z.array(z.string()),
});

export type PromotionResourceDetails = z.infer<typeof promotionResourceDetailsSchema>;

export class PromotionResourceDetailsDto extends Z.class(promotionResourceDetailsSchema.shape) {}
