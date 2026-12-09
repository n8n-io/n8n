import type {
	PromotionApplyCheck,
	PromotionBindingConflict,
	PromotionBindingConsumer,
	PromotionDependencyWarning,
	PromotionMissingDependency,
	PromotionMissingDependencyReason,
	PromotionPreviewCheck,
	PromotionResourceChange,
	PromotionVariableScope,
} from '@n8n/api-types';

import type { PackageImportPlan } from '@/modules/n8n-packages/engine/project-package-importer';
import type {
	InventoryCredential,
	InventoryWorkflow,
	PackageDirectoryInventory,
} from '@/modules/n8n-packages/io/directory/package-directory-inventory-reader';
import { PACKAGE_ENTITY_LAYOUT } from '@/modules/n8n-packages/io/manifest-entry';
import type { BlockingIssue } from '@/modules/n8n-packages/n8n-packages.types';
import type { PackageRequirementConsumer } from '@/modules/n8n-packages/spec/requirements.schema';

import {
	idsMissingOnSource,
	missingWorkflowDependencies,
	placementOf,
	sortDependencies,
	toSourceWarning,
	type ApplyDependencyFacts,
} from './apply-dependency-check';
import {
	compare,
	consumersOf,
	referenceFiles,
	workflowRefs,
	type CredentialReference,
	type ProjectLookup,
	type VariableReference,
	type WorkflowReference,
} from './package-references';
import type { CrossProjectMoves } from './cross-project-moves';
import { canonicalJson, resourceKey, variableResourceKey } from './promotion-preview';

/** Conflicts that stop every workflow of the project. */
type ProjectWideCode = 'project-conflict' | 'check-not-run' | 'import-blocked';

/** What Apply does to a resource, where the import plan decides it rather than the file comparison. */
export type PlannedChange = {
	change: PromotionResourceChange;
	/** The name on this instance, which Apply keeps. */
	name?: string;
	previousName?: string;
	previousId?: string;
};

/**
 * What the plan says for the resources other than workflows, by resource key. Workflows are left
 * to the file comparison: the plan updates every matched workflow, also an unchanged one.
 */
export function plannedChanges(plan: PackageImportPlan): Map<string, PlannedChange> {
	const changes = new Map<string, PlannedChange>();
	for (const item of plan.projectPlan.items) {
		if (item.action === 'skip') {
			changes.set(resourceKey('project', item.sourceProjectId), {
				change: 'unchanged',
				name: item.existingName,
			});
		}
	}
	for (const { project, plan: scope } of plan.scopes) {
		const { selected } = scope.credentialPlan;
		for (const sourceId of [...scope.credentialPlan.successes.keys(), ...selected.unchanged]) {
			changes.set(resourceKey('credential', sourceId), { change: 'unchanged' });
		}
		// Apply writes the branch name and expression values to a credential that the project owns.
		for (const { sourceId, targetName, name } of [
			...scope.credentialPlan.updates,
			...selected.updates,
		]) {
			changes.set(resourceKey('credential', sourceId), {
				change: 'modified',
				...(targetName !== name ? { previousName: targetName } : {}),
			});
		}
		// Listed as `added`, but Apply blocks until the user creates it on the bindings screen.
		for (const sourceId of selected.missing) {
			changes.set(resourceKey('credential', sourceId), { change: 'added' });
		}
		// Apply cannot update a credential that the user may not change, so it stays as it is.
		for (const { sourceId } of scope.credentialPlan.forbidden) {
			changes.set(resourceKey('credential', sourceId), { change: 'unchanged' });
		}
		for (const { reason, sourceId } of scope.credentialPlan.failures) {
			if (reason === 'access-required' || reason === 'incompatible-usage-scope') {
				changes.set(resourceKey('credential', sourceId), { change: 'unchanged' });
			}
		}
		for (const { name, scopes } of scope.variablePlan.matched) {
			if (scopes.includes('project')) {
				changes.set(variableResourceKey(name, project.id), { change: 'unchanged' });
			}
			if (scopes.includes('global')) {
				changes.set(variableResourceKey(name, null), { change: 'unchanged' });
			}
		}

		for (const item of scope.folderPlan.items) {
			if (item.action === 'skip') {
				changes.set(resourceKey('folder', item.sourceFolderId), {
					change: 'unchanged',
					...(item.existingName !== undefined ? { name: item.existingName } : {}),
				});
			}
		}

		const { tagPlan } = scope;
		for (const { id } of tagPlan.matched)
			changes.set(resourceKey('tag', id), { change: 'unchanged' });
		for (const { id } of tagPlan.creations)
			changes.set(resourceKey('tag', id), { change: 'added' });
		for (const { id, from } of tagPlan.renames) {
			changes.set(resourceKey('tag', id), { change: 'modified', previousName: from });
		}
		for (const { id, oldId } of tagPlan.reconciles) {
			changes.set(resourceKey('tag', id), { change: 'modified', previousId: oldId });
		}

		const { dataTablePlan } = scope;
		for (const id of dataTablePlan.matched) {
			changes.set(resourceKey('dataTable', id), { change: 'unchanged' });
		}
		for (const { id } of dataTablePlan.columnAlignments) {
			changes.set(resourceKey('dataTable', id), { change: 'unchanged' });
		}
		for (const { id } of dataTablePlan.creations) {
			changes.set(resourceKey('dataTable', id), { change: 'added' });
		}
		for (const { table } of dataTablePlan.updates) {
			changes.set(resourceKey('dataTable', table.id), { change: 'modified' });
		}
		// A destructive change waits for a confirmation, and the table changes once confirmed.
		for (const { kind, sourceId, overwriteChanges } of dataTablePlan.failures) {
			if (kind === 'schema-incompatible' && sourceId && overwriteChanges?.length) {
				changes.set(resourceKey('dataTable', sourceId), { change: 'modified' });
			}
		}
	}
	return changes;
}

