import type {
	PromotionBindingConsumer,
	PromotionDependencyWarning,
	PromotionMissingDependency,
} from '@n8n/api-types';

import { PACKAGE_ENTITY_LAYOUT } from '@/modules/n8n-packages/io/manifest-entry';
import type { PackageManifest } from '@/modules/n8n-packages/spec/manifest.schema';
import { getWorkflowConsumerIds } from '@/modules/n8n-packages/spec/requirement-consumers';
import type { PackageRequirementConsumer } from '@/modules/n8n-packages/spec/requirements.schema';

import type { BranchPlacements } from './branch-index';
import { isUnder, projectHolding } from './branch-placement';
import { compare, consumersOf, variableKey, type ConsumerWorkflow } from './package-references';

/**
 * The project that owns a dependency. A personal project has no name here, because that name holds
 * the email of its owner.
 */
export type DependencyOwner =
	| { id: string; type: 'personal' }
	| { id: string; type: 'team'; name: string };

export type PromoteDependencyFacts = {
	/** The export of the promoted projects. Its requirement rows hold the references. */
	manifest: PackageManifest;
	promotedProjectIds: ReadonlySet<string>;
	/** `null` when the branch holds no package, or when the Promote replaces the whole package. */
	branchManifest: BranchPlacements | null;
	/**
	 * `branchManifest` is the head of a review, which does not change. A dependency that it holds
	 * is present, also when its owner on this instance is a personal project.
	 */
	branchIsReviewHead?: boolean;
	existingCredentialIds: ReadonlySet<string>;
	/** A credential without an entry has no owner project, as an instance credential. */
	credentialOwners: ReadonlyMap<string, DependencyOwner>;
	/** A workflow without an entry does not exist on this instance. */
	workflowOwners: ReadonlyMap<string, DependencyOwner>;
	/** The personal project of the user, when known. */
	userPersonalProjectId?: string;
	/** The owner projects on which the user holds `project:read`. */
	readableProjectIds: ReadonlySet<string>;
	/** The credentials and workflows outside the promoted projects that the user can read. */
	readableCredentialIds: ReadonlySet<string>;
	readableWorkflowIds: ReadonlySet<string>;
	/** Every variable of this instance. `projectId` is `null` for a global variable. */
	variables: ReadonlyArray<{ name: string; projectId: string | null }>;
	/** Names on this instance. Only a dependency that the user can read takes one. */
	credentialNames: ReadonlyMap<string, string>;
	workflowNames: ReadonlyMap<string, string>;
};

export type PromoteDependencyCheck = {
	missingDependencies: PromotionMissingDependency[];
	warnings: PromotionDependencyWarning[];
};

type Placement = Pick<PromotionMissingDependency, 'group' | 'reason' | 'accessible' | 'project'>;

type ConsumersOfRow = (
	usedBy: PackageRequirementConsumer[],
	keep?: (workflow: ConsumerWorkflow) => boolean,
) => PromotionBindingConsumer[];

/**
 * Lists what the promoted workflows use and the branch does not hold after the Promote, and the
 * references to something that this instance does not hold. It names the project of a dependency
 * only when that project is a team project that the user can read. References in expressions are
 * not checked. Nothing in the lists stops the Promote: the caller confirms the missing
 * dependencies instead.
 */
export function checkPromoteDependencies(facts: PromoteDependencyFacts): PromoteDependencyCheck {
	const result: PromoteDependencyCheck = { missingDependencies: [], warnings: [] };
	const consumersOfRow = consumerLookup(facts.manifest);
	addCredentialRows(facts, consumersOfRow, result);
	addWorkflowRows(facts, consumersOfRow, result);
	addDataTableRows(facts, consumersOfRow, result);
	addVariableRows(facts, consumersOfRow, result);
	// The revision hashes both lists, so their order must not depend on the order of the rows.
	result.missingDependencies.sort(byKindAndId);
	result.warnings.sort(byKindAndId);
	return result;
}

