import type {
	PromotionBindingConflict,
	PromotionPreviewCheck,
	PromotionResource,
	PromotionResourceDependency,
} from '@n8n/api-types';
import { ProjectRepository, SharedWorkflowRepository, type User } from '@n8n/db';
import { Service } from '@n8n/di';

import type { PackageImportPlan } from '@/modules/n8n-packages/engine/project-package-importer';
import { VariableRequirementsExtractor } from '@/modules/n8n-packages/entities/variable/variable-requirements.extractor';
import {
	DataTableRequirementsExtractor,
	type PackageDirectoryInventory,
} from '@/modules/n8n-packages';
import { N8nPackagesService } from '@/modules/n8n-packages/n8n-packages.service';
import { userHasScopes } from '@/permissions.ee/check-access';
import type { PublicApiCaller } from '@/public-api/public-api-client';
import { FolderService } from '@/services/folder.service';
import {
	CredentialConflictPolicy,
	CredentialPersonalRoute,
	DataTableMissingMode,
	DataTableSchemaConflictPolicy,
	FolderConflictPolicy,
	ImportConflictPolicy,
	LayoutConflictPolicy,
	MissingNodeTypeMode,
	OverwriteDeletionPolicy,
	ProjectConflictPolicy,
	TagConflictPolicy,
	TagMissingMode,
	VariableConflictPolicy,
	VariableMissingMode,
	WorkflowIdPolicy,
	WorkflowPublishingPolicy,
	type ImportRequest,
	type ImportSelection,
	type ImportSelectionRequest,
} from '@/modules/n8n-packages/n8n-packages.types';

import { ApplyDependencyCheckService } from './apply-dependency-check.service';
import { plannedChanges, toPreviewCheck } from './apply-preview';
import { PACKAGE_SUBFOLDER } from './constants';
import {
	crossProjectMoves,
	foldersInScope,
	type CrossProjectMove,
	type CrossProjectMoves,
} from './cross-project-moves';
import { DerivedPackageReader, type CommitPackageFiles } from './derived-package';
import { LocalPackageEntities } from './local-package-entities.service';
import { PromotionCredentialSelectionService } from './promotion-credential-selection.service';
import {
	applyComparisonShas,
	exportInstancePackage,
	type InstancePackage,
} from './instance-package';
import {
	collectCredentialReferences,
	collectDataTableReferences,
	collectVariableReferences,
	collectWorkflowReferences,
	compare,
} from './package-references';
import { buildPreview, previewRevision, resourceKey, type PreviewSide } from './promotion-preview';
import { applyComparisonSha } from './workflow-blob-without-credential-names';

export type ApplyPreview = {
	resources: PromotionResource[];
	dependencies: PromotionResourceDependency[];
	check: PromotionPreviewCheck;
	revision: string;
};

/**
 * The request of a selective Apply. The package is the source of truth, also for the project
 * details, and a destructive data table change waits for a confirmation.
 */
export function applySelectionRequest(
	user: User,
	publicApi: PublicApiCaller,
	confirmDestructiveChanges = false,
): ImportSelectionRequest {
	return {
		user,
		publicApi,
		projectConflictPolicy: ProjectConflictPolicy.Overwrite,
		// Hard delete, so that the next preview has nothing left to show.
		overwriteDeletionPolicy: OverwriteDeletionPolicy.HardDelete,
		dataTableSchemaConflictPolicy: confirmDestructiveChanges
			? DataTableSchemaConflictPolicy.Overwrite
			: DataTableSchemaConflictPolicy.OverwriteNonDestructive,
		tagConflictPolicy: TagConflictPolicy.Rename,
		credentialConflictPolicy: CredentialConflictPolicy.Overwrite,
		// Promotion moves content only. Publish state stays with the target until autopublish exists.
		publishingPolicy: WorkflowPublishingPolicy.PreserveTargetState,
		// Apply moves and renames workflows and folders within their project to match the branch.
		layoutConflictPolicy: LayoutConflictPolicy.FollowPackage,
		// A credential must be usable by the project, not only by the user who applies.
		credentialPersonalRoute: CredentialPersonalRoute.Exclude,
		allowCredentialValueTransfer: true,
		// Project editors may apply without `project:update`. The project details come from the branch.
		projectWriteScope: 'promotions:apply',
		// No `apiKeyScopes`: an Apply key needs only `promotions:apply`, and the role of the user
		// checks each write. The content comes from the configured branch, not from the caller.
	};
}

