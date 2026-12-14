import type { SkillImportCounts } from '@n8n/api-types';
import { type EventService, loginIdOf } from '@n8n/backend-services';

import { resolveCredentialConflictPolicy } from '../entities/credential/credential-conflict-policy';
import type { AgentImportOutcome } from '../entities/agent/agent-import.types';
import type { CredentialBindingRequest } from '../entities/credential/credential.types';
import type { DataTableImportRequest } from '../entities/data-table/data-table.types';
import type { TagImportPlan, TagImportRequest } from '../entities/tag/tag.types';
import type { VariableImportRequest } from '../entities/variable/variable.types';
import { VariableParentPolicy } from '../n8n-packages.types';
import type {
	ImportContext,
	ResolvedImportPackageRequest,
	ImportResult,
} from '../n8n-packages.types';
import type { ImportContentResult } from './import-orchestrator';
import { countImportStatuses, reconcileVariableSummary } from './import-result';
import type { PackageManifest } from '../spec/manifest.schema';

export interface PackageImportScope {
	context: ImportContext;
	/** The apply phase's output — telemetry counts what was written, not what was published. */
	imported: ImportContentResult;
	credentialRequest: CredentialBindingRequest;
	dataTableRequest: DataTableImportRequest;
	variableRequest: VariableImportRequest;
	tagRequest: TagImportRequest;
}

export interface ImportOutcome {
	result: ImportResult;
	scopes: PackageImportScope[];
	agentOutcomes: AgentImportOutcome[];
}