function addCredentialRows(
	facts: PromoteDependencyFacts,
	consumersOfRow: ConsumersOfRow,
	result: PromoteDependencyCheck,
) {
	// A top-level credential file has no owner project, so Apply cannot create the credential.
	const onBranch = new Set(
		(facts.branchManifest?.credentials ?? [])
			.filter(({ target }) => isUnder(target, PACKAGE_ENTITY_LAYOUT.projects.directory))
			.map(({ id }) => id),
	);
	for (const row of facts.manifest.requirements?.credentials ?? []) {
		const consumers = consumersOfRow(row.usedBy);
		if (consumers.length === 0) continue;
		if (!facts.existingCredentialIds.has(row.id)) {
			result.warnings.push({
				kind: 'credential',
				code: 'missing-on-source',
				id: row.id,
				name: row.name ?? row.id,
				consumers,
			});
			continue;
		}
		const owner = facts.credentialOwners.get(row.id);
		const readable = facts.readableCredentialIds.has(row.id);
		const placement =
			owner && placementOf(facts, owner, { onBranch: onBranch.has(row.id), readable });
		if (!placement) continue;
		result.missingDependencies.push({
			kind: 'credential',
			id: row.id,
			name: nameOf(row, facts.credentialNames, readable),
			consumers,
			...(row.type !== undefined ? { credentialType: row.type } : {}),
			...placement,
			blocking: false,
		});
	}
}

/** Sub-workflows and error workflows. */
function addWorkflowRows(
	facts: PromoteDependencyFacts,
	consumersOfRow: ConsumersOfRow,
	result: PromoteDependencyCheck,
) {
	const exported = new Set((facts.manifest.workflows ?? []).map(({ id }) => id));
	const onBranch = new Set((facts.branchManifest?.workflows ?? []).map(({ id }) => id));
	for (const row of facts.manifest.requirements?.workflows ?? []) {
		// The Promote writes a workflow of its export, so the branch holds it afterwards.
		if (exported.has(row.id)) continue;
		const consumers = consumersOfRow(row.usedBy);
		if (consumers.length === 0) continue;
		const owner = facts.workflowOwners.get(row.id);
		if (!owner) {
			result.warnings.push({
				kind: 'workflow',
				code: 'missing-on-source',
				id: row.id,
				name: row.name ?? row.id,
				consumers,
			});
			continue;
		}
		const readable = facts.readableWorkflowIds.has(row.id);
		const placement = placementOf(facts, owner, { onBranch: onBranch.has(row.id), readable });
		if (placement) {
			result.missingDependencies.push({
				kind: 'workflow',
				id: row.id,
				name: nameOf(row, facts.workflowNames, readable),
				consumers,
				...placement,
				blocking: false,
			});
		}
	}
}

/**
 * The team project that owns each workflow that the promoted workflows call or use as an error
 * workflow, when that project is outside the Promote and the user can read it. Unlike the missing
 * dependencies, this includes a workflow that the branch already holds, so the preview can always
 * name the project of a workflow that the Promote does not carry.
 */
export function outsideWorkflowProjects(
	facts: PromoteDependencyFacts,
): Map<string, { id: string; name: string }> {
	const projects = new Map<string, { id: string; name: string }>();
	const exported = new Set((facts.manifest.workflows ?? []).map(({ id }) => id));
	for (const { id } of facts.manifest.requirements?.workflows ?? []) {
		if (exported.has(id)) continue;
		const owner = facts.workflowOwners.get(id);
		if (owner?.type !== 'team' || facts.promotedProjectIds.has(owner.id)) continue;
		if (!facts.readableProjectIds.has(owner.id)) continue;
		projects.set(id, { id: owner.id, name: owner.name });
	}
	return projects;
}

/**
 * The workflows outside the Promote that the personal project of the user owns. The preview tells
 * users that these are their own, instead of putting them with the projects of other users.
 */
export function ownPersonalWorkflowIds(facts: PromoteDependencyFacts): Set<string> {
	const ids = new Set<string>();
	if (!facts.userPersonalProjectId) return ids;
	const exported = new Set((facts.manifest.workflows ?? []).map(({ id }) => id));
	for (const { id } of facts.manifest.requirements?.workflows ?? []) {
		if (exported.has(id)) continue;
		const owner = facts.workflowOwners.get(id);
		if (owner?.type === 'personal' && owner.id === facts.userPersonalProjectId) ids.add(id);
	}
	return ids;
}

