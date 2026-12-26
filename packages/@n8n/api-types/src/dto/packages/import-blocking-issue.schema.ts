import { z } from 'zod';
import { skillImportIssueSchema } from './skill-import.schema';

import {
	credentialConflictFieldDocs,
	credentialConflictIssueOpenApi,
	credentialPolicyViolationFieldDocs,
	credentialPolicyViolationIssueOpenApi,
	credentialUnresolvedFieldDocs,
	credentialUnresolvedIssueOpenApi,
	credentialUpdateForbiddenFieldDocs,
	credentialUpdateForbiddenIssueOpenApi,
	dataTableSchemaOperationOpenApi,
	dataTableUnresolvedFieldDocs,
	dataTableUnresolvedIssueOpenApi,
	folderConflictFieldDocs,
	folderConflictIssueOpenApi,
	folderRemovalForbiddenFieldDocs,
	folderRemovalForbiddenIssueOpenApi,
	folderWriteForbiddenFieldDocs,
	folderWriteForbiddenIssueOpenApi,
	missingNodeTypeFieldDocs,
	missingNodeTypeIssueOpenApi,
	policyCheckFailedIssueOpenApi,
	policyViolationFieldDocs,
	policyViolationIssueOpenApi,
	projectConflictFieldDocs,
	projectConflictIssueOpenApi,
	tagUnresolvedFieldDocs,
	tagUnresolvedIssueOpenApi,
	variableConflictFieldDocs,
	variableConflictIssueOpenApi,
	variableLimitExceededFieldDocs,
	variableLimitExceededIssueOpenApi,
	variableUnresolvedFieldDocs,
	variableUnresolvedIssueOpenApi,
	workflowArchiveForbiddenFieldDocs,
	workflowArchiveForbiddenIssueOpenApi,
	workflowConflictIssueOpenApi,
	workflowFolderConflictFieldDocs,
	workflowFolderConflictIssueOpenApi,
	workflowIdConflictFieldDocs,
	workflowIdConflictIssueOpenApi,
	workflowLineageConflictIssueOpenApi,
	workflowRemovalConflictFieldDocs,
	workflowRemovalConflictIssueOpenApi,
	workflowRemovalForbiddenFieldDocs,
	workflowRemovalForbiddenIssueOpenApi,
	workflowWriteForbiddenFieldDocs,
	workflowWriteForbiddenIssueOpenApi,
} from './import-blocking-issue.openapi';
import { dataTableColumnTypeSchema } from '../../schemas/data-table.schema';
import { policyViolationSchema } from '../../schemas/policy-violation.schema';

export const packageRequirementConsumerSchema = z
	.object({
		kind: z.enum(['workflow', 'agent']),
		id: z.string().min(1),
	})
	.meta({ id: 'PackageRequirementConsumer' });

/**
 * A reason an import cannot proceed, matching the `BlockingIssue` union in
 * `packages/cli/src/modules/n8n-packages/n8n-packages.types.ts`. A type-level test in
 * `packages/cli` (`blocking-issue-schema-contract.test.ts`) fails when either side gains, loses, or
 * reshapes a field the other doesn't mirror.
 *
 * Field and schema descriptions live in the sibling `import-blocking-issue.openapi.ts` to keep
 * this file focused on shape.
 */
const workflowConflictIssueSchema = z
	.object({
		type: z.literal('workflow-conflict'),
		sourceWorkflowId: z.string(),
		existingWorkflowId: z.string(),
		name: z.string(),
	})
	.meta(workflowConflictIssueOpenApi);

const workflowLineageConflictIssueSchema = z
	.object({
		type: z.literal('workflow-lineage-conflict'),
		sourceWorkflowId: z.string(),
		projectId: z.string(),
		existingWorkflows: z.array(
			z.object({
				id: z.string(),
				name: z.string(),
				isArchived: z.boolean(),
			}),
		),
	})
	.meta(workflowLineageConflictIssueOpenApi);