/** The package data that the Apply check reads besides the plan. */
export type ApplyCheckInput = {
	plan: PackageImportPlan;
	/** The whole package, so that names of other projects resolve. */
	inventory: PackageDirectoryInventory;
	/** References of the planned workflows, from a scan of their nodes. */
	credentials: CredentialReference[];
	variables: VariableReference[];
	workflows: WorkflowReference[];
	moves: CrossProjectMoves;
	dependencies: ApplyDependencyFacts;
};

/**
 * Describes the issues of the plan in the shape that the Apply check returns, and adds the
 * rules that promotions enforces on top of the import:
 * - a reference without a credential id, or with two credential types, blocks;
 * - a variable must exist in the scope that the branch declares, not only in a fallback scope;
 * - a variable without a file in the package blocks.
 *
 * `missingDependencies` lists what the planned workflows cannot use after the Apply. It repeats
 * the entries of the other lists that are a dependency, and it adds the ones that only it shows.
 * A reference that Promote marked as broken on the source instance is a warning instead.
 */
export function toPreviewCheck(input: ApplyCheckInput): PromotionPreviewCheck {
	const { plan, inventory, moves } = input;
	const projects = new Map(inventory.projects.map((project) => [project.id, project]));
	const projectOf: ProjectLookup = (id) => {
		const project = projects.get(id);
		return project ? { id, name: project.name } : { id, name: id };
	};
	const workflowsById = new Map(inventory.workflows.map((workflow) => [workflow.id, workflow]));
	const consumersOfIds = (consumers: readonly PackageRequirementConsumer[]) =>
		consumersOf(
			consumers.flatMap(({ kind, id }) => {
				const workflow = kind === 'workflow' ? workflowsById.get(id) : undefined;
				return workflow ? [workflow] : [];
			}),
			projectOf,
		);

	const brokenOnSource = idsMissingOnSource(plan.manifest.requirements?.workflows);
	const isBrokenOnSource = ({ id }: PromotionMissingDependency) =>
		id !== undefined && brokenOnSource.has(id);
	const unusableWorkflows = missingWorkflowDependencies({
		references: input.workflows,
		inventory,
		manifest: plan.manifest,
		facts: input.dependencies,
		projectOf,
	});
	const result: PromotionApplyCheck = {
		missingProjects: plan.projectPlan.items
			.filter(({ action }) => action === 'create')
			.flatMap(({ sourceProjectId }) => {
				const project = projects.get(sourceProjectId);
				if (!project) return [];
				const { id, name, icon, description, customTelemetryTags } = project;
				return [
					{
						id,
						name,
						...(icon !== undefined ? { icon } : {}),
						...(description !== undefined ? { description } : {}),
						...(customTelemetryTags !== undefined ? { customTelemetryTags } : {}),
					},
				];
			}),
		missingBindings: [],
		accessRequirements: [],
		conflicts: [],
		warnings: sourceWarnings(unusableWorkflows.filter(isBrokenOnSource)),
		missingDependencies: unusableWorkflows.filter((workflow) => !isBrokenOnSource(workflow)),
	};

	const handled = new Set<BlockingIssue>();
	addCredentialRules(input, consumersOfIds, projectOf, result, handled);
	addVariableRules(input, projectOf, result, handled);
	// The import reports a move between projects as an id held by another project. The moves list
	// below names both projects, so it reports each move once.
	const movedIds = new Set([...moves.workflows, ...moves.folders].map(({ id }) => id));
	for (const issue of plan.issues) {
		if (
			(issue.type === 'workflow-id-conflict' && movedIds.has(issue.sourceWorkflowId)) ||
			(issue.type === 'folder-conflict' &&
				issue.kind === 'id-in-other-project' &&
				movedIds.has(issue.sourceFolderId))
		) {
			handled.add(issue);
		}
	}

	// A project-wide blocker names the project whose plan raised it. An issue across projects
	// names the first planned project.
	const scopeProjects = new Map(
		plan.scopes.flatMap(({ project, plan: scope }) =>
			scope.blockingIssues.map((issue) => [issue, project.id] as const),
		),
	);
	const fallbackProjectId = plan.scopes[0]?.project.id ?? inventory.projects[0]?.id ?? '';

	for (const issue of plan.issues) {
		if (handled.has(issue)) continue;
		result.conflicts.push(
			describeIssue(issue, scopeProjects.get(issue) ?? fallbackProjectId, {
				inventory,
				projectOf,
				consumersOfIds,
			}),
		);
	}

	return {
		...result,
		missingBindings: sortedByJson(result.missingBindings),
		accessRequirements: sortedByJson(result.accessRequirements),
		conflicts: sortedByJson(result.conflicts),
		warnings: sortedByJson(result.warnings),
		missingDependencies: sortDependencies(result.missingDependencies),
		movedWorkflows: moves.workflows,
		movedFolders: moves.folders,
	};
}

