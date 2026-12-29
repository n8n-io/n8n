import { ModuleRegistry } from '@n8n/backend-common';
import { DataTableService } from '@n8n/backend-module-data-table';
import { CredentialsFinderService } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import {
	CredentialsRepository,
	SharedWorkflowRepository,
	WorkflowRepository,
	type User,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { hasGlobalScope } from '@n8n/permissions';

import { CredentialsService } from '@/credentials/credentials.service';
import type { PackageImportPlan } from '@/modules/n8n-packages/engine/project-package-importer';
import type {
	InventoryWorkflow,
	PackageDirectoryInventory,
} from '@/modules/n8n-packages/io/directory/package-directory-inventory-reader';
import { ProjectService } from '@/services/project.service.ee';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import type { ApplyDependencyFacts, ReferencedWorkflowState } from './apply-dependency-check';
import type {
	CredentialReference,
	DataTableReference,
	WorkflowReference,
} from './package-references';

/** Reads what the list of missing dependencies of an Apply needs to know about this instance. */
@Service()
export class ApplyDependencyCheckService {
	constructor(
		private readonly workflowRepository: WorkflowRepository,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly projectService: ProjectService,
		private readonly credentialsService: CredentialsService,
		private readonly credentialsRepository: CredentialsRepository,
		private readonly credentialsFinder: CredentialsFinderService,
		private readonly workflowFinder: WorkflowFinderService,
		private readonly globalConfig: GlobalConfig,
		private readonly dataTableService: DataTableService,
		private readonly moduleRegistry: ModuleRegistry,
	) {}

	/**
	 * The names on this instance of the credentials that the user can read. The list names any
	 * other credential by its id: the import does not tell a user about a credential that they
	 * cannot read.
	 */
	private async readableCredentialNames(user: User, credentialIds: string[]) {
		if (credentialIds.length === 0) return [];
		const readable = await this.credentialsFinder.findCredentialIdsWithScopeForUser(
			credentialIds,
			user,
			['credential:read'],
		);
		return await this.credentialsRepository.findNamesByIds([...readable]);
	}

	async facts({
		plan,
		inventory,
		applied,
		references,
		credentialReferences,
		dataTableReferences,
		wholeInstance,
		selectionOpen,
	}: {
		plan: PackageImportPlan;
		/** The whole package. */
		inventory: PackageDirectoryInventory;
		/** The workflows that the plan imports. */
		applied: InventoryWorkflow[];
		/** The workflows that `applied` reference. */
		references: WorkflowReference[];
		/** The credentials that `applied` reference. */
		credentialReferences: CredentialReference[];
		/** The data tables that `applied` reference. */
		dataTableReferences: DataTableReference[];
		/** An Apply of the whole instance deletes the team projects that the package lacks. */
		wholeInstance: boolean;
		/** The user applies a selection of the plan, which the caller does not know yet. */
		selectionOpen: boolean;
	}): Promise<ApplyDependencyFacts> {
		const { user } = plan.request;
		const appliedWorkflowIds = new Set(applied.map(({ id }) => id));
		const referencedIds = new Set(references.map(({ id }) => id));
		// With an open selection, a workflow of the plan can stay as this instance holds it.
		const { instanceWorkflows, removedWorkflowIds, localNames } = await this.instanceWorkflows(
			[...referencedIds].filter((id) => selectionOpen || !appliedWorkflowIds.has(id)),
			plan,
			wholeInstance
				? new Set([
						...inventory.projects.map(({ id }) => id),
						// The Apply never deletes a project with its own Apply environment.
						...(plan.request.excludedProjectIds ?? []),
					])
				: null,
		);
		const holders = [
			...inventory.workflows.filter(({ id }) => referencedIds.has(id)),
			...instanceWorkflows.values(),
		];
		const [
			credentialProjectIds,
			readableProjectIds,
			unusableCredentials,
			credentialNames,
			readableWorkflowIds,
			dataTableProjectIds,
		] = await Promise.all([
			this.credentialProjectIds(user, missingCredentialProjectIds(plan, inventory), plan),
			this.readableProjectIds(user, projectIdsOf(holders)),
			// Apply continues only without a credential that this instance does not hold, so the
			// lookup does not depend on what the user can read.
			this.credentialsService.findUsageScopes(notFoundCredentialIds(plan)),
			this.readableCredentialNames(user, [
				...new Set([
					...unresolvedCredentialIds(plan),
					...typeConflictCredentialIds(credentialReferences),
				]),
			]),
			this.workflowFinder.findWorkflowIdsWithScopeForUser([...localNames.keys()], user, [
				'workflow:read',
			]),
			this.dataTableProjectIds(dataTableReferences, inventory),
		]);

		return {
			credentialProjectIds,
			unusableCredentials,
			// A dependency with a file on the branch shows the name in its file. These maps hold the
			// names of the other dependencies, only when the user can read them on this instance.
			credentialNames: new Map(credentialNames.map(({ id, name }) => [id, name])),
			workflowNames: new Map([...localNames].filter(([id]) => readableWorkflowIds.has(id))),
			appliedWorkflowIds,
			removedWorkflowIds,
			selectableWorkflowIds: new Set(
				selectionOpen ? [...appliedWorkflowIds, ...removedWorkflowIds] : [],
			),
			instanceWorkflows,
			readableProjectIds,
			callerPolicyDefault: this.globalConfig.workflows.callerPolicyDefaultOption,
			dataTableProjectIds,
		};
	}

	/**
	 * Does not depend on what the user can read: a workflow can use a table that the user cannot
	 * read. The check returns no name and no project of a table.
	 */
	private async dataTableProjectIds(
		references: DataTableReference[],
		inventory: PackageDirectoryInventory,
	): Promise<Map<string, string>> {
		if (!this.moduleRegistry.isActive('data-table')) return new Map();
		const onBranch = new Set(inventory.dataTables.map(({ dataTable }) => dataTable.id));
		const tables = await this.dataTableService.findDataTablesByIds(
			references.map(({ id }) => id).filter((id) => !onBranch.has(id)),
		);
		return new Map(tables.map(({ id, projectId }) => [id, projectId]));
	}

	/**
	 * The state of the workflows on this instance before the Apply, and the ones that the Apply
	 * deletes. A deleted workflow keeps its state here, because its project decides who can act.
	 */
	private async instanceWorkflows(
		workflowIds: string[],
		plan: PackageImportPlan,
		keptTeamProjectIds: ReadonlySet<string> | null,
	): Promise<{
		instanceWorkflows: Map<string, ReferencedWorkflowState>;
		removedWorkflowIds: Set<string>;
		/** The names on this instance. Only a workflow that the user can read shows its name. */
		localNames: Map<string, string>;
	}> {
		const instanceWorkflows = new Map<string, ReferencedWorkflowState>();
		const removedWorkflowIds = new Set<string>();
		const localNames = new Map<string, string>();
		if (workflowIds.length === 0) return { instanceWorkflows, removedWorkflowIds, localNames };
		const [workflows, owners] = await Promise.all([
			this.workflowRepository.findByIds(workflowIds, {
				fields: ['name', 'isArchived', 'settings'],
			}),
			this.sharedWorkflowRepository.findOwnerProjectsByWorkflowIds(workflowIds),
		]);
		const plannedRemovalIds = new Set(
			plan.scopes.flatMap(({ plan: scope }) => scope.removalPlan.removals.map(({ id }) => id)),
		);

		for (const { id, name, isArchived, settings } of workflows) {
			localNames.set(id, name);
			const owner = owners.get(id);
			const inDeletedProject =
				keptTeamProjectIds !== null && owner?.type === 'team' && !keptTeamProjectIds.has(owner.id);
			if (plannedRemovalIds.has(id) || inDeletedProject) removedWorkflowIds.add(id);
			instanceWorkflows.set(id, { isArchived, settings, projectId: owner?.id ?? null });
		}
		return { instanceWorkflows, removedWorkflowIds, localNames };
	}

	/**
	 * The package projects in which the user can create a credential. The Apply creates its new
	 * projects first, and their creator becomes project admin.
	 */
	private async credentialProjectIds(
		user: User,
		projectIds: string[],
		plan: PackageImportPlan,
	): Promise<Set<string>> {
		if (projectIds.length === 0) return new Set();
		const createdIds = new Set(
			plan.projectPlan.items
				.filter(({ action }) => action === 'create')
				.map(({ sourceProjectId }) => sourceProjectId),
		);
		const creatable = await this.projectService.getProjectIdsWithScope(
			user,
			['credential:create'],
			projectIds,
		);
		return new Set([...creatable, ...projectIds.filter((id) => createdIds.has(id))]);
	}

	private async readableProjectIds(user: User, projectIds: string[]): Promise<Set<string>> {
		if (projectIds.length === 0) return new Set();
		// A project that the Apply creates is not on this instance yet.
		if (hasGlobalScope(user, 'project:read')) return new Set(projectIds);
		return new Set(
			await this.projectService.getProjectIdsWithScope(user, ['project:read'], projectIds),
		);
	}
}

/** Only a credential that the plan did not find needs the access to its owner project. */
function missingCredentialProjectIds(
	plan: PackageImportPlan,
	inventory: PackageDirectoryInventory,
): string[] {
	const unresolvedIds = new Set(unresolvedCredentialIds(plan));
	return projectIdsOf(
		inventory.credentials.filter(({ credential }) => unresolvedIds.has(credential.id)),
	);
}

/** The credentials that the plan did not resolve, for any reason. */
function unresolvedCredentialIds(plan: PackageImportPlan): string[] {
	return [
		...new Set(
			plan.issues.flatMap((issue) =>
				issue.type === 'credential-unresolved' ? issue.sourceId : [],
			),
		),
	];
}

/**
 * The credentials without a file that the applied workflows reference with two types. The plan can
 * resolve one type, so the credential is not in its issues, but the conflict still names it.
 */
function typeConflictCredentialIds(references: CredentialReference[]): string[] {
	return references.flatMap(({ sourceId, file, expectedTypes }) =>
		sourceId !== null && !file && expectedTypes.length > 1 ? sourceId : [],
	);
}

/** The credentials that the import looked for by their id, and did not find for the project. */
function notFoundCredentialIds(plan: PackageImportPlan): string[] {
	return [
		...new Set(
			plan.issues.flatMap((issue) =>
				issue.type === 'credential-unresolved' && issue.kind === 'not_found' ? issue.sourceId : [],
			),
		),
	];
}

function projectIdsOf(entries: ReadonlyArray<{ projectId: string | null }>): string[] {
	return [...new Set(entries.flatMap(({ projectId }) => projectId ?? []))];
}
