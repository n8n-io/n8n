import { z } from 'zod';

import { dataTableColumnTypeSchema } from '../../schemas/data-table.schema';
import {
	dataTableUnresolvedKindSchema,
	tagUnresolvedKindSchema,
} from '../packages/import-blocking-issue.schema';
import { serializedProjectSchema } from '../packages/project.schema';
import { variableTypeSchema, variableValueSchema } from '../variables/base.dto';

const sourceId = z.string().min(1);

export const promotionBindingProjectSchema = z.object({ id: sourceId, name: z.string() });
/**
 * A project on this instance. `name` is left out for a personal project, because its name holds
 * the owner's email.
 */
export const promotionInstanceProjectSchema = z.object({
	id: sourceId,
	name: z.string().optional(),
});
// Report package values unchanged. The create API validates them when used.
export const promotionMissingProjectSchema = promotionBindingProjectSchema.extend({
	icon: serializedProjectSchema.shape.icon,
	description: z.string().optional(),
	customTelemetryTags: z.array(z.object({ key: z.string(), value: z.string() })).optional(),
});
const workflowSchema = z.object({ id: sourceId, name: z.string() });

export const promotionBindingConsumerSchema = z.object({
	project: promotionBindingProjectSchema,
	workflows: z.array(workflowSchema).min(1),
});
const consumersSchema = z.array(promotionBindingConsumerSchema).min(1);

export const promotionVariableScopeSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('global') }).meta({ id: 'PromotionGlobalVariableScope' }),
	z
		.object({ kind: z.literal('project'), project: promotionBindingProjectSchema })
		.meta({ id: 'PromotionProjectVariableScope' }),
]);

/**
 * The package reader keeps an expression for each leaf. It also keeps a setting of the credential
 * type, such as a toggle, a dropdown or a number, and the allowed domains list.
 */
export type PromotionCredentialDataValue =
	| string
	| number
	| boolean
	| PromotionCredentialDataValue[]
	| { [key: string]: PromotionCredentialDataValue };

const dataValueComponentName = 'PromotionCredentialDataValue';
export const promotionCredentialDataValueRef = {
	$ref: `#/components/schemas/${dataValueComponentName}`,
};

// Describe recursive branches explicitly because the OpenAPI generator cannot inspect z.lazy.
const promotionCredentialDataValueSchema: z.ZodType<PromotionCredentialDataValue> = z
	.union([
		z.string(),
		z.number(),
		z.boolean(),
		z.array(z.lazy(() => promotionCredentialDataValueSchema)).meta({
			type: 'array',
			items: promotionCredentialDataValueRef,
		}),
		z
			.record(
				z.string(),
				z.lazy(() => promotionCredentialDataValueSchema),
			)
			.meta({
				type: 'object',
				additionalProperties: promotionCredentialDataValueRef,
			}),
	])
	.meta({
		id: dataValueComponentName,
		description:
			'Strings are expressions, credential settings, or allowed domains. Values can also be numbers, booleans, arrays, or objects.',
	});

export const promotionCredentialExpressionDataSchema = z
	.record(z.string(), promotionCredentialDataValueSchema)
	.meta({
		description: 'Credential expressions.',
	});

const credentialSchema = z.object({
	kind: z.literal('credential'),
	sourceId,
	name: z.string(),
	credentialType: z.string().min(1),
	consumers: consumersSchema,
});

export const promotionMissingCredentialBindingSchema = credentialSchema.extend({
	consumers: z.array(promotionBindingConsumerSchema).meta({
		description: 'Workflows that use this credential. Empty if you selected an unused credential.',
	}),
	ownerProject: promotionBindingProjectSchema,
	expressionData: promotionCredentialExpressionDataSchema.optional(),
});

export const promotionMissingVariableBindingSchema = z.object({
	kind: z.literal('variable'),
	name: z.string().min(1),
	variableType: variableTypeSchema,
	scope: promotionVariableScopeSchema,
	/** Bundled creation value. An empty string is a supplied value. */
	sourceValue: variableValueSchema.optional(),
	consumers: consumersSchema,
});

export const promotionBindingAccessRequirementSchema = credentialSchema.extend({
	code: z.literal('access-required'),
});

const credentialConflictSchema = z.object({
	kind: z.literal('credential'),
	sourceId: sourceId.nullable(),
	name: z.string(),
	expectedTypes: z.array(z.string()).min(1),
	filePath: z.string().optional(),
	referenceFiles: z.array(z.string()).min(1),
	consumers: consumersSchema,
});

