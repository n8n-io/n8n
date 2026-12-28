import { skillScopeSchema } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import { jsonParse } from 'n8n-workflow';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod/v3';

import { BadRequestError, InternalServerError, UserError } from '@n8n/errors';
import {
	packageSkillName,
	readWorkflowMetadataFile,
	readSkillFiles,
	serializedVersionedSkillSchema,
	SKILL_METADATA_FILE_NAME,
	skillMetadataFilePath,
} from '@/modules/n8n-packages';
import {
	entityIdOfSegment,
	PACKAGE_ENTITY_LAYOUT,
	workflowMetadataFilePath,
} from '@/modules/n8n-packages/io/manifest-entry';
import { PackageImportConfig } from '@/modules/n8n-packages/n8n-packages.config';
import type { ManifestEntry, PackageManifest } from '@/modules/n8n-packages/spec/manifest.schema';

import { containerMoves, isUnder, projectHolding, staleWorkflowTargets } from './branch-placement';
import type { BranchLayout, ContainerMove } from './branch-placement';
import { isMissingDirectory } from './promotion-working-directory.service';
import { PromotionsWorkflowsMovedCrossProjectError } from './promotions-selective-push.error';

const selectivePushOptionsSchema = z.object({
	projectId: z.string().min(1),
	workflowIds: z.array(z.string().min(1)),
	deletedWorkflowIds: z.array(z.string().min(1)),
	folderIds: z.array(z.string().min(1)),
	/** Credentials of the project to write although no selected workflow uses them. */
	credentialIds: z.array(z.string().min(1)).optional(),
});

export type SelectivePushOptions = z.infer<typeof selectivePushOptionsSchema>;

// Earlier exports kept the ID and, in some versions, the scope in skill.json.
// Only the branch scan needs these layouts. It never rewrites a Skill.
const inlineScope = skillScopeSchema.optional();
const flatSkillSchema = serializedVersionedSkillSchema.shape.snapshots.element
	.omit({ versionId: true })
	.extend({ id: serializedVersionedSkillSchema.shape.id, scope: inlineScope });
const inlineSkillSchema = serializedVersionedSkillSchema
	.safeExtend({ scope: inlineScope })
	.or(flatSkillSchema);

const ENTITY_FILES = {
	'project.json': 'projects',
	'folder.json': 'folders',
	'workflow.json': 'workflows',
	'agent.json': 'agents',
	'skill.json': 'skills',
} as const satisfies Record<string, keyof BranchLayout>;

/** Dependency collections whose directory a rename relocates (name-derived slug). */
const DEPENDENCY_COLLECTIONS = ['credentials', 'dataTables', 'tags'] as const;

type DependencyCollection = (typeof DEPENDENCY_COLLECTIONS)[number];

const DEPENDENCY_FILES = {
	'credential.json': 'credentials',
	'data-table.json': 'dataTables',
	'tag.json': 'tags',
} as const satisfies Record<string, DependencyCollection>;

const DEPENDENCY_FILE_BY_COLLECTION = {
	credentials: 'credential.json',
	dataTables: 'data-table.json',
	tags: 'tag.json',
} as const satisfies Record<DependencyCollection, string>;

/** A credential/dataTable/tag directory the branch holds. */
interface DependencyRef {
	collection: DependencyCollection;
	id: string;
	target: string;
}

export type ScannedBranch = {
	state: BranchLayout;
	dependencies: DependencyRef[];
};

/**
 * Applies a selective export to the exported working copy of a branch. It reads
 * the branch, runs the guards, then overlays. The caller resolves the
 * environment, runs the exporter and commits.
 *
 */
@Service()
export class WorkingCopyUpdater {
	constructor(
		private readonly logger: Logger,
		private readonly packageImportConfig: PackageImportConfig,
	) {
		this.logger = this.logger.scoped('promotions');
	}