/** What the caller of an Apply accepts. One confirmation does not include the other. */
export type ApplyConfirmations = {
	/** Continue past a `destructive-change` or `project-deletion` conflict. */
	destructiveChanges: boolean;
	/** Continue without the missing dependencies that do not stop the Apply. */
	missingDependencies: boolean;
};

function isConfirmableConflict(code: PromotionBindingConflict['code']): boolean {
	return code === 'destructive-change' || code === 'project-deletion';
}

/**
 * Whether the Apply stops on the check. A missing dependency with `blocking: false` stops it
 * until the caller confirms the list. A warning never stops it.
 */
export function stopsApply(check: PromotionApplyCheck, confirmations: ApplyConfirmations): boolean {
	const conflicts = confirmations.destructiveChanges
		? check.conflicts.filter(({ code }) => !isConfirmableConflict(code))
		: check.conflicts;
	return (
		check.missingBindings.length > 0 ||
		check.accessRequirements.length > 0 ||
		conflicts.length > 0 ||
		check.missingDependencies.some(({ blocking }) => blocking || !confirmations.missingDependencies)
	);
}

/**
 * The credentials that an Apply leaves unresolved: the missing dependencies that do not stop it,
 * and the references that Promote marked as broken on the source instance.
 */
export function credentialsLeftUnresolved(check: PromotionApplyCheck): string[] {
	const ids = [
		...check.missingDependencies.filter(({ kind, blocking }) => kind === 'credential' && !blocking),
		...check.warnings.filter(
			(warning) => warning.code === 'missing-on-source' && warning.kind === 'credential',
		),
	].flatMap((entry) => ('id' in entry && entry.id !== undefined ? entry.id : []));
	return [...new Set(ids)].sort(compare);
}