const workflowIdConflictIssueSchema = z
	.object({
		type: z.literal('workflow-id-conflict'),
		sourceWorkflowId: z.string(),
		existingWorkflowId: z.string(),
		existingProjectId: z.string().nullable().meta(workflowIdConflictFieldDocs.existingProjectId),
		isArchived: z.boolean().meta(workflowIdConflictFieldDocs.isArchived),
		name: z.string(),
	})
	.meta(workflowIdConflictIssueOpenApi);

const workflowFolderConflictIssueSchema = z
	.object({
		type: z.literal('workflow-folder-conflict'),
		sourceWorkflowId: z.string(),
		existingWorkflowId: z.string(),
		existingParentFolderId: z
			.string()
			.nullable()
			.meta(workflowFolderConflictFieldDocs.existingParentFolderId),
		targetFolderId: z.string().nullable().meta(workflowFolderConflictFieldDocs.targetFolderId),
		name: z.string(),
	})
	.meta(workflowFolderConflictIssueOpenApi);

const workflowArchiveForbiddenIssueSchema = z
	.object({
		type: z.literal('workflow-archive-forbidden'),
		sourceWorkflowId: z.string(),
		existingWorkflowId: z.string(),
		name: z.string(),
		projectId: z.string().meta(workflowArchiveForbiddenFieldDocs.projectId),
		transition: z.enum(['archive', 'unarchive']).meta(workflowArchiveForbiddenFieldDocs.transition),
	})
	.meta(workflowArchiveForbiddenIssueOpenApi);

const workflowWriteForbiddenIssueSchema = z
	.object({
		type: z.literal('workflow-write-forbidden'),
		sourceWorkflowId: z.string(),
		existingWorkflowId: z
			.string()
			.optional()
			.meta(workflowWriteForbiddenFieldDocs.existingWorkflowId),
		name: z.string(),
		projectId: z.string().meta(workflowWriteForbiddenFieldDocs.projectId),
		action: z.enum(['create', 'update']).meta(workflowWriteForbiddenFieldDocs.action),
	})
	.meta(workflowWriteForbiddenIssueOpenApi);

const credentialUnresolvedIssueSchema = z
	.object({
		type: z.literal('credential-unresolved'),
		kind: z.enum(['not_found', 'unknown_type', 'source_not_found', 'type_mismatch']),
		reason: z
			.enum([
				'not-on-instance',
				'access-required',
				'incompatible-usage-scope',
				'used-in-several-projects',
			])
			.optional()
			.meta(credentialUnresolvedFieldDocs.reason),
		sourceId: z.string(),
		targetId: z.string().optional().meta(credentialUnresolvedFieldDocs.targetId),
		expectedType: z.string().optional().meta(credentialUnresolvedFieldDocs.expectedType),
		actualType: z.string().optional().meta(credentialUnresolvedFieldDocs.actualType),
		usedBy: z.array(packageRequirementConsumerSchema),
	})
	.meta(credentialUnresolvedIssueOpenApi);

const credentialConflictIssueSchema = z
	.object({
		type: z.literal('credential-conflict'),
		kind: z.enum(['differs', 'divergent']).meta(credentialConflictFieldDocs.kind),
		targetId: z.string().meta(credentialConflictFieldDocs.targetId),
		sourceIds: z.array(z.string()).meta(credentialConflictFieldDocs.sourceIds),
		name: z.string().meta(credentialConflictFieldDocs.name),
		usedBy: z.array(packageRequirementConsumerSchema).meta(credentialConflictFieldDocs.usedBy),
	})
	.meta(credentialConflictIssueOpenApi);

