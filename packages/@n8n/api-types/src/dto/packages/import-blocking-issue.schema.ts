import '../../openapi-extend';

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
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export const packageRequirementConsumerSchema = z
	.object({
		kind: z.enum(['workflow', 'agent']),
		id: z.string().min(1),
	})
	.openapi('PackageRequirementConsumer');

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
	.openapi(workflowConflictIssueOpenApi);

const workflowLineageConflictIssueSchema = z
	.object({
		type: z.literal('workflow-lineage-conflict'),
		sourceWorkflowId: z.string(),
		projectId: z.string(),
		existingWorkflows: z
			.array(
				z.object({
					id: z.string(),
					name: z.string(),
					isArchived: z.boolean(),
				}),
			)
			.max(ARRAY_MAX_LENGTH),
	})
	.openapi(workflowLineageConflictIssueOpenApi);

const workflowIdConflictIssueSchema = z
	.object({
		type: z.literal('workflow-id-conflict'),
		sourceWorkflowId: z.string(),
		existingWorkflowId: z.string(),
		existingProjectId: z.string().nullable().openapi(workflowIdConflictFieldDocs.existingProjectId),
		isArchived: z.boolean().openapi(workflowIdConflictFieldDocs.isArchived),
		name: z.string(),
	})
	.openapi(workflowIdConflictIssueOpenApi);

const workflowFolderConflictIssueSchema = z
	.object({
		type: z.literal('workflow-folder-conflict'),
		sourceWorkflowId: z.string(),
		existingWorkflowId: z.string(),
		existingParentFolderId: z
			.string()
			.nullable()
			.openapi(workflowFolderConflictFieldDocs.existingParentFolderId),
		targetFolderId: z.string().nullable().openapi(workflowFolderConflictFieldDocs.targetFolderId),
		name: z.string(),
	})
	.openapi(workflowFolderConflictIssueOpenApi);

const workflowArchiveForbiddenIssueSchema = z
	.object({
		type: z.literal('workflow-archive-forbidden'),
		sourceWorkflowId: z.string(),
		existingWorkflowId: z.string(),
		name: z.string(),
		projectId: z.string().openapi(workflowArchiveForbiddenFieldDocs.projectId),
		transition: z
			.enum(['archive', 'unarchive'])
			.openapi(workflowArchiveForbiddenFieldDocs.transition),
	})
	.openapi(workflowArchiveForbiddenIssueOpenApi);

const workflowWriteForbiddenIssueSchema = z
	.object({
		type: z.literal('workflow-write-forbidden'),
		sourceWorkflowId: z.string(),
		existingWorkflowId: z
			.string()
			.optional()
			.openapi(workflowWriteForbiddenFieldDocs.existingWorkflowId),
		name: z.string(),
		projectId: z.string().openapi(workflowWriteForbiddenFieldDocs.projectId),
		action: z.enum(['create', 'update']).openapi(workflowWriteForbiddenFieldDocs.action),
	})
	.openapi(workflowWriteForbiddenIssueOpenApi);

const credentialUnresolvedIssueSchema = z
	.object({
		type: z.literal('credential-unresolved'),
		kind: z.enum(['not_found', 'unknown_type', 'source_not_found', 'type_mismatch']),
		reason: z
			.enum(['not-on-instance', 'access-required', 'incompatible-usage-scope'])
			.optional()
			.openapi(credentialUnresolvedFieldDocs.reason),
		sourceId: z.string(),
		targetId: z.string().optional().openapi(credentialUnresolvedFieldDocs.targetId),
		expectedType: z.string().optional().openapi(credentialUnresolvedFieldDocs.expectedType),
		actualType: z.string().optional().openapi(credentialUnresolvedFieldDocs.actualType),
		usedBy: z.array(packageRequirementConsumerSchema).max(ARRAY_MAX_LENGTH),
	})
	.openapi(credentialUnresolvedIssueOpenApi);

const credentialConflictIssueSchema = z
	.object({
		type: z.literal('credential-conflict'),
		kind: z.enum(['differs', 'divergent']).openapi(credentialConflictFieldDocs.kind),
		targetId: z.string().openapi(credentialConflictFieldDocs.targetId),
		sourceIds: z
			.array(z.string())
			.max(ARRAY_MAX_LENGTH)
			.openapi(credentialConflictFieldDocs.sourceIds),
		name: z.string().openapi(credentialConflictFieldDocs.name),
		usedBy: z
			.array(packageRequirementConsumerSchema)
			.max(ARRAY_MAX_LENGTH)
			.openapi(credentialConflictFieldDocs.usedBy),
	})
	.openapi(credentialConflictIssueOpenApi);