export function emitPackageImportedEvent(
	eventService: EventService,
	params: {
		request: ResolvedImportPackageRequest;
		manifest: PackageManifest;
		scopes: PackageImportScope[];
		/** Skills are written outside the import scopes, so the caller passes the result counts. */
		skills?: SkillImportCounts;
	},
): void {
	const { request, manifest, scopes, skills } = params;

	const workflowOutcomes = scopes.flatMap(({ imported }) => imported.workflowOutcomes);
	const agentOutcomes = scopes.flatMap(({ imported }) => imported.agentOutcomes);
	const removedWorkflows = scopes.flatMap(({ imported }) => imported.removedWorkflows);
	const credentialResults = scopes.map(({ imported }) => imported.credentialResult);
	const importedWorkflows = workflowOutcomes.filter(({ status }) => status !== 'skipped');
	const credentialRequirements = scopes.reduce(
		(total, { credentialRequest }) => total + (credentialRequest.requirements?.length ?? 0),
		0,
	);

	// One destination credential can be written from several scopes, so count it once.
	const updatedCredentialIds = new Set(
		credentialResults.flatMap(({ updated, bindings }) =>
			updated.map((sourceId) => bindings.get(sourceId)!),
		),
	);
	// An updated credential matched first, but the import rewrote it, so `updated` wins.
	const matchedCredentialIds = credentialResults
		.flatMap(({ matched, bindings }) => matched.map((sourceId) => bindings.get(sourceId)!))
		.filter((credentialId) => !updatedCredentialIds.has(credentialId));
	const createdCredentialIds = credentialResults.flatMap(
		({ stubbed, seeded, incomplete, bindings }) =>
			[...stubbed, ...seeded, ...incomplete].map((sourceId) => bindings.get(sourceId)!),
	);

	const dataTablePlans = scopes.map(({ imported }) => imported.dataTablePlan);
	const dataTableRequirements = scopes.reduce(
		(total, { dataTableRequest }) => total + (dataTableRequest.requirements?.length ?? 0),
		0,
	);
	const dataTablesMatched = dataTablePlans.reduce((total, plan) => total + plan.matchedCount, 0);
	const dataTablesCreated = dataTablePlans.reduce(
		(total, plan) => total + plan.creations.length,
		0,
	);
	const dataTablesUpdated = dataTablePlans.reduce((total, plan) => total + plan.updates.length, 0);

	const variableRequirements = scopes.reduce(
		(total, { variableRequest }) => total + (variableRequest.requirements?.length ?? 0),
		0,
	);
	// Reconciled once across every scope, by the same helper the API response uses, so a name one
	// scope stubbed and another found occupied is not also reported as pre-existing.
	const variableSummary = reconcileVariableSummary({
		matched: scopes.flatMap(({ imported }) =>
			imported.variablePlan.matched.map(({ name }) => name),
		),
		missing: scopes.flatMap(({ imported }) =>
			imported.variablePlan.missing.map(({ name }) => name),
		),
		created: scopes.flatMap(({ imported }) => imported.variableResult.created),
		stubbed: scopes.flatMap(({ imported }) => imported.variableResult.stubbed),
		skipped: scopes.flatMap(({ imported }) => imported.variableResult.skippedExisting),
		updated: scopes.flatMap(({ imported }) => imported.variableResult.updated),
	});
	// Rows, not reconciled names: a name written in two projects is two rows.
	const countRows = (pick: (result: ImportContentResult) => string[]) =>
		scopes.reduce((total, { imported }) => total + pick(imported).length, 0);

	// Tags are global, so several scopes may plan the same tag; count each id once.
	const tagPlans = scopes.map(({ imported }) => imported.tagPlan);
	const uniqueTagIds = (pick: (plan: TagImportPlan) => Array<{ id: string }>) =>
		new Set(tagPlans.flatMap((plan) => pick(plan).map(({ id }) => id))).size;
	const tagRequirements = new Set(
		scopes.flatMap(({ tagRequest }) => (tagRequest.requirements ?? []).map(({ id }) => id)),
	).size;

	const folderId = scopes.length === 1 ? scopes[0].context.folderId : null;

	eventService.emit('n8n-package-imported', {
		user: request.user,
		projectIds: scopes.map(({ context }) => context.projectId),
		folderId,
		workflowIds: importedWorkflows.map(({ workflow }) => workflow.id),
		agentIds: agentOutcomes
			.filter(({ status }) => status !== 'skipped')
			.map(({ agent }) => agent.id),
		options: {
			workflowConflictPolicy: request.conflictPolicy,
			conflictPolicy: request.conflictPolicy,
			workflowIdPolicy: request.idPolicy,
			agentIdPolicy: request.idPolicy,
			agentPublishingPolicy: request.publishingPolicy,
			credentialMatchingMode: request.credentialMatchingMode,
			credentialMissingMode: request.credentialMissingMode,
			credentialConflictPolicy: resolveCredentialConflictPolicy(request.credentialConflictPolicy),
			workflowPublishingPolicy: request.publishingPolicy,
			missingNodeTypeMode: request.missingNodeTypeMode,
			projectConflictPolicy: request.projectConflictPolicy,
			// Settled by the dispatcher before any importer runs, so analytics see what the import
			// actually ran under rather than a blank meaning "same as the project policy".
			folderConflictPolicy: request.folderConflictPolicy,
			overwriteDeletionPolicy: request.overwriteDeletionPolicy,
			dataTableMatchingMode: request.dataTableMatchingMode,
			dataTableMissingMode: request.dataTableMissingMode,
			dataTableSchemaConflictPolicy: request.dataTableSchemaConflictPolicy,
			variableMissingMode: request.variableMissingMode,
			variableConflictPolicy: request.variableConflictPolicy,
			// An omitted policy places variables in the project, so report what the import did.
			variableParentPolicy: request.variableParentPolicy ?? VariableParentPolicy.Project,
			tagMissingMode: request.tagMissingMode,
			tagConflictPolicy: request.tagConflictPolicy,
		},
		packageSourceId: manifest.sourceId,
		packageVersion: manifest.packageFormatVersion,
		credentialIds: {
			matched: matchedCredentialIds,
			created: createdCredentialIds,
			updated: [...updatedCredentialIds],
		},
		counts: {
			agents: countImportStatuses(agentOutcomes),
			workflows: {
				...countImportStatuses(workflowOutcomes),
				// Reconciliation removals, split by what actually happened — a `hard-delete` whose
				// row could not be dropped yet counts as archived, like the API response reports it.
				archived: removedWorkflows.filter(({ deletion }) => deletion === 'archived').length,
				deleted: removedWorkflows.filter(({ deletion }) => deletion === 'deleted').length,
			},
			folders: {
				removed: scopes.reduce((total, { imported }) => total + imported.removedFolders.length, 0),
			},
			credentials: {
				matched: matchedCredentialIds.length,
				created: createdCredentialIds.length,
				updated: updatedCredentialIds.size,
				requirements: credentialRequirements,
			},
			dataTables: {
				matched: dataTablesMatched,
				created: dataTablesCreated,
				updated: dataTablesUpdated,
				requirements: dataTableRequirements,
			},
			variables: {
				matched: variableSummary.matched.length,
				missing: variableSummary.missing.length,
				created: countRows(({ variableResult }) => variableResult.created),
				stubbed: countRows(({ variableResult }) => variableResult.stubbed),
				updated: countRows(({ variableResult }) => variableResult.updated),
				requirements: variableRequirements,
			},
			tags: {
				matched: uniqueTagIds((plan) => plan.matched),
				created: uniqueTagIds((plan) => plan.creations),
				renamed: uniqueTagIds((plan) => plan.renames),
				reconciled: uniqueTagIds((plan) => plan.reconciles),
				skipped: uniqueTagIds((plan) => plan.dropped),
				requirements: tagRequirements,
			},
			...(skills !== undefined ? { skills } : {}),
		},
		loginId: loginIdOf(request.ctx),
	});
}
