import type { PromotionPreview, PromotionPromoteCheck, PromotionResource } from '@n8n/api-types';
import { SharedWorkflowRepository, type User } from '@n8n/db';
import { Service } from '@n8n/di';

import { N8nPackagesService } from '@/modules/n8n-packages/n8n-packages.service';
import type { PackageManifest } from '@/modules/n8n-packages/spec/manifest.schema';

import { dataTablesOfOtherProjects, type BranchPlacements } from './branch-index';
import { projectHolding } from './branch-placement';
import { toInstanceProject, type InstanceProject } from './cross-project-moves';
import { exportInstancePackage } from './instance-package';
import { PromoteDependencyCheckService } from './promote-dependency-check.service';
import { PromotionCredentialSelectionService } from './promotion-credential-selection.service';
import {
	blobsByPath,
	buildPreview,
	previewEnvironment,
	previewRevision,
	previewSource,
	promoteCheckRevision,
	resourceKey,
} from './promotion-preview';
import { PromotionReviewGateService } from './promotion-review-gate.service';
import type { BranchPackage, PromotionOperationInput } from './promotions.types';

/**
 * The Promote preview. The preview page and Promote both build it here, so Promote can stop when
 * the project or its branch changed after the user reviewed the page.
 */
@Service()
export class PromotePreviewService {
	constructor(
		private readonly packagesService: N8nPackagesService,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly reviewGate: PromotionReviewGateService,
		private readonly credentialSelection: PromotionCredentialSelectionService,
		private readonly dependencyCheck: PromoteDependencyCheckService,
	) {}

	/** `readBranch` is a callback, so a project with an open review skips the git and export work. */
	async build({
		user,
		projectId,
		input,
		readBranch,
	}: {
		user: User;
		projectId: string;
		input: PromotionOperationInput;
		readBranch: () => Promise<BranchPackage>;
	}): Promise<PromotionPreview> {
		// Only a branched promote opens a review. A direct push has nothing to wait for, even
		// when an older review of the environment is still open.
		const blocker =
			input.config.direction === 'promote' && input.config.settings.createBranchOnPromotion
				? await this.reviewGate.findPromoteBlocker(user, projectId, input.environmentId)
				: null;
		if (blocker) {
			const source = previewSource(input);
			const environment = previewEnvironment(input);
			const { createBranchOnPromotion } = environment;
			return {
				commitSha: null,
				source,
				environment,
				resources: [],
				dependencies: [],
				blocker,
				revision: previewRevision({ source, createBranchOnPromotion, resources: [], blocker }),
			};
		}
		const [branch, selectableCredentialIds] = await Promise.all([
			readBranch(),
			this.credentialSelection.findSelectableIds(user, projectId),
		]);
		// The project's own credentials are listed even when no workflow uses them, so the user can
		// select them.
		const visibleCredentialIds = new Set(selectableCredentialIds);
		const instance = await exportInstancePackage(this.packagesService, user, [projectId], {
			credentialIds: selectableCredentialIds,
		});
		// Promote compares with the package of the project on the branch to see renames. Only the
		// slice of the project is read, so the files of other projects cannot stop it. A damaged
		// shared file outside `projects/` still stops the preview of every project.
		const slice = branch.files.length > 0 ? await branch.readPackage() : null;
		// The moves and the owners of dependencies can be in other projects. The index holds every
		// project. Like the push, the preview reads it for every commit of the branch.
		const branchIndex = branch.commitSha !== null ? await branch.readIndex() : null;
		const { resources: compared, dependencies } = buildPreview({
			operation: {
				direction: 'promote',
				planned: null,
				// A project Promote exports only its own project, so the export puts such a table at a
				// top-level path. The push keeps the copy of the other project and writes nothing for it.
				keptElsewhere: branchIndex
					? new Set(
							dataTablesOfOtherProjects(branchIndex, projectId).map((id) =>
								resourceKey('dataTable', id),
							),
						)
					: undefined,
			},
			projectIds: [projectId],
			base: {
				manifest: slice?.manifest ?? null,
				blobByPath: blobsByPath(branch.files),
				ownedCredentials: true,
				visibleCredentialIds,
			},
			desired: {
				manifest: instance.manifest,
				blobByPath: blobsByPath(instance.files),
				ownedCredentials: true,
				visibleCredentialIds,
			},
		});
		const moved = branchIndex
			? await this.markCrossProjectMoves(projectId, compared, branchIndex)
			: compared;
		// The lists cover the whole project. A client uses `consumers` to keep the entries of a selection.
		const { missingDependencies, warnings, workflowProjects, ownPersonalWorkflowIds } =
			await this.dependencyCheck.checkWithWorkflowProjects({
				user,
				manifest: instance.manifest,
				projectIds: [projectId],
				branchManifest: branchIndex,
			});
		const resources = withOwnerProjects(moved, workflowProjects, ownPersonalWorkflowIds);
		// The branch read resolves the environment again. Name the one it read.
		const source = previewSource(branch.input);
		const environment = previewEnvironment(branch.input);
		const { createBranchOnPromotion } = environment;
		return {
			commitSha: branch.commitSha,
			source,
			environment,
			resources,
			dependencies,
			missingDependencies,
			warnings,
			revision: previewRevision({
				source,
				createBranchOnPromotion,
				resources,
				missingDependencies,
				warnings,
			}),
		};
	}