export const promotionDataTableChangeSchema = z.discriminatedUnion('kind', [
	z
		.object({
			kind: z.literal('add-column'),
			column: z.string(),
			type: dataTableColumnTypeSchema,
			destructive: z.literal(false),
		})
		.meta({ id: 'PromotionDataTableAddColumnChange' }),
	z
		.object({
			kind: z.literal('remove-column'),
			column: z.string(),
			type: dataTableColumnTypeSchema,
			destructive: z.literal(true),
		})
		.meta({ id: 'PromotionDataTableRemoveColumnChange' }),
	z
		.object({
			kind: z.literal('change-column-type'),
			column: z.string(),
			from: dataTableColumnTypeSchema,
			to: dataTableColumnTypeSchema,
			destructive: z.literal(true),
		})
		.meta({ id: 'PromotionDataTableChangeColumnTypeChange' }),
	z
		.object({
			kind: z.literal('rename-column'),
			from: z.string(),
			to: z.string(),
			destructive: z.literal(false),
		})
		.meta({ id: 'PromotionDataTableRenameColumnChange' }),
	z
		.object({ kind: z.literal('reorder-columns'), destructive: z.literal(false) })
		.meta({ id: 'PromotionDataTableReorderColumnsChange' }),
	z
		.object({
			kind: z.literal('rename-table'),
			from: z.string(),
			to: z.string(),
			destructive: z.literal(false),
		})
		.meta({ id: 'PromotionDataTableRenameTableChange' }),
]);

const crossProjectMoveSchema = z.object({
	id: z.string(),
	name: z.string(),
	/** The project that holds the item on the branch. */
	project: promotionBindingProjectSchema,
	/**
	 * False when the branch project does not exist on this instance yet. Then the item can only move
	 * back on the source instance.
	 */
	projectExists: z.boolean(),
	/** The project that holds the item on this instance. */
	instanceProject: promotionInstanceProjectSchema,
});

/**
 * Continue can confirm a `destructive-change` or `project-deletion` conflict.
 * The other conflicts need a package or target correction before creation can proceed.
 */
export const promotionBindingConflictSchema = z.discriminatedUnion('code', [
	credentialConflictSchema
		.extend({ code: z.literal('missing-id') })
		.meta({ id: 'PromotionCredentialMissingIdConflict' }),
	credentialConflictSchema
		.extend({ code: z.literal('conflicting-types') })
		.meta({ id: 'PromotionCredentialConflictingTypesConflict' }),
	credentialConflictSchema
		.extend({ code: z.literal('unknown-type') })
		.meta({ id: 'PromotionCredentialUnknownTypeConflict' }),
	credentialConflictSchema
		.extend({
			code: z.literal('type-mismatch'),
			targetType: z.string(),
		})
		.meta({ id: 'PromotionCredentialTypeMismatchConflict' }),
	credentialConflictSchema
		.extend({
			code: z.literal('incompatible-usage-scope'),
			usageScope: z.string(),
		})
		.meta({ id: 'PromotionCredentialIncompatibleUsageScopeConflict' }),
	z
		.object({
			kind: z.literal('variable'),
			code: z.literal('missing-definition'),
			name: z.string().min(1),
			referenceFiles: z.array(z.string()).min(1),
			consumers: consumersSchema,
		})
		.meta({ id: 'PromotionVariableMissingDefinitionConflict' }),
	z
		.object({
			kind: z.literal('project'),
			code: z.literal('project-not-team'),
			project: promotionBindingProjectSchema,
			filePath: z.string(),
			workflows: z.array(workflowSchema),
		})
		.meta({ id: 'PromotionProjectNotTeamConflict' }),
	/** A full apply deletes each team project that the package does not hold. */
	z
		.object({
			kind: z.literal('project'),
			code: z.literal('project-deletion'),
			project: promotionBindingProjectSchema,
		})
		.meta({ id: 'PromotionProjectDeletionConflict' }),
	z
		.object({
			kind: z.literal('data-table'),
			code: z.literal('destructive-change'),
			id: sourceId,
			name: z.string(),
			consumers: consumersSchema,
			changes: z.array(promotionDataTableChangeSchema).meta({
				description: "All proposed changes. Empty if you can't read the table.",
			}),
		})
		.meta({ id: 'PromotionDataTableDestructiveChangeConflict' }),
	/** The import refuses these workflows. `reason` holds the import detail, for logs and support. */
	z
		.object({
			kind: z.literal('workflow'),
			code: z.enum([
				'workflow-id-conflict',
				'lineage-conflict',
				'policy-violation',
				'missing-node-type',
				'workflow-forbidden',
			]),
			reason: z.string().optional(),
			consumers: consumersSchema,
		})
		.meta({ id: 'PromotionWorkflowConflict' }),
	/**
	 * The project role cannot create, move or rename this folder. `consumers` lists the workflows
	 * that the import writes into it, and is empty for an empty folder.
	 */
	z
		.object({
			kind: z.literal('folder'),
			code: z.literal('folder-forbidden'),
			id: sourceId,
			name: z.string(),
			reason: z.enum(['create', 'update']),
			consumers: z.array(promotionBindingConsumerSchema),
		})
		.meta({ id: 'PromotionFolderForbiddenConflict' }),
	z
		.object({
			kind: z.literal('data-table'),
			code: z.literal('data-table-conflict'),
			id: sourceId.optional(),
			name: z.string().optional(),
			/** The import's cause. The UI shows a message for each cause. */
			reason: dataTableUnresolvedKindSchema,
			consumers: consumersSchema,
		})
		.meta({ id: 'PromotionDataTableConflict' }),
	z
		.object({
			kind: z.literal('tag'),
			code: z.literal('tag-conflict'),
			id: sourceId.optional(),
			name: z.string().optional(),
			/** The import's cause. The UI shows a message for each cause. */
			reason: tagUnresolvedKindSchema,
			consumers: consumersSchema,
		})
		.meta({ id: 'PromotionTagConflict' }),
	/** Stops every workflow of the project. */
	z
		.object({
			kind: z.literal('project'),
			code: z.enum([
				'project-conflict',
				'check-not-run',
				'import-blocked',
				'project-not-on-branch',
			]),
			project: promotionBindingProjectSchema,
			reason: z.string().optional(),
		})
		.meta({ id: 'PromotionProjectConflict' }),
	/** Apply cannot move a workflow or folder between projects. The fields name both projects. */
	crossProjectMoveSchema
		.extend({
			kind: z.enum(['workflow', 'folder']),
			code: z.literal('moved'),
		})
		.meta({ id: 'PromotionMovedConflict' }),
]);