/** Check the owner project because a missing credential has no local sharing record. */
async function filterCredentialExpressions(
	user: User,
	check: PromotionPreviewCheck,
): Promise<PromotionPreviewCheck> {
	const missingBindings = await Promise.all(
		check.missingBindings.map(async (binding) => {
			if (binding.kind !== 'credential' || binding.expressionData === undefined) return binding;
			const projectId = binding.ownerProject.id;
			const canShow = await userHasScopes(
				user,
				['credential:create', 'credential:read', 'credential:update'],
				false,
				{ projectId },
			);
			if (canShow) return binding;
			const { expressionData: _, ...rest } = binding;
			return rest;
		}),
	);
	return { ...check, missingBindings };
}

// A whole-instance Apply treats the package as source of truth. Callers cannot override this
// policy, but a confirmed Continue uses `overwrite` for data tables.
const INSTANCE_IMPORT_POLICY: Omit<ImportRequest, 'user' | 'publicApi'> = {
	projectConflictPolicy: ProjectConflictPolicy.Overwrite,
	conflictPolicy: ImportConflictPolicy.NewVersion,
	idPolicy: WorkflowIdPolicy.Source,
	// Promotion moves content only. Publish state stays with the target until autopublish exists.
	publishingPolicy: WorkflowPublishingPolicy.PreserveTargetState,
	missingNodeTypeMode: MissingNodeTypeMode.Fail,
	credentialMatchingMode: 'id-only',
	credentialMissingMode: 'must-preexist',
	credentialConflictPolicy: CredentialConflictPolicy.Overwrite,
	folderConflictPolicy: FolderConflictPolicy.Overwrite,
	overwriteDeletionPolicy: OverwriteDeletionPolicy.HardDelete,
	dataTableMatchingMode: 'by-id',
	dataTableMissingMode: DataTableMissingMode.Create,
	dataTableSchemaConflictPolicy: DataTableSchemaConflictPolicy.OverwriteNonDestructive,
	variableMissingMode: VariableMissingMode.MustPreexist,
	variableConflictPolicy: VariableConflictPolicy.KeepExisting,
	tagMissingMode: TagMissingMode.Create,
	tagConflictPolicy: TagConflictPolicy.Rename,
};

/** The request of a whole-instance Apply. The preview and the Apply plan with the same one. */
export function instanceApplyRequest(
	user: User,
	publicApi: PublicApiCaller,
	projectIdsWithOwnEnvironment: ReadonlySet<string>,
	confirmDestructiveChanges = false,
): Parameters<N8nPackagesService['planPackage']>[0] {
	// Both Apply flows share the policies of a selection.
	return {
		...INSTANCE_IMPORT_POLICY,
		...applySelectionRequest(user, publicApi, confirmDestructiveChanges),
		excludedProjectIds: projectIdsWithOwnEnvironment,
		// The whole instance stays with instance owners and admins.
		projectWriteScope: 'project:update',
	};
}

/**
 * Drops a move between two projects with their own Apply environment: the instance Apply writes
 * neither project, so the move is not its concern. A move that touches a kept project still blocks.
 */
export function withoutMovesBetweenProjectsWithOwnEnvironment(
	moves: CrossProjectMoves,
	projectIdsWithOwnEnvironment: ReadonlySet<string>,
): CrossProjectMoves {
	const kept = ({ project, instanceProject }: CrossProjectMove) =>
		!projectIdsWithOwnEnvironment.has(project.id) ||
		!projectIdsWithOwnEnvironment.has(instanceProject.id);
	return { workflows: moves.workflows.filter(kept), folders: moves.folders.filter(kept) };
}

/**
 * Builds the Apply preview of a project from the import plan, so that the preview shows what
 * Apply does and what stops it. Writes nothing.
 */