const credentialUpdateForbiddenIssueSchema = z
	.object({
		type: z.literal('credential-update-forbidden'),
		targetId: z.string().meta(credentialUpdateForbiddenFieldDocs.targetId),
		sourceIds: z.array(z.string()).meta(credentialUpdateForbiddenFieldDocs.sourceIds),
		name: z.string().meta(credentialUpdateForbiddenFieldDocs.name),
		usedBy: z
			.array(packageRequirementConsumerSchema)
			.meta(credentialUpdateForbiddenFieldDocs.usedBy),
	})
	.meta(credentialUpdateForbiddenIssueOpenApi);

const projectConflictIssueSchema = z
	.object({
		type: z.literal('project-conflict'),
		kind: z
			.enum(['fail-policy', 'not-team', 'update-forbidden', 'create-forbidden', 'license'])
			.meta(projectConflictFieldDocs.kind),
		sourceProjectId: z.string(),
		name: z.string().meta(projectConflictFieldDocs.name),
	})
	.meta(projectConflictIssueOpenApi);

const folderConflictIssueSchema = z
	.object({
		type: z.literal('folder-conflict'),
		kind: z.enum(['parent-mismatch', 'id-in-other-project', 'fail-policy']),
		sourceFolderId: z.string(),
		name: z.string(),
		existingParentFolderId: z
			.string()
			.nullable()
			.optional()
			.meta(folderConflictFieldDocs.existingParentFolderId),
		expectedParentFolderId: z
			.string()
			.nullable()
			.optional()
			.meta(folderConflictFieldDocs.expectedParentFolderId),
		existingProjectId: z
			.string()
			.nullable()
			.optional()
			.meta(folderConflictFieldDocs.existingProjectId),
	})
	.meta(folderConflictIssueOpenApi);

const workflowRemovalForbiddenIssueSchema = z
	.object({
		type: z.literal('workflow-removal-forbidden'),
		workflowId: z.string(),
		name: z.string(),
		projectId: z.string().meta(workflowRemovalForbiddenFieldDocs.projectId),
	})
	.meta(workflowRemovalForbiddenIssueOpenApi);

const workflowRemovalConflictIssueSchema = z
	.object({
		type: z.literal('workflow-removal-conflict'),
		sourceWorkflowId: z.string(),
		workflowId: z.string().meta(workflowRemovalConflictFieldDocs.workflowId),
		projectId: z.string(),
	})
	.meta(workflowRemovalConflictIssueOpenApi);

const folderRemovalForbiddenIssueSchema = z
	.object({
		type: z.literal('folder-removal-forbidden'),
		folderId: z.string(),
		name: z.string(),
		projectId: z.string().meta(folderRemovalForbiddenFieldDocs.projectId),
	})
	.meta(folderRemovalForbiddenIssueOpenApi);

const folderWriteForbiddenIssueSchema = z
	.object({
		type: z.literal('folder-write-forbidden'),
		sourceFolderId: z.string(),
		name: z.string(),
		projectId: z.string().meta(folderWriteForbiddenFieldDocs.projectId),
		action: z.enum(['create', 'update']).meta(folderWriteForbiddenFieldDocs.action),
		usedBy: z.array(packageRequirementConsumerSchema).meta(folderWriteForbiddenFieldDocs.usedBy),
	})
	.meta(folderWriteForbiddenIssueOpenApi);