	validateSelection(selection: SelectivePushOptions): void {
		const parsed = selectivePushOptionsSchema.safeParse(selection);
		if (!parsed.success) {
			throw new BadRequestError(`Invalid selection: ${parsed.error.issues[0].message}`);
		}

		const addSet = new Set(selection.workflowIds);
		if (addSet.size !== selection.workflowIds.length) {
			throw new BadRequestError('workflowIds contains duplicates');
		}
		const deleteSet = new Set(selection.deletedWorkflowIds);
		if (deleteSet.size !== selection.deletedWorkflowIds.length) {
			throw new BadRequestError('deletedWorkflowIds contains duplicates');
		}
		if (new Set(selection.folderIds).size !== selection.folderIds.length) {
			throw new BadRequestError('folderIds contains duplicates');
		}
		const credentialIds = selection.credentialIds ?? [];
		if (new Set(credentialIds).size !== credentialIds.length) {
			throw new BadRequestError('credentialIds contains duplicates');
		}

		const overlap = selection.deletedWorkflowIds.filter((id) => addSet.has(id));
		if (overlap.length > 0) {
			throw new BadRequestError('A workflow cannot be both selected and deleted in the same push');
		}
	}

	/**
	 * The exporter must write exactly the selected workflows, and every selected
	 * folder. Extra or missing ids mean the overlay would change the branch in a
	 * way the caller did not ask for, so stop before any file work.
	 */
	assertStagingMatchesSelection(staging: PackageManifest, selection: SelectivePushOptions): void {
		const stagedIds = new Set((staging.workflows ?? []).map((workflow) => workflow.id));
		const selectedIds = new Set(selection.workflowIds);
		const stagedFolderIds = new Set((staging.folders ?? []).map((folder) => folder.id));
		const stagedCredentialIds = new Set((staging.credentials ?? []).map(({ id }) => id));
		const missing = [
			...selection.workflowIds.filter((id) => !stagedIds.has(id)),
			...selection.folderIds.filter((id) => !stagedFolderIds.has(id)),
			...(selection.credentialIds ?? []).filter((id) => !stagedCredentialIds.has(id)),
		];
		const extra = [...stagedIds].filter((id) => !selectedIds.has(id));
		if (missing.length === 0 && extra.length === 0) return;

		const parts: string[] = [];
		if (missing.length > 0) parts.push(`missing ${missing.join(', ')}`);
		if (extra.length > 0) parts.push(`extra ${extra.join(', ')}`);
		throw new BadRequestError(`The export does not match the selection (${parts.join('; ')})`);
	}

	/**
	 * What the branch holds, from `project.json`, `folder.json` and
	 * `workflow.json`. Placement and guards only need those collections.
	 */
	async readBranchLayout(exportFolder: string): Promise<BranchLayout> {
		return (await this.scanBranch(exportFolder)).state;
	}

	/**
	 * Removes the folders that the branch names for the project ID, whatever the project is
	 * called now. False when the branch does not hold the project. `beforeWrite` runs just before
	 * the first removal and can stop it with an error.
	 */
	async removeProjectFolder(
		exportFolder: string,
		projectId: string,
		beforeWrite: () => void,
	): Promise<boolean> {
		const { directory } = PACKAGE_ENTITY_LAYOUT.projects;
		const projectsFolder = await this.resolveContained(exportFolder, directory);
		const entries = await fs
			.readdir(projectsFolder, { withFileTypes: true })
			.catch((error: unknown) => {
				if (isMissingDirectory(error)) return null;
				throw error;
			});
		// A symbolic link stays in the list, so the scan refuses it.
		const folders = (entries ?? []).filter(
			(entry) =>
				(entry.isDirectory() || entry.isSymbolicLink()) &&
				entityIdOfSegment(entry.name) === projectId,
		);
		if (folders.length === 0) return false;

		const { state } = await this.scanBranch(exportFolder);
		const targets = folders.map(({ name }) => `${directory}/${name}`);
		const other = state.projects?.find(
			({ id, target }) =>
				id !== projectId && targets.some((t) => target === t || isUnder(target, t)),
		);
		if (other) {
			throw new BadRequestError(
				`"${other.target}" on the branch holds another project. Remove it and retry.`,
			);
		}

		beforeWrite();
		for (const folder of folders) {
			await fs.rm(path.join(projectsFolder, folder.name), { recursive: true });
		}
		return true;
	}