/** Names a blocking issue of the plan. A project-wide issue names `projectId` by default. */
function describeIssue(
	issue: BlockingIssue,
	projectId: string,
	{
		inventory,
		projectOf,
		consumersOfIds,
	}: {
		inventory: PackageDirectoryInventory;
		projectOf: ProjectLookup;
		consumersOfIds: (
			consumers: readonly PackageRequirementConsumer[],
		) => PromotionBindingConsumer[];
	},
): PromotionBindingConflict {
	const projectConflict = (
		code: ProjectWideCode,
		reason: string,
		id = projectId,
	): PromotionBindingConflict => ({ kind: 'project', code, project: projectOf(id), reason });
	const workflowConflict = (
		code: Extract<PromotionBindingConflict, { kind: 'workflow' }>['code'],
		reason: string,
		consumers: PromotionBindingConsumer[],
	): PromotionBindingConflict =>
		consumers.length > 0
			? { kind: 'workflow', code, reason, consumers }
			: projectConflict('import-blocked', reason);
	const ofWorkflow = (id: string) => consumersOfIds([{ kind: 'workflow', id }]);

	switch (issue.type) {
		case 'project-conflict': {
			if (issue.kind !== 'not-team') {
				return projectConflict('project-conflict', issue.kind, issue.sourceProjectId);
			}
			const project = inventory.projects.find(({ id }) => id === issue.sourceProjectId);
			return {
				kind: 'project',
				code: 'project-not-team',
				project: projectOf(issue.sourceProjectId),
				filePath: `${project?.path ?? ''}/${PACKAGE_ENTITY_LAYOUT.projects.fileName}`,
				workflows: workflowRefs(
					inventory.workflows.filter(({ projectId }) => projectId === issue.sourceProjectId),
				),
			};
		}
		case 'policy-check-failed':
			return projectConflict('check-not-run', issue.point);
		case 'workflow-id-conflict':
			return workflowConflict(
				'workflow-id-conflict',
				issue.type,
				ofWorkflow(issue.sourceWorkflowId),
			);
		case 'workflow-lineage-conflict':
			return workflowConflict('lineage-conflict', issue.type, ofWorkflow(issue.sourceWorkflowId));
		case 'policy-violation':
			return workflowConflict(
				'policy-violation',
				issue.violations.map(({ message }) => message).join('; '),
				ofWorkflow(issue.sourceWorkflowId),
			);
		case 'missing-node-type':
			return workflowConflict(
				'missing-node-type',
				`${issue.nodeType}@${issue.typeVersion}`,
				consumersOfIds(issue.usedBy),
			);
		case 'workflow-conflict':
		case 'workflow-archive-forbidden':
		case 'workflow-write-forbidden':
			return workflowConflict('workflow-forbidden', issue.type, ofWorkflow(issue.sourceWorkflowId));
		case 'folder-write-forbidden':
			return {
				kind: 'folder',
				code: 'folder-forbidden',
				id: issue.sourceFolderId,
				name: issue.name,
				reason: issue.action,
				consumers: consumersOfIds(issue.usedBy),
			};
		case 'credential-update-forbidden':
			return workflowConflict('workflow-forbidden', issue.type, consumersOfIds(issue.usedBy));
		case 'credential-policy-violation':
			return workflowConflict(
				'policy-violation',
				issue.violations.map(({ message }) => message).join('; '),
				consumersOfIds(issue.usedBy),
			);
		case 'workflow-removal-forbidden':
			// A removed workflow is not in the package, so it is named from the plan.
			return workflowConflict('workflow-forbidden', issue.type, [
				{
					project: projectOf(issue.projectId),
					workflows: [{ id: issue.workflowId, name: issue.name }],
				},
			]);
		case 'data-table-unresolved': {
			const consumers = consumersOfIds(issue.usedBy);
			if (consumers.length === 0) return projectConflict('import-blocked', issue.type);
			if (
				issue.kind === 'schema-incompatible' &&
				issue.sourceId &&
				issue.overwriteChanges?.length
			) {
				return {
					kind: 'data-table',
					code: 'destructive-change',
					id: issue.sourceId,
					name: issue.name ?? issue.sourceId,
					consumers,
					changes: issue.overwriteChanges,
				};
			}
			return {
				kind: 'data-table',
				code: 'data-table-conflict',
				...(issue.sourceId ? { id: issue.sourceId } : {}),
				...(issue.name !== undefined ? { name: issue.name } : {}),
				reason: issue.kind,
				consumers,
			};
		}
		case 'tag-unresolved': {
			const consumers = consumersOfIds(issue.usedBy);
			if (consumers.length === 0) return projectConflict('import-blocked', issue.type);
			return {
				kind: 'tag',
				code: 'tag-conflict',
				...(issue.sourceId ? { id: issue.sourceId } : {}),
				...(issue.name !== undefined ? { name: issue.name } : {}),
				reason: issue.kind,
				consumers,
			};
		}
		default:
			// Apply's policies do not produce the other issues. They still stop the whole project.
			return projectConflict('import-blocked', issue.type);
	}
}