/** The export writes no file for a data table that does not exist or that the user cannot read. */
function addDataTableRows(
	{ manifest }: PromoteDependencyFacts,
	consumersOfRow: ConsumersOfRow,
	result: PromoteDependencyCheck,
) {
	const exported = new Set((manifest.dataTables ?? []).map(({ id }) => id));
	for (const { id, name, usedBy } of manifest.requirements?.dataTables ?? []) {
		if (exported.has(id)) continue;
		const consumers = consumersOfRow(usedBy);
		if (consumers.length === 0) continue;
		result.warnings.push({ kind: 'dataTable', code: 'missing-on-source', id, name, consumers });
	}
}

/** A variable never belongs to another project, so it gives only a warning. */
function addVariableRows(
	facts: PromoteDependencyFacts,
	consumersOfRow: ConsumersOfRow,
	result: PromoteDependencyCheck,
) {
	const defined = new Set(
		facts.variables.map(({ name, projectId }) => variableKey(name, projectId)),
	);
	for (const { name, usedBy } of facts.manifest.requirements?.variables ?? []) {
		// A workflow reads the variable of its project first, then the global one.
		const consumers = consumersOfRow(
			usedBy,
			({ projectId }) =>
				!defined.has(variableKey(name, projectId)) && !defined.has(variableKey(name, null)),
		);
		if (consumers.length === 0) continue;
		result.warnings.push({ kind: 'variable', code: 'missing-on-source', name, consumers });
	}
}

/** How to report a dependency that a project owns. `null` when the Promote does not miss it. */
function placementOf(
	facts: PromoteDependencyFacts,
	owner: DependencyOwner,
	{ onBranch, readable }: { onBranch: boolean; readable: boolean },
): Placement | null {
	if (facts.promotedProjectIds.has(owner.id)) return null;
	if (onBranch && facts.branchIsReviewHead) return null;
	// A Promote never carries a personal project, so the branch that it writes cannot hold the
	// dependency.
	if (owner.type === 'personal') {
		return { group: 'personal', reason: 'personal-project', accessible: readable };
	}
	if (onBranch) return null;
	if (!facts.readableProjectIds.has(owner.id)) {
		return { group: 'outside-access', reason: 'not-on-branch', accessible: false };
	}
	return {
		group: 'other-project',
		reason: 'not-on-branch',
		accessible: true,
		project: { id: owner.id, name: owner.name },
	};
}

/**
 * A dependency that the user can read takes its name on this instance: a package derived from a
 * branch names one that the branch lacks by its id. Otherwise the user sees only the name in the
 * package, which the workflow shows anyway. `project:read` on the owner project is not enough,
 * because a custom role can grant it without `credential:read` or `workflow:read`.
 */
function nameOf(
	row: { id: string; name?: string },
	localNames: ReadonlyMap<string, string>,
	readable: boolean,
): string {
	return (readable ? localNames.get(row.id) : undefined) ?? row.name ?? row.id;
}

/** Groups the workflows of a requirement row by their project in the export. */
function consumerLookup(manifest: PackageManifest): ConsumersOfRow {
	const projects = new Map((manifest.projects ?? []).map(({ id, name }) => [id, { id, name }]));
	const workflows = new Map<string, ConsumerWorkflow>();
	for (const { id, name, target } of manifest.workflows ?? []) {
		const project = projectHolding(manifest.projects, target);
		if (project) workflows.set(id, { id, name, projectId: project.id });
	}
	return (usedBy, keep = () => true) =>
		consumersOf(
			getWorkflowConsumerIds({ usedBy }).flatMap((id) => {
				const workflow = workflows.get(id);
				return workflow && keep(workflow) ? [workflow] : [];
			}),
			(id) => projects.get(id) ?? { id, name: id },
		);
}

function byKindAndId(
	a: { kind: string; id?: string; name: string },
	b: { kind: string; id?: string; name: string },
): number {
	return compare(a.kind, b.kind) || compare(a.id ?? '', b.id ?? '') || compare(a.name, b.name);
}