	private async scanBranch(exportFolder: string): Promise<ScannedBranch> {
		const resolvedBase = await this.resolveContained(exportFolder, '.');
		// A fresh branch holds no export yet, so a first push has nothing to read.
		const rootInfo = await fs.stat(resolvedBase).catch(() => null);
		if (!rootInfo?.isDirectory()) return { state: {}, dependencies: [] };

		const collected: Required<BranchLayout> = {
			projects: [],
			folders: [],
			workflows: [],
			agents: [],
			skills: [],
		};
		const dependencies: DependencyRef[] = [];

		const walk = async (absDir: string): Promise<void> => {
			const entries = await fs.readdir(absDir, { withFileTypes: true });
			for (const entry of entries) {
				const fullPath = path.join(absDir, entry.name);
				if (entry.isSymbolicLink()) {
					throw new BadRequestError(
						`"${path.relative(resolvedBase, fullPath) || '.'}" on the branch is a symbolic link. Remove it and retry.`,
					);
				}
				if (entry.isDirectory()) {
					await walk(fullPath);
					continue;
				}
				if (!entry.isFile()) continue;

				const relativeFile = path.relative(resolvedBase, fullPath).split(path.sep).join('/');
				const target = path.posix.dirname(relativeFile);

				const kind = ENTITY_FILES[entry.name as keyof typeof ENTITY_FILES];
				if (kind === 'skills') {
					await this.assertWithinEntryLimit(resolvedBase, relativeFile);
					const metadata = entries.find((item) => item.name === SKILL_METADATA_FILE_NAME);
					if (!metadata) {
						collected.skills.push(await this.readInlineSkill(fullPath, target, relativeFile));
						continue;
					}
					if (!metadata.isFile()) {
						throw new BadRequestError(
							`Missing file at ${skillMetadataFilePath(target)}. Export the package again.`,
						);
					}
					await this.assertWithinEntryLimit(resolvedBase, skillMetadataFilePath(target));
					const skill = await readSkillFiles(
						{ readFile: async (relative) => await fs.readFile(path.join(resolvedBase, relative)) },
						target,
					);
					collected.skills.push({ id: skill.id, name: packageSkillName(skill), target });
					continue;
				}
				if (kind !== undefined) {
					const { entry, isArchived } = await this.readEntityFile(fullPath, target, relativeFile);
					// Only a workflow entry carries the flag; the other kinds list id, name and target.
					if (kind === 'workflows') {
						collected.workflows.push({ ...entry, isArchived });
						continue;
					}
					collected[kind].push(entry);
					continue;
				}

				const collection = DEPENDENCY_FILES[entry.name as keyof typeof DEPENDENCY_FILES];
				if (collection !== undefined) {
					const id = await this.readEntityId(fullPath);
					if (id !== undefined) dependencies.push({ collection, id, target });
				}
			}
		};

		await walk(resolvedBase);
		this.assertUniqueEntityIds(collected);
		this.assertUniqueDependencyIds(dependencies);
		const state: BranchLayout = {
			...(collected.projects.length > 0 ? { projects: collected.projects } : {}),
			...(collected.folders.length > 0 ? { folders: collected.folders } : {}),
			...(collected.workflows.length > 0 ? { workflows: collected.workflows } : {}),
			...(collected.agents.length > 0 ? { agents: collected.agents } : {}),
			...(collected.skills.length > 0 ? { skills: collected.skills } : {}),
		};
		return { state, dependencies };
	}

	/**
	 * Duplicate ids make the project-scope Map keep one target and the stale
	 * walk delete every copy. The package schema already rejects this.
	 */
	private assertUniqueEntityIds(state: BranchLayout): void {
		for (const [label, entries] of [
			['projects', state.projects],
			['folders', state.folders],
			['workflows', state.workflows],
			['agents', state.agents],
			['skills', state.skills],
		] as const) {
			const seen = new Map<string, string>();
			for (const entry of entries ?? []) {
				const previous = seen.get(entry.id);
				if (previous !== undefined) {
					throw new BadRequestError(
						`The branch holds two ${label} with id "${entry.id}" (${previous} and ${entry.target}). Remove the duplicate and retry.`,
					);
				}
				seen.set(entry.id, entry.target);
			}
		}
	}

	/**
	 * Two dependency files with the same id in one collection make the next read of the
	 * branch fail. Stop here with a clear bad request, as the entity check does.
	 */
	private assertUniqueDependencyIds(dependencies: DependencyRef[]): void {
		const seen = new Map<string, string>();
		for (const dependency of dependencies) {
			const key = `${dependency.collection}:${dependency.id}`;
			const previous = seen.get(key);
			if (previous !== undefined) {
				throw new BadRequestError(
					`The branch holds two ${dependency.collection} with id "${dependency.id}" (${previous} and ${dependency.target}). Remove the duplicate and retry.`,
				);
			}
			seen.set(key, dependency.target);
		}
	}