@Service()
export class ApplyPreviewService {
	constructor(
		private readonly packagesService: N8nPackagesService,
		private readonly derivedPackageReader: DerivedPackageReader,
		private readonly variableExtractor: VariableRequirementsExtractor,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly projectRepository: ProjectRepository,
		private readonly folderService: FolderService,
		private readonly localEntities: LocalPackageEntities,
		private readonly dependencyCheck: ApplyDependencyCheckService,
		private readonly credentialSelection: PromotionCredentialSelectionService,
		private readonly dataTableExtractor: DataTableRequirementsExtractor,
	) {}

	/**
	 * Plans the Apply of every workflow of the project that the branch or this instance holds.
	 * `files` are the package files at the branch commit, keyed by their path in the package.
	 */
	async build({
		user,
		projectId,
		files,
		instance,
	}: {
		user: User;
		projectId: string;
		files: CommitPackageFiles;
		instance: InstancePackage;
	}): Promise<ApplyPreview> {
		const { reader, inventory, manifest } = await this.derivedPackageReader.readCommit(files);
		const moves = await this.findCrossProjectMoves(inventory, projectId);
		const unreadable = await this.credentialSelection.findUnreadableOwnedIds(user, projectId);
		const selection = classifyProjectWorkflows(
			inventory,
			projectId,
			await this.sharedWorkflowRepository.findOwnedWorkflowIdsByProjects([projectId]),
			new Set(moves.workflows.map(({ id }) => id)),
			unreadable,
		);
		// The import needs the project on the branch. Without it, the preview still shows what the
		// branch lacks, and the check stops Apply.
		const onBranch = inventory.projects.some(({ id }) => id === projectId);
		const plan = onBranch
			? await this.packagesService.planPackageSelection(
					applySelectionRequest(user, false),
					reader,
					selection,
					'check',
				)
			: null;

		// The plan covers the whole project, and the user applies a selection of it.
		const check = plan
			? await this.check(plan, inventory, selection, moves, true)
			: projectNotOnBranch(projectId, instance);
		const { resources, dependencies } = compareWithBranch({
			operation: { direction: 'apply', planned: plan && plannedChanges(plan) },
			projectIds: [projectId],
			instance,
			files: files.files,
			manifest: plan?.manifest ?? manifest,
			visibleCredentialIds: new Set(selection.selectedCredentialIds),
		});
		return await this.finish(user, resources, dependencies, check, projectId);
	}

	/**
	 * Plans the Apply of the whole package, as the whole-instance Apply does. The preview also
	 * lists what Apply deletes: workflows and folders that a kept project no longer holds, and the
	 * team projects that the package lacks, with what they own.
	 */
	async buildInstance({
		user,
		files,
		projectIdsWithOwnEnvironment,
	}: {
		user: User;
		files: CommitPackageFiles;
		projectIdsWithOwnEnvironment: ReadonlySet<string>;
	}): Promise<ApplyPreview> {
		const { reader, inventory } = await this.derivedPackageReader.readCommit(files);
		const teamProjectIds = await this.coveredTeamProjectIds(projectIdsWithOwnEnvironment);
		const [allMoves, deletedProjects, instance] = await Promise.all([
			this.findCrossProjectMoves(inventory),
			this.deletionsOf(inventory, teamProjectIds),
			exportInstancePackage(this.packagesService, user, teamProjectIds),
		]);
		const plan = await this.packagesService.planPackage(
			instanceApplyRequest(user, false, projectIdsWithOwnEnvironment),
			reader,
			'check',
		);
		const planCheck = await this.check(
			plan,
			inventory,
			undefined,
			withoutMovesBetweenProjectsWithOwnEnvironment(allMoves, projectIdsWithOwnEnvironment),
		);
		const check = { ...planCheck, conflicts: [...planCheck.conflicts, ...deletedProjects] };

		const deletedProjectIds = deletedProjects.flatMap((conflict) =>
			conflict.code === 'project-deletion' ? conflict.project.id : [],
		);
		const owned = await this.localEntities.ownedByProjects(deletedProjectIds);
		const { resources, dependencies } = compareWithBranch({
			operation: {
				direction: 'apply',
				planned: plannedChanges(plan),
				removals: new Set([
					...plannedRemovals(plan),
					...contentOfProjects(instance, deletedProjectIds),
					...owned.map(({ key }) => key),
				]),
			},
			projectIds: [
				...new Set([
					...teamProjectIds,
					...inventory.projects
						.map(({ id }) => id)
						.filter((id) => !projectIdsWithOwnEnvironment.has(id)),
				]),
			],
			instance,
			files: files.files,
			manifest: plan.manifest,
		});
		// What a deleted project owns but no listed workflow uses is not in the comparison.
		const listed = new Set(resources.map(({ key }) => key));
		for (const resource of owned) if (!listed.has(resource.key)) resources.push(resource);
		// Apply applies the whole package, so nothing can be selected.
		for (const resource of resources) resource.selectable = false;
		return await this.finish(user, resources, dependencies, check, null);
	}

