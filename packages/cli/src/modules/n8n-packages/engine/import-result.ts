import type { AgentImportOutcome } from '../entities/agent/agent-import.types';
import type { CredentialApplyResult } from '../entities/credential/credential.types';
import type { ImportCustomFieldSummary } from '../entities/custom-field/custom-field.types';
import type { TagImportPlan } from '../entities/tag/tag.types';
import type { VariableApplyResult, VariableImportPlan } from '../entities/variable/variable.types';
import type {
	PersistedWorkflowOutcome,
	PreparedWorkflow,
} from '../entities/workflow/workflow-import.types';
import type { PackagePublishingResults } from '../entities/workflow/workflow-publisher';
import { serializeBindings, createBindings } from '../n8n-packages.types';
import type {
	RemovedFolderSummary,
	RemovedWorkflowSummary,
	ImportBindingMap,
	ImportCredentialSummary,
	ImportDataTableSummary,
	ImportedFolderSummary,
	ImportedProjectSummary,
	ImportedWorkflowSummary,
	ImportPackageSummary,
	ImportResult,
	ImportStatusCounts,
	ImportedAgentSummary,
	ImportTagSummary,
	ImportVariableSummary,
	PackageImportBindings,
} from '../n8n-packages.types';
import type { PackageManifest } from '../spec/manifest.schema';
import type {
	PackageCredentialRequirement,
	PackageRequirementConsumer,
} from '../spec/requirements.schema';

export function toPackageSummary(manifest: PackageManifest): ImportPackageSummary {
	return {
		sourceN8nVersion: manifest.sourceN8nVersion,
		sourceId: manifest.sourceId,
	};
}

/**
 * One row per imported workflow, folding in what the publish phase decided for it. Ordered as the
 * workflows were written, not as they were published (dependencies first), which is an
 * implementation detail. Publishing reloads the workflow, so its copy wins where it has one; a
 * workflow the phase never acted on — a skip — keeps the state it had and reports `unchanged`.
 */
export function toImportedWorkflowSummaries(
	outcomes: PersistedWorkflowOutcome[],
	projectId: string,
	published: PackagePublishingResults,
): ImportedWorkflowSummary[] {
	return outcomes.map((outcome) => {
		const { workflow, sourceWorkflowId, status } = outcome;
		const result = published.get(sourceWorkflowId);
		const current = result?.workflow ?? workflow;
		// The reloaded workflow does not carry its folder, so a move reports its planned target.
		const moveToFolderId =
			outcome.status === 'updated' && outcome.item.action === 'update'
				? outcome.item.moveToFolderId
				: undefined;

		return {
			sourceWorkflowId,
			localId: current.id,
			name: current.name,
			projectId,
			parentFolderId:
				moveToFolderId !== undefined ? moveToFolderId : (current.parentFolder?.id ?? null),
			activeVersionId: current.activeVersionId ?? null,
			isArchived: current.isArchived,
			publishing: result?.publishing ?? { state: 'unchanged' },
			status,
			...(moveToFolderId !== undefined ? { moved: true as const } : {}),
		};
	});
}

export function buildImportResult(input: {
	preferences?: ImportResult['preferences'];
	package: ImportPackageSummary;
	agentOutcomes: AgentImportOutcome[];
	workflows: ImportedWorkflowSummary[];
	removedWorkflows: RemovedWorkflowSummary[];
	removedFolders: RemovedFolderSummary[];
	folders: ImportedFolderSummary[];
	projects: ImportedProjectSummary[];
	bindings: PackageImportBindings;
	credentials: ImportCredentialSummary;
	dataTables: ImportDataTableSummary;
	variables: ImportVariableSummary;
	tags: ImportTagSummary;
	customFields?: ImportCustomFieldSummary;
}): ImportResult {
	return {
		package: input.package,
		agents: input.agentOutcomes.map(toImportedAgentSummary),
		...(input.preferences ? { preferences: input.preferences } : {}),
		counts: {
			agents: countImportStatuses(input.agentOutcomes),
			...(input.preferences
				? {
						preferences: countPreferenceStatuses(input.preferences),
					}
				: {}),
		},
		workflows: input.workflows,
		removedWorkflows: input.removedWorkflows,
		removedFolders: input.removedFolders,
		folders: input.folders,
		projects: input.projects,
		bindings: serializeBindings(input.bindings),
		credentials: input.credentials,
		dataTables: input.dataTables,
		variables: input.variables,
		tags: input.tags,
		...(input.customFields ? { customFields: input.customFields } : {}),
	};
}