/**
 * Credentials: the node scan finds references without an id or with two types, which the
 * import cannot see. Every other credential issue comes from the plan.
 */
function addCredentialRules(
	{ plan, inventory, credentials, dependencies }: ApplyCheckInput,
	consumersOfIds: (consumers: readonly PackageRequirementConsumer[]) => PromotionBindingConsumer[],
	projectOf: ProjectLookup,
	result: PromotionApplyCheck,
	handled: Set<BlockingIssue>,
): void {
	const issuesById = new Map<
		string,
		Array<Extract<BlockingIssue, { type: 'credential-unresolved' }>>
	>();
	for (const issue of plan.issues) {
		if (issue.type !== 'credential-unresolved') continue;
		issuesById.set(issue.sourceId, [...(issuesById.get(issue.sourceId) ?? []), issue]);
	}
	const references = new Map(
		credentials.flatMap((ref) => (ref.sourceId ? [[ref.sourceId, ref]] : [])),
	);
	const files = new Map(inventory.credentials.map((file) => [file.credential.id, file]));
	const workflowsById = new Map(inventory.workflows.map((workflow) => [workflow.id, workflow]));
	// A workflow file holds no credential name, so a credential without a file takes the name of
	// its requirement row.
	const rowNames = new Map(
		(plan.manifest.requirements?.credentials ?? []).map(({ id, name }) => [id, name ?? id]),
	);
	const nameOf = (sourceId: string, { file }: CredentialReference) =>
		file?.credential.name ?? rowNames.get(sourceId) ?? sourceId;

	for (const reference of credentials) {
		const { sourceId, expectedTypes, file, workflows } = reference;
		const conflict = {
			kind: 'credential' as const,
			sourceId,
			// A reference without an id has no file and no requirement row.
			name: sourceId === null ? (reference.name ?? '') : nameOf(sourceId, reference),
			expectedTypes,
			consumers: consumersOf(workflows, projectOf),
			...(file ? { filePath: file.path } : {}),
			referenceFiles: referenceFiles(workflows),
		};
		if (sourceId === null) {
			result.conflicts.push({ ...conflict, code: 'missing-id' });
		} else if (expectedTypes.length > 1) {
			result.conflicts.push({ ...conflict, code: 'conflicting-types' });
			for (const issue of issuesById.get(sourceId) ?? []) handled.add(issue);
		}
	}

	type Binding = { reference: CredentialReference; consumers: PromotionBindingConsumer[] };
	const missing = new Map<string, Binding & { file: InventoryCredential; projectId: string }>();
	const access = new Map<string, Binding>();
	const brokenOnSource = new Map<string, Binding>();
	const markedBrokenOnSource = idsMissingOnSource(plan.manifest.requirements?.credentials);
	// The list names a credential once for each reason, also when two projects raise the issue.
	const listed = new Map<string, PromotionMissingDependency>();
	const list = (
		sourceId: string,
		{ reference, consumers }: Binding,
		reason: PromotionMissingDependencyReason,
		{ accessible = true, blocking = true } = {},
	) => {
		const key = JSON.stringify([sourceId, reason]);
		listed.set(key, {
			kind: 'credential',
			id: sourceId,
			name: nameOf(sourceId, reference),
			credentialType: reference.expectedTypes[0],
			...placementOf(reason, accessible),
			blocking,
			consumers: mergeConsumers(listed.get(key)?.consumers, consumers),
		});
	};
	for (const [sourceId, issues] of issuesById) {
		const reference = references.get(sourceId);
		if (!reference || reference.expectedTypes.length > 1) continue;
		const file = files.get(sourceId);
		const usedWorkflows = (usedBy: readonly PackageRequirementConsumer[]) =>
			usedBy.flatMap(({ kind, id }) => {
				const workflow = kind === 'workflow' ? workflowsById.get(id) : undefined;
				return workflow ? [workflow] : [];
			});
		const conflict = (issue: (typeof issues)[number]) => ({
			kind: 'credential' as const,
			sourceId,
			name: nameOf(sourceId, reference),
			expectedTypes: reference.expectedTypes,
			consumers: consumersOfIds(issue.usedBy),
			...(file ? { filePath: file.path } : {}),
			referenceFiles: referenceFiles(usedWorkflows(issue.usedBy)),
		});
		const usageScope = dependencies.unusableCredentials.get(sourceId);
		for (const issue of issues) {
			const consumers = consumersOfIds(issue.usedBy);
			if (consumers.length === 0) continue;
			handled.add(issue);
			if (issue.kind === 'unknown_type') {
				result.conflicts.push({ ...conflict(issue), code: 'unknown-type' });
				list(sourceId, { reference, consumers }, 'unknown-type');
			} else if (issue.kind === 'type_mismatch') {
				result.conflicts.push({
					...conflict(issue),
					code: 'type-mismatch',
					targetType: issue.actualType ?? '',
				});
				list(sourceId, { reference, consumers }, 'type-mismatch');
			} else if (issue.reason === 'incompatible-usage-scope') {
				result.conflicts.push({
					...conflict(issue),
					code: 'incompatible-usage-scope',
					usageScope: 'instance',
				});
				list(sourceId, { reference, consumers }, 'incompatible-usage-scope');
			} else if (issue.reason === 'access-required') {
				access.set(sourceId, {
					reference,
					consumers: mergeConsumers(access.get(sourceId)?.consumers, consumers),
				});
			} else if (usageScope !== undefined) {
				// The import gives the reason only to a user who can read all credentials. The
				// credential exists here, so the Apply cannot leave the reference as it is.
				list(
					sourceId,
					{ reference, consumers },
					usageScope === 'project' ? 'not-shared' : 'incompatible-usage-scope',
					{ accessible: false },
				);
			} else if (markedBrokenOnSource.has(sourceId)) {
				brokenOnSource.set(sourceId, {
					reference,
					consumers: mergeConsumers(brokenOnSource.get(sourceId)?.consumers, consumers),
				});
			} else if (!file || file.projectId === null) {
				// Nobody can create a credential that has no owner project on the branch, so the
				// Apply continues without it when the user confirms.
				list(sourceId, { reference, consumers }, 'not-on-branch', {
					accessible: false,
					blocking: false,
				});
			} else {
				missing.set(sourceId, {
					reference,
					file,
					projectId: file.projectId,
					consumers: mergeConsumers(missing.get(sourceId)?.consumers, consumers),
				});
			}
		}
	}

	// A selected credential that no workflow uses has no consumer. Its file's project owns it.
	for (const [sourceId, issues] of issuesById) {
		const file = files.get(sourceId);
		if (missing.has(sourceId) || !file?.projectId) continue;
		const own = issues.filter(
			({ kind, reason, usedBy }) =>
				kind === 'not_found' && reason === 'not-on-instance' && usedBy.length === 0,
		);
		if (own.length === 0) continue;
		for (const issue of own) handled.add(issue);
		missing.set(sourceId, {
			reference: {
				sourceId,
				name: file.credential.name,
				expectedTypes: [file.credential.type],
				file,
				workflows: [],
			},
			file,
			projectId: file.projectId,
			consumers: [],
		});
	}

	for (const [sourceId, { reference, consumers }] of access) {
		const { expectedTypes } = reference;
		result.accessRequirements.push({
			kind: 'credential',
			code: 'access-required',
			sourceId,
			name: nameOf(sourceId, reference),
			credentialType: expectedTypes[0],
			consumers,
		});
		list(sourceId, { reference, consumers }, 'not-shared');
	}
	for (const [sourceId, { reference, file, projectId, consumers }] of missing) {
		const { expectedTypes } = reference;
		const canCreate =
			consumers.some(({ project }) => project.id === projectId) ||
			dependencies.credentialProjectIds.has(projectId);
		// A user who can create the credential must create it. Apply never creates a credential
		// of another project, so it continues without the others when the user confirms.
		list(sourceId, { reference, consumers }, 'not-on-instance', {
			accessible: canCreate,
			blocking: canCreate,
		});
		// The binding names the owner project and holds the expressions of the credential, so only
		// a user who can create the credential there gets it.
		if (!canCreate) continue;
		result.missingBindings.push({
			kind: 'credential',
			sourceId,
			name: nameOf(sourceId, reference),
			credentialType: expectedTypes[0],
			consumers,
			ownerProject: projectOf(projectId),
			...(file.credential.data !== undefined ? { expressionData: file.credential.data } : {}),
		});
	}
	for (const [sourceId, { reference, consumers }] of brokenOnSource) {
		result.warnings.push({
			kind: 'credential',
			code: 'missing-on-source',
			id: sourceId,
			name: nameOf(sourceId, reference),
			consumers,
		});
	}
	result.missingDependencies.push(...listed.values());
}