	/** A whole-instance Apply deletes the team projects that the package does not hold. */
	async projectDeletions(
		inventory: PackageDirectoryInventory,
		projectIdsWithOwnEnvironment: ReadonlySet<string>,
	): Promise<PromotionBindingConflict[]> {
		return await this.deletionsOf(
			inventory,
			await this.coveredTeamProjectIds(projectIdsWithOwnEnvironment),
		);
	}

	private async coveredTeamProjectIds(projectIdsWithOwnEnvironment: ReadonlySet<string>) {
		const teamProjectIds = await this.projectRepository.findTeamProjectIds();
		return teamProjectIds.filter((id) => !projectIdsWithOwnEnvironment.has(id));
	}

	private async deletionsOf(
		inventory: PackageDirectoryInventory,
		teamProjectIds: readonly string[],
	): Promise<PromotionBindingConflict[]> {
		const packageProjectIds = new Set(inventory.projects.map(({ id }) => id));
		const deletedIds = teamProjectIds.filter((id) => !packageProjectIds.has(id));
		if (deletedIds.length === 0) return [];

		const projects = await this.projectRepository.findTeamProjectInfoByIds(deletedIds);
		return projects
			.sort((a, b) => compare(a.name, b.name) || compare(a.id, b.id))
			.map(({ id, name }) => ({
				kind: 'project',
				code: 'project-deletion',
				project: { id, name },
			}));
	}

	/**
	 * Adds the local state of resources that the export lacks, then identifies the preview.
	 * A project preview reads only the data tables of its project. `null` reads the whole instance,
	 * which only instance admins preview.
	 */
	private async finish(
		user: User,
		resources: PromotionResource[],
		dependencies: PromotionResourceDependency[],
		check: PromotionPreviewCheck,
		tableProjectId: string | null,
	): Promise<ApplyPreview> {
		await this.addLocalState(user, resources, tableProjectId);
		return { resources, dependencies, check, revision: previewRevision({ resources, check }) };
	}

	/**
	 * A tag, data table or credential that no local workflow uses is not in the local export, but
	 * Apply reuses it. Its revision is read here as the detail endpoint reads it, so the two compare,
	 * and a bound credential shows its local name. A called workflow that neither side holds shows
	 * its local name when the user can read it, as the missing dependencies do.
	 */
	private async addLocalState(
		user: User,
		resources: PromotionResource[],
		tableProjectId: string | null,
	): Promise<void> {
		const unexported = (type: PromotionResource['type']) =>
			resources.filter((resource) => resource.type === type && resource.revision.before === null);
		const calledOnly = unexported('workflow').filter(({ revision }) => revision.after === null);
		const [tags, tables, credentialNames, workflowNames] = await Promise.all([
			this.localEntities.tags(unexported('tag')),
			this.localEntities.dataTables(
				user,
				unexported('dataTable').map(({ id }) => id),
				tableProjectId,
			),
			this.localEntities.credentialNames(
				unexported('credential')
					.filter(({ change }) => change === 'unchanged')
					.map(({ id }) => id),
			),
			this.localEntities.readableWorkflowNames(
				user,
				calledOnly.map(({ id }) => id),
			),
		]);
		for (const resource of resources) {
			if (resource.revision.before !== null) continue;
			if (resource.type === 'credential') {
				resource.name = credentialNames.get(resource.id) ?? resource.name;
				continue;
			}
			if (resource.type === 'workflow' && resource.revision.after === null) {
				resource.name = workflowNames.get(resource.id) ?? resource.name;
				continue;
			}
			const local =
				resource.type === 'tag'
					? tags.get(resource.id)
					: resource.type === 'dataTable'
						? tables.get(resource.id)
						: undefined;
			if (local) resource.revision = { ...resource.revision, before: local.blobSha };
		}
	}