const promotionVariableShadowedWarningSchema = z.object({
	kind: z.literal('variable'),
	code: z.literal('variable-shadowed'),
	name: z.string().min(1),
	scope: z.object({ kind: z.literal('global') }),
	consumers: consumersSchema,
});

export const promotionMissingDependencyKindSchema = z.enum([
	'credential',
	'variable',
	'workflow',
	'dataTable',
]);

/**
 * Where a missing dependency stands for the user:
 * - `needs-action`: Apply only. The user can resolve it on this instance.
 * - `outside-access`: it is in a project that the user cannot access, or the branch does not hold
 *   it under a project (Apply, reason `not-on-branch`). The user cannot resolve it here.
 * - `other-project`: Promote only. It is in another project that the user can access. Promote does not include it.
 * - `personal`: Promote only. It is in a personal project, which a promotion does not carry.
 */
export const promotionMissingDependencyGroupSchema = z.enum([
	'needs-action',
	'outside-access',
	'other-project',
	'personal',
]);

/**
 * Promote reports `not-on-branch` and `personal-project`. Apply reports the other reasons, and
 * `not-on-branch` for a dependency that this instance lacks and that the branch does not hold
 * under a project.
 */
export const promotionMissingDependencyReasonSchema = z.enum([
	'not-on-branch',
	'personal-project',
	'not-on-instance',
	'not-shared',
	'type-mismatch',
	'unknown-type',
	'incompatible-usage-scope',
	'archived',
	'caller-policy',
]);

/**
 * A credential, variable, data table, sub-workflow or error workflow that a workflow of the operation
 * uses, and that is not on the branch after a Promote, or not usable on this instance after an Apply.
 * It never names the owner of the dependency. It names the project only when the user can read it.
 */
export const promotionMissingDependencySchema = z
	.object({
		kind: promotionMissingDependencyKindSchema.meta({
			description: '`workflow` includes sub-workflows and error workflows.',
		}),
		id: sourceId.optional().meta({
			description: 'ID the workflow references. Variables have no ID.',
		}),
		name: z.string(),
		credentialType: z.string().min(1).optional(),
		group: promotionMissingDependencyGroupSchema.meta({
			description:
				'For Apply, `needs-action` means you can fix the issue here. For Promote, `other-project` means the promotion excludes an accessible team project. `personal` means the dependency belongs to a personal project.\n\n' +
				"`outside-access` means you can't access the project or, for Apply, the branch has no project for the dependency (`not-on-branch`).",
		}),
		reason: promotionMissingDependencyReasonSchema,
		accessible: z.boolean().meta({
			description: "Whether you can access the dependency's project.",
		}),
		project: promotionBindingProjectSchema.optional().meta({
			description: 'Team project that owns the dependency. Only available for `other-project`.',
		}),
		blocking: z.boolean().meta({
			description:
				'If `true`, resolve the dependency before continuing. If `false`, you can continue with `confirmMissingDependencies`. Always `false` for Promote.',
		}),
		condition: z.enum(['target-selected', 'target-not-selected']).optional().meta({
			description:
				'In a project Apply preview, `target-selected` applies only if you select this workflow ID. `target-not-selected` applies only if you omit it. Without a condition, the issue applies to any selection.',
		}),
		consumers: z.array(promotionBindingConsumerSchema).meta({
			description:
				'Workflows that use this dependency. Empty if you selected an unused credential.',
		}),
	})
	.refine(({ kind, consumers }) => kind === 'credential' || consumers.length > 0, {
		error: 'Only a credential can have no consumers',
		path: ['consumers'],
	})
	.meta({ id: 'PromotionMissingDependency' });