const credentialUpdateForbiddenIssueSchema = z
	.object({
		type: z.literal('credential-update-forbidden'),
		targetId: z.string().openapi(credentialUpdateForbiddenFieldDocs.targetId),
		sourceIds: z
			.array(z.string())
			.max(ARRAY_MAX_LENGTH)
			.openapi(credentialUpdateForbiddenFieldDocs.sourceIds),
		name: z.string().openapi(credentialUpdateForbiddenFieldDocs.name),
		usedBy: z
			.array(packageRequirementConsumerSchema)
			.max(ARRAY_MAX_LENGTH)
			.openapi(credentialUpdateForbiddenFieldDocs.usedBy),
	})
	.openapi(credentialUpdateForbiddenIssueOpenApi);

const projectConflictIssueSchema = z
	.object({
		type: z.literal('project-conflict'),
		kind: z
			.enum(['fail-policy', 'not-team', 'update-forbidden', 'create-forbidden', 'license'])
			.openapi(projectConflictFieldDocs.kind),
		sourceProjectId: z.string(),
		name: z.string().openapi(projectConflictFieldDocs.name),
	})
	.openapi(projectConflictIssueOpenApi);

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
			.openapi(folderConflictFieldDocs.existingParentFolderId),
		expectedParentFolderId: z
			.string()
			.nullable()
			.optional()
			.openapi(folderConflictFieldDocs.expectedParentFolderId),
		existingProjectId: z
			.string()
			.nullable()
			.optional()
			.openapi(folderConflictFieldDocs.existingProjectId),
	})
	.openapi(folderConflictIssueOpenApi);

const workflowRemovalForbiddenIssueSchema = z
	.object({
		type: z.literal('workflow-removal-forbidden'),
		workflowId: z.string(),
		name: z.string(),
		projectId: z.string().openapi(workflowRemovalForbiddenFieldDocs.projectId),
	})
	.openapi(workflowRemovalForbiddenIssueOpenApi);

const workflowRemovalConflictIssueSchema = z
	.object({
		type: z.literal('workflow-removal-conflict'),
		sourceWorkflowId: z.string(),
		workflowId: z.string().openapi(workflowRemovalConflictFieldDocs.workflowId),
		projectId: z.string(),
	})
	.openapi(workflowRemovalConflictIssueOpenApi);

const folderRemovalForbiddenIssueSchema = z
	.object({
		type: z.literal('folder-removal-forbidden'),
		folderId: z.string(),
		name: z.string(),
		projectId: z.string().openapi(folderRemovalForbiddenFieldDocs.projectId),
	})
	.openapi(folderRemovalForbiddenIssueOpenApi);

const folderWriteForbiddenIssueSchema = z
	.object({
		type: z.literal('folder-write-forbidden'),
		sourceFolderId: z.string(),
		name: z.string(),
		projectId: z.string().openapi(folderWriteForbiddenFieldDocs.projectId),
		action: z.enum(['create', 'update']).openapi(folderWriteForbiddenFieldDocs.action),
		usedBy: z
			.array(packageRequirementConsumerSchema)
			.max(ARRAY_MAX_LENGTH)
			.openapi(folderWriteForbiddenFieldDocs.usedBy),
	})
	.openapi(folderWriteForbiddenIssueOpenApi);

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
			.openapi('ImportDataTableAddColumnOperation'),
		z
			.object({
				kind: z.literal('remove-column'),
				column: z.string(),
				type: dataTableColumnTypeSchema,
				destructive: z.literal(true),
			})
			.openapi('ImportDataTableRemoveColumnOperation'),
		z
			.object({
				kind: z.literal('change-column-type'),
				column: z.string(),
				from: dataTableColumnTypeSchema,
				to: dataTableColumnTypeSchema,
				destructive: z.literal(true),
			})
			.openapi('ImportDataTableChangeColumnTypeOperation'),
		z
			.object({
				kind: z.literal('rename-column'),
				from: z.string(),
				to: z.string(),
				destructive: z.literal(false),
			})
			.openapi('ImportDataTableRenameColumnOperation'),
		z
			.object({
				kind: z.literal('reorder-columns'),
				destructive: z.literal(false),
			})
			.openapi('ImportDataTableReorderColumnsOperation'),
		z
			.object({
				kind: z.literal('rename-table'),
				from: z.string(),
				to: z.string(),
				destructive: z.literal(false),
			})
			.openapi('ImportDataTableRenameTableOperation'),
	])
	.openapi(dataTableSchemaOperationOpenApi);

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
		sourceId: z.string().optional().openapi(dataTableUnresolvedFieldDocs.sourceId),
		name: z.string().optional(),
		existingProjectId: z
			.string()
			.optional()
			.openapi(dataTableUnresolvedFieldDocs.existingProjectId),
		missingColumns: z
			.array(z.string())
			.max(ARRAY_MAX_LENGTH)
			.optional()
			.openapi(dataTableUnresolvedFieldDocs.missingColumns),
		typeMismatches: z
			.array(
				z.object({
					column: z.string(),
					expectedType: z.string(),
					actualType: z.string(),
				}),
			)
			.max(ARRAY_MAX_LENGTH)
			.optional()
			.openapi(dataTableUnresolvedFieldDocs.typeMismatches),
		extraColumns: z
			.array(z.string())
			.max(ARRAY_MAX_LENGTH)
			.optional()
			.openapi(dataTableUnresolvedFieldDocs.extraColumns),
		overwriteChanges: z
			.array(dataTableSchemaOperationSchema)
			.max(ARRAY_MAX_LENGTH)
			.optional()
			.openapi(dataTableUnresolvedFieldDocs.overwriteChanges),
		missingScope: z
			.enum(['dataTable:create', 'dataTable:update'])
			.optional()
			.openapi(dataTableUnresolvedFieldDocs.missingScope),
		conflictingTableId: z
			.string()
			.optional()
			.openapi(dataTableUnresolvedFieldDocs.conflictingTableId),
		currentName: z.string().optional().openapi(dataTableUnresolvedFieldDocs.currentName),
		column: z
			.object({ id: z.string(), name: z.string() })
			.optional()
			.openapi(dataTableUnresolvedFieldDocs.column),
		usedBy: z.array(packageRequirementConsumerSchema).max(ARRAY_MAX_LENGTH),
	})
	.openapi(dataTableUnresolvedIssueOpenApi);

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
		sourceId: z.string().optional().openapi(tagUnresolvedFieldDocs.sourceId),
		name: z.string().optional().openapi(tagUnresolvedFieldDocs.name),
		missingScope: z
			.enum(['tag:create', 'tag:update'])
			.optional()
			.openapi(tagUnresolvedFieldDocs.missingScope),
		existingTagId: z.string().optional().openapi(tagUnresolvedFieldDocs.existingTagId),
		existingName: z.string().optional().openapi(tagUnresolvedFieldDocs.existingName),
		usedBy: z
			.array(packageRequirementConsumerSchema)
			.max(ARRAY_MAX_LENGTH)
			.openapi(tagUnresolvedFieldDocs.usedBy),
	})
	.openapi(tagUnresolvedIssueOpenApi);