/** `destructive` operations remove the values in a column. */
const dataTableSchemaOperationSchema = z
	.discriminatedUnion('kind', [
		z
			.object({
				kind: z.literal('add-column'),
				column: z.string(),
				type: dataTableColumnTypeSchema,
				destructive: z.literal(false),
			})
			.meta({ id: 'ImportDataTableAddColumnOperation' }),
		z
			.object({
				kind: z.literal('remove-column'),
				column: z.string(),
				type: dataTableColumnTypeSchema,
				destructive: z.literal(true),
			})
			.meta({ id: 'ImportDataTableRemoveColumnOperation' }),
		z
			.object({
				kind: z.literal('change-column-type'),
				column: z.string(),
				from: dataTableColumnTypeSchema,
				to: dataTableColumnTypeSchema,
				destructive: z.literal(true),
			})
			.meta({ id: 'ImportDataTableChangeColumnTypeOperation' }),
		z
			.object({
				kind: z.literal('rename-column'),
				from: z.string(),
				to: z.string(),
				destructive: z.literal(false),
			})
			.meta({ id: 'ImportDataTableRenameColumnOperation' }),
		z
			.object({
				kind: z.literal('reorder-columns'),
				destructive: z.literal(false),
			})
			.meta({ id: 'ImportDataTableReorderColumnsOperation' }),
		z
			.object({
				kind: z.literal('rename-table'),
				from: z.string(),
				to: z.string(),
				destructive: z.literal(false),
			})
			.meta({ id: 'ImportDataTableRenameTableOperation' }),
	])
	.meta(dataTableSchemaOperationOpenApi);

export const dataTableUnresolvedKindSchema = z.enum([
	'missing',
	'id-conflict',
	'name-conflict',
	'schema-incompatible',
	'module-disabled',
	'permission-denied',
	'column-id-conflict',
]);

const dataTableUnresolvedIssueSchema = z
	.object({
		type: z.literal('data-table-unresolved'),
		kind: dataTableUnresolvedKindSchema,
		sourceId: z.string().optional().meta(dataTableUnresolvedFieldDocs.sourceId),
		name: z.string().optional(),
		existingProjectId: z.string().optional().meta(dataTableUnresolvedFieldDocs.existingProjectId),
		missingColumns: z
			.array(z.string())
			.optional()
			.meta(dataTableUnresolvedFieldDocs.missingColumns),
		typeMismatches: z
			.array(
				z.object({
					column: z.string(),
					expectedType: z.string(),
					actualType: z.string(),
				}),
			)
			.optional()
			.meta(dataTableUnresolvedFieldDocs.typeMismatches),
		extraColumns: z.array(z.string()).optional().meta(dataTableUnresolvedFieldDocs.extraColumns),
		overwriteChanges: z
			.array(dataTableSchemaOperationSchema)
			.optional()
			.meta(dataTableUnresolvedFieldDocs.overwriteChanges),
		missingScope: z
			.enum(['dataTable:create', 'dataTable:update'])
			.optional()
			.meta(dataTableUnresolvedFieldDocs.missingScope),
		conflictingTableId: z.string().optional().meta(dataTableUnresolvedFieldDocs.conflictingTableId),
		currentName: z.string().optional().meta(dataTableUnresolvedFieldDocs.currentName),
		column: z
			.object({ id: z.string(), name: z.string() })
			.optional()
			.meta(dataTableUnresolvedFieldDocs.column),
		usedBy: z.array(packageRequirementConsumerSchema),
	})
	.meta(dataTableUnresolvedIssueOpenApi);

export const tagUnresolvedKindSchema = z.enum([
	'rename-drift',
	'name-collision',
	'invalid-name',
	'invalid-id',
	'permission-denied',
]);

const tagUnresolvedIssueSchema = z
	.object({
		type: z.literal('tag-unresolved'),
		kind: tagUnresolvedKindSchema,
		sourceId: z.string().optional().meta(tagUnresolvedFieldDocs.sourceId),
		name: z.string().optional().meta(tagUnresolvedFieldDocs.name),
		missingScope: z
			.enum(['tag:create', 'tag:update'])
			.optional()
			.meta(tagUnresolvedFieldDocs.missingScope),
		existingTagId: z.string().optional().meta(tagUnresolvedFieldDocs.existingTagId),
		existingName: z.string().optional().meta(tagUnresolvedFieldDocs.existingName),
		usedBy: z.array(packageRequirementConsumerSchema).meta(tagUnresolvedFieldDocs.usedBy),
	})
	.meta(tagUnresolvedIssueOpenApi);