/**
 * A dependency that a workflow references and that does not exist on the source instance. A data
 * table that the user cannot read gives the same warning.
 */
export const promotionDependencyWarningSchema = z
	.object({
		kind: promotionMissingDependencyKindSchema,
		code: z.literal('missing-on-source'),
		id: sourceId.optional(),
		name: z.string(),
		consumers: consumersSchema,
	})
	.meta({ id: 'PromotionDependencyWarning' });

/** What an Apply reports without stopping. */
export const promotionApplyWarningSchema = z
	.discriminatedUnion('code', [
		promotionVariableShadowedWarningSchema.meta({ id: 'PromotionVariableShadowedWarning' }),
	])
	.meta({ id: 'PromotionApplyWarning' });

/**
 * What stops an Apply. Source IDs define creation scope.
 * This result does not certify a complete mirror or authorize later writes.
 * Callers must enforce the permissions for their endpoint.
 */
export const promotionApplyCheckSchema = z
	.object({
		missingProjects: z.array(promotionMissingProjectSchema).meta({
			description:
				'Projects missing from this instance. The project creation API validates their details when you create them.',
		}),
		missingBindings: z.array(
			z.discriminatedUnion('kind', [
				promotionMissingCredentialBindingSchema.meta({ id: 'PromotionMissingCredentialBinding' }),
				promotionMissingVariableBindingSchema.meta({ id: 'PromotionMissingVariableBinding' }),
			]),
		),
		accessRequirements: z.array(promotionBindingAccessRequirementSchema),
		conflicts: z.array(promotionBindingConflictSchema),
		warnings: z.array(promotionApplyWarningSchema),
		missingDependencies: z.array(promotionMissingDependencySchema).meta({
			description:
				'Dependencies that workflows would still lack after Apply. For `needs-action`, see `missingBindings`, `accessRequirements`, or `conflicts` for details.',
		}),
	})
	// One component for the Apply results and the Apply preview.
	.meta({ id: 'PromotionApplyCheck' });

/**
 * The Apply check of the preview, with the moves between projects as separate lists.
 *
 * An intersection and not `.extend()`, so that the spec shows the Apply check as a `$ref` in an
 * `allOf`. zod-to-openapi writes an extended `.meta()` schema inline.
 */
export const promotionPreviewCheckSchema = z.intersection(
	promotionApplyCheckSchema,
	z.object({
		/**
		 * Workflows that the branch holds in one project and this instance holds in another, where one
		 * of the two is this project. Apply cannot move them between projects.
		 */
		movedWorkflows: z.array(crossProjectMoveSchema),
		/** Folders that the branch and this instance hold in different projects, as for workflows. */
		movedFolders: z.array(crossProjectMoveSchema),
	}),
);

export type PromotionBindingProject = z.infer<typeof promotionBindingProjectSchema>;
export type PromotionMissingProject = z.infer<typeof promotionMissingProjectSchema>;
export type PromotionBindingConsumer = z.infer<typeof promotionBindingConsumerSchema>;
export type PromotionVariableScope = z.infer<typeof promotionVariableScopeSchema>;
export type PromotionCredentialExpressionData = z.infer<
	typeof promotionCredentialExpressionDataSchema
>;
export type PromotionBindingConflict = z.infer<typeof promotionBindingConflictSchema>;
export type PromotionDataTableChange = z.infer<typeof promotionDataTableChangeSchema>;
export type PromotionApplyCheck = z.infer<typeof promotionApplyCheckSchema>;
export type PromotionPreviewCheck = z.infer<typeof promotionPreviewCheckSchema>;
export type PromotionMissingDependencyKind = z.infer<typeof promotionMissingDependencyKindSchema>;
export type PromotionMissingDependencyGroup = z.infer<typeof promotionMissingDependencyGroupSchema>;
export type PromotionMissingDependencyReason = z.infer<
	typeof promotionMissingDependencyReasonSchema
>;
export type PromotionMissingDependency = z.infer<typeof promotionMissingDependencySchema>;
export type PromotionDependencyWarning = z.infer<typeof promotionDependencyWarningSchema>;
export type PromotionApplyWarning = z.infer<typeof promotionApplyWarningSchema>;