/**
 * The source ids whose destination credential the import wrote, across every scope. Scopes apply
 * in turn: when two source ids of different scopes bind to one destination, the first scope
 * writes it and the next finds nothing left to change. Counts by destination, like the telemetry.
 */
export function credentialsUpdatedAcrossScopes(
	results: Array<Pick<CredentialApplyResult, 'bindings' | 'matched' | 'updated'>>,
): string[] {
	const updatedTargetIds = new Set(
		results.flatMap(({ updated, bindings }) => updated.map((sourceId) => bindings.get(sourceId))),
	);

	return results.flatMap(({ updated, matched, bindings }) => [
		...updated,
		...matched.filter((sourceId) => updatedTargetIds.has(bindings.get(sourceId))),
	]);
}

/**
 * Merges the credential outcomes of every scope: each list is a union. An updated source id
 * matched first, but the import rewrote its credential, so `updated` wins.
 */
export function reconcileCredentialSummary(input: {
	matched: Iterable<string>;
	stubbed: Iterable<string>;
	seeded: Iterable<string>;
	incomplete: Iterable<string>;
	updated: Iterable<string>;
}): ImportCredentialSummary {
	const updated = new Set(input.updated);

	return {
		matched: [...new Set(input.matched)].filter((sourceId) => !updated.has(sourceId)),
		stubbed: [...new Set(input.stubbed)],
		seeded: [...new Set(input.seeded)],
		incomplete: [...new Set(input.incomplete)],
		updated: [...updated],
	};
}

function toImportedAgentSummary({
	sourceAgentId,
	agent,
	status,
	publishing,
	channels,
	skillRefs,
}: AgentImportOutcome): ImportedAgentSummary {
	return {
		sourceAgentId,
		localId: agent.id,
		name: agent.name,
		projectId: agent.projectId,
		activeVersionId: agent.activeVersionId ?? null,
		status,
		publishing,
		channels,
		...(skillRefs ? { skillRefs } : {}),
	};
}

export function countImportStatuses(
	outcomes: Array<{ status: keyof ImportStatusCounts }>,
): ImportStatusCounts {
	const counts: ImportStatusCounts = { created: 0, updated: 0, skipped: 0 };
	for (const { status } of outcomes) counts[status]++;
	return counts;
}

export function reconcileVariableSummary(input: {
	matched: Iterable<string>;
	missing: Iterable<string>;
	created: Iterable<string>;
	stubbed: Iterable<string>;
	skipped: Iterable<string>;
	updated: Iterable<string>;
}): ImportVariableSummary {
	const matched = new Set(input.matched);
	const created = new Set(input.created);
	const stubbed = new Set(input.stubbed);
	const skipped = new Set(input.skipped);
	const updated = new Set(input.updated);

	// A skipped name that no scope of this import created genuinely pre-existed, so it counts as matched.
	for (const name of skipped) {
		if (!created.has(name) && !stubbed.has(name)) matched.add(name);
	}

	// An overwritten name matched first, but the import rewrote it, so `updated` wins.
	for (const name of updated) {
		matched.delete(name);
	}

	return {
		matched: [...matched],
		created: [...created],
		stubbed: [...stubbed],
		updated: [...updated],
		missing: [...new Set(input.missing)].filter(
			(name) => !created.has(name) && !stubbed.has(name) && !skipped.has(name),
		),
	};
}