	private async readBranchJson(file: string, relativeFile: string): Promise<unknown> {
		let raw: string;
		try {
			raw = await fs.readFile(file, 'utf-8');
		} catch {
			throw new BadRequestError(
				`Cannot read "${relativeFile}" on the branch. Remove it and retry.`,
			);
		}
		try {
			return jsonParse<unknown>(raw);
		} catch {
			throw new BadRequestError(
				`"${relativeFile}" on the branch is not valid JSON. Remove it and retry.`,
			);
		}
	}

	private async readInlineSkill(
		file: string,
		target: string,
		relativeFile: string,
	): Promise<ManifestEntry> {
		const parsed = await this.readBranchJson(file, relativeFile);
		if (isRecord(parsed) && 'snapshots' in parsed && !('id' in parsed)) {
			throw new BadRequestError(
				`Missing file at ${skillMetadataFilePath(target)}. Export the package again.`,
			);
		}
		const skill = inlineSkillSchema.safeParse(parsed);
		if (!skill.success) {
			throw new BadRequestError(`Invalid Skill file at "${relativeFile}" on the branch.`);
		}
		const name = 'snapshots' in skill.data ? packageSkillName(skill.data) : skill.data.skill.name;
		return { id: skill.data.id, name, target };
	}

	private async readEntityFile(
		file: string,
		target: string,
		relativeFile: string,
	): Promise<{ entry: ManifestEntry; isArchived: boolean }> {
		const parsed = await this.readBranchJson(file, relativeFile);
		const name = isRecord(parsed) ? parsed.name : undefined;

		if (!isRecord(parsed) || typeof parsed.id !== 'string' || typeof name !== 'string') {
			throw new BadRequestError(
				`"${relativeFile}" on the branch is missing an id or a name. Remove it and retry.`,
			);
		}

		return { entry: { id: parsed.id, name, target }, isArchived: parsed.isArchived === true };
	}

	async assertSelectionFitsBranch(
		exportFolder: string,
		selection: SelectivePushOptions,
	): Promise<ScannedBranch> {
		try {
			const branch = await this.scanBranch(exportFolder);
			await this.assertMetadataOfOtherProjects(exportFolder, branch.state, selection.projectId);
			this.assertDeletionsOnBranch(branch.state, selection);
			this.assertNoCrossProjectMoves(branch.state, selection);
			return branch;
		} catch (error) {
			if (error instanceof BadRequestError) throw error;
			this.logger.error('Failed to scan the selective push working copy', { error });
			throw new InternalServerError(
				'Failed to apply the selection to the branch. Check the server logs for details.',
			);
		}
	}

	/**
	 * The derive of the pushed slice checks the metadata file of each workflow of the project,
	 * after the write. Apply reads the file of every workflow. A damaged file of another project
	 * would pass this push and fail the next Apply, so check those files before the write. The
	 * workflows come from the `workflow.json` files of the branch, not from `manifest.json`.
	 */
	private async assertMetadataOfOtherProjects(
		exportFolder: string,
		branch: BranchLayout,
		projectId: string,
	): Promise<void> {
		const projectTarget = branch.projects?.find((p) => p.id === projectId)?.target;
		const others = (branch.workflows ?? []).filter(
			({ target }) => !projectTarget || !isUnder(target, projectTarget),
		);
		if (others.length === 0) return;

		const base = await this.resolveContained(exportFolder, '.');
		const source = { readFile: async (file: string) => await fs.readFile(path.join(base, file)) };
		for (const { target } of others) {
			await this.assertWithinEntryLimit(base, workflowMetadataFilePath(target));
			try {
				await readWorkflowMetadataFile(source, target);
			} catch (error) {
				if (error instanceof UserError) throw new BadRequestError(error.message);
				throw error;
			}
		}
	}