	/**
	 * What stops the Apply of a plan, and what its workflows cannot use after the Apply. Without a
	 * selection, it checks the whole package, except the projects that the plan leaves out. It
	 * reads references only from the workflows that the plan imports.
	 *
	 * `selectionOpen` is for the preview of a project: the user applies a part of `selection`, so an
	 * entry of the missing dependencies can depend on that part.
	 */
	async check(
		plan: PackageImportPlan,
		inventory: PackageDirectoryInventory,
		selection: ImportSelection | undefined,
		moves: CrossProjectMoves,
		selectionOpen = false,
	): Promise<PromotionPreviewCheck> {
		const selected = selection && new Set(selection.selectedWorkflowIds);
		const excluded = plan.request.excludedProjectIds;
		const scoped = {
			...inventory,
			workflows: inventory.workflows.filter(({ id, projectId }) =>
				selection
					? projectId === selection.selectedProjectId && selected?.has(id)
					: !excluded?.has(projectId),
			),
		};
		const workflows = collectWorkflowReferences(scoped);
		const credentials = collectCredentialReferences(scoped);
		const dataTables = collectDataTableReferences(scoped, this.dataTableExtractor);
		const check = toPreviewCheck({
			plan,
			inventory,
			credentials,
			variables: collectVariableReferences(scoped, this.variableExtractor),
			workflows,
			dataTables,
			moves,
			dependencies: await this.dependencyCheck.facts({
				plan,
				inventory,
				applied: scoped.workflows,
				references: workflows,
				credentialReferences: credentials,
				dataTableReferences: dataTables,
				wholeInstance: selection === undefined,
				selectionOpen,
			}),
		});
		const { user } = plan.request;
		return await filterCredentialExpressions(user, await this.hideUnreadableSchemas(user, check));
	}

	/**
	 * A schema change names the columns on this instance, so only a user who can read the table gets
	 * them. Any other user gets the conflict without the columns.
	 */
	private async hideUnreadableSchemas(
		user: User,
		check: PromotionPreviewCheck,
	): Promise<PromotionPreviewCheck> {
		const changedIds = check.conflicts.flatMap((conflict) =>
			conflict.code === 'destructive-change' ? conflict.id : [],
		);
		if (changedIds.length === 0) return check;
		const tables = await this.localEntities.dataTables(user, changedIds, null);
		return {
			...check,
			conflicts: check.conflicts.map((conflict): PromotionBindingConflict => {
				if (conflict.code !== 'destructive-change') return conflict;
				if (typeof tables.get(conflict.id)?.content === 'string') return conflict;
				const { changes: _, ...rest } = conflict;
				return { ...rest, code: 'data-table-conflict', reason: 'schema-incompatible' };
			}),
		};
	}

	/**
	 * Workflows and folders that the package holds under one project and this instance holds under
	 * another. With `projectId`, only the moves that touch that project count.
	 */
	async findCrossProjectMoves(
		inventory: PackageDirectoryInventory,
		projectId?: string,
	): Promise<CrossProjectMoves> {
		const [owners, folders, existingProjects] = await Promise.all([
			this.sharedWorkflowRepository.findOwnerProjectsByWorkflowIds(
				inventory.workflows.map(({ id }) => id),
			),
			this.folderService.getFoldersByIds(
				foldersInScope(inventory.folders, projectId).map(({ folder }) => folder.id),
			),
			// Instance-wide Apply creates missing projects, but only after this check refuses a move.
			this.projectRepository.findTypesByIds(inventory.projects.map(({ id }) => id)),
		]);
		return crossProjectMoves({
			inventory,
			owners,
			folderHomes: new Map(folders.map(({ id, homeProject }) => [id, homeProject])),
			existingProjectIds: new Set(existingProjects.map(({ id }) => id)),
			projectId,
		});
	}
}

