import type { Folder, User } from '@n8n/db';
import { Service } from '@n8n/di';

import { FolderFinderService } from '@n8n/backend-services';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { FolderSerializer } from './folder.serializer';
import { packageDirectory, writeManifestEntry } from '../../io/manifest-entry';
import type { PackageWriter } from '../../io/package-writer';
import type { ManifestEntry, WorkflowManifestEntry } from '../../spec/manifest.schema';
import type { ExportVersionPolicy } from '../../n8n-packages.types';
import { assertEveryRequestedEntityAccessible } from '../package-export.errors';
import { mergeRequirements } from '../requirements.types';
import type { ExportRequirements } from '../requirements.types';
import { WorkflowExporter } from '../workflow/workflow.exporter';
import type { WorkflowExportResult } from '../workflow/workflow.exporter';

export interface FolderExportRequest {
	user: User;
	folderIds: string[];
	writer: PackageWriter;
	includeTags: boolean;
	includeCustomFieldUserValues?: boolean;
	versionPolicy: ExportVersionPolicy;
	includeArchived: boolean;
	includeAgentFolders?: boolean;
	/**
	 * Directory the folder tree is written under. Empty for a top-level folder
	 * export (`folders/...`); a project exporter passes `projects/<slug>-<id>` so
	 * the same walk nests under `projects/<slug>-<id>/folders/...`.
	 */
	basePrefix?: string;
	/**
	 * Export only these workflows and the folders on the path to them. Slug-based
	 * targets are stable per entity, so a partial export names what it writes
	 * exactly as a full export would.
	 */
	selectedWorkflowIds?: ReadonlySet<string>;
	/** With `selectedWorkflowIds`, also export these folders and the folders above them. */
	selectedFolderIds?: ReadonlySet<string>;
}

export interface FolderExportResult {
	/** Folder shells → `manifest.folders[]`. */
	entries: ManifestEntry[];
	/** Workflows contained in the exported folders → `manifest.workflows[]`. */
	workflowEntries: WorkflowManifestEntry[];
	/** What the contained workflows need, gathered at the package top level (credentials today). */
	requirements: ExportRequirements;
}

interface FolderWriteContext {
	childrenByParent: Map<string, Folder[]>;
	workflowIdsByFolder: Map<string, string[]>;
	/** Folders to write; `undefined` means all of them. */
	foldersToWrite: ReadonlySet<string> | undefined;
	request: FolderExportRequest;
}

@Service()
export class FolderExporter {
	constructor(
		private readonly folderFinder: FolderFinderService,
		private readonly folderSerializer: FolderSerializer,
		private readonly workflowFinder: WorkflowFinderService,
		private readonly workflowExporter: WorkflowExporter,
	) {}

	async export(request: FolderExportRequest): Promise<FolderExportResult> {
		const accessibleFolders = await this.folderFinder.findFolderSubtreesForUser(
			request.folderIds,
			request.user,
			['folder:read'],
		);

		await assertEveryRequestedEntityAccessible(
			'folder',
			request.folderIds,
			accessibleFolders,
			async (ids) => await this.folderFinder.findExistingFolderIds(ids),
		);

		const folders =
			request.includeAgentFolders === false
				? accessibleFolders.filter((folder) => folder.resourceType === 'workflow')
				: accessibleFolders;
		const { roots, childrenByParent } = this.buildForest(folders);

		const workflowIdsByFolder = await this.workflowFinder.findWorkflowIdsByFolder(
			folders.map((folder) => folder.id),
			{ includeArchived: request.includeArchived },
		);

		const foldersToWrite = request.selectedWorkflowIds
			? this.foldersContaining(
					request.selectedWorkflowIds,
					request.selectedFolderIds ?? new Set(),
					folders,
					workflowIdsByFolder,
				)
			: undefined;

		const foldersDir = packageDirectory('folders', request.basePrefix);
		return await this.exportLevel(roots, foldersDir, null, {
			childrenByParent,
			workflowIdsByFolder,
			foldersToWrite,
			request,
		});
	}