const variableUnresolvedIssueSchema = z
	.object({
		type: z.literal('variable-unresolved'),
		name: z.string().meta(variableUnresolvedFieldDocs.name),
		usedBy: z.array(packageRequirementConsumerSchema),
	})
	.meta(variableUnresolvedIssueOpenApi);

const variableConflictIssueSchema = z
	.object({
		type: z.literal('variable-conflict'),
		name: z.string().meta(variableConflictFieldDocs.name),
		projectId: z.string().optional().meta(variableConflictFieldDocs.projectId),
		usedBy: z.array(packageRequirementConsumerSchema),
	})
	.meta(variableConflictIssueOpenApi);

const variableLimitExceededIssueSchema = z
	.object({
		type: z.literal('variable-limit-exceeded'),
		limit: z.number().int().meta(variableLimitExceededFieldDocs.limit),
		// Can be negative after a licence downgrade, so no `.nonnegative()`.
		remaining: z.number().int().meta(variableLimitExceededFieldDocs.remaining),
		requested: z.number().int().meta(variableLimitExceededFieldDocs.requested),
		names: z.array(z.string()).meta(variableLimitExceededFieldDocs.names),
		usedBy: z.array(packageRequirementConsumerSchema).meta(variableLimitExceededFieldDocs.usedBy),
	})
	.meta(variableLimitExceededIssueOpenApi);

const missingNodeTypeIssueSchema = z
	.object({
		type: z.literal('missing-node-type'),
		nodeType: z.string().meta(missingNodeTypeFieldDocs.nodeType),
		typeVersion: z.number().meta(missingNodeTypeFieldDocs.typeVersion),
		usedBy: z.array(packageRequirementConsumerSchema).meta(missingNodeTypeFieldDocs.usedBy),
	})
	.meta(missingNodeTypeIssueOpenApi);

const policyViolationIssueSchema = z
	.object({
		type: z.literal('policy-violation'),
		sourceWorkflowId: z.string().meta(policyViolationFieldDocs.sourceWorkflowId),
		name: z.string(),
		violations: z.array(policyViolationSchema),
	})
	.meta(policyViolationIssueOpenApi);

const policyCheckFailedIssueSchema = z
	.object({
		type: z.literal('policy-check-failed'),
		point: z.enum(['contentImport', 'credentialSave']),
	})
	.meta(policyCheckFailedIssueOpenApi);

const credentialPolicyViolationIssueSchema = z
	.object({
		type: z.literal('credential-policy-violation'),
		sourceId: z.string().meta(credentialPolicyViolationFieldDocs.sourceId),
		targetId: z.string().optional().meta(credentialPolicyViolationFieldDocs.targetId),
		name: z.string().optional(),
		credentialType: z.string(),
		usedBy: z
			.array(packageRequirementConsumerSchema)
			.meta(credentialPolicyViolationFieldDocs.usedBy),
		violations: z.array(policyViolationSchema),
	})
	.meta(credentialPolicyViolationIssueOpenApi);