	/**
	 * What an instance Promote of these projects leaves out. It does not read the branch, because
	 * an instance Promote replaces the whole package.
	 */
	async buildInstanceCheck(user: User, projectIds: string[]): Promise<PromotionPromoteCheck> {
		const { manifest } = await exportInstancePackage(this.packagesService, user, projectIds);
		return await this.checkExport({ user, manifest, projectIds, branchManifest: null });
	}

	/**
	 * What an export of these projects leaves out. Promote runs it on the package that it is about
	 * to write, so the caller confirms the list of that package and not of an older preview.
	 */
	async checkExport(facts: {
		user: User;
		manifest: PackageManifest;
		projectIds: string[];
		/** `null` when the branch holds no package, or when the Promote replaces the whole package. */
		branchManifest: BranchPlacements | null;
	}): Promise<PromotionPromoteCheck> {
		const check = await this.dependencyCheck.check(facts);
		return { ...check, revision: promoteCheckRevision(check) };
	}

	/**
	 * A project promote refuses a workflow that moved between projects, so the preview names the
	 * other project on both sides of the move:
	 * - a deleted workflow that another project owns now on this instance moved out;
	 * - an added workflow that the branch holds under another project moved in.
	 */
	private async markCrossProjectMoves(
		projectId: string,
		resources: PromotionResource[],
		branchManifest: BranchPlacements,
	): Promise<PromotionResource[]> {
		const deletedIds = resources
			.filter(({ type, change }) => type === 'workflow' && change === 'deleted')
			.map(({ id }) => id);
		const owners =
			deletedIds.length > 0
				? await this.sharedWorkflowRepository.findOwnerProjectsByWorkflowIds(deletedIds)
				: new Map<string, InstanceProject>();
		const branchTargets = new Map(
			(branchManifest.workflows ?? []).map(({ id, target }) => [id, target]),
		);
		const elsewhere = <P extends { id: string }>(project: P | undefined) =>
			project && project.id !== projectId ? project : undefined;
		const branchProjectOf = (id: string) => {
			const target = branchTargets.get(id);
			return target === undefined ? undefined : projectHolding(branchManifest.projects, target);
		};

		return resources.map((resource) => {
			if (resource.type !== 'workflow') return resource;
			const owner = resource.change === 'deleted' ? elsewhere(owners.get(resource.id)) : undefined;
			if (owner) return { ...resource, movedToProject: toInstanceProject(owner) };
			// The branch holds team projects only, so its project name is safe to show.
			const branchProject =
				resource.change === 'added' ? elsewhere(branchProjectOf(resource.id)) : undefined;
			return branchProject
				? { ...resource, movedFromProject: { id: branchProject.id, name: branchProject.name } }
				: resource;
		});
	}
}

/**
 * Names the project of each workflow outside the promoted project, such as a called sub-workflow.
 * Without it, a sub-workflow that the branch already holds shows no sign of its project.
 */
function withOwnerProjects(
	resources: PromotionResource[],
	projects: ReadonlyMap<string, { id: string; name: string }>,
	ownPersonal: ReadonlySet<string> = new Set(),
): PromotionResource[] {
	return resources.map((resource) => {
		if (resource.type !== 'workflow' || resource.parentKey !== null) return resource;
		const ownerProject = projects.get(resource.id);
		if (ownerProject) return { ...resource, ownerProject };
		return ownPersonal.has(resource.id) ? { ...resource, ownPersonalProject: true } : resource;
	});
}