const variableUnresolvedIssueSchema = z
	.object({
		type: z.literal('variable-unresolved'),
		name: z.string().openapi(variableUnresolvedFieldDocs.name),
		usedBy: z.array(packageRequirementConsumerSchema).max(ARRAY_MAX_LENGTH),
	})
	.openapi(variableUnresolvedIssueOpenApi);

const variableConflictIssueSchema = z
	.object({
		type: z.literal('variable-conflict'),
		name: z.string().openapi(variableConflictFieldDocs.name),
		projectId: z.string().optional().openapi(variableConflictFieldDocs.projectId),
		usedBy: z.array(packageRequirementConsumerSchema).max(ARRAY_MAX_LENGTH),
	})
	.openapi(variableConflictIssueOpenApi);

const variableLimitExceededIssueSchema = z
	.object({
		type: z.literal('variable-limit-exceeded'),
		limit: z.number().int().openapi(variableLimitExceededFieldDocs.limit),
		// Can be negative after a licence downgrade, so no `.nonnegative()`.
		remaining: z.number().int().openapi(variableLimitExceededFieldDocs.remaining),
		requested: z.number().int().openapi(variableLimitExceededFieldDocs.requested),
		names: z.array(z.string()).max(ARRAY_MAX_LENGTH).openapi(variableLimitExceededFieldDocs.names),
		usedBy: z
			.array(packageRequirementConsumerSchema)
			.max(ARRAY_MAX_LENGTH)
			.openapi(variableLimitExceededFieldDocs.usedBy),
	})
	.openapi(variableLimitExceededIssueOpenApi);

const missingNodeTypeIssueSchema = z
	.object({
		type: z.literal('missing-node-type'),
		nodeType: z.string().openapi(missingNodeTypeFieldDocs.nodeType),
		typeVersion: z.number().openapi(missingNodeTypeFieldDocs.typeVersion),
		usedBy: z
			.array(packageRequirementConsumerSchema)
			.max(ARRAY_MAX_LENGTH)
			.openapi(missingNodeTypeFieldDocs.usedBy),
	})
	.openapi(missingNodeTypeIssueOpenApi);

const policyViolationIssueSchema = z
	.object({
		type: z.literal('policy-violation'),
		sourceWorkflowId: z.string().openapi(policyViolationFieldDocs.sourceWorkflowId),
		name: z.string(),
		violations: z.array(policyViolationSchema).max(ARRAY_MAX_LENGTH),
	})
	.openapi(policyViolationIssueOpenApi);