export const importBlockingIssueSchema = z
	.discriminatedUnion('type', [
		skillImportIssueSchema.meta({ id: 'ImportSkillIssue' }),
		z
			.object({
				type: z.literal('preference-conflict'),
				kind: z.enum(['conflict', 'forbidden', 'invalid', 'unavailable']),
				preferenceId: z.string().optional(),
				message: z.string(),
			})
			.meta({ id: 'ImportPreferenceConflictIssue' }),
		z
			.object({
				type: z.literal('agent-conflict'),
				kind: z.enum(['existing', 'id', 'task-id']),
				sourceAgentId: z.string(),
				projectId: z.string(),
				sourceTaskId: z.string().optional(),
				targetIds: z.array(z.string()),
			})
			.meta({ id: 'ImportAgentConflictIssue' }),
		z
			.object({
				type: z.literal('agent-invalid'),
				sourceAgentId: z.string(),
				path: z.string(),
				message: z.string(),
			})
			.meta({ id: 'ImportAgentInvalidIssue' }),
		z
			.object({
				type: z.literal('agent-dependency-unresolved'),
				sourceAgentId: z.string(),
				projectId: z.string(),
				dependencyType: z.enum(['agent', 'workflow', 'credential']),
				referenceId: z.string(),
				path: z.string(),
				reason: z.enum(['missing', 'inaccessible', 'ambiguous', 'unsupported']),
			})
			.meta({ id: 'ImportAgentDependencyUnresolvedIssue' }),
		z
			.object({
				type: z.literal('agent-policy-violation'),
				sourceAgentId: z.string(),
				name: z.string(),
				violations: z.array(policyViolationSchema),
			})
			.meta({ id: 'ImportAgentPolicyViolationIssue' }),
		workflowConflictIssueSchema.meta({ id: 'ImportWorkflowConflictIssue' }),
		workflowLineageConflictIssueSchema.meta({ id: 'ImportWorkflowLineageConflictIssue' }),
		workflowIdConflictIssueSchema.meta({ id: 'ImportWorkflowIdConflictIssue' }),
		workflowFolderConflictIssueSchema.meta({ id: 'ImportWorkflowFolderConflictIssue' }),
		workflowArchiveForbiddenIssueSchema.meta({ id: 'ImportWorkflowArchiveForbiddenIssue' }),
		workflowWriteForbiddenIssueSchema.meta({ id: 'ImportWorkflowWriteForbiddenIssue' }),
		credentialUnresolvedIssueSchema.meta({ id: 'ImportCredentialUnresolvedIssue' }),
		credentialConflictIssueSchema.meta({ id: 'ImportCredentialConflictIssue' }),
		credentialUpdateForbiddenIssueSchema.meta({ id: 'ImportCredentialUpdateForbiddenIssue' }),
		projectConflictIssueSchema.meta({ id: 'ImportProjectConflictIssue' }),
		folderConflictIssueSchema.meta({ id: 'ImportFolderConflictIssue' }),
		workflowRemovalForbiddenIssueSchema.meta({ id: 'ImportWorkflowRemovalForbiddenIssue' }),
		workflowRemovalConflictIssueSchema.meta({ id: 'ImportWorkflowRemovalConflictIssue' }),
		folderRemovalForbiddenIssueSchema.meta({ id: 'ImportFolderRemovalForbiddenIssue' }),
		folderWriteForbiddenIssueSchema.meta({ id: 'ImportFolderWriteForbiddenIssue' }),
		dataTableUnresolvedIssueSchema.meta({ id: 'ImportDataTableUnresolvedIssue' }),
		tagUnresolvedIssueSchema.meta({ id: 'ImportTagUnresolvedIssue' }),
		variableUnresolvedIssueSchema.meta({ id: 'ImportVariableUnresolvedIssue' }),
		variableConflictIssueSchema.meta({ id: 'ImportVariableConflictIssue' }),
		variableLimitExceededIssueSchema.meta({ id: 'ImportVariableLimitExceededIssue' }),
		missingNodeTypeIssueSchema.meta({ id: 'ImportMissingNodeTypeIssue' }),
		policyViolationIssueSchema.meta({ id: 'ImportPolicyViolationIssue' }),
		policyCheckFailedIssueSchema.meta({ id: 'ImportPolicyCheckFailedIssue' }),
		credentialPolicyViolationIssueSchema.meta({ id: 'ImportCredentialPolicyViolationIssue' }),
	])
	.refine(
		(issue) =>
			issue.type !== 'agent-conflict' ||
			(issue.kind === 'task-id') === (issue.sourceTaskId !== undefined),
		{
			path: ['sourceTaskId'],
			message: 'Task ID conflicts require sourceTaskId. Other conflicts must omit it.',
		},
	)
	.meta({ id: 'ImportBlockingIssue' });

export type ImportBlockingIssue = z.infer<typeof importBlockingIssueSchema>;