	/**
	 * Apply refuses a file above the per-file import limit before it reads it, with this message.
	 * A missing file passes here, so the metadata read names it as missing.
	 */
	private async assertWithinEntryLimit(base: string, entryPath: string): Promise<void> {
		const stats = await fs.lstat(path.join(base, entryPath)).catch(() => null);
		if (stats && stats.size > this.packageImportConfig.maxEntryBytes) {
			throw new BadRequestError(
				`Package entry "${entryPath}" exceeds the maximum allowed uncompressed size per entry`,
			);
		}
	}

	/**
	 * Every deleted workflow must be on the branch and belong to the selected
	 * project. Membership is judged by the project's directory on the branch,
	 * the only place that records it.
	 */
	assertDeletionsOnBranch(branch: BranchLayout, selection: SelectivePushOptions): void {
		if (selection.deletedWorkflowIds.length === 0) return;

		const targetById = new Map((branch.workflows ?? []).map((w) => [w.id, w.target]));
		const unknown = selection.deletedWorkflowIds.filter((id) => !targetById.has(id));
		if (unknown.length > 0) {
			throw new BadRequestError(`Deleted workflows not found on the branch: ${unknown.join(', ')}`);
		}

		const projectTarget = branch.projects?.find((p) => p.id === selection.projectId)?.target;
		const foreign = selection.deletedWorkflowIds.filter((id) => {
			const target = targetById.get(id);
			return !projectTarget || !target || !isUnder(target, projectTarget);
		});
		if (foreign.length > 0) {
			throw new BadRequestError(
				`Deleted workflows do not belong to the selected project: ${foreign.join(', ')}`,
			);
		}
	}

	/**
	 * A selected workflow the branch holds under another project moved between
	 * projects. Applying it would write outside the selected project, so a
	 * selective push refuses it.
	 */
	assertNoCrossProjectMoves(branch: BranchLayout, selection: SelectivePushOptions): void {
		if (selection.workflowIds.length === 0) return;

		const projectTarget = branch.projects?.find((p) => p.id === selection.projectId)?.target;
		const selected = new Set(selection.workflowIds);
		const moved = (branch.workflows ?? []).filter(
			(w) => selected.has(w.id) && (!projectTarget || !isUnder(w.target, projectTarget)),
		);
		if (moved.length > 0) {
			throw new PromotionsWorkflowsMovedCrossProjectError(
				moved.map(({ id, target }) => {
					const project = projectHolding(branch.projects, target);
					return { id, detail: project && `in project "${project.name}" on the branch` };
				}),
			);
		}
	}

	/**
	 * A container the branch holds under another project moved between projects.
	 * Moving it would carry that project's workflows along, so a selective push
	 * refuses it. A project's own directory may move (a rename).
	 */
	private assertNoCrossProjectContainerMoves(
		branch: BranchLayout,
		projectId: string,
		moves: readonly ContainerMove[],
	): void {
		const projectTarget = branch.projects?.find((p) => p.id === projectId)?.target;
		const foreign = moves.find(
			({ from }) =>
				projectTarget === undefined || !(from === projectTarget || isUnder(from, projectTarget)),
		);
		if (foreign) {
			throw new BadRequestError(
				`"${foreign.from}" belongs to another project on the branch. Promotion can't move it between projects. Move it back on this instance, then promote again.`,
			);
		}
	}