const policyCheckFailedIssueSchema = z
	.object({
		type: z.literal('policy-check-failed'),
		point: z.enum(['contentImport', 'credentialSave']),
	})
	.openapi(policyCheckFailedIssueOpenApi);

const credentialPolicyViolationIssueSchema = z
	.object({
		type: z.literal('credential-policy-violation'),
		sourceId: z.string().openapi(credentialPolicyViolationFieldDocs.sourceId),
		targetId: z.string().optional().openapi(credentialPolicyViolationFieldDocs.targetId),
		name: z.string().optional(),
		credentialType: z.string(),
		usedBy: z
			.array(packageRequirementConsumerSchema)
			.max(ARRAY_MAX_LENGTH)
			.openapi(credentialPolicyViolationFieldDocs.usedBy),
		violations: z.array(policyViolationSchema).max(ARRAY_MAX_LENGTH),
	})
	.openapi(credentialPolicyViolationIssueOpenApi);

export const importBlockingIssueSchema = z
	.discriminatedUnion('type', [
		skillImportIssueSchema.openapi('ImportSkillIssue'),
		z
			.object({
				type: z.literal('preference-conflict'),
				kind: z.enum(['conflict', 'forbidden', 'invalid', 'unavailable']),
				preferenceId: z.string().optional(),
				message: z.string(),
			})
			.openapi('ImportPreferenceConflictIssue'),
		z
			.object({
				type: z.literal('agent-conflict'),
				kind: z.enum(['existing', 'id', 'task-id']),
				sourceAgentId: z.string(),
				projectId: z.string(),
				sourceTaskId: z.string().optional(),
				targetIds: z.array(z.string()).max(ARRAY_MAX_LENGTH),
			})
			.openapi('ImportAgentConflictIssue'),
		z
			.object({
				type: z.literal('agent-invalid'),
				sourceAgentId: z.string(),
				path: z.string(),
				message: z.string(),
			})
			.openapi('ImportAgentInvalidIssue'),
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
			.openapi('ImportAgentDependencyUnresolvedIssue'),
		z
			.object({
				type: z.literal('agent-policy-violation'),
				sourceAgentId: z.string(),
				name: z.string(),
				violations: z.array(policyViolationSchema).max(ARRAY_MAX_LENGTH),
			})
			.openapi('ImportAgentPolicyViolationIssue'),
		workflowConflictIssueSchema.openapi('ImportWorkflowConflictIssue'),
		workflowLineageConflictIssueSchema.openapi('ImportWorkflowLineageConflictIssue'),
		workflowIdConflictIssueSchema.openapi('ImportWorkflowIdConflictIssue'),
		workflowFolderConflictIssueSchema.openapi('ImportWorkflowFolderConflictIssue'),
		workflowArchiveForbiddenIssueSchema.openapi('ImportWorkflowArchiveForbiddenIssue'),
		workflowWriteForbiddenIssueSchema.openapi('ImportWorkflowWriteForbiddenIssue'),
		credentialUnresolvedIssueSchema.openapi('ImportCredentialUnresolvedIssue'),
		credentialConflictIssueSchema.openapi('ImportCredentialConflictIssue'),
		credentialUpdateForbiddenIssueSchema.openapi('ImportCredentialUpdateForbiddenIssue'),
		projectConflictIssueSchema.openapi('ImportProjectConflictIssue'),
		folderConflictIssueSchema.openapi('ImportFolderConflictIssue'),
		workflowRemovalForbiddenIssueSchema.openapi('ImportWorkflowRemovalForbiddenIssue'),
		workflowRemovalConflictIssueSchema.openapi('ImportWorkflowRemovalConflictIssue'),
		folderRemovalForbiddenIssueSchema.openapi('ImportFolderRemovalForbiddenIssue'),
		folderWriteForbiddenIssueSchema.openapi('ImportFolderWriteForbiddenIssue'),
		dataTableUnresolvedIssueSchema.openapi('ImportDataTableUnresolvedIssue'),
		tagUnresolvedIssueSchema.openapi('ImportTagUnresolvedIssue'),
		variableUnresolvedIssueSchema.openapi('ImportVariableUnresolvedIssue'),
		variableConflictIssueSchema.openapi('ImportVariableConflictIssue'),
		variableLimitExceededIssueSchema.openapi('ImportVariableLimitExceededIssue'),
		missingNodeTypeIssueSchema.openapi('ImportMissingNodeTypeIssue'),
		policyViolationIssueSchema.openapi('ImportPolicyViolationIssue'),
		policyCheckFailedIssueSchema.openapi('ImportPolicyCheckFailedIssue'),
		credentialPolicyViolationIssueSchema.openapi('ImportCredentialPolicyViolationIssue'),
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
	.openapi('ImportBlockingIssue');

export type ImportBlockingIssue = z.infer<typeof importBlockingIssueSchema>;