/**
 * Compares this instance with the package files at the branch commit, by the rules of the operation.
 * Workflows compare without credential names: Apply writes the name on this instance into each
 * node, so a name from the branch never stays.
 */
function compareWithBranch({
	operation,
	projectIds,
	instance,
	files,
	manifest,
	visibleCredentialIds,
}: Pick<Parameters<typeof buildPreview>[0], 'operation' | 'projectIds'> & {
	/** Owned credentials of the project folder to list. Omitted, it lists none. */
	visibleCredentialIds?: ReadonlySet<string>;
	instance: InstancePackage;
	files: ReadonlyMap<string, Buffer>;
	manifest: PreviewSide['manifest'];
}) {
	return buildPreview({
		operation,
		projectIds,
		base: {
			manifest: instance.manifest,
			blobByPath: applyComparisonShas(instance),
		},
		desired: {
			ownedCredentials: visibleCredentialIds !== undefined,
			visibleCredentialIds,
			manifest,
			blobByPath: new Map(
				[...files].map(([path, content]) => [
					`${PACKAGE_SUBFOLDER}/${path}`,
					applyComparisonSha(path, content),
				]),
			),
		},
	});
}

/** The workflows and folders that the plan removes from the projects that Apply keeps. */
function plannedRemovals(plan: PackageImportPlan): string[] {
	return plan.scopes.flatMap(({ plan: scope }) => [
		...scope.removalPlan.removals.map(({ id }) => resourceKey('workflow', id)),
		...scope.folderRemovalPlan.removals.map(({ id }) => resourceKey('folder', id)),
	]);
}

/** The deleted projects, and the folders and workflows inside them. */
function contentOfProjects(instance: InstancePackage, projectIds: readonly string[]): string[] {
	const { manifest } = instance;
	return projectIds.flatMap((projectId) => {
		const project = manifest.projects?.find(({ id }) => id === projectId);
		if (!project) return [];
		const inside = ({ target }: { target: string }) => target.startsWith(`${project.target}/`);
		return [
			resourceKey('project', projectId),
			...(manifest.folders ?? []).filter(inside).map(({ id }) => resourceKey('folder', id)),
			...(manifest.workflows ?? []).filter(inside).map(({ id }) => resourceKey('workflow', id)),
		];
	});
}

/**
 * Every workflow and folder of the project that the branch holds is applied. A workflow that this
 * instance owns and the branch lacks is deleted, unless it moved to another project: that is
 * reported.
 */
function classifyProjectWorkflows(
	inventory: PackageDirectoryInventory,
	projectId: string,
	ownedWorkflowIds: string[],
	movedWorkflowIds: ReadonlySet<string>,
	unreadableCredentialIds: ReadonlySet<string>,
): ImportSelection {
	const selectedWorkflowIds = inventory.workflows
		.filter((workflow) => workflow.projectId === projectId)
		.map(({ id }) => id);
	const selected = new Set(selectedWorkflowIds);
	return {
		selectedProjectId: projectId,
		selectedWorkflowIds,
		selectedFolderIds: inventory.folders
			.filter((folder) => folder.projectId === projectId)
			.map(({ folder }) => folder.id),
		deletedWorkflowIds: ownedWorkflowIds.filter(
			(id) => !selected.has(id) && !movedWorkflowIds.has(id),
		),
		selectedCredentialIds: inventory.credentials
			.filter(({ projectId: owner }) => owner === projectId)
			.map(({ credential }) => credential.id)
			.filter((id) => !unreadableCredentialIds.has(id)),
	};
}

function projectNotOnBranch(projectId: string, instance: InstancePackage): PromotionPreviewCheck {
	const name = instance.manifest.projects?.find(({ id }) => id === projectId)?.name ?? projectId;
	return {
		missingProjects: [],
		missingBindings: [],
		accessRequirements: [],
		conflicts: [
			{
				kind: 'project',
				code: 'project-not-on-branch',
				project: { id: projectId, name },
			},
		],
		warnings: [],
		missingDependencies: [],
		movedWorkflows: [],
		movedFolders: [],
	};
}