	/**
	 * Overlay the staging export onto `exportFolder`. Pass `branch` from
	 * `assertSelectionFitsBranch` for the same folder and selection.
	 * File work runs on a copy, then the copy replaces the
	 * export, so a failed write leaves the working copy untouched.
	 */
	async applySelection(
		exportFolder: string,
		stagingFolder: string,
		staging: PackageManifest,
		selection: SelectivePushOptions,
		branch: ScannedBranch,
	): Promise<void> {
		this.validateSelection(selection);
		this.assertStagingMatchesSelection(staging, selection);
		const parent = path.dirname(exportFolder);
		// Keep the temp and backup dirs one level above the git clone (`parent`),
		// so a crash never leaves them inside the working tree for a commit to pick
		// up. They stay on the export's filesystem, so the rename swap is atomic.
		const tempBase = path.dirname(parent);

		let workFolder: string | undefined;
		let backupFolder: string | undefined;
		let createdExport = false;

		try {
			const { state: existing, dependencies } = branch;

			const otherProjectTargets = (existing.projects ?? [])
				.filter((p) => p.id !== selection.projectId)
				.map((p) => p.target);
			const moves = containerMoves(existing, staging);
			this.assertNoCrossProjectContainerMoves(existing, selection.projectId, moves);
			const remaining: BranchLayout = {
				...existing,
				workflows: (existing.workflows ?? []).filter(
					(workflow) => !selection.deletedWorkflowIds.includes(workflow.id),
				),
			};
			// Reject a symlink at the export path itself before any writes. Symlinks
			// inside the export are caught by resolveContained during scan and overlay;
			// symlinks in ancestors above the export belong to the operator's own
			// filesystem (e.g. a container mount) and are left alone.
			await this.resolveContained(parent, path.basename(exportFolder));

			// Ensure the export directory exists before copying and replacing it.
			// mkdir returns the first path it created, or undefined when it existed.
			const firstCreated = await fs.mkdir(exportFolder, { recursive: true });
			createdExport = firstCreated !== undefined;
			workFolder = await fs.mkdtemp(path.join(tempBase, `.${path.basename(exportFolder)}-`));

			await fs.cp(exportFolder, workFolder, { recursive: true, verbatimSymlinks: true });

			for (const target of staleWorkflowTargets(
				existing,
				staging,
				new Set(selection.deletedWorkflowIds),
			)) {
				await fs.rm(await this.assertRemovableLeafTarget(workFolder, target, remaining, staging), {
					recursive: true,
					force: true,
				});
			}
			// Remove the old file of a renamed dependency. Otherwise it has the same id as the new
			// file in the commit. Remove only that file, because another dependency can use the
			// same directory. Remove the directory when it is empty.
			const { renamedInScope, outOfScopeInStaging } = this.partitionChangedDependencies(
				dependencies,
				staging,
				otherProjectTargets,
			);
			for (const { collection, target } of renamedInScope) {
				const dir = await this.resolveLeafTarget(workFolder, target, 'Dependency');
				await fs.rm(path.join(dir, DEPENDENCY_FILE_BY_COLLECTION[collection]), { force: true });
				if ((await fs.readdir(dir)).length === 0) await fs.rmdir(dir);
			}

			// After the cleanups above, which address branch paths.
			await this.relocateBranchContainers(workFolder, moves);

			await this.overlayDirectory(stagingFolder, workFolder, outOfScopeInStaging);

			const backupPath = path.join(tempBase, `.${path.basename(exportFolder)}-bak-${randomUUID()}`);
			await fs.rename(exportFolder, backupPath);
			backupFolder = backupPath;
			await fs.rename(workFolder, exportFolder);
			// The swap is done. Do not restore the backup if cleanup fails.
			backupFolder = undefined;
			try {
				await fs.rm(backupPath, { recursive: true, force: true });
			} catch (cleanupError: unknown) {
				this.logger.warn('Failed to remove the export backup after a successful swap', {
					backupFolder: backupPath,
					error: cleanupError,
				});
			}
		} catch (error) {
			if (backupFolder !== undefined) {
				await fs
					.rm(exportFolder, { recursive: true, force: true })
					.catch((restoreError: unknown) => {
						this.logger.warn('Failed to remove the incomplete export after a failed swap', {
							exportFolder,
							error: restoreError,
						});
					});
				await fs.rename(backupFolder, exportFolder).catch((restoreError: unknown) => {
					this.logger.warn(
						'Failed to restore the export from backup. The copy is at the backup path.',
						{ exportFolder, backupFolder, error: restoreError },
					);
				});
			} else if (createdExport) {
				// First push: undo the mkdir so a failed apply leaves no trace.
				await fs.rm(exportFolder, { recursive: true, force: true }).catch((rmError: unknown) => {
					this.logger.warn('Failed to remove the newly created export after a failed first push', {
						exportFolder,
						error: rmError,
					});
				});
			}
			if (error instanceof BadRequestError) throw error;
			this.logger.error('Failed to apply the selective push to the working copy', { error });
			throw new InternalServerError(
				'Failed to apply the selection to the branch. Check the server logs for details.',
			);
		} finally {
			if (workFolder) await fs.rm(workFolder, { recursive: true, force: true });
		}
	}