export function toVariableSummary(
	plan: VariableImportPlan,
	result: VariableApplyResult,
): ImportVariableSummary {
	return reconcileVariableSummary({
		matched: plan.matched.map(({ name }) => name),
		missing: plan.missing.map(({ name }) => name),
		created: result.created,
		stubbed: result.stubbed,
		skipped: result.skippedExisting,
		updated: result.updated,
	});
}

/** Tag names (renames report the post-rename name). */
export function toTagSummary(plan: TagImportPlan): ImportTagSummary {
	return {
		matched: plan.matched.map(({ name }) => name),
		created: plan.creations.map(({ name }) => name),
		renamed: plan.renames.map(({ to }) => to),
		reconciled: plan.reconciles.map(({ name }) => name),
		skipped: plan.dropped.map(({ name }) => name),
	};
}

/** Set-unions per-scope tag summaries: one global tag planned by several scopes reports once. */
export function unionTagSummaries(summaries: ImportTagSummary[]): ImportTagSummary {
	return {
		matched: [...new Set(summaries.flatMap(({ matched }) => matched))],
		created: [...new Set(summaries.flatMap(({ created }) => created))],
		renamed: [...new Set(summaries.flatMap(({ renamed }) => renamed))],
		reconciled: [...new Set(summaries.flatMap(({ reconciled }) => reconciled))],
		skipped: [...new Set(summaries.flatMap(({ skipped }) => skipped))],
	};
}

/**
 * Keep only requirements and consumers for the imported workflows.
 */
export function identifyRequirements<T extends { usedBy: PackageRequirementConsumer[] }>(
	requirements: T[] | undefined,
	workflows: Array<Pick<PreparedWorkflow, 'sourceWorkflowId'>>,
	agents: Array<{ sourceAgentId: string }> = [],
): T[] | undefined {
	if (!requirements) return undefined;

	const importedIds = new Set(workflows.map((workflow) => workflow.sourceWorkflowId));
	const agentIds = new Set(agents.map((agent) => agent.sourceAgentId));
	return requirements
		.map((requirement) => ({
			...requirement,
			usedBy: requirement.usedBy.filter(({ kind, id }) =>
				kind === 'workflow' ? importedIds.has(id) : agentIds.has(id),
			),
		}))
		.filter((requirement) => requirement.usedBy.length > 0);
}

/**
 * Restricts explicit credential bindings to those a scope's requirements declare. A project package
 * shares one binding map across every project, but each project only sees its own requirements — without
 * this, a binding for a credential used solely in another project looks orphaned and blocks the import.
 */
export function scopeCredentialBindingsToRequirements(
	bindings: ImportBindingMap | undefined,
	requirements: PackageCredentialRequirement[] | undefined,
): ImportBindingMap | undefined {
	if (!bindings) return undefined;

	const requirementIds = new Set((requirements ?? []).map((requirement) => requirement.id));
	return new Map([...bindings].filter(([sourceId]) => requirementIds.has(sourceId)));
}

export function emptyImportResult(
	manifest: PackageManifest,
	preferences?: ImportResult['preferences'],
): ImportResult {
	return buildImportResult({
		package: toPackageSummary(manifest),
		preferences,
		agentOutcomes: [],
		workflows: [],
		removedWorkflows: [],
		removedFolders: [],
		folders: [],
		projects: [],
		bindings: createBindings(),
		credentials: { matched: [], stubbed: [], seeded: [], incomplete: [], updated: [] },
		dataTables: { matched: 0, created: 0, updated: 0 },
		variables: { matched: [], created: [], stubbed: [], updated: [], missing: [] },
		tags: { matched: [], created: [], renamed: [], reconciled: [], skipped: [] },
	});
}

export function countPreferenceStatuses(preferences: NonNullable<ImportResult['preferences']>) {
	return {
		created: preferences.filter(({ status }) => status === 'created').length,
		updated: preferences.filter(({ status }) => status === 'updated').length,
		removed: preferences.filter(({ status }) => status === 'deleted').length,
		skipped: preferences.filter(({ status }) => status === 'skipped').length,
	};
}