/**
 * Variables: a variable must exist in the scope that the branch declares. The import would
 * fall back from a project variable to a global one, which Apply does not accept.
 */
function addVariableRules(
	{ plan, variables }: ApplyCheckInput,
	projectOf: ProjectLookup,
	result: PromotionApplyCheck,
	handled: Set<BlockingIssue>,
): void {
	// Scopes of each matched variable, by consumer project.
	const matched = new Map<string, Map<string, ReadonlyArray<'project' | 'global'>>>();
	for (const { project, plan: scope } of plan.scopes) {
		matched.set(
			project.id,
			new Map(scope.variablePlan.matched.map(({ name, scopes }) => [name, scopes])),
		);
	}
	// The scan below reports every variable it saw. A missing variable that it did not see stays
	// an import issue, so nothing that stops the import is lost.
	const scanned = new Set(variables.map(({ name }) => name));
	for (const issue of plan.issues) {
		if (issue.type === 'variable-unresolved' && scanned.has(issue.name)) handled.add(issue);
	}

	for (const { name, file, workflows } of variables) {
		const consumers = consumersOf(workflows, projectOf);
		if (!file) {
			result.conflicts.push({
				kind: 'variable',
				code: 'missing-definition',
				name,
				consumers,
				referenceFiles: referenceFiles(workflows),
			});
			continue;
		}
		const declared: 'project' | 'global' = file.projectId === null ? 'global' : 'project';
		const scopesIn = (workflow: InventoryWorkflow) =>
			matched.get(workflow.projectId)?.get(name) ?? [];
		if (workflows.some((workflow) => !scopesIn(workflow).includes(declared))) {
			const scope: PromotionVariableScope =
				file.projectId === null
					? { kind: 'global' }
					: { kind: 'project', project: projectOf(file.projectId) };
			result.missingBindings.push({
				kind: 'variable',
				name,
				variableType: file.variable.type,
				scope,
				consumers,
				...(file.variable.value !== undefined ? { sourceValue: file.variable.value } : {}),
			});
			result.missingDependencies.push({
				kind: 'variable',
				name,
				...placementOf('not-on-instance', true),
				blocking: true,
				consumers,
			});
		}
		if (declared === 'global') {
			const shadowing = workflows.filter((workflow) => scopesIn(workflow).includes('project'));
			if (shadowing.length > 0) {
				result.warnings.push({
					kind: 'variable',
					code: 'variable-shadowed',
					name,
					scope: { kind: 'global' },
					consumers: consumersOf(shadowing, projectOf),
				});
			}
		}
	}
}