	/**
	 * A stale target must be a leaf directory inside the export. The branch is
	 * remote content, so a target of `.` or a container ancestor must not wipe
	 * the working copy or unselected workflows.
	 */
	private async assertRemovableLeafTarget(
		exportFolder: string,
		target: string,
		remaining: BranchLayout,
		staging: PackageManifest,
	): Promise<string> {
		const resolved = await this.resolveLeafTarget(exportFolder, target, 'Manifest');

		const writtenIds = new Set((staging.workflows ?? []).map((entry) => entry.id));
		for (const entry of [
			...(remaining.workflows ?? []),
			...(remaining.agents ?? []),
			...(remaining.skills ?? []),
		]) {
			if (isUnder(entry.target, target)) {
				throw new BadRequestError(
					`Removing "${target}" would delete content the selection keeps. Remove it and retry.`,
				);
			}
			if (entry.target === target && !writtenIds.has(entry.id)) {
				throw new BadRequestError(
					`Removing "${target}" would delete content the selection keeps. Remove it and retry.`,
				);
			}
		}

		// A malformed entity file can make the scanner treat a container directory
		// as a workflow target. Reject a target that is, or holds, a kept project
		// or folder, so a recursive remove never wipes a legitimate container.
		const containers = [...(remaining.projects ?? []), ...(remaining.folders ?? [])].map(
			(entry) => entry.target,
		);
		if (containers.some((container) => container === target || isUnder(container, target))) {
			throw new BadRequestError(
				`Removing "${target}" would delete content the selection keeps. Remove it and retry.`,
			);
		}

		return resolved;
	}

	/**
	 * Partition dependencies whose staging target differs from the branch target.
	 *
	 * - **renamedInScope** — the branch copy sits under the selected project or
	 *   at the top level. The target change is a real rename or a move into
	 *   scope. Delete the old file before overlay.
	 * - **outOfScopeInStaging** — the branch copy sits under a different project
	 *   (e.g. a credential owned by Beta while pushing Alpha). The exporter
	 *   placed it at a fallback path because the owning project was not exported.
	 *   The overlay must skip it so it does not duplicate the dependency.
	 */
	private partitionChangedDependencies(
		dependencies: DependencyRef[],
		staging: PackageManifest,
		otherProjectTargets: string[],
	): {
		renamedInScope: Array<{ collection: DependencyCollection; target: string }>;
		outOfScopeInStaging: Set<string>;
	} {
		const stagingTargets = new Map<string, string>();
		for (const collection of DEPENDENCY_COLLECTIONS) {
			for (const entry of staging[collection] ?? []) {
				stagingTargets.set(`${collection}:${entry.id}`, entry.target);
			}
		}

		const renamedInScope: Array<{ collection: DependencyCollection; target: string }> = [];
		const outOfScopeInStaging = new Set<string>();

		for (const dependency of dependencies) {
			const newTarget = stagingTargets.get(`${dependency.collection}:${dependency.id}`);
			if (newTarget === undefined || newTarget === dependency.target) continue;

			const underOtherProject = otherProjectTargets.some((pt) => isUnder(dependency.target, pt));
			if (underOtherProject) {
				outOfScopeInStaging.add(newTarget);
			} else {
				renamedInScope.push({ collection: dependency.collection, target: dependency.target });
			}
		}

		return { renamedInScope, outOfScopeInStaging };
	}

	/** Id in a dependency file, or undefined when unreadable — a malformed leftover is skipped, not fatal. */
	private async readEntityId(file: string): Promise<string | undefined> {
		let parsed: unknown;
		try {
			parsed = jsonParse(await fs.readFile(file, 'utf-8'));
		} catch {
			return undefined;
		}
		if (
			typeof parsed === 'object' &&
			parsed !== null &&
			typeof (parsed as { id?: unknown }).id === 'string'
		) {
			return (parsed as { id: string }).id;
		}
		return undefined;
	}

	/** Resolve a target that will be removed or moved. Rejects the export root itself. */
	private async resolveLeafTarget(
		exportFolder: string,
		target: string,
		label: 'Manifest' | 'Dependency' | 'Container',
	): Promise<string> {
		const reject = () =>
			new BadRequestError(
				`${label} target "${target}" is not a managed leaf directory. Remove it and retry.`,
			);
		const segments = target.split(/[\\/]/).filter(Boolean);
		if (segments.length === 0 || segments.includes('.') || segments.includes('..')) throw reject();

		const resolved = await this.resolveContained(exportFolder, target);
		if (resolved === path.resolve(exportFolder)) throw reject();
		return resolved;
	}

