import type { Project, User } from '@n8n/db';
import { Service } from '@n8n/di';

import { FolderFinderService } from '@n8n/backend-services';
import { ProjectService } from '@/services/project.service.ee';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { findExportableProjects } from './project-export-access';
import { ProjectShellExporter, type ProjectShellExportContext } from './project-shell.exporter';
import type { PackageWriter } from '../../io/package-writer';
import type { ManifestEntry, WorkflowManifestEntry } from '../../spec/manifest.schema';
import type { ExportVersionPolicy } from '../../n8n-packages.types';
import { FolderExporter } from '../folder/folder.exporter';
import type { FolderExportResult } from '../folder/folder.exporter';
import { PackageEntityNotFoundError } from '../package-export.errors';
import { mergeRequirements } from '../requirements.types';
import type { ExportRequirements } from '../requirements.types';
import { WorkflowExporter } from '../workflow/workflow.exporter';
import type { WorkflowExportResult } from '../workflow/workflow.exporter';

export interface ProjectExportRequest {
	user: User;
	projectIds: string[];
	writer: PackageWriter;
	includeTags: boolean;
	includeCustomFieldUserValues?: boolean;
	versionPolicy: ExportVersionPolicy;
	includeArchived: boolean;
	includeAgentFolders?: boolean;
	/**
	 * Export only these workflows from the projects, with the folders on the
	 * path to them. Omit to export whole projects. An empty array writes the
	 * project shells only. Every id must belong to one of `projectIds`.
	 */
	workflowIds?: string[];
	/** With `workflowIds`, also export these folders and the folders above them. */
	folderIds?: string[];
}

interface ProjectExportResult {
	entries: ManifestEntry[];
	folderEntries: ManifestEntry[];
	workflowEntries: WorkflowManifestEntry[];
	requirements: ExportRequirements;
	projectTargetsById: Map<string, string>;
}

@Service()
export class ProjectExporter {
	constructor(
		private readonly projectService: ProjectService,
		private readonly projectShellExporter: ProjectShellExporter,
		private readonly folderFinder: FolderFinderService,
		private readonly workflowFinder: WorkflowFinderService,
		private readonly folderExporter: FolderExporter,
		private readonly workflowExporter: WorkflowExporter,
	) {}

	async export(request: ProjectExportRequest): Promise<ProjectExportResult> {
		const projects = await findExportableProjects(
			this.projectService,
			request.user,
			request.projectIds,
		);

		// A selection of only folders still selects, so it must not export every workflow.
		const selectedWorkflowIds =
			request.workflowIds || request.folderIds ? new Set(request.workflowIds) : undefined;

		if (request.workflowIds) {
			await this.assertSelectionInProjects(request.workflowIds, projects, request.user);
		}

		const results: ProjectExportResult[] = [];

		for (const project of projects) {
			results.push(await this.exportProject(project, request, selectedWorkflowIds));
		}

		return this.mergeProjectExportResults(results);
	}

	private async assertSelectionInProjects(
		workflowIds: string[],
		projects: Project[],
		user: User,
	): Promise<void> {
		const members = new Set<string>();
		for (const project of projects) {
			const ids = await this.workflowFinder.findAllWorkflowIdsForUser(
				user,
				['workflow:export'],
				undefined,
				project.id,
			);
			for (const id of ids) members.add(id);
		}

		const missing = workflowIds.filter((id) => !members.has(id));
		if (missing.length === 0) return;

		throw new PackageEntityNotFoundError(
			`${missing.length} workflow(s) not found in the requested project(s). Export aborted.`,
			{ description: `Missing workflow IDs: ${missing.join(', ')}` },
		);
	}

	private async exportProject(
		project: Project,
		request: ProjectExportRequest,
		selectedWorkflowIds: ReadonlySet<string> | undefined,
	): Promise<ProjectExportResult> {
		const shell: ProjectShellExportContext = {
			writer: request.writer,
			projectEntries: [],
			projectTargetsById: new Map(),
		};
		const target = await this.projectShellExporter.export(project, shell);
		const folders = await this.exportProjectFolders(
			project.id,
			target,
			request,
			selectedWorkflowIds,
		);
		const rootWorkflows = await this.exportProjectRootWorkflows(
			project.id,
			target,
			request,
			selectedWorkflowIds,
		);

		return {
			entries: shell.projectEntries,
			folderEntries: folders.entries,
			workflowEntries: [...folders.workflowEntries, ...rootWorkflows.entries],
			requirements: mergeRequirements(folders.requirements, rootWorkflows.requirements),
			projectTargetsById: shell.projectTargetsById,
		};
	}

	private async exportProjectFolders(
		projectId: string,
		target: string,
		request: ProjectExportRequest,
		selectedWorkflowIds: ReadonlySet<string> | undefined,
	): Promise<FolderExportResult> {
		const folderIds = await this.folderFinder.findFolderIdsInProject(
			projectId,
			request.includeAgentFolders === false ? 'workflow' : undefined,
		);
		if (folderIds.length === 0) {
			return {
				entries: [],
				workflowEntries: [],
				requirements: mergeRequirements(),
			};
		}

		return await this.folderExporter.export({
			user: request.user,
			folderIds,
			writer: request.writer,
			includeTags: request.includeTags,
			includeCustomFieldUserValues: request.includeCustomFieldUserValues,
			versionPolicy: request.versionPolicy,
			includeArchived: request.includeArchived,
			includeAgentFolders: request.includeAgentFolders,
			basePrefix: target,
			selectedWorkflowIds,
			selectedFolderIds: request.folderIds ? new Set(request.folderIds) : undefined,
		});
	}

	private async exportProjectRootWorkflows(
		projectId: string,
		target: string,
		request: ProjectExportRequest,
		selectedWorkflowIds: ReadonlySet<string> | undefined,
	): Promise<WorkflowExportResult> {
		const rootWorkflowIds = await this.workflowFinder.findRootWorkflowIdsInProject(projectId, {
			includeArchived: request.includeArchived,
		});
		// Filtering the source list keeps the manifest order stable.
		const selected = selectedWorkflowIds
			? rootWorkflowIds.filter((id) => selectedWorkflowIds.has(id))
			: rootWorkflowIds;

		if (selected.length === 0) {
			return { entries: [], requirements: mergeRequirements() };
		}

		return await this.workflowExporter.export({
			user: request.user,
			workflowIds: selected,
			writer: request.writer,
			includeTags: request.includeTags,
			includeCustomFieldUserValues: request.includeCustomFieldUserValues,
			versionPolicy: request.versionPolicy,
			basePrefix: target,
		});
	}

	private mergeProjectExportResults(results: ProjectExportResult[]): ProjectExportResult {
		return {
			entries: results.flatMap((result) => result.entries),
			folderEntries: results.flatMap((result) => result.folderEntries),
			workflowEntries: results.flatMap((result) => result.workflowEntries),
			requirements: mergeRequirements(...results.map((result) => result.requirements)),
			projectTargetsById: new Map(results.flatMap((result) => [...result.projectTargetsById])),
		};
	}
}