/**
 * One warning for each workflow that Promote marked as broken on the source instance. The preview
 * of a project can hold two entries of one workflow, each for a condition on the selection. A
 * warning holds for every selection, so it names the workflows of both entries.
 */
function sourceWarnings(entries: PromotionMissingDependency[]): PromotionDependencyWarning[] {
	const byId = new Map<string, PromotionDependencyWarning>();
	for (const entry of entries) {
		const warning = toSourceWarning(entry);
		const key = entry.id ?? entry.name;
		byId.set(key, {
			...warning,
			consumers: mergeConsumers(byId.get(key)?.consumers, warning.consumers),
		});
	}
	return [...byId.values()];
}

function mergeConsumers(
	existing: PromotionBindingConsumer[] | undefined,
	added: PromotionBindingConsumer[],
): PromotionBindingConsumer[] {
	const byProject = new Map<string, PromotionBindingConsumer>();
	for (const consumer of [...(existing ?? []), ...added]) {
		const current = byProject.get(consumer.project.id);
		const workflows = new Map(
			[...(current?.workflows ?? []), ...consumer.workflows].map((workflow) => [
				workflow.id,
				workflow,
			]),
		);
		byProject.set(consumer.project.id, {
			project: consumer.project,
			workflows: [...workflows.values()].sort((a, b) => compare(a.id, b.id)),
		});
	}
	return [...byProject.values()].sort((a, b) => compare(a.project.id, b.project.id));
}

/** Database lookups can return rows in any order, so the lists are sorted before they are hashed. */
function sortedByJson<T>(entries: T[]): T[] {
	return entries
		.map((entry) => [canonicalJson(entry), entry] as const)
		.sort(([a], [b]) => compare(a, b))
		.map(([, entry]) => entry);
}