	/**
	 * Move each renamed container directory to its export path, so unselected
	 * workflows inside it ride along. All sources are parked in a holding
	 * directory before any is placed, so a swap (A<->B) never clobbers a source.
	 * Park deepest `from` first; place shallowest `to` first.
	 */
	private async relocateBranchContainers(
		workFolder: string,
		moves: readonly ContainerMove[],
	): Promise<void> {
		if (moves.length === 0) return;

		// A root entity file scans as target `.`, which would park the whole copy.
		const sources = await Promise.all(
			moves.map(async ({ from }) => await this.resolveLeafTarget(workFolder, from, 'Container')),
		);
		const destinations = await Promise.all(
			moves.map(async ({ to }) => await this.resolveLeafTarget(workFolder, to, 'Container')),
		);

		const stash = await fs.mkdtemp(path.join(path.dirname(workFolder), '.relocate-'));
		try {
			const parked: Array<{ holding: string; dest: string; move: ContainerMove }> = [];
			for (const [index, move] of moves.entries()) {
				const holding = path.join(stash, String(index));
				await fs.rename(sources[index], holding);
				parked.push({ holding, dest: destinations[index], move });
			}

			parked.sort((a, b) => a.move.to.length - b.move.to.length);
			for (const { holding, dest, move } of parked) {
				// After parking, so a case-only rename does not collide with its own source.
				if (await fs.lstat(dest).catch(() => null)) {
					throw new BadRequestError(
						`The branch path "${move.to}" is already in use. Remove it and retry.`,
					);
				}
				await fs.mkdir(path.dirname(dest), { recursive: true });
				await fs.rename(holding, dest);
			}
		} finally {
			await fs.rm(stash, { recursive: true, force: true });
		}
	}

	/**
	 * Copy the staging export into `dest`. Skips `keptFiles`: out-of-scope
	 * dependencies the branch owns elsewhere.
	 */
	private async overlayDirectory(
		src: string,
		dest: string,
		keptFiles: ReadonlySet<string>,
	): Promise<void> {
		const verified = new Set<string>();
		const walk = async (dir: string): Promise<void> => {
			const entries = await fs.readdir(dir, { withFileTypes: true });
			for (const entry of entries) {
				if (entry.isSymbolicLink()) continue;

				const fullPath = path.join(dir, entry.name);
				const relative = path.relative(src, fullPath).split(path.sep).join('/');
				if (keptFiles.has(relative)) continue;

				const destPath = await this.resolveContained(dest, relative, verified);
				if (entry.isDirectory()) {
					await fs.mkdir(destPath, { recursive: true });
					await walk(fullPath);
				} else if (entry.isFile()) {
					await fs.mkdir(path.dirname(destPath), { recursive: true });
					await fs.copyFile(fullPath, destPath);
				}
			}
		};
		await walk(src);
	}

	/**
	 * Resolve `relativePath` under `base`, rejecting one that escapes it or that
	 * passes through a symbolic link: the branch is remote content, so a
	 * committed link must not redirect a write.
	 */
	private async resolveContained(
		base: string,
		relativePath: string,
		verified = new Set<string>(),
	): Promise<string> {
		const resolvedBase = path.resolve(base);
		const resolved = path.resolve(base, relativePath);
		if (resolved !== resolvedBase && !resolved.startsWith(resolvedBase + path.sep)) {
			throw new BadRequestError('Manifest target resolves outside the export directory');
		}

		const components = path
			.relative(resolvedBase, resolved)
			.split(path.sep)
			.filter(Boolean)
			.reduce((acc, segment) => [...acc, path.join(acc.at(-1)!, segment)], [resolvedBase]);

		for (const component of components) {
			if (verified.has(component)) continue;
			const info = await fs.lstat(component).catch(() => null);
			if (!info) break;
			if (info.isSymbolicLink()) {
				throw new BadRequestError(
					`"${path.relative(resolvedBase, component) || '.'}" on the branch is a symbolic link. Remove it and retry.`,
				);
			}
			if (info.isDirectory()) verified.add(component);
		}

		return resolved;
	}
}
