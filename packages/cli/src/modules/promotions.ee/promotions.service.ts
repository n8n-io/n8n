import {
	parsePromotionRunDetails,
	promotionRunTypeSchema,
	type ApplyPackageDto,
	type ApplyPackageResultDto,
	type ApplySelectionDto,
	type ContinueApplyPackageDto,
	type ContinueApplySelectionDto,
	type PromotePackageDto,
	type PromotePackageResultDto,
	type PromotedResult,
	type PromoteRequest,
	type PromotionApplyCheck,
	type PromotionBindingConflict,
	type PromotionCheckoutPublicDto,
	type PromotionDirection,
	type PromotionMissingDependency,
	type PromotionMissingProjectListPublicDto,
	type PromotionApplyPackageProjectListPublicDto,
	type PromotionPreviewCheck,
	type PromotionPreview,
	type PromotionPromoteCheck,
	type PromotionPromoteWarning,
	type PromotionRunContents,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import {
	isPerson,
	ProjectRepository,
	SharedWorkflowRepository,
	type OperationContext,
	type User,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { cp, mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import {
	BadRequestError,
	ConflictError,
	ForbiddenError,
	InternalServerError,
	LockedError,
	NotFoundError,
	ServiceUnavailableError,
} from '@n8n/errors';

import type { PackageDirectoryInventory } from '@/modules/n8n-packages';
import type { PackageImportPlan } from '@/modules/n8n-packages/engine/project-package-importer';
import { PackageImportConfig } from '@/modules/n8n-packages/n8n-packages.config';
import { N8nPackagesService } from '@/modules/n8n-packages/n8n-packages.service';
import type { PackageManifest } from '@/modules/n8n-packages/spec/manifest.schema';
import {
	ExportDependencyPolicy,
	type ImportResult,
	type ImportSelection,
} from '@/modules/n8n-packages/n8n-packages.types';
import { FolderService } from '@/services/folder.service';
import { ProjectService } from '@/services/project.service.ee';
import type { PublicApiCaller } from '@/public-api/public-api-client';

import {
	PACKAGE_ENTITY_PATHSPECS,
	parseBaseBranchFiles,
	repositoryPathsOf,
} from './base-branch-files';
import { readBranchIndex, type BranchIndex } from './branch-index';
import { crossProjectMoves, describePromotedMoves } from './cross-project-moves';
import {
	GIT_DEFAULT_COMMIT_EMAIL,
	GIT_DEFAULT_COMMIT_NAME,
	NO_APPLY_PACKAGE_MESSAGE,
	PACKAGE_SUBFOLDER,
} from './constants';
import {
	appendMissingDependencies,
	buildInstancePromotionCommitMessage,
	buildProjectLeaveCommitMessage,
	buildProjectRemovalCommitMessage,
	buildSelectionPromotionCommitMessage,
	type NamedRef,
} from './promotion-commit-message';
import type { RelayEventMap } from '@/events/maps/relay.event-map';
import { credentialsLeftUnresolved, stopsApply, type ApplyConfirmations } from './apply-preview';
import {
	applySelectionRequest,
	ApplyPreviewService,
	instanceApplyRequest,
	withCreatableExpressions,
	withoutMovesBetweenProjectsWithOwnEnvironment,
} from './apply-preview.service';
import { PromotionCredentialSelectionService } from './promotion-credential-selection.service';
import { PromotePreviewService } from './promote-preview.service';
import { previewEnvironment, previewSource } from './promotion-preview';
import {
	DerivedPackageReader,
	type CommitPackageFiles,
	type DerivedPackage,
} from './derived-package';
import { commitFileSource } from './git-commit-package-reader';
import { readProjectSliceFolder } from './project-slice-folder';
import {
	exportInstancePackage,
	instancePromotionExportRequest,
	PROMOTION_EXPORT_DEFAULTS,
} from './instance-package';
import { PromotionCheckoutCleanupService } from './promotion-checkout-cleanup.service';
import {
	PromotionEnvironmentLockService,
	PromotionLockLostError,
	throwIfLockLost,
} from './promotion-environment-lock.service';
import { PromotionEnvironmentResolver } from './promotion-environment.resolver';
import { PromotionProvidersService } from './promotion-providers.service';
import { PromotionRunRepository } from './database/repositories/promotion-run.repository';
import { PromotionReviewsService } from './promotion-reviews.service';
import { observePromotion, type ObservedOperation } from './promotion-telemetry';
import { PromotionWorkingDirectoryService } from './promotion-working-directory.service';
import { PromotionsGitService, type GitOperation } from './promotions-git.service';
import {
	PromotionPushRejectedError,
	PromotionRemoteBranchMissingError,
} from './promotions-git.error';
import { PromotionsWorkflowsMovedCrossProjectError } from './promotions-selective-push.error';
import {
	buildCacheDescriptor,
	buildPromotionBranchName,
	checkoutBranchName,
	repositoryUrl,
} from './promotions-git.utils';
import type {
	BranchPackage,
	PackageCommit,
	PromotionCacheDescriptor,
	PromotionGitCredentials,
	PromotionOperationInput,
} from './promotions.types';
import type { TreeReadLimits } from './tree-read-limits';
import {
	WorkingCopyUpdater,
	type ScannedBranch,
	type SelectivePushOptions,
} from './working-copy-updater';

type ProjectReconciliationResult = { deletedProjectIds: string[] };

type ProjectRemoval = { instanceEnvironmentId: string; commitSha: string };

/** `commitSha` is set when n8n pushed the removal. `warnings` is set when the removal failed. */
export type ProjectLeaveOutcome = { commitSha?: string; warnings?: PromotionPromoteWarning[] };

const PROJECT_NOT_REMOVED_WARNING: PromotionPromoteWarning = {
	message:
		"n8n couldn't remove the project from the repository of this Promote environment. The repository still holds the project. Remove it there by hand.",
};

const PROJECT_LINK_PUSH_REJECTED_MESSAGE =
	'The Git host rejected the push. To link a project, n8n commits directly to the base branch of the instance Promote environment. Check the branch protection and push rules of this branch on the Git host, and allow the provider credentials to push to it.';

const PROJECT_LINK_LOCKED_MESSAGE =
	"Another promotion operation is running for the instance Promote environment. n8n didn't link the project. Try again when the operation finishes.";

const PROJECT_LINK_LOCK_LOST_AFTER_PUSH_MESSAGE =
	"n8n removed the project from the default Promote environment, but didn't save the link, because it couldn't confirm that no other operation is running. Link the project again.";

const PROJECT_LINK_FAILED_AFTER_PUSH_MESSAGE =
	"n8n pushed the commit that removes the project from the default Promote environment, but couldn't save the link. Link the project again.";

const APPLY_LINK_LOCKED_MESSAGE =
	"Another promotion operation is running for the default Apply environment. n8n didn't link the project. Try again when the operation finishes.";

const REPOSITORY_HOLDS_NO_PROJECT_MESSAGE =
	'This repository holds no project yet. Promote the project from the source instance first.';

const REPOSITORY_HOLDS_SEVERAL_PROJECTS_MESSAGE =
	'This repository holds several projects. A project Apply environment needs a repository with one project.';

type PushedPromotion = {
	commitSha: string;
	counts: PromotedResult['counts'];
	commitMessage: string;
	/** The missing dependencies that the caller confirmed. */
	missingDependencies: PromotionMissingDependency[];
};

type ApplyHead = {
	operation: GitOperation;
	identity: { environmentId: string; git: { commitSha: string; branchName: string } };
};

type ApplyTip = {
	status: 'current';
	identity: ApplyHead['identity'];
	files: CommitPackageFiles;
};

type SourceChangedResult = Extract<ApplyPackageResultDto, { status: 'source-changed' }>;

type PreviewChangedResult = Extract<ApplyPackageResultDto, { status: 'preview-changed' }>;

/**
 * Runs the package operations against a resolved configuration. Every entry point
 * resolves first, so the whole operation works from one snapshot.
 */
@Service()
export class PromotionsService {
	constructor(
		private readonly resolver: PromotionEnvironmentResolver,
		private readonly providersService: PromotionProvidersService,
		private readonly workingDirectory: PromotionWorkingDirectoryService,
		private readonly checkoutCleanup: PromotionCheckoutCleanupService,
		private readonly environmentLock: PromotionEnvironmentLockService,
		private readonly workingCopy: WorkingCopyUpdater,
		private readonly gitService: PromotionsGitService,
		private readonly projectRepository: ProjectRepository,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly projectService: ProjectService,
		private readonly folderService: FolderService,
		private readonly credentialSelection: PromotionCredentialSelectionService,
		private readonly n8nPackagesService: N8nPackagesService,
		private readonly applyPreviewService: ApplyPreviewService,
		private readonly promotePreviewService: PromotePreviewService,
		private readonly derivedPackageReader: DerivedPackageReader,
		private readonly packageImportConfig: PackageImportConfig,
		private readonly runRepository: PromotionRunRepository,
		private readonly reviewsService: PromotionReviewsService,
		private readonly eventService: EventService,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('promotions');
	}

	/** Clones the environment's branch into local storage. Safe to call repeatedly. */
	async clone(environmentId: string, actor: User): Promise<PromotionCheckoutPublicDto> {
		const input = await this.resolver.resolveForEnvironment(environmentId);
		return await observePromotion(
			async () =>
				await this.withEnvironmentLock(
					input,
					async () => await this.resolver.resolveForEnvironment(environmentId),
					async (current, signal) => await this.cloneResolved(current, signal),
				),
			(observed) =>
				this.eventService.emit('promotion-environment-connected', {
					user: actor,
					environmentId: input.environmentId,
					direction: input.config.direction,
					outcome: observed.ok ? 'success' : 'failed',
					...(!observed.ok && { failureKind: observed.failureKind }),
					durationMs: observed.durationMs,
				}),
		);
	}

	private async cloneResolved(
		input: PromotionOperationInput,
		signal: AbortSignal,
	): Promise<PromotionCheckoutPublicDto> {
		const branchName = checkoutBranchName(input.config);

		await this.gitService.clone({
			remoteUrl: repositoryUrl(input),
			credentials: await this.credentialsFor(input),
			paths: this.workingDirectory.paths(input.environmentId),
			branchName,
			environmentId: input.environmentId,
			beforeSwap: () => throwIfLockLost(signal),
		});
		// Only a finished clone gets a descriptor, so a failed one stays unusable.
		await this.workingDirectory.writeDescriptor(this.descriptorFor(input));

		return { ...this.checkoutIdentity(input), branchName, hasCheckout: true };
	}

	/**
	 * Removes the environment's local checkout. Keeps the pinned SSH host keys, and
	 * changes no branch, package, or instance content.
	 */
	async disconnect(environmentId: string): Promise<PromotionCheckoutPublicDto> {
		const { environmentId: lockedId } = await this.resolver.resolveForEnvironment(environmentId);
		// Resolve again inside the lock, so a Delete that ran in between makes this fail.
		const input = await this.checkoutCleanup.disconnect(
			lockedId,
			async () => await this.resolver.resolveForEnvironment(environmentId),
		);
		return {
			...this.checkoutIdentity(input),
			branchName: checkoutBranchName(input.config),
			hasCheckout: false,
		};
	}

	/**
	 * Exports every team project that the instance environment covers and pushes the package to
	 * the configured branch.
	 */
	async promote(
		environmentId: string,
		actor: User,
		request: PromotePackageDto,
	): Promise<PromotePackageResultDto> {
		const input = await this.resolver.resolveForEnvironment(environmentId, 'promote');
		return await this.trackPromote(
			input,
			actor,
			{},
			async () =>
				await this.withEnvironmentLock(
					input,
					async () => await this.resolver.resolveForEnvironment(environmentId, 'promote'),
					async (current, signal) => await this.promoteResolved(current, actor, request, signal),
				),
		);
	}

	private async promoteResolved(
		input: PromotionOperationInput,
		actor: User,
		request: PromotePackageDto,
		signal: AbortSignal,
	): Promise<PromotePackageResultDto> {
		this.assertInstanceScope(input, 'Promote');
		await this.ensureCheckout(input, signal);

		const branchName = checkoutBranchName(input.config);
		const credentials = await this.credentialsFor(input);
		const target = await this.prepareTargetBranch(input, branchName, credentials, actor, signal);
		const targetBranchName = target?.targetBranchName;
		const { repositoryFolder } = this.workingDirectory.paths(input.environmentId);
		const packageFolder = path.join(repositoryFolder, PACKAGE_SUBFOLDER);
		await this.assertNoProjectMovesSinceBranch(
			input,
			branchName,
			credentials,
			target?.baseCommitSha,
		);

		const projectIds = await this.resolver.findInstanceEnvironmentProjectIds('promote');

		this.logger.info('Exporting projects for a promotion', {
			environmentId: input.environmentId,
			projectCount: projectIds.length,
		});

		await mkdir(repositoryFolder, { recursive: true });
		const stagingFolder = await mkdtemp(path.join(repositoryFolder, `.${PACKAGE_SUBFOLDER}-`));

		let pushed: PushedPromotion;
		try {
			const exportResult = await this.n8nPackagesService.exportPackageToDirectory(
				instancePromotionExportRequest({
					user: actor,
					projectIds,
					credentialIds: await this.credentialSelection.findSelectableIdsInProjects(
						actor,
						projectIds,
					),
				}),
				{ targetDir: stagingFolder },
			);

			// An instance Promote replaces the whole package, so the branch adds nothing to the export.
			const check = await this.promotePreviewService.checkExport({
				user: actor,
				manifest: exportResult.manifest,
				projectIds,
				branchManifest: null,
			});
			if (
				request.expectedPreviewRevision !== undefined &&
				check.revision !== request.expectedPreviewRevision
			) {
				return this.promotePreviewChanged(input);
			}
			const refusal = this.refuseUnconfirmed(input, check, request.confirmMissingDependencies);
			if (refusal) return refusal;

			// The lease can expire during the long export. Check before the package changes,
			// because another operation can own the folder after that.
			throwIfLockLost(signal);
			// Replace the managed package only after the new one is complete.
			await rm(packageFolder, { recursive: true, force: true });
			await rename(stagingFolder, packageFolder);

			// The lease can also expire during the write.
			throwIfLockLost(signal);
			if (targetBranchName) {
				// The commit moves the local base branch. Remove trust before it moves, and
				// restore trust only after the base branch is back on its own commit.
				await this.workingDirectory.invalidateDescriptor(input.environmentId);
			}

			const commitMessage = appendMissingDependencies(
				request.commitMessage ??
					buildInstancePromotionCommitMessage({
						projectCount: projectIds.length,
						workflowCount: exportResult.counts.workflows,
					}),
				check.missingDependencies,
			);
			const { commitSha } = await this.gitService.commitAndPush({
				remoteUrl: repositoryUrl(input),
				credentials,
				paths: this.workingDirectory.paths(input.environmentId),
				branchName,
				targetBranchName,
				environmentId: input.environmentId,
				author: this.commitAuthor(actor),
				commitMessage,
				// A promotion branch must be new, so force does not apply.
				force: targetBranchName ? false : (request.force ?? false),
				stagePathspec: PACKAGE_SUBFOLDER,
				onCheckoutRestored: async () =>
					await this.workingDirectory.writeDescriptor(this.descriptorFor(input)),
				// Staging and the commit take time, so check again just before the push.
				beforePush: () => throwIfLockLost(signal),
			});
			pushed = {
				commitSha,
				counts: exportResult.counts,
				commitMessage,
				missingDependencies: check.missingDependencies,
			};
		} finally {
			await rm(stagingFolder, { recursive: true, force: true });
		}

		return {
			status: 'promoted',
			environmentId: input.environmentId,
			counts: pushed.counts,
			git: { commitSha: pushed.commitSha, branchName: targetBranchName ?? branchName },
			missingDependencies: pushed.missingDependencies,
			...(await this.openReview(input, actor, {
				promotionBranchName: targetBranchName,
				commitSha: pushed.commitSha,
				commitMessage: pushed.commitMessage,
				promotionRunContents: { projectIds },
				reviewProjectId: null,
			})),
		};
	}

	/**
	 * Runs inside the caller's lock of the project environment. Holds the default Promote environment
	 * lock, when it exists, so an instance Promote cannot write the folder back before the link is
	 * saved. The commit goes to the base branch whatever the review settings say.
	 */
	async moveProjectToProjectEnvironment<T>(
		project: NamedRef,
		actor: User,
		steps: {
			checkBeforeMove: (current: PromotionOperationInput) => Promise<void>;
			saveLink: (instanceSignal?: AbortSignal) => Promise<T>;
		},
	): Promise<{ result: T; removal: ProjectRemoval | null }> {
		const input = await this.resolver.resolveInstanceEnvironment('promote');
		if (!input) return { result: await steps.saveLink(), removal: null };

		try {
			return await this.withEnvironmentLock(
				input,
				async () => await this.resolver.resolveForEnvironment(input.environmentId, 'promote'),
				async (current, signal) => {
					await steps.checkBeforeMove(current);
					return await this.pushRemovalAndSaveLink(current, project, actor, signal, steps.saveLink);
				},
			);
		} catch (error) {
			if (error instanceof LockedError) throw new LockedError(PROJECT_LINK_LOCKED_MESSAGE);
			throw error;
		}
	}

	private async pushRemovalAndSaveLink<T>(
		current: PromotionOperationInput,
		project: NamedRef,
		actor: User,
		signal: AbortSignal,
		saveLink: (instanceSignal: AbortSignal) => Promise<T>,
	): Promise<{ result: T; removal: ProjectRemoval | null }> {
		const removal = await this.commitProjectRemoval(current, project, actor, signal);
		try {
			// After a lost lease an instance Promote can write the folder back, so do not link.
			throwIfLockLost(signal);
			return { result: await saveLink(signal), removal };
		} catch (error) {
			if (!removal) throw error;
			this.logger.error('Failed to save the project link after the project removal was pushed', {
				...removal,
				projectId: project.id,
				userId: actor.id,
				error,
			});
			if (error instanceof PromotionLockLostError) {
				throw new ServiceUnavailableError(PROJECT_LINK_LOCK_LOST_AFTER_PUSH_MESSAGE);
			}
			throw new InternalServerError(PROJECT_LINK_FAILED_AFTER_PUSH_MESSAGE, error);
		}
	}

	/** The default Apply lock stops an Apply of the default environment that already started from importing the project. */
	async requireSingleRepositoryProject<T>(
		environmentId: string,
		projectId: string,
		signal: AbortSignal,
		saveLink: (instanceSignal?: AbortSignal) => Promise<T>,
	): Promise<T> {
		const input = await this.resolver.resolveForEnvironment(environmentId, 'apply');
		const { project } = await this.findSingleRepositoryProject(async () => {
			await this.ensureCheckout(input, signal);
			return input;
		});
		if (project.id !== projectId) {
			throw new BadRequestError(`This repository holds another project: "${project.name}".`);
		}

		const instance = await this.resolver.resolveInstanceEnvironment('apply');
		if (!instance) return await saveLink();
		try {
			return await this.environmentLock.run(instance.environmentId, saveLink);
		} catch (error) {
			if (error instanceof LockedError) throw new LockedError(APPLY_LINK_LOCKED_MESSAGE);
			throw error;
		}
	}

	/** Null when the base branch does not exist yet or does not hold the project. */
	private async commitProjectRemoval(
		input: PromotionOperationInput,
		project: NamedRef,
		actor: User,
		signal: AbortSignal,
	): Promise<ProjectRemoval | null> {
		try {
			const pushed = await this.pushProjectRemoval(
				input,
				project,
				actor,
				signal,
				buildProjectRemovalCommitMessage(project),
			);
			return pushed && { instanceEnvironmentId: input.environmentId, commitSha: pushed.commitSha };
		} catch (error) {
			if (error instanceof PromotionPushRejectedError) {
				throw new PromotionPushRejectedError(
					PROJECT_LINK_PUSH_REJECTED_MESSAGE,
					undefined,
					undefined,
					error,
				);
			}
			throw error;
		}
	}

	/**
	 * Runs inside the caller's lock of the project Promote environment. A failed removal does not
	 * stop the caller: it returns a warning. Only a lost lock throws.
	 */
	async removeProjectFromProjectEnvironment(
		environmentId: string,
		project: NamedRef,
		actor: User,
		signal: AbortSignal,
	): Promise<ProjectLeaveOutcome> {
		throwIfLockLost(signal);
		try {
			const input = await this.resolver.resolveForEnvironment(environmentId, 'promote');
			const pushed = await this.pushProjectRemoval(
				input,
				project,
				actor,
				signal,
				buildProjectLeaveCommitMessage(project),
			);
			return pushed ? { commitSha: pushed.commitSha } : {};
		} catch (error) {
			throwIfLockLost(signal);
			if (error instanceof PromotionLockLostError) throw error;
			this.logger.warn(
				'Failed to remove the project from the repository of its Promote environment',
				{
					environmentId,
					projectId: project.id,
					userId: actor.id,
					error,
				},
			);
			return { warnings: [PROJECT_NOT_REMOVED_WARNING] };
		}
	}

	/** Commits to the base branch. Null when the branch does not exist yet or does not hold the project. */
	private async pushProjectRemoval(
		input: PromotionOperationInput,
		project: NamedRef,
		actor: User,
		signal: AbortSignal,
		commitMessage: string,
	): Promise<{ commitSha: string } | null> {
		const checkout = {
			remoteUrl: repositoryUrl(input),
			credentials: await this.credentialsFor(input),
			paths: this.workingDirectory.paths(input.environmentId),
			branchName: checkoutBranchName(input.config),
			environmentId: input.environmentId,
		};
		try {
			await this.ensureCheckout(input, signal);
			await this.gitService.prepareCheckoutForPromotion(checkout);
		} catch (error) {
			if (error instanceof PromotionRemoteBranchMissingError) return null;
			throw error;
		}

		const packageFolder = path.join(checkout.paths.repositoryFolder, PACKAGE_SUBFOLDER);
		const removed = await this.workingCopy.removeProjectFolder(packageFolder, project.id, () =>
			throwIfLockLost(signal),
		);
		if (!removed) return null;

		return await this.gitService.commitAndPush({
			...checkout,
			author: this.commitAuthor(actor),
			commitMessage,
			force: false,
			stagePathspec: PACKAGE_SUBFOLDER,
			onCheckoutRestored: async () => {},
			beforePush: () => throwIfLockLost(signal),
		});
	}

	private promotePreviewChanged(
		input: PromotionOperationInput,
	): Extract<PromotePackageResultDto, { status: 'preview-changed' }> {
		this.logger.info('Promote stopped because the preview changed', {
			status: 'preview-changed',
			environmentId: input.environmentId,
		});
		return { status: 'preview-changed', environmentId: input.environmentId };
	}

	/**
	 * Stops a Promote whose export has missing dependencies that the caller did not confirm. The
	 * caller runs it before the package changes, so a refusal writes nothing.
	 */
	private refuseUnconfirmed(
		input: PromotionOperationInput,
		{ missingDependencies, warnings }: PromotionPromoteCheck,
		confirmed: boolean | undefined,
	): Extract<PromotePackageResultDto, { status: 'missing-dependencies' }> | null {
		if (missingDependencies.length === 0 || confirmed === true) return null;
		this.logger.info('Promote stopped because of missing dependencies', {
			status: 'missing-dependencies',
			environmentId: input.environmentId,
			missingDependencyCount: missingDependencies.length,
		});
		return {
			status: 'missing-dependencies',
			environmentId: input.environmentId,
			missingDependencies,
			dependencyWarnings: warnings,
		};
	}

	/**
	 * What an instance Promote leaves out, read before the Promote. It reads this instance only,
	 * so it needs no checkout and no lock.
	 */
	async checkPromote(environmentId: string, actor: User): Promise<PromotionPromoteCheck> {
		const input = await this.resolver.resolveForEnvironment(environmentId, 'promote');
		this.assertInstanceScope(input, 'The Promote check');
		const projectIds = await this.resolver.findInstanceEnvironmentProjectIds('promote');
		return await this.promotePreviewService.buildInstanceCheck(actor, projectIds);
	}

	/** Records the push, then opens a review for a promotion branch. This does not throw. */
	private async openReview(
		input: PromotionOperationInput,
		actor: User,
		push: {
			promotionBranchName: string | undefined;
			commitSha: string;
			commitMessage: string;
			promotionRunContents: PromotionRunContents;
			/** The project whose approvers can approve the review. NULL for the whole instance. */
			reviewProjectId: string | null;
		},
	): Promise<Pick<PromotedResult, 'review' | 'warnings'>> {
		const recorded = await this.recordPromoteRun(input, actor, {
			branchName: push.promotionBranchName ?? checkoutBranchName(input.config),
			commitSha: push.commitSha,
			// Only a promotion branch has a review, and the review gate reads the project list.
			...(push.promotionBranchName && { promotionRunContents: push.promotionRunContents }),
		});
		// A review without a run cannot be rendered: the branch and commit live on the run.
		if (!recorded.runId) {
			const opensMergeRequest = input.providerType === 'gitlab' && !!push.promotionBranchName;
			return {
				warnings: [
					{
						message: opensMergeRequest
							? 'The push succeeded, but n8n could not record the promotion run, so no merge request was opened.'
							: 'The push succeeded, but n8n could not record the promotion run.',
					},
				],
			};
		}
		if (!push.promotionBranchName) return {};
		// The first line becomes the merge request title, the rest its description.
		const lines = push.commitMessage.split('\n');
		const titleIndex = lines.findIndex((line) => line.trim() !== '');
		if (titleIndex === -1) {
			return {
				warnings: [
					{
						message: 'No merge request was opened.',
					},
				],
			};
		}
		const { review, warnings } = await this.reviewsService.openMergeRequest(
			input,
			actor,
			{
				projectId: push.reviewProjectId,
				branchName: push.promotionBranchName,
				baseBranchName: checkoutBranchName(input.config),
				commitSha: push.commitSha,
				title: lines[titleIndex].trim(),
				body: lines.slice(titleIndex + 1).join('\n'),
			},
			recorded.runId,
		);
		return {
			...(review && { review }),
			...(warnings.length > 0 && { warnings }),
		};
	}

	/** Writes the run after the push. A failure becomes a warning. The push stays. */
	private async recordPromoteRun(
		input: PromotionOperationInput,
		actor: User,
		git: { branchName: string; commitSha: string; promotionRunContents?: PromotionRunContents },
	): Promise<{ runId?: string }> {
		try {
			const type = promotionRunTypeSchema.parse('git');
			const run = await this.runRepository.insertRun({
				environmentId: input.environmentId,
				createdById: actor.id,
				direction: input.config.direction,
				type,
				details: parsePromotionRunDetails(type, {
					schemaVersion: 1,
					branchName: git.branchName,
					commitSha: git.commitSha,
					...(git.promotionRunContents && { contents: git.promotionRunContents }),
				}),
				reviewId: null,
			});
			return { runId: run.id };
		} catch (error) {
			this.logger.error('Could not record the promotion run', { error });
			return {};
		}
	}

	/**
	 * Selective promote against an already-resolved environment. Unselected workflows
	 * keep their content. A renamed project or folder moves its branch directory,
	 * so the unselected workflows inside it move with it. A promotion branch is
	 * always new, so force never applies.
	 */
	private async promoteSelectionResolved(
		input: PromotionOperationInput,
		actor: User,
		request: { commitMessage?: string; confirmMissingDependencies?: boolean },
		selection: SelectivePushOptions,
		movedTo: ReadonlyMap<string, string>,
		signal: AbortSignal,
	): Promise<PromotePackageResultDto> {
		this.workingCopy.validateSelection(selection);
		const project = await this.assertTeamProject(selection.projectId);
		await this.ensureCheckout(input, signal);

		const branchName = checkoutBranchName(input.config);
		const credentials = await this.credentialsFor(input);
		// A branched environment resets the checkout to the latest base here, so the
		// selection applies on top of it and pushes to a fresh promotion branch.
		const target = await this.prepareTargetBranch(input, branchName, credentials, actor, signal);
		const targetBranchName = target?.targetBranchName;

		const { repositoryFolder } = this.workingDirectory.paths(input.environmentId);
		const packageFolder = path.join(repositoryFolder, PACKAGE_SUBFOLDER);
		// No package yet means this selection becomes the first export.
		const packageExisted = await pathExists(packageFolder);
		if (
			!packageExisted &&
			(await this.gitService.hasCommittedPath({
				paths: this.workingDirectory.paths(input.environmentId),
				branchName,
				environmentId: input.environmentId,
				pathspecs: PACKAGE_ENTITY_PATHSPECS,
			}))
		) {
			// The commit holds a package that the checkout does not have. A push would remove it from
			// the branch.
			throw new BadRequestError(
				'The local copy of the promote branch is incomplete. Disconnect and connect it again in the instance environment settings.',
			);
		}

		const branch = await this.workingCopy.assertSelectionFitsBranch(packageFolder, selection);
		// After the branch checks, so an id the branch holds elsewhere gets its own error first. The
		// destination can't tell a move from a removal and would delete the workflow.
		if (movedTo.size > 0) {
			throw new PromotionsWorkflowsMovedCrossProjectError(
				[...movedTo].map(([id, place]) => ({ id, detail: `now in ${place} here` })),
			);
		}

		const stagingFolder = await mkdtemp(path.join(repositoryFolder, `.${PACKAGE_SUBFOLDER}-`));
		const prePushBackup = `${packageFolder}.pre-selection`;
		let backedUp = false;
		let keepPrePushBackup = false;
		let packageChanged = false;
		let lockLost = false;

		let pushed: PushedPromotion;
		try {
			if (packageExisted) {
				await rm(prePushBackup, { recursive: true, force: true });
				await cp(packageFolder, prePushBackup, { recursive: true, verbatimSymlinks: true });
				backedUp = true;
			}

			// The exporter does the selecting: it writes the selected workflows and
			// what they need, so nothing has to be filtered out afterwards.
			const { manifest: exported, counts } = await this.n8nPackagesService.exportPackageToDirectory(
				{
					user: actor,
					projectIds: [selection.projectId],
					projectWorkflowIds: selection.workflowIds,
					projectFolderIds: selection.folderIds,
					projectCredentialIds: selection.credentialIds,
					...PROMOTION_EXPORT_DEFAULTS,
					// A sub-workflow nobody selected stays a reference. Failing here would
					// block a promote whose sub-workflow the branch already holds.
					dependencyPolicy: ExportDependencyPolicy.ReferenceOnly,
					// A Promote does not add a credential of another project to the branch.
					omitCredentialsOutsideExportedProjects: true,
				},
				{ targetDir: stagingFolder },
			);

			// The export holds only the selection, so the lists are the lists of the selection. The
			// check reads the commit that the push builds on. Without a remote branch, that is the
			// local branch that the checkout kept, if any.
			const baseCommitSha =
				target?.baseCommitSha ??
				(await this.gitService.findLocalBranchHead({
					paths: this.workingDirectory.paths(input.environmentId),
					branchName,
					environmentId: input.environmentId,
				}));
			const check = await this.promotePreviewService.checkExport({
				user: actor,
				manifest: exported,
				projectIds: [selection.projectId],
				branchManifest: baseCommitSha
					? await this.readBranchIndexAtCommit(input, branchName, baseCommitSha)
					: null,
			});
			const refusal = this.refuseUnconfirmed(input, check, request.confirmMissingDependencies);
			if (refusal) return refusal;
			const staging = exported;

			// The lease can expire during the long export. Check before the package changes,
			// because another operation can own the folder after that.
			throwIfLockLost(signal);
			packageChanged = true;
			await this.workingCopy.applySelection(
				packageFolder,
				stagingFolder,
				staging,
				selection,
				branch,
			);
			// The next Promote preview derives this slice with the import limits. Derive it the same
			// way before the commit, so a Promote never pushes a slice that its preview refuses.
			const files = await readProjectSliceFolder(
				packageFolder,
				selection.projectId,
				this.packageImportConfig,
			);
			await this.derivedPackageReader.read(commitFileSource(files));

			// The lease can also expire during the write.
			throwIfLockLost(signal);
			if (targetBranchName) {
				// The commit moves the local base branch. Remove trust before it moves, and
				// restore trust only after the base branch is back on its own commit.
				await this.workingDirectory.invalidateDescriptor(input.environmentId);
			}

			const commitMessage = appendMissingDependencies(
				request.commitMessage ??
					this.defaultSelectionCommitMessage(project.name, selection, staging, branch),
				check.missingDependencies,
			);
			const { commitSha } = await this.gitService.commitAndPush({
				remoteUrl: repositoryUrl(input),
				credentials,
				paths: this.workingDirectory.paths(input.environmentId),
				branchName,
				targetBranchName,
				environmentId: input.environmentId,
				author: this.commitAuthor(actor),
				commitMessage,
				// A promotion branch must be new, so force never applies.
				force: false,
				stagePathspec: PACKAGE_SUBFOLDER,
				rollbackOnFailure: true,
				onCheckoutRestored: async () =>
					await this.workingDirectory.writeDescriptor(this.descriptorFor(input)),
				// Staging and the commit take time, so check again just before the push.
				beforePush: () => throwIfLockLost(signal),
			});
			pushed = { commitSha, counts, commitMessage, missingDependencies: check.missingDependencies };
		} catch (error) {
			// After a lost lock, another operation can own the package and the backup. Leave them.
			// The next Promote resets the package to the remote branch before it writes.
			// The signal covers a lease that expired while a step failed with another error.
			lockLost = error instanceof PromotionLockLostError || signal.aborted;
			if (packageChanged && !lockLost) {
				if (backedUp) {
					await rm(packageFolder, { recursive: true, force: true }).catch(
						(restoreError: unknown) => {
							this.logger.warn('Failed to remove the incomplete selection after a failed promote', {
								packageFolder,
								error: restoreError,
							});
						},
					);
					try {
						await rename(prePushBackup, packageFolder);
					} catch (restoreError: unknown) {
						keepPrePushBackup = true;
						this.logger.warn(
							'Failed to restore the package from the pre-selection copy. The copy is at the backup path.',
							{ packageFolder, backupFolder: prePushBackup, error: restoreError },
						);
					}
				} else if (!packageExisted) {
					await rm(packageFolder, { recursive: true, force: true }).catch(
						(cleanupError: unknown) => {
							this.logger.warn('Failed to remove the first selection after a failed promote', {
								packageFolder,
								error: cleanupError,
							});
						},
					);
				}
			}
			throw error;
		} finally {
			// A first push has no backup of its own. Keep any backup left by an earlier failure,
			// or after a lost lock.
			if (packageExisted && !keepPrePushBackup && !lockLost) {
				await rm(prePushBackup, { recursive: true, force: true }).catch((error: unknown) => {
					this.logger.warn('Failed to remove the selection backup', { prePushBackup, error });
				});
			}
			await rm(stagingFolder, { recursive: true, force: true }).catch((error: unknown) => {
				this.logger.warn('Failed to remove the selection staging folder', { stagingFolder, error });
			});
		}

		return {
			status: 'promoted',
			environmentId: input.environmentId,
			counts: pushed.counts,
			git: { commitSha: pushed.commitSha, branchName: targetBranchName ?? branchName },
			missingDependencies: pushed.missingDependencies,
			...(await this.openReview(input, actor, {
				promotionBranchName: targetBranchName,
				commitSha: pushed.commitSha,
				commitMessage: pushed.commitMessage,
				promotionRunContents: { projectIds: [selection.projectId] },
				reviewProjectId: selection.projectId,
			})),
		};
	}

	/**
	 * Promotes a client-chosen set of a project's workflows and folders. The client
	 * sends ids only; the server reads each one now, so the push carries the current
	 * state. Live and archived workflows export; an id that is gone from the instance
	 * leaves the branch. A workflow that moved to another project is refused. The
	 * project itself is always written, so an empty selection promotes only the project.
	 */
	async promoteProjectSelection(
		projectId: string,
		actor: User,
		request: PromoteRequest,
	): Promise<PromotePackageResultDto> {
		const workflowIds = request.workflowIds ?? [];
		const folderIds = request.folderIds ?? [];
		const credentialIds = request.credentialIds ?? [];

		// Resolve like the change preview does, so the promote pushes to the environment
		// the user previewed. resolveForProject validates the project and environment too.
		const input = await this.resolver.resolveForProject(projectId, 'promote');

		return await this.trackPromote(
			input,
			actor,
			{
				projectId,
				selectedWorkflowCount: workflowIds.length,
				selectedFolderCount: folderIds.length,
			},
			async () =>
				await this.withEnvironmentLock(
					input,
					async () => await this.resolver.resolveForProject(projectId, 'promote'),
					async (current, signal): Promise<PromotePackageResultDto> => {
						// Promote what the page shows. When the project or its branch changed after the
						// preview, stop and write nothing. This is a check, not a lock. It runs before the
						// selection is read, so a selected folder that moved away gives this result too.
						if (request.expectedPreviewRevision !== undefined) {
							await this.ensureCheckout(current, signal);
							const preview = await this.promotePreviewService.build({
								user: actor,
								projectId,
								input: current,
								readBranch: async () => await this.readBranchPackageResolved(current, projectId),
							});
							if (preview.revision !== request.expectedPreviewRevision) {
								return this.promotePreviewChanged(current);
							}
						}
						const { selection, movedTo } = await this.classifySelection(
							projectId,
							workflowIds,
							folderIds,
						);
						await this.credentialSelection.assertSelectable(actor, projectId, credentialIds);
						return await this.promoteSelectionResolved(
							current,
							actor,
							{
								commitMessage: request.commitMessage,
								confirmMissingDependencies: request.confirmMissingDependencies,
							},
							{ ...selection, credentialIds },
							movedTo,
							signal,
						);
					},
				),
		);
	}

	/**
	 * Runs `run` under the environment lock, on the environment read again inside the lock, so a
	 * Delete or settings change that finished before the lock counts. A project route that now
	 * resolves to another environment is refused, because this lock does not cover that one.
	 */
	private async withEnvironmentLock<T>(
		input: PromotionOperationInput,
		resolveAgain: () => Promise<PromotionOperationInput>,
		run: (current: PromotionOperationInput, signal: AbortSignal) => Promise<T>,
	): Promise<T> {
		return await this.environmentLock.run(input.environmentId, async (signal) => {
			const current = await resolveAgain();
			if (current.environmentId !== input.environmentId) {
				throw new ConflictError(
					'The promotion environment of this project changed. Reload and try again.',
				);
			}
			return await run(current, signal);
		});
	}

	private async trackPromote<T extends PromotePackageResultDto>(
		input: PromotionOperationInput,
		actor: User,
		{
			projectId,
			selectedWorkflowCount,
			selectedFolderCount,
		}: { projectId?: string; selectedWorkflowCount?: number; selectedFolderCount?: number },
		run: () => Promise<T>,
	): Promise<T> {
		return await observePromotion(run, (observed) =>
			this.eventService.emit('promotion-promoted', {
				user: actor,
				environmentId: input.environmentId,
				scope: projectId ? 'project' : 'instance',
				projectId,
				selectedWorkflowCount,
				selectedFolderCount,
				durationMs: observed.durationMs,
				...promotedOutcome(observed),
			}),
		);
	}

	private async trackApply(
		input: PromotionOperationInput,
		actor: User,
		{ projectId }: { projectId?: string },
		run: () => Promise<ApplyPackageResultDto>,
	): Promise<ApplyPackageResultDto> {
		return await observePromotion(run, (observed) =>
			this.eventService.emit('promotion-applied', {
				user: actor,
				environmentId: input.environmentId,
				scope: projectId ? 'project' : 'instance',
				projectId,
				durationMs: observed.durationMs,
				...appliedOutcome(observed),
			}),
		);
	}

	/**
	 * Splits selected ids into pushes and deletions, using the current instance
	 * state. A live or archived workflow this project owns exports; an id it no
	 * longer owns leaves the branch. An id that another project owns now is also
	 * returned in `movedTo`, which says where it is now, because promote refuses it
	 * as a move. Every selected folder must be a folder of this project.
	 */
	private async classifySelection(
		projectId: string,
		workflowIds: string[],
		folderIds: string[],
	): Promise<{ selection: SelectivePushOptions; movedTo: Map<string, string> }> {
		const folders = await this.folderService.getFoldersByIds(folderIds);
		const ownFolderIds = new Set(
			folders.filter((folder) => folder.homeProject.id === projectId).map(({ id }) => id),
		);
		const foreignFolderIds = folderIds.filter((id) => !ownFolderIds.has(id));
		if (foreignFolderIds.length > 0) {
			throw new BadRequestError(
				`The following folders are not in this project: ${foreignFolderIds.join(', ')}`,
			);
		}

		const ownerProjects =
			await this.sharedWorkflowRepository.findOwnerProjectsByWorkflowIds(workflowIds);

		const live: string[] = [];
		const deleted: string[] = [];
		const movedTo = new Map<string, string>();
		for (const id of workflowIds) {
			const owner = ownerProjects.get(id);
			if (owner?.id === projectId) {
				// Archived workflows travel like live ones, so the branch keeps them
				// archived instead of removing them, matching a full promote.
				live.push(id);
				continue;
			}
			// A personal project's name holds its owner's email, and error messages reach the UI and
			// telemetry, so it stays out.
			if (owner) {
				movedTo.set(id, owner.type === 'team' ? `project "${owner.name}"` : 'a personal project');
			}
			deleted.push(id);
		}

		return {
			selection: { projectId, workflowIds: live, deletedWorkflowIds: deleted, folderIds },
			movedTo,
		};
	}

	/** Checks package bindings and imports only when no blocking issues remain. */
	async apply(
		environmentId: string,
		actor: User,
		request: ApplyPackageDto = {},
		publicApi: PublicApiCaller = false,
		ctx: OperationContext = {},
	): Promise<ApplyPackageResultDto> {
		return await this.applyFromSource(environmentId, actor, publicApi, request, ctx);
	}

	async continueApply(
		environmentId: string,
		actor: User,
		request: ContinueApplyPackageDto,
		publicApi: PublicApiCaller = false,
		ctx: OperationContext = {},
	): Promise<ApplyPackageResultDto> {
		return await this.applyFromSource(
			environmentId,
			actor,
			publicApi,
			{
				...request,
				confirmDestructiveChanges: request.confirmDestructiveChanges === true,
				confirmMissingDependencies: request.confirmMissingDependencies === true,
			},
			ctx,
		);
	}

	/**
	 * The package at the tip of the instance Apply branch, keyed by path in the package, for the
	 * preview of a whole-instance Apply.
	 */
	async readInstanceApplyPackage(environmentId: string): Promise<{
		commitSha: string;
		source: PromotionPreview['source'];
		environment: PromotionPreview['environment'];
		files: CommitPackageFiles;
	}> {
		const resolve = async () => {
			const resolved = await this.resolver.resolveForEnvironment(environmentId, 'apply');
			this.assertInstanceScope(resolved, 'Previewing an Apply');
			return resolved;
		};
		const input = await this.ensureCheckoutForRead(await resolve(), resolve);
		const { identity, files } = await this.readApplyTip(input, undefined);
		return {
			commitSha: identity.git.commitSha,
			source: previewSource(input),
			environment: previewEnvironment(input),
			files,
		};
	}

	/** Files of the instance Apply branch at a commit of its preview, by package path. */
	async readInstanceApplyFilesAtCommit(
		environmentId: string,
		commitSha: string,
		filePaths: readonly string[],
	): Promise<Map<string, string>> {
		const resolve = this.instanceApplyChangesResolver(environmentId);
		return await this.readFilesAtCommit(await resolve(), resolve, commitSha, filePaths);
	}

	/** Resolves the instance environment for a read of its Apply changes. */
	private instanceApplyChangesResolver(environmentId: string) {
		return async () => {
			const resolved = await this.resolver.resolveForEnvironment(environmentId, 'apply');
			this.assertInstanceScope(resolved, 'Reading Apply changes');
			return resolved;
		};
	}

	/** The whole package at a commit of the whole-instance Apply preview, for its details. */
	async readInstanceApplyPackageAtCommit(
		environmentId: string,
		commitSha: string,
	): Promise<DerivedPackage | null> {
		const resolve = this.instanceApplyChangesResolver(environmentId);
		const operation = await this.operationAtCommit(await resolve(), resolve, commitSha);
		return await this.readPackageAtCommit(operation, commitSha);
	}

	async applyProjectSelection(
		projectId: string,
		actor: User,
		request: ApplySelectionDto,
		publicApi: PublicApiCaller = false,
		ctx: OperationContext = {},
	): Promise<ApplyPackageResultDto> {
		return await this.applySelectionFromSource(
			projectId,
			actor,
			toApplySelection(request),
			{
				publicApi,
				expectedSource: request.expectedSource,
				expectedPreviewRevision: request.expectedPreviewRevision,
			},
			ctx,
		);
	}

	async continueApplyProjectSelection(
		projectId: string,
		actor: User,
		request: ContinueApplySelectionDto,
		publicApi: PublicApiCaller = false,
		ctx: OperationContext = {},
	): Promise<ApplyPackageResultDto> {
		return await this.applySelectionFromSource(
			projectId,
			actor,
			toApplySelection(request),
			{
				publicApi,
				expectedSource: request.expectedSource,
				expectedPreviewRevision: request.expectedPreviewRevision,
				confirmDestructiveChanges: request.confirmDestructiveChanges === true,
				confirmMissingDependencies: request.confirmMissingDependencies === true,
			},
			ctx,
		);
	}

	/** `movedWorkflowIds` comes from findCrossProjectMoves, so a moved workflow is never planned as a deletion. */
	private async classifyApplySelection(
		actor: User,
		inventory: PackageDirectoryInventory,
		projectId: string,
		{ workflowIds, folderIds, credentialIds }: ApplySelection,
		movedWorkflowIds: ReadonlySet<string>,
	): Promise<ImportSelection> {
		const branchFolderIds = new Set(
			inventory.folders
				.filter((folder) => folder.projectId === projectId)
				.map(({ folder }) => folder.id),
		);
		const invalidFolderIds = folderIds.filter((id) => !branchFolderIds.has(id));
		if (invalidFolderIds.length > 0) {
			throw new BadRequestError(
				`The following folders are not in this project's branch: ${invalidFolderIds.join(', ')}`,
			);
		}

		const branchCredentialIds = new Set(
			inventory.credentials
				.filter((credential) => credential.projectId === projectId)
				.map(({ credential }) => credential.id),
		);
		const invalidCredentialIds = credentialIds.filter((id) => !branchCredentialIds.has(id));
		if (invalidCredentialIds.length > 0) {
			const displayedIds = invalidCredentialIds.slice(0, 20);
			const omittedCount = invalidCredentialIds.length - displayedIds.length;
			throw new BadRequestError(
				`The following credentials are not selectable in this project: ${displayedIds.join(', ')}${
					omittedCount > 0 ? `, and ${omittedCount} more` : ''
				}`,
			);
		}

		if (credentialIds.length > 0) {
			const unreadable = await this.credentialSelection.findUnreadableOwnedIds(
				actor,
				projectId,
				credentialIds,
			);
			if (credentialIds.some((id) => unreadable.has(id))) {
				throw new ForbiddenError('You cannot read one of the selected credentials');
			}
		}

		const branchWorkflowIds = new Set(
			inventory.workflows
				.filter((workflow) => workflow.projectId === projectId)
				.map(({ id }) => id),
		);
		const ownerProjects =
			await this.sharedWorkflowRepository.findOwnerProjectsByWorkflowIds(workflowIds);

		const selectedWorkflowIds: string[] = [];
		const deletedWorkflowIds: string[] = [];
		const invalidWorkflowIds: string[] = [];
		for (const id of workflowIds) {
			if (branchWorkflowIds.has(id)) {
				selectedWorkflowIds.push(id);
			} else if (ownerProjects.get(id)?.id === projectId) {
				// The instance still owns it here. A move is reported, not deleted; otherwise the
				// package dropped it, so it is a deletion.
				if (!movedWorkflowIds.has(id)) deletedWorkflowIds.push(id);
			} else {
				invalidWorkflowIds.push(id);
			}
		}

		if (invalidWorkflowIds.length > 0) {
			throw new BadRequestError(
				`The following workflows are not in this project's branch or instance: ${invalidWorkflowIds.join(', ')}`,
			);
		}

		return {
			selectedProjectId: projectId,
			selectedWorkflowIds,
			deletedWorkflowIds,
			selectedFolderIds: folderIds,
			selectedCredentialIds: credentialIds,
		};
	}

	/**
	 * Reads the package files at a commit of the Apply branch, keyed by their path in the package.
	 * Empty when the commit holds no package.
	 */
	async readApplyPackageAtCommit(
		projectId: string,
		commitSha: string,
	): Promise<CommitPackageFiles> {
		const resolve = async () => await this.resolver.resolveForProject(projectId, 'apply');
		const input = await this.ensureCheckoutForRead(await resolve(), resolve);
		return await this.readPackageFiles(await this.gitOperation(input), commitSha);
	}

	private async applySelectionFromSource(
		projectId: string,
		actor: User,
		selection: ApplySelection,
		{
			publicApi,
			expectedSource,
			expectedPreviewRevision,
			confirmDestructiveChanges = false,
			confirmMissingDependencies = false,
		}: {
			publicApi: PublicApiCaller;
			expectedSource?: ApplySelectionDto['expectedSource'];
			expectedPreviewRevision?: string;
			confirmDestructiveChanges?: boolean;
			confirmMissingDependencies?: boolean;
		},
		ctx: OperationContext = {},
	): Promise<ApplyPackageResultDto> {
		const input = await this.resolver.resolveForProject(projectId, 'apply');
		return await this.trackApply(
			input,
			actor,
			{ projectId },
			async () =>
				await this.withEnvironmentLock(
					input,
					async () => await this.resolver.resolveForProject(projectId, 'apply'),
					async (current, signal) =>
						await this.applySelectionResolved(
							current,
							projectId,
							actor,
							publicApi,
							selection,
							expectedSource,
							{
								destructiveChanges: confirmDestructiveChanges,
								missingDependencies: confirmMissingDependencies,
							},
							signal,
							expectedPreviewRevision,
							ctx,
						),
				),
		);
	}

	private async applySelectionResolved(
		input: PromotionOperationInput,
		projectId: string,
		actor: User,
		publicApi: PublicApiCaller,
		requested: ApplySelection,
		expectedSource: ApplySelectionDto['expectedSource'],
		confirmations: ApplyConfirmations,
		signal: AbortSignal,
		expectedPreviewRevision?: string,
		ctx: OperationContext = {},
	): Promise<ApplyPackageResultDto> {
		await this.ensureCheckout(input, signal);

		const tip = await this.readApplyTip(input, expectedSource);
		if (tip.status === 'source-changed') return tip;
		const { identity, files } = tip;

		const previewChanged = await this.previewChanged(
			identity,
			expectedPreviewRevision,
			async () =>
				await this.applyPreviewService.build({
					user: actor,
					projectId,
					files,
					instance: await exportInstancePackage(this.n8nPackagesService, actor, [projectId]),
				}),
		);
		if (previewChanged) return previewChanged;

		const { reader, inventory } = await this.derivedPackageReader.readCommit(files);
		const moves = await this.applyPreviewService.findCrossProjectMoves(inventory, projectId);
		const selection = await this.classifyApplySelection(
			actor,
			inventory,
			projectId,
			requested,
			new Set(moves.workflows.map(({ id }) => id)),
		);
		const request = {
			...applySelectionRequest(actor, publicApi, confirmations.destructiveChanges),
			ctx,
		};
		const checkedPlan = await this.n8nPackagesService.planPackageSelection(
			request,
			reader,
			selection,
			'enforce',
		);
		// A folder the package holds under this project but this instance holds elsewhere blocks
		// every selection, so the user moves it back first.
		const requestedWorkflowIds = new Set(requested.workflowIds);
		const check = blockingCheck(
			await withCreatableExpressions(
				actor,
				await this.applyPreviewService.check(checkedPlan, inventory, selection, {
					...moves,
					workflows: moves.workflows.filter(({ id }) => requestedWorkflowIds.has(id)),
				}),
			),
		);
		if (this.isBlocked(check, confirmations, identity)) {
			return { status: 'blocked', ...identity, check };
		}
		const plan = await this.writablePlan(
			checkedPlan,
			check,
			async (allowUnresolvedCredentialIds) =>
				await this.n8nPackagesService.planPackageSelection(
					{ ...request, allowUnresolvedCredentialIds },
					reader,
					selection,
					'enforce',
				),
		);
		if (!plan) return this.changedAfterCheck(identity);

		this.logger.info('Importing a package selection', {
			...identity,
			projectId,
			selectedCount: selection.selectedWorkflowIds.length,
			selectedCredentialCount: selection.selectedCredentialIds?.length ?? 0,
			deletedCount: selection.deletedWorkflowIds?.length ?? 0,
			confirmDestructiveChanges: confirmations.destructiveChanges,
			confirmMissingDependencies: confirmations.missingDependencies,
		});
		throwIfLockLost(signal);
		const result = await this.n8nPackagesService.applyPackagePlan(plan);

		return {
			status: 'applied',
			...identity,
			counts: this.toApplyCounts({
				importResult: result,
				projectReconciliation: { deletedProjectIds: [] },
			}),
			warnings: check.warnings,
			// Nothing in the list stops the Apply here, so the caller confirmed all of it.
			missingDependencies: check.missingDependencies,
		};
	}

	private async applyFromSource(
		environmentId: string,
		actor: User,
		publicApi: PublicApiCaller,
		request: ApplyPackageDto & InstanceApplyConfirmations,
		ctx: OperationContext = {},
	): Promise<ApplyPackageResultDto> {
		const input = await this.resolver.resolveForEnvironment(environmentId, 'apply');
		return await this.trackApply(
			input,
			actor,
			{},
			async () =>
				await this.withEnvironmentLock(
					input,
					async () => await this.resolver.resolveForEnvironment(environmentId, 'apply'),
					async (current, signal) =>
						await this.applyResolved(current, actor, publicApi, request, signal, ctx),
				),
		);
	}

	private async applyResolved(
		input: PromotionOperationInput,
		actor: User,
		publicApi: PublicApiCaller,
		{
			expectedSource,
			expectedPreviewRevision,
			confirmDestructiveChanges = false,
			confirmMissingDependencies = false,
		}: ApplyPackageDto & InstanceApplyConfirmations,
		signal: AbortSignal,
		ctx: OperationContext = {},
	): Promise<ApplyPackageResultDto> {
		this.assertInstanceScope(input, 'Apply');
		await this.ensureCheckout(input, signal);
		const projectIdsWithOwnEnvironment =
			await this.resolver.findProjectIdsWithOwnEnvironment('apply');

		const tip = await this.readApplyTip(input, expectedSource);
		if (tip.status === 'source-changed') return tip;
		const { identity, files } = tip;

		// The preview always plans without the confirmation, so a confirmed Continue still matches.
		const previewChanged = await this.previewChanged(
			identity,
			expectedPreviewRevision,
			async () =>
				await this.applyPreviewService.buildInstance({
					user: actor,
					files,
					projectIdsWithOwnEnvironment,
				}),
		);
		if (previewChanged) return previewChanged;

		const { reader, inventory } = await this.derivedPackageReader.readCommit(files);
		const moves = withoutMovesBetweenProjectsWithOwnEnvironment(
			await this.applyPreviewService.findCrossProjectMoves(inventory),
			projectIdsWithOwnEnvironment,
		);
		const request = {
			...instanceApplyRequest(
				actor,
				publicApi,
				projectIdsWithOwnEnvironment,
				confirmDestructiveChanges,
			),
			ctx,
		};
		const checkedPlan = await this.n8nPackagesService.planPackage(request, reader, 'enforce');
		const check = blockingCheck(
			await this.applyPreviewService.check(checkedPlan, inventory, undefined, moves),
			await this.applyPreviewService.projectDeletions(inventory, projectIdsWithOwnEnvironment),
		);
		const confirmations = {
			destructiveChanges: confirmDestructiveChanges,
			missingDependencies: confirmMissingDependencies,
		};
		if (this.isBlocked(check, confirmations, identity)) {
			return { status: 'blocked', ...identity, check };
		}
		const plan = await this.writablePlan(
			checkedPlan,
			check,
			async (allowUnresolvedCredentialIds) =>
				await this.n8nPackagesService.planPackage(
					{ ...request, allowUnresolvedCredentialIds },
					reader,
					'enforce',
				),
		);
		if (!plan) return this.changedAfterCheck(identity);

		this.logger.info('Importing a package', {
			environmentId: input.environmentId,
			confirmDestructiveChanges,
			confirmMissingDependencies,
		});
		throwIfLockLost(signal);
		const result = await this.n8nPackagesService.applyPackagePlan(plan);
		const importedProjectIds = result.projects.map((project) => project.localId);
		const confirmedProjectIds = check.conflicts.flatMap((conflict) =>
			conflict.code === 'project-deletion' ? conflict.project.id : [],
		);
		const projectReconciliation = await this.reconcileTeamProjects(
			actor,
			publicApi,
			importedProjectIds,
			confirmedProjectIds,
			ctx,
		);

		return {
			status: 'applied',
			...identity,
			counts: this.toApplyCounts({ importResult: result, projectReconciliation }),
			warnings: check.warnings,
			// Nothing in the list stops the Apply here, so the caller confirmed all of it.
			missingDependencies: check.missingDependencies,
		};
	}

	/**
	 * The package projects whose IDs do not exist on this instance. Users create them
	 * before they apply changes to them from the project page.
	 */
	async listMissingProjects(environmentId: string): Promise<PromotionMissingProjectListPublicDto> {
		const resolve = async () => await this.resolver.resolveForEnvironment(environmentId, 'apply');
		const input = await this.ensureCheckoutForRead(await resolve(), resolve);

		const read = await this.readPackageProjects(await this.fetchApplyHead(input));
		if (!read) return { environmentId, git: null, data: [] };

		const existingIds = await this.existingProjectIds(read.projects);
		const data = read.projects
			.filter(({ id }) => !existingIds.has(id))
			.map(({ path: _path, ...project }) => project)
			.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
		return { environmentId, git: read.git, data };
	}

	async listPackageProjects(
		environmentId: string,
	): Promise<PromotionApplyPackageProjectListPublicDto> {
		const resolve = async () => await this.resolver.resolveForEnvironment(environmentId, 'apply');
		const resolved = await resolve();
		const read = await this.readRepositoryProjects(
			async () => await this.ensureCheckoutForRead(resolved, resolve),
		);
		if (!read) return { environmentId, git: null, data: [] };

		const existingIds = await this.existingProjectIds(read.projects);
		const data = read.projects
			.map(({ path: _path, ...project }) => ({ ...project, missing: !existingIds.has(project.id) }))
			.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
		return { environmentId, git: read.git, data };
	}

	private async findSingleRepositoryProject(prepare: () => Promise<PromotionOperationInput>) {
		const read = await this.readRepositoryProjects(prepare);
		if (!read?.projects.length) throw new BadRequestError(REPOSITORY_HOLDS_NO_PROJECT_MESSAGE);
		if (read.projects.length > 1) {
			throw new BadRequestError(REPOSITORY_HOLDS_SEVERAL_PROJECTS_MESSAGE);
		}
		const [{ path: _path, ...project }] = read.projects;
		return { git: read.git, project };
	}

	private async readRepositoryProjects(prepare: () => Promise<PromotionOperationInput>) {
		let input: PromotionOperationInput;
		try {
			input = await prepare();
		} catch (error) {
			if (error instanceof PromotionRemoteBranchMissingError) return null;
			throw error;
		}
		let head: ApplyHead | null;
		try {
			head = await this.fetchApplyHead(input);
		} catch (error) {
			// With a checkout, a branch removed from the remote fails the fetch like any Git error.
			if (await this.gitService.hasRemoteBranch(await this.gitOperation(input))) {
				throw error;
			}
			return null;
		}
		return await this.readPackageProjects(head);
	}

	private async readPackageProjects(head: ApplyHead | null) {
		const branch =
			head && (await this.readPackageAtCommit(head.operation, head.identity.git.commitSha));
		if (!head || !branch) return null;
		return { git: head.identity.git, projects: branch.inventory.projects };
	}

	private async existingProjectIds(projects: Array<{ id: string }>): Promise<Set<string>> {
		const existing = await this.projectRepository.findTypesByIds(projects.map(({ id }) => id));
		return new Set(existing.map(({ id }) => id));
	}

	/**
	 * Fetches the Apply branch and reads the package at its tip. The working copy stays as it is,
	 * so Apply imports the commit that it compared, not the files on disk.
	 */
	// Without an expected source, the tip cannot have changed.
	private async readApplyTip(
		input: PromotionOperationInput,
		expectedSource: undefined,
	): Promise<ApplyTip>;
	private async readApplyTip(
		input: PromotionOperationInput,
		expectedSource: ApplyPackageDto['expectedSource'],
	): Promise<SourceChangedResult | ApplyTip>;
	private async readApplyTip(
		input: PromotionOperationInput,
		expectedSource: ApplyPackageDto['expectedSource'],
	): Promise<SourceChangedResult | ApplyTip> {
		const head = await this.fetchApplyHead(input);
		if (head === null) throw new BadRequestError(NO_APPLY_PACKAGE_MESSAGE);

		const { identity } = head;
		if (
			expectedSource &&
			(expectedSource.environmentId !== input.environmentId ||
				expectedSource.branchName !== identity.git.branchName ||
				expectedSource.commitSha !== identity.git.commitSha)
		) {
			this.logger.info('Apply stopped because the source changed', {
				status: 'source-changed',
				...identity,
			});
			return { status: 'source-changed', ...identity };
		}

		const files = await this.readPackageFiles(head.operation, identity.git.commitSha);
		if (files.files.size === 0) throw new BadRequestError(NO_APPLY_PACKAGE_MESSAGE);
		return { status: 'current', identity, files };
	}

	/** Builds the preview again when the caller reviewed one. The Apply stops when it differs. */
	private async previewChanged(
		identity: ApplyHead['identity'],
		expectedRevision: string | undefined,
		buildPreview: () => Promise<{ revision: string }>,
	): Promise<PreviewChangedResult | null> {
		if (expectedRevision === undefined) return null;
		if ((await buildPreview()).revision === expectedRevision) return null;
		this.logger.info('Apply stopped because the preview changed', {
			status: 'preview-changed',
			...identity,
		});
		return { status: 'preview-changed', ...identity };
	}

	/** Fetches the Apply branch tip. `null` when the remote has no commits yet. */
	private async fetchApplyHead(input: PromotionOperationInput): Promise<ApplyHead | null> {
		const operation = await this.gitOperation(input);
		const { branchName } = operation;
		const { commitSha } = await this.gitService.listBranchTree(operation);
		if (commitSha === null) return null;
		return {
			operation,
			identity: { environmentId: input.environmentId, git: { commitSha, branchName } },
		};
	}

	/**
	 * Where a commit of the branch holds the workflows and credentials. The push check uses no
	 * project names, so the index does not read the project files. The file list refuses a symlink
	 * or a submodule anywhere in the package, which a promotion never writes.
	 */
	private async readBranchIndexAtCommit(
		input: PromotionOperationInput,
		branchName: string,
		commitSha: string,
	): Promise<BranchIndex> {
		const files = await this.gitService.listFilesAtCommit({
			paths: this.workingDirectory.paths(input.environmentId),
			branchName,
			environmentId: input.environmentId,
			commitSha,
			directory: PACKAGE_SUBFOLDER,
		});
		return await readBranchIndex(files.keys());
	}

	/**
	 * The package derived from the files of a commit, with the import limits. Every promotion read
	 * of a branch uses it, so the previews, a review and Apply see the same package. With
	 * `projectId`, it reads only the slice of that project. The limits count only the slice, so the
	 * files of other projects cannot stop the read. The slice keeps the shared files outside
	 * `projects/`, so a damaged shared file still stops the read of every project. `null` when the
	 * commit holds no package.
	 */
	private async readPackageAtCommit(
		operation: GitOperation,
		commitSha: string,
		projectId?: string,
	): Promise<DerivedPackage | null> {
		return await this.derivedPackageReader.readAtCommit(
			{ commitSha, projectId },
			async () => (await this.readPackageFiles(operation, commitSha, projectId)).files,
		);
	}

	/** The package files at a commit, with the import limits. With `projectId`, the slice only. */
	private async readPackageFiles(
		operation: GitOperation,
		commitSha: string,
		projectId?: string,
	): Promise<CommitPackageFiles> {
		const files = await this.gitService.readTreeAtCommit({
			...operation,
			commitSha,
			directory: PACKAGE_SUBFOLDER,
			limits: this.packageImportConfig,
			projectId,
		});
		return { commitSha, files, projectId };
	}

	/**
	 * The plan that the Apply writes. The checked plan stops on every unresolved credential, so an
	 * Apply that continues without some of them plans again and names them. `null` when the second
	 * plan has an issue, because this instance changed after the check.
	 */
	private async writablePlan(
		checked: PackageImportPlan,
		check: PromotionApplyCheck,
		planAgain: (allowUnresolvedCredentialIds: string[]) => Promise<PackageImportPlan>,
	): Promise<PackageImportPlan | null> {
		const credentialIds = credentialsLeftUnresolved(check);
		if (credentialIds.length === 0) return checked;
		const plan = await planAgain(credentialIds);
		return plan.issues.length === 0 ? plan : null;
	}

	private changedAfterCheck(identity: ApplyHead['identity']): PreviewChangedResult {
		this.logger.info('Apply stopped because the instance changed after the check', {
			status: 'preview-changed',
			...identity,
		});
		return { status: 'preview-changed', ...identity };
	}

	private isBlocked(
		check: PromotionApplyCheck,
		confirmations: ApplyConfirmations,
		identity: { environmentId: string; git: { commitSha: string; branchName: string } },
	): boolean {
		const blocked = stopsApply(check, confirmations);
		if (blocked) {
			this.logger.info('Apply blocked', {
				status: 'blocked',
				...identity,
				bindingCounts: {
					missingBindings: check.missingBindings.length,
					accessRequirements: check.accessRequirements.length,
					conflicts: check.conflicts.length,
					warnings: check.warnings.length,
					missingDependencies: check.missingDependencies.length,
				},
			});
		}
		return blocked;
	}

	async readBranchPackage(
		projectId: string,
		direction: PromotionDirection,
	): Promise<BranchPackage> {
		const resolve = async () => await this.resolver.resolveForProject(projectId, direction);
		const input = await this.ensureCheckoutForRead(await resolve(), resolve);
		return await this.readBranchPackageResolved(input, projectId);
	}

	/** Call it only when the checkout is ready. */
	private async readBranchPackageResolved(
		input: PromotionOperationInput,
		projectId: string,
	): Promise<BranchPackage> {
		const paths = this.workingDirectory.paths(input.environmentId);
		const branchName = checkoutBranchName(input.config);
		const operation = {
			remoteUrl: repositoryUrl(input),
			credentials: await this.credentialsFor(input),
			paths,
			branchName,
			environmentId: input.environmentId,
		};
		const { commitSha, lsTreeOutput } = await this.gitService.listBranchTree({
			...operation,
			pathspecs: PACKAGE_ENTITY_PATHSPECS,
		});

		const readFiles = async (filePaths: readonly string[], limits?: TreeReadLimits) => {
			if (commitSha === null) {
				throw new BadRequestError(NO_APPLY_PACKAGE_MESSAGE);
			}
			return await this.gitService.readFilesAtCommit({
				paths,
				branchName,
				environmentId: input.environmentId,
				commitSha,
				filePaths,
				limits,
			});
		};
		return {
			input,
			environmentId: input.environmentId,
			branchName,
			commitSha,
			files: parseBaseBranchFiles(lsTreeOutput, { exportRoot: PACKAGE_SUBFOLDER, projectId }),
			readPackage: async () =>
				commitSha === null ? null : await this.readPackageAtCommit(operation, commitSha, projectId),
			readIndex: async () =>
				await readBranchIndex(
					repositoryPathsOf(lsTreeOutput),
					async (filePaths) => await readFiles(filePaths, this.packageImportConfig),
				),
		};
	}

	/**
	 * Reads files at a commit that an earlier change preview reported. The branch may have
	 * moved since then, so this reads the commit and not the branch tip. Another main may have
	 * served the preview, so this fetches the branch when the checkout lacks the commit. Paths
	 * that the commit does not hold are left out.
	 */
	async readBranchFilesAtCommit(
		projectId: string,
		direction: PromotionDirection,
		commitSha: string,
		filePaths: readonly string[],
	): Promise<Map<string, string>> {
		const resolve = async () => await this.resolver.resolveForProject(projectId, direction);
		return await this.readFilesAtCommit(await resolve(), resolve, commitSha, filePaths);
	}

	/**
	 * The package at a commit of a project preview, for its details. Promote reads the slice of the
	 * project, as its preview does. Apply reads the whole package, as its preview does.
	 */
	async readBranchPackageAtCommit(
		projectId: string,
		direction: PromotionDirection,
		commitSha: string,
	): Promise<DerivedPackage | null> {
		const resolve = async () => await this.resolver.resolveForProject(projectId, direction);
		const operation = await this.operationAtCommit(await resolve(), resolve, commitSha);
		const slice = direction === 'promote' ? projectId : undefined;
		return await this.readPackageAtCommit(operation, commitSha, slice);
	}

	private async readFilesAtCommit(
		resolved: PromotionOperationInput,
		resolveAgain: () => Promise<PromotionOperationInput>,
		commitSha: string,
		filePaths: readonly string[],
	): Promise<Map<string, string>> {
		const operation = await this.operationAtCommit(resolved, resolveAgain, commitSha);
		return await this.readExistingFiles({ ...operation, commitSha }, filePaths);
	}

	/** Fetches the commit into the checkout when it is missing, and returns the Git operation. */
	private async operationAtCommit(
		resolved: PromotionOperationInput,
		resolveAgain: () => Promise<PromotionOperationInput>,
		commitSha: string,
	): Promise<GitOperation> {
		const input = await this.ensureCheckoutForRead(resolved, resolveAgain);
		const operation = await this.gitOperation(input);
		await this.gitService.ensureCommit({ ...operation, commitSha });
		return operation;
	}

	/** The Git operation on the checkout branch of an environment. */
	private async gitOperation(input: PromotionOperationInput): Promise<GitOperation> {
		return {
			paths: this.workingDirectory.paths(input.environmentId),
			branchName: checkoutBranchName(input.config),
			environmentId: input.environmentId,
			remoteUrl: repositoryUrl(input),
			credentials: await this.credentialsFor(input),
		};
	}

	/**
	 * Fetches the head and the baseline of a promotion review into the checkout of its
	 * environment, and returns the package at each. The Git service chooses the baseline.
	 */
	async readReviewCommits(
		environmentId: string,
		request: {
			headRef: string;
			headCommitSha: string;
			baseline: { targetBranchName: string } | { commitSha: string; targetBranchName?: string };
		},
	): Promise<{ baseline: PackageCommit; head: PackageCommit }> {
		const resolve = async () => await this.resolver.resolveForEnvironment(environmentId, 'promote');
		const input = await this.ensureCheckoutForRead(await resolve(), resolve);
		const operation = await this.gitOperation(input);
		const { baselineCommitSha } = await this.gitService.fetchReviewCommits({
			...operation,
			...request,
		});
		const atCommit = (commitSha: string): PackageCommit => ({
			commitSha,
			listFiles: async () =>
				await this.gitService.listFilesAtCommit({
					...operation,
					commitSha,
					directory: PACKAGE_SUBFOLDER,
				}),
			readFiles: async (filePaths) =>
				await this.readExistingFiles({ ...operation, commitSha }, filePaths),
			readPackage: async () => await this.readPackageAtCommit(operation, commitSha),
		});
		return { baseline: atCommit(baselineCommitSha), head: atCommit(request.headCommitSha) };
	}

	private async readExistingFiles(
		operation: Omit<Parameters<PromotionsGitService['readFilesAtCommit']>[0], 'filePaths'>,
		filePaths: readonly string[],
	): Promise<Map<string, string>> {
		const existing = await this.gitService.findPathsAtCommit({ ...operation, filePaths });
		return await this.gitService.readFilesAtCommit({
			...operation,
			filePaths: filePaths.filter((path) => existing.has(path)),
		});
	}

	/**
	 * Resolves the branch one promotion pushes to, honoring the resolved environment.
	 * When the environment creates a branch per promotion, this validates the new name
	 * and resets the checkout to the latest base, so the promotion builds on it.
	 * Otherwise the push targets the base branch, and this resets the checkout to the
	 * latest base too, because a merged review can move it. When the remote does not hold
	 * the base branch, this returns no target, and before a first push it empties the local
	 * branch. `baseCommitSha` is the base commit the checkout was reset to.
	 */
	private async prepareTargetBranch(
		input: PromotionOperationInput,
		branchName: string,
		credentials: PromotionGitCredentials,
		actor: User,
		signal: AbortSignal,
	): Promise<{ targetBranchName?: string; baseCommitSha: string } | undefined> {
		if (input.config.direction !== 'promote') return undefined;
		const checkout = {
			remoteUrl: repositoryUrl(input),
			credentials,
			paths: this.workingDirectory.paths(input.environmentId),
			branchName,
			environmentId: input.environmentId,
		};
		if (!input.config.settings.createBranchOnPromotion) {
			// Without a remote branch there is nothing to reset to. The push creates it, and a first
			// push starts from an empty branch, so nothing an earlier attempt left locally reaches it.
			if (!(await this.gitService.hasRemoteBranch(checkout))) {
				await this.gitService.prepareCheckoutForFirstPush(checkout);
				return undefined;
			}
			const { commitSha } = await this.gitService.prepareCheckoutForPromotion(checkout);
			return { baseCommitSha: commitSha };
		}
		const targetBranchName = buildPromotionBranchName(new Date());
		await this.gitService.validateBranchName(targetBranchName);
		const { commitSha } = await this.gitService.prepareCheckoutForPromotion(checkout, {
			createBaseOnEmptyRemote: {
				author: this.commitAuthor(actor),
				beforePush: () => throwIfLockLost(signal),
			},
		});
		return { targetBranchName, baseCommitSha: commitSha };
	}

	/**
	 * Refuses a promote that would write a move between projects to the branch.
	 * - A workflow that a personal project owns now is not exported, because personal projects stay
	 *   out of scope. The promote would drop it from the branch, and Apply would then delete it on
	 *   the destination.
	 * - A workflow or folder that another team project holds now would reach the branch, but Apply
	 *   refuses moves between projects, so the destination would be stuck until it moves back. Only
	 *   an item whose branch project still exists here is refused, because only it can move back.
	 */
	private async assertNoProjectMovesSinceBranch(
		input: PromotionOperationInput,
		branchName: string,
		credentials: PromotionGitCredentials,
		baseCommitSha?: string,
	): Promise<void> {
		const branch = await this.readRemotePackage(input, branchName, credentials, baseCommitSha);
		if (branch === null) return;
		const { inventory } = branch;
		if (inventory.workflows.length === 0 && inventory.folders.length === 0) return;

		const [owners, folders, existingProjects] = await Promise.all([
			this.sharedWorkflowRepository.findOwnerProjectsByWorkflowIds(
				inventory.workflows.map(({ id }) => id),
			),
			this.folderService.getFoldersByIds(inventory.folders.map(({ folder }) => folder.id)),
			this.projectRepository.findTypesByIds(inventory.projects.map(({ id }) => id)),
		]);
		const droppedWorkflows = inventory.workflows.filter(({ id }) => {
			const owner = owners.get(id);
			return owner !== undefined && owner.type !== 'team';
		});
		if (droppedWorkflows.length > 0) {
			throw new BadRequestError(
				describeWorkflowsMovedToPersonalProjects(droppedWorkflows, inventory.projects),
			);
		}

		const moves = crossProjectMoves({
			inventory,
			owners,
			folderHomes: new Map(folders.map(({ id, homeProject }) => [id, homeProject])),
			existingProjectIds: new Set(existingProjects.map(({ id }) => id)),
		});
		// An item whose branch project was deleted here can't move back, for example after a project
		// delete that transferred its workflows. It reaches the branch, and the destination can then
		// move it to match before Apply.
		const refused = {
			...moves,
			workflows: moves.workflows.filter(({ projectExists }) => projectExists),
			folders: moves.folders.filter(({ projectExists }) => projectExists),
		};
		if (refused.workflows.length > 0 || refused.folders.length > 0) {
			throw new BadRequestError(describePromotedMoves(refused));
		}
	}

	/**
	 * The whole package at the remote head, not the checkout on disk, which can be behind the
	 * remote. Git checks the import limits before it reads the files. If a package file is damaged,
	 * validation stops Promote and names the file. `null` when the branch holds nothing to check: the remote doesn't hold the branch
	 * (the push creates it), the remote is empty, or the branch has no package. Any other read
	 * failure throws, so a transient error never skips the check. With `knownHead`, a commit just
	 * fetched from the remote, it reads that commit and skips a second fetch.
	 */
	private async readRemotePackage(
		input: PromotionOperationInput,
		branchName: string,
		credentials: PromotionGitCredentials,
		knownHead?: string,
	): Promise<DerivedPackage | null> {
		const operation: GitOperation = {
			paths: this.workingDirectory.paths(input.environmentId),
			branchName,
			environmentId: input.environmentId,
			remoteUrl: repositoryUrl(input),
			credentials,
		};
		const commitSha = knownHead ?? (await this.fetchRemoteHead(operation));
		if (commitSha === null) return null;
		return await this.readPackageAtCommit(operation, commitSha);
	}

	/** Fetches the branch and returns its head, or `null` when there is no branch or commit yet. */
	private async fetchRemoteHead(
		operation: Parameters<PromotionsGitService['hasRemoteBranch']>[0],
	): Promise<string | null> {
		try {
			return (await this.gitService.listBranchTree(operation)).commitSha;
		} catch (error) {
			if (await this.gitService.hasRemoteBranch(operation)) throw error;
			return null;
		}
	}

	/**
	 * Only a project Promote runs on a project environment. The other package operations cover the
	 * whole instance, so this rejects before any export, import, or Git write.
	 */
	private assertInstanceScope(input: PromotionOperationInput, operation: string) {
		if (input.scope !== 'instance') {
			throw new BadRequestError(
				`${operation} is only available on an instance environment. Project environments are not supported yet.`,
			);
		}
	}

	private async assertTeamProject(projectId: string) {
		const project = await this.projectRepository.findOneBy({ id: projectId });
		if (!project) throw new NotFoundError('Project not found');
		if (project.type !== 'team') {
			throw new BadRequestError('Only team projects can use a promotion environment');
		}
		return project;
	}

	/** A selected workflow the branch already holds counts as updated, otherwise as added. */
	private defaultSelectionCommitMessage(
		projectName: string,
		selection: SelectivePushOptions,
		staging: PackageManifest,
		branch: ScannedBranch,
	): string {
		const onBranch = new Map((branch.state.workflows ?? []).map((w) => [w.id, w.name]));
		const exported = new Map((staging.workflows ?? []).map((w) => [w.id, w.name]));
		const pushed = selection.workflowIds.map((id) => ({ id, name: exported.get(id) ?? id }));
		const exportedFolders = new Map((staging.folders ?? []).map((f) => [f.id, f.name]));
		const exportedCredentials = new Map((staging.credentials ?? []).map((c) => [c.id, c.name]));

		return buildSelectionPromotionCommitMessage({
			projectName,
			added: pushed.filter(({ id }) => !onBranch.has(id)),
			updated: pushed.filter(({ id }) => onBranch.has(id)),
			removed: selection.deletedWorkflowIds.map((id) => ({ id, name: onBranch.get(id) ?? id })),
			folders: selection.folderIds.map((id) => ({ id, name: exportedFolders.get(id) ?? id })),
			credentials: (selection.credentialIds ?? []).map((id) => ({
				id,
				name: exportedCredentials.get(id) ?? id,
			})),
		});
	}

	/**
	 * A checkout counts as ready only when it exists and was cloned from the
	 * environment we just resolved. Another process may have changed the remote or
	 * the branch, which cannot invalidate this machine's cache.
	 */
	private async hasReadyCheckout(input: PromotionOperationInput): Promise<boolean> {
		const { repositoryFolder } = this.workingDirectory.paths(input.environmentId);
		return (
			(await this.gitService.hasCheckout(repositoryFolder)) &&
			(await this.workingDirectory.matchesDescriptor(this.descriptorFor(input)))
		);
	}

	/**
	 * Clones the branch when this main has no ready checkout. Each main keeps its own
	 * checkout, so the first operation on a main clones, whichever main ran Connect.
	 * Call it inside the environment lock. The lock is not reentrant, so this does not take it.
	 */
	private async ensureCheckout(input: PromotionOperationInput, signal: AbortSignal) {
		if (await this.hasReadyCheckout(input)) return;

		const startedAt = Date.now();
		await this.cloneResolved(input, signal);
		this.logger.info('Cloned a promotion branch on demand', {
			environmentId: input.environmentId,
			direction: input.config.direction,
			durationMs: Date.now() - startedAt,
		});
	}

	/**
	 * Read paths run without the environment lock. Only a clone writes the folder, so take
	 * the lock just for the clone. Returns the environment to read: the one read again inside
	 * the lock when this cloned, so the read matches the clone.
	 */
	private async ensureCheckoutForRead(
		input: PromotionOperationInput,
		resolveAgain: () => Promise<PromotionOperationInput>,
	): Promise<PromotionOperationInput> {
		if (await this.hasReadyCheckout(input)) return input;

		return await this.withEnvironmentLock(input, resolveAgain, async (current, signal) => {
			await this.ensureCheckout(current, signal);
			return current;
		});
	}

	private descriptorFor(input: PromotionOperationInput): PromotionCacheDescriptor {
		return buildCacheDescriptor({
			environmentId: input.environmentId,
			providerId: input.providerId,
			remote: input.remote,
			config: input.config,
		});
	}

	private checkoutIdentity(input: PromotionOperationInput) {
		return {
			environmentId: input.environmentId,
			direction: input.config.direction,
		};
	}

	/** Credentials are decrypted for one operation and never cached. */
	private async credentialsFor(input: PromotionOperationInput) {
		return await this.providersService.decryptCredentials({
			authType: input.authType,
			auth: input.encryptedAuth,
		});
	}

	/** Deletes only the projects that the user confirmed and that the import did not keep. */
	private async reconcileTeamProjects(
		actor: User,
		publicApi: PublicApiCaller,
		importedProjectIds: string[],
		confirmedProjectIds: string[],
		ctx: OperationContext = {},
	): Promise<ProjectReconciliationResult> {
		const imported = new Set(importedProjectIds);
		const confirmed = new Set(confirmedProjectIds);
		const teamProjectIds = await this.projectRepository.findTeamProjectIds();
		const removedProjectIds = teamProjectIds.filter(
			(projectId) => confirmed.has(projectId) && !imported.has(projectId),
		);

		const deletedProjectIds: string[] = [];
		for (const projectId of removedProjectIds) {
			// Read for each project: a project can get its own Apply environment while another one is deleted.
			const withOwnEnvironment = await this.resolver.findProjectIdsWithOwnEnvironment('apply');
			if (withOwnEnvironment.has(projectId)) {
				this.logger.info('Apply kept a project that got its own Apply environment', { projectId });
				continue;
			}
			await this.projectService.deleteProject(actor, projectId, { publicApi }, ctx);
			deletedProjectIds.push(projectId);
		}

		return { deletedProjectIds };
	}

	private commitAuthor(user: User): { name: string; email: string } {
		// A service account commits with the default author, as in source control.
		if (!isPerson(user)) return { name: GIT_DEFAULT_COMMIT_NAME, email: GIT_DEFAULT_COMMIT_EMAIL };

		const name =
			[user.firstName, user.lastName].filter(Boolean).join(' ') || GIT_DEFAULT_COMMIT_NAME;
		return { name, email: user.email ?? GIT_DEFAULT_COMMIT_EMAIL };
	}

	private toApplyCounts({
		importResult,
		projectReconciliation,
	}: {
		importResult: ImportResult;
		projectReconciliation: ProjectReconciliationResult;
	}): Extract<ApplyPackageResultDto, { status: 'applied' }>['counts'] {
		const tally = <S extends string>(rows: Array<{ status: S }>, statuses: readonly S[]) => {
			const counts = Object.fromEntries(statuses.map((status) => [status, 0])) as Record<S, number>;
			for (const { status } of rows) counts[status] += 1;
			return counts;
		};

		return {
			projects: {
				...tally(importResult.projects, ['created', 'updated', 'skipped'] as const),
				deleted: projectReconciliation.deletedProjectIds.length,
			},
			folders: {
				...tally(importResult.folders, ['created', 'updated', 'skipped'] as const),
				moved: importResult.folders.filter(({ moved }) => moved).length,
				renamed: importResult.folders.filter(({ renamed }) => renamed).length,
				removed: importResult.removedFolders.length,
			},
			workflows: {
				...tally(importResult.workflows, ['created', 'updated', 'skipped'] as const),
				moved: importResult.workflows.filter(({ moved }) => moved).length,
				archived: importResult.removedWorkflows.filter(({ deletion }) => deletion === 'archived')
					.length,
				deleted: importResult.removedWorkflows.filter(({ deletion }) => deletion === 'deleted')
					.length,
				// Publishing happens after writes, so failures are reported without failing the apply.
				publishing: tally(
					importResult.workflows.map(({ publishing }) => ({ status: publishing.state })),
					['published', 'unpublished', 'unchanged', 'blocked', 'failed'] as const,
				),
			},
			credentials: {
				matched: importResult.credentials.matched.length,
				stubbed: importResult.credentials.stubbed.length,
				updated: importResult.credentials.updated.length,
			},
			dataTables: {
				matched: importResult.dataTables.matched,
				created: importResult.dataTables.created,
				updated: importResult.dataTables.updated,
			},
			variables: {
				matched: importResult.variables.matched.length,
				created: importResult.variables.created.length,
				updated: importResult.variables.updated.length,
				stubbed: importResult.variables.stubbed.length,
				missing: importResult.variables.missing.length,
			},
			tags: {
				matched: importResult.tags.matched.length,
				created: importResult.tags.created.length,
				renamed: importResult.tags.renamed.length,
				reconciled: importResult.tags.reconciled.length,
				skipped: importResult.tags.skipped.length,
			},
		};
	}
}

/** Throws on any error except a missing path, so an unreadable package never looks empty. */
async function pathExists(target: string): Promise<boolean> {
	try {
		await stat(target);
		return true;
	} catch (error) {
		if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
		throw error;
	}
}

/** What a project Apply selects. The project details always come along. */
type ApplySelection = { workflowIds: string[]; folderIds: string[]; credentialIds: string[] };

/** The confirmations of a Continue. An Apply sends none. */
type InstanceApplyConfirmations = Pick<
	ContinueApplyPackageDto,
	'confirmDestructiveChanges' | 'confirmMissingDependencies'
>;

function toApplySelection(request: ApplySelectionDto | ContinueApplySelectionDto): ApplySelection {
	return {
		workflowIds: request.workflowIds ?? [],
		folderIds: request.folderIds ?? [],
		credentialIds: request.credentialIds ?? [],
	};
}

function promotedOutcome(
	observed: ObservedOperation<PromotePackageResultDto>,
): Pick<
	RelayEventMap['promotion-promoted'],
	'outcome' | 'failureKind' | 'counts' | 'openedReview' | 'confirmedMissingDependencyCount'
> {
	if (!observed.ok) return { outcome: 'failed', failureKind: observed.failureKind };
	const { result } = observed;
	if (result.status === 'preview-changed') return { outcome: 'preview_changed' };
	if (result.status === 'missing-dependencies') return { outcome: 'missing_dependencies' };
	return {
		outcome: result.warnings?.length ? 'success_with_warnings' : 'success',
		counts: result.counts,
		openedReview: !!result.review,
		confirmedMissingDependencyCount: result.missingDependencies.length,
	};
}

function appliedOutcome(
	observed: ObservedOperation<ApplyPackageResultDto>,
): Pick<
	RelayEventMap['promotion-applied'],
	| 'outcome'
	| 'failureKind'
	| 'workflowsChanged'
	| 'workflowsFailedToPublish'
	| 'foldersChanged'
	| 'projectsChanged'
	| 'confirmedMissingDependencyCount'
> {
	if (!observed.ok) return { outcome: 'failed', failureKind: observed.failureKind };
	const { result } = observed;
	if (result.status === 'blocked') return { outcome: 'blocked' };
	if (result.status === 'source-changed') return { outcome: 'source_changed' };
	if (result.status === 'preview-changed') return { outcome: 'preview_changed' };
	const { workflows, folders, projects } = result.counts;
	return {
		outcome: 'applied',
		workflowsChanged:
			workflows.created + workflows.updated + workflows.archived + workflows.deleted,
		workflowsFailedToPublish: workflows.publishing.failed,
		foldersChanged: folders.created + folders.updated + folders.removed,
		projectsChanged: projects.created + projects.updated + projects.deleted,
		confirmedMissingDependencyCount: result.missingDependencies.length,
	};
}

/** Leaves out the personal project's name: it holds the owner's email, and error text reaches the UI and telemetry. */
function describeWorkflowsMovedToPersonalProjects(
	moved: ReadonlyArray<{ id: string; name: string; projectId: string }>,
	projects: ReadonlyArray<{ id: string; name: string }>,
): string {
	const projectNames = new Map(projects.map(({ id, name }) => [id, name]));
	const items = moved.map(
		({ id, name, projectId }) =>
			`"${name}" (${id}) is in a personal project here and in team project "${projectNames.get(projectId) ?? projectId}" on the branch`,
	);
	return `A promotion does not include personal projects, so these workflows would be deleted on the destination: ${items.join('; ')}. Move them back to the team project the branch holds them in, then promote again.`;
}

/**
 * The check of a `blocked` result. Apply cannot move a workflow or folder between projects, so
 * each move of the preview becomes a conflict.
 */
function blockingCheck(
	{ movedWorkflows, movedFolders, ...check }: PromotionPreviewCheck,
	otherConflicts: PromotionBindingConflict[] = [],
): PromotionApplyCheck {
	return {
		...check,
		conflicts: [
			...check.conflicts,
			...movedWorkflows.map((move) => ({
				kind: 'workflow' as const,
				code: 'moved' as const,
				...move,
			})),
			...movedFolders.map((move) => ({ kind: 'folder' as const, code: 'moved' as const, ...move })),
			...otherConflicts,
		],
	};
}