	/** The selected folders and the folders that hold a selected workflow, plus their in-set ancestors. */
	private foldersContaining(
		selectedWorkflowIds: ReadonlySet<string>,
		selectedFolderIds: ReadonlySet<string>,
		folders: Folder[],
		workflowIdsByFolder: Map<string, string[]>,
	): Set<string> {
		const parentById = new Map(folders.map((folder) => [folder.id, folder.parentFolderId]));
		const result = new Set<string>();

		const holding = [...workflowIdsByFolder]
			.filter(([, workflowIds]) => workflowIds.some((id) => selectedWorkflowIds.has(id)))
			.map(([folderId]) => folderId);
		for (const folderId of [...selectedFolderIds, ...holding]) {
			for (let current: string | null | undefined = folderId; current; ) {
				if (result.has(current)) break;
				result.add(current);
				current = parentById.get(current);
			}
		}

		return result;
	}

	/**
	 * Groups the exported folders into a forest. A folder whose parent is also in
	 * the exported set nests under it; any other folder roots the forest and is
	 * re-rooted (its serialized `parentFolderId` becomes null), so every parent
	 * reference in the package resolves in-package.
	 */
	private buildForest(folders: Folder[]): {
		roots: Folder[];
		childrenByParent: Map<string, Folder[]>;
	} {
		const idsInSet = new Set(folders.map((folder) => folder.id));
		const roots: Folder[] = [];
		const childrenByParent = new Map<string, Folder[]>();

		for (const folder of folders) {
			const parentId = folder.parentFolderId;
			if (parentId && idsInSet.has(parentId)) {
				const siblings = childrenByParent.get(parentId) ?? [];
				siblings.push(folder);
				childrenByParent.set(parentId, siblings);
			} else {
				roots.push(folder);
			}
		}

		return { roots, childrenByParent };
	}

	private async exportLevel(
		siblings: Folder[],
		parentDir: string,
		effectiveParentId: string | null,
		context: FolderWriteContext,
	): Promise<FolderExportResult> {
		const results: FolderExportResult[] = [];
		for (const folder of this.orderedByCreation(siblings)) {
			if (context.foldersToWrite && !context.foldersToWrite.has(folder.id)) continue;
			results.push(await this.exportFolder(folder, parentDir, effectiveParentId, context));
		}

		return this.mergeFolderExportResults(results);
	}

	private async exportFolder(
		folder: Folder,
		parentDir: string,
		effectiveParentId: string | null,
		context: FolderWriteContext,
	): Promise<FolderExportResult> {
		const { childrenByParent, workflowIdsByFolder, request } = context;

		const entry = await writeManifestEntry(
			request.writer,
			'folders',
			parentDir,
			folder,
			this.folderSerializer.serialize(folder, effectiveParentId),
		);

		const workflowIds = workflowIdsByFolder.get(folder.id) ?? [];
		const contained = await this.exportContainedWorkflows(workflowIds, entry.target, request);

		const descendants = await this.exportLevel(
			childrenByParent.get(folder.id) ?? [],
			entry.target,
			folder.id,
			context,
		);

		const own: FolderExportResult = {
			entries: [entry],
			workflowEntries: contained.entries,
			requirements: contained.requirements,
		};

		return this.mergeFolderExportResults([own, descendants]);
	}

	private async exportContainedWorkflows(
		workflowIds: string[],
		basePrefix: string,
		request: FolderExportRequest,
	): Promise<WorkflowExportResult> {
		const { selectedWorkflowIds } = request;
		// A folder on the path to a selection may hold none of it, so narrow before
		// the empty check. Filtering the source list keeps the manifest order stable.
		const selected = selectedWorkflowIds
			? workflowIds.filter((id) => selectedWorkflowIds.has(id))
			: workflowIds;

		if (selected.length === 0) {
			return { entries: [], requirements: mergeRequirements() };
		}

		return await this.workflowExporter.export({
			user: request.user,
			writer: request.writer,
			workflowIds: selected,
			includeTags: request.includeTags,
			includeCustomFieldUserValues: request.includeCustomFieldUserValues,
			versionPolicy: request.versionPolicy,
			basePrefix,
		});
	}

	private mergeFolderExportResults(results: FolderExportResult[]): FolderExportResult {
		return {
			entries: results.flatMap((result) => result.entries),
			workflowEntries: results.flatMap((result) => result.workflowEntries),
			requirements: mergeRequirements(...results.map((result) => result.requirements)),
		};
	}

	/**
	 * Sorts siblings oldest-first so the manifest lists a parent's folders in the
	 * same order on every export.
	 */
	private orderedByCreation(folders: Folder[]): Folder[] {
		return [...folders].sort((a, b) => {
			const byCreatedAt = a.createdAt.getTime() - b.createdAt.getTime();
			return byCreatedAt !== 0 ? byCreatedAt : a.id.localeCompare(b.id);
		});
	}
}
