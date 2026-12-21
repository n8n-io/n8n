import {
	promotionRunDetailsSchemas,
	type PromotionMissingDependency,
	type PromotionResourceDetail,
	type PromotionResourceDetails,
	type PromotionReviewChanges,
	type PromotionReviewDetailsRequestDto,
	type PromotionReviewOutcome,
	type PromotionReviewWarning,
	type SerializedCredential,
} from '@n8n/api-types';
import type { User } from '@n8n/db';
import { accountSummary } from '@n8n/db';
import { Service } from '@n8n/di';
import { Logger } from '@n8n/backend-common';
import { BadRequestError, NotFoundError, UserError } from '@n8n/errors';
import { hasGlobalScope } from '@n8n/permissions';

import type { PackageManifest } from '@/modules/n8n-packages/spec/manifest.schema';

import type { PromotionEnvironment } from './database/entities/promotion-environment.entity';
import type { PromotionReview } from './database/entities/promotion-review.entity';
import {
	GitLabMergeRequestClient,
	gitLabReviewHeadRef,
	parseGitLabReviewId,
} from './git-hosts/gitlab-merge-request.client';
import type { GitLabMergeRequest, MergeRequestRef } from './git-hosts/gitlab-merge-request.types';
import { PromoteDependencyCheckService } from './promote-dependency-check.service';
import {
	branchDetailSide,
	derivedCredentials,
	namedCredentialIds,
	toDetail,
	unreadableCredentialKeys,
} from './promotion-change.service';
import {
	buildPreview,
	indexProjects,
	resourceKey,
	scopeManifestToProject,
	type PreviewSide,
	type SideResource,
} from './promotion-preview';
import { PromotionReviewCommitsMissingError } from './promotion-review-commits-missing.error';
import { PromotionReviewHostResolver } from './promotion-review-host.resolver';
import { PromotionReviewInboxService } from './promotion-review-inbox.service';
import { PromotionsService } from './promotions.service';
import type { PackageCommit } from './promotions.types';

type ReviewSide = { side: PreviewSide; manifestUnreadable: boolean };

/** A stored review with the environment and the host ref that its reads need. */
type ReviewTarget = {
	review: PromotionReview;
	environment: PromotionEnvironment;
	ref: MergeRequestRef;
	headRef: string;
};

/**
 * What a promotion review changes on its target branch. Both sides are commits of the
 * review: the head holds what the review proposes, and the baseline is where it starts.
 */
@Service()
export class PromotionReviewChangesService {
	constructor(
		private readonly reviewInbox: PromotionReviewInboxService,
		private readonly hostResolver: PromotionReviewHostResolver,
		private readonly mergeRequests: GitLabMergeRequestClient,
		private readonly promotionsService: PromotionsService,
		private readonly dependencyCheck: PromoteDependencyCheckService,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('promotions');
	}

	/** Reads the head from the host, so the summary shows the review as it is now. */
	async getChanges(user: User, reviewId: string): Promise<PromotionReviewChanges> {
		const target = await this.findReview(user, reviewId);
		const mergeRequest = await this.readMergeRequest(target);
		const headCommitSha = mergeRequest.sha ?? mergeRequest.diff_refs?.head_sha;
		if (!headCommitSha) {
			throw new BadRequestError('GitLab did not report the head commit of the merge request.');
		}
		const baseline = baselineOf(target.review, mergeRequest);
		const outcome = outcomeOf(target.review, mergeRequest);
		let commits;
		try {
			commits = await this.promotionsService.readReviewCommits(target.environment.id, {
				headRef: target.headRef,
				headCommitSha,
				baseline,
			});
		} catch (error) {
			// The commits are gone from the host or in another repository. Show how the review ended.
			if (!(error instanceof PromotionReviewCommitsMissingError)) throw error;
			if (!('commitSha' in baseline)) throw error;
			return {
				baselineCommitSha: baseline.commitSha,
				headCommitSha,
				resources: [],
				dependencies: [],
				warnings: ['commitsUnavailable'],
				outcome,
				missingDependencies: [],
			};
		}
		// A project review reads the whole package too: its workflows can use credentials that the
		// directory of another project holds. One side at a time keeps one uncached package in memory.
		const base = await this.readSide(reviewId, 'baseline', commits.baseline);
		const head = sameCommit(commits) ? base : await this.readSide(reviewId, 'head', commits.head);
		const commitShas = {
			baselineCommitSha: commits.baseline.commitSha,
			headCommitSha: commits.head.commitSha,
			outcome,
		};
		const warnings: PromotionReviewWarning[] = [];
		if (base.manifestUnreadable) warnings.push('baselineManifestUnreadable');
		if (head.manifestUnreadable) warnings.push('headManifestUnreadable');
		// Without a package, every resource of the other side looks added or deleted.
		if (warnings.length > 0) {
			return { ...commitShas, resources: [], dependencies: [], warnings, missingDependencies: [] };
		}

		// Check what the branch holds before filtering credentials for the viewer.
		const missingDependencies = await this.missingDependencies(
			user,
			head.side.manifest,
			target.review,
		);
		const projectIds = reviewProjectIds(target.review, base.side.manifest, head.side.manifest);
		const baseIndex = indexProjects(base.side, projectIds);
		const headIndex = indexProjects(head.side, projectIds);
		const hiddenKeys = await unreadableCredentialKeys(
			user,
			[...new Set([...baseIndex.keys(), ...headIndex.keys()])],
			// Every key comes from an index, so no key needs the named credentials.
			{ primaryIndex: headIndex, fallbackIndex: baseIndex, branchCredentialIds: new Set() },
		);
		for (const { side } of [base, head]) {
			if (side.manifest?.credentials) {
				side.manifest = {
					...side.manifest,
					credentials: side.manifest.credentials.filter(
						({ id }) => !hiddenKeys.has(resourceKey('credential', id)),
					),
				};
			}
		}
		const { resources, dependencies } = buildPreview({
			operation: null,
			projectIds,
			base: base.side,
			desired: head.side,
		});
		return { ...commitShas, resources, dependencies, warnings, missingDependencies };
	}

	/**
	 * The dependencies that the head uses and does not hold, as the reviewer sees them on this
	 * instance now. The Promote rules place them for this user, so a dependency of a reviewed
	 * project is left out. One that this instance does not hold is left out too.
	 */
	private async missingDependencies(
		user: User,
		head: PackageManifest | null,
		review: PromotionReview,
	): Promise<PromotionMissingDependency[]> {
		if (!head) return [];
		const { missingDependencies } = await this.dependencyCheck.check({
			user,
			manifest: review.projectId ? scopeManifestToProject(head, review.projectId) : head,
			projectIds: reviewProjectIds(review, head),
			branchManifest: head,
			branchIsReviewHead: true,
		});
		return missingDependencies;
	}

	/**
	 * A commit before the first promotion has no package. A damaged file gives a warning, and the
	 * log names the file. A package over the import limits fails the call.
	 */
	private async readSide(
		reviewId: string,
		side: 'baseline' | 'head',
		commit: PackageCommit,
	): Promise<ReviewSide> {
		const readManifest = async () => {
			try {
				return { manifest: (await commit.readPackage())?.manifest ?? null, unreadable: false };
			} catch (error) {
				if (!(error instanceof UserError)) throw error;
				this.logger.warn('Could not read the package of a promotion review', {
					reviewId,
					side,
					commitSha: commit.commitSha,
					error: error.message,
				});
				return { manifest: null, unreadable: true };
			}
		};
		const [blobByPath, { manifest, unreadable }] = await Promise.all([
			commit.listFiles(),
			readManifest(),
		]);
		return {
			side: { manifest, blobByPath, ownedCredentials: true },
			manifestUnreadable: unreadable,
		};
	}

	/** Reads both sides at the commits of the summary, without the host. */
	async getDetails(
		user: User,
		reviewId: string,
		{ baselineCommitSha, headCommitSha, keys }: PromotionReviewDetailsRequestDto,
	): Promise<PromotionResourceDetails> {
		const target = await this.findReview(user, reviewId);
		const commits = await this.promotionsService.readReviewCommits(target.environment.id, {
			headRef: target.headRef,
			headCommitSha,
			baseline: { commitSha: baselineCommitSha },
		});
		// A damaged file fails the call with a 400 that names the file.
		const basePackage = await commits.baseline.readPackage();
		const headPackage = sameCommit(commits) ? basePackage : await commits.head.readPackage();
		const baseManifest = basePackage?.manifest ?? null;
		const headManifest = headPackage?.manifest ?? null;
		const projectIds = reviewProjectIds(target.review, baseManifest, headManifest);
		const baseIndex = indexProjects(
			{ manifest: baseManifest, blobByPath: new Map(), ownedCredentials: true },
			projectIds,
		);
		const headIndex = indexProjects(
			{ manifest: headManifest, blobByPath: new Map(), ownedCredentials: true },
			projectIds,
		);
		const hiddenKeys = await unreadableCredentialKeys(user, keys, {
			primaryIndex: headIndex,
			fallbackIndex: baseIndex,
			branchCredentialIds: new Set([
				...namedCredentialIds(baseManifest),
				...namedCredentialIds(headManifest),
			]),
		});
		const readableKeys = keys.filter((key) => !hiddenKeys.has(key));
		const [baseContents, headContents] = await Promise.all([
			commits.baseline.readFiles(readableKeys.flatMap((key) => baseIndex.get(key)?.path ?? [])),
			commits.head.readFiles(readableKeys.flatMap((key) => headIndex.get(key)?.path ?? [])),
		]);
		const canSeeVariableValues = hasGlobalScope(user, 'variable:list');
		const baseCredentials = derivedCredentials(basePackage);
		const headCredentials = derivedCredentials(headPackage);
		const credentialOf = (
			resource: SideResource | undefined,
			credentials: ReadonlyMap<string, SerializedCredential>,
		) => (resource?.type === 'credential' ? credentials.get(resource.id) : undefined);

		const details = readableKeys.flatMap((key): PromotionResourceDetail[] => {
			const before = baseIndex.get(key);
			const after = headIndex.get(key);
			const resource = after ?? before;
			if (!resource) return [];
			return [
				toDetail({
					key,
					type: resource.type,
					before: branchDetailSide(
						before && baseContents.get(before.path),
						credentialOf(before, baseCredentials),
					),
					after: branchDetailSide(
						after && headContents.get(after.path),
						credentialOf(after, headCredentials),
					),
					hideVariableValues: resource.type === 'variable' && !canSeeVariableValues,
				}),
			];
		});
		const missingKeys = keys.filter(
			(key) => !hiddenKeys.has(key) && !baseIndex.has(key) && !headIndex.has(key),
		);
		return { details, missingKeys, hiddenKeys: keys.filter((key) => hiddenKeys.has(key)) };
	}

	private async findReview(user: User, reviewId: string): Promise<ReviewTarget> {
		const { review } = await this.reviewInbox.findReadableReview(user, reviewId);
		const { environment, remoteReviewId } = review;
		if (!environment || !remoteReviewId) {
			throw new BadRequestError('The environment of this promotion review was deleted.');
		}
		const ref = parseGitLabReviewId(remoteReviewId);
		return { review, environment, ref, headRef: gitLabReviewHeadRef(ref) };
	}

	private async readMergeRequest({ review, environment, ref }: ReviewTarget) {
		const access = await this.hostResolver.resolveForEnvironment(environment, review.type);
		if (!access) {
			throw new BadRequestError('The environment of this promotion review no longer uses GitLab.');
		}
		const mergeRequest = await this.mergeRequests.getMergeRequest(access, ref);
		// The stored ids are not unique across hosts. Only the branch n8n pushed proves it is ours.
		if (mergeRequest.source_branch !== newestBranchName(review)) {
			throw new NotFoundError('GitLab could not find the merge request of this promotion.');
		}
		return mergeRequest;
	}
}

/**
 * An open review diffs against its merge base with the target branch, so a rebase on the host
 * does not add the commits of the target branch. After a merge, that merge base is the head
 * itself, so a merged or closed review diffs against the base that the host recorded. A review
 * that n8n closed counts as finished.
 */
/** A service account shows its name. A person without a name shows the email, else nothing. */
function displayNameOrEmail(user: User): string | null {
	const { firstName, lastName, email } = accountSummary(user);
	return [firstName, lastName].filter(Boolean).join(' ') || email;
}

function baselineOf(
	review: PromotionReview,
	mergeRequest: GitLabMergeRequest,
): { targetBranchName: string } | { commitSha: string; targetBranchName: string } {
	const isOpen = mergeRequest.state === 'opened' || mergeRequest.state === 'locked';
	if (isOpen && review.state !== 'closed') {
		return { targetBranchName: mergeRequest.target_branch };
	}
	const commitSha = mergeRequest.diff_refs?.base_sha;
	if (!commitSha) {
		throw new BadRequestError('GitLab did not report the base commit of the merge request.');
	}
	return { commitSha, targetBranchName: mergeRequest.target_branch };
}

/**
 * A merge through n8n reaches the host as its token user, so the n8n approver names the
 * person and comes first. The time stays unknown when the host omits it: n8n only knows
 * when it noticed the change, not when the host made it.
 */
function outcomeOf(
	review: PromotionReview,
	mergeRequest: GitLabMergeRequest,
): PromotionReviewOutcome | null {
	const { state, web_url: webUrl } = mergeRequest;
	// A close by n8n is final, whatever the host does later.
	if (review.state === 'closed' && !endedOnHostFirst(review, mergeRequest)) {
		return {
			state: 'closed',
			at: review.lastStateChangeAt?.toISOString() ?? null,
			by: 'n8n',
			webUrl,
		};
	}
	if (state !== 'merged' && state !== 'closed') return null;
	const hostActor =
		state === 'merged'
			? (mergeRequest.merge_user ?? mergeRequest.merged_by)?.name
			: mergeRequest.closed_by?.name;
	const hostAt = state === 'merged' ? mergeRequest.merged_at : mergeRequest.closed_at;
	const approver = state === 'merged' ? review.approvedBy : null;
	const approverName = approver ? displayNameOrEmail(approver) : null;
	return {
		state,
		at: hostAt ?? null,
		by: approverName ?? hostActor ?? null,
		webUrl,
	};
}

/** n8n records a host merge or close only after the host made it. */
function endedOnHostFirst(review: PromotionReview, mergeRequest: GitLabMergeRequest): boolean {
	const { state } = mergeRequest;
	if (state !== 'merged' && state !== 'closed') return false;
	const endedAt = state === 'merged' ? mergeRequest.merged_at : mergeRequest.closed_at;
	if (!endedAt || !review.lastStateChangeAt) return true;
	return new Date(endedAt) <= review.lastStateChangeAt;
}

function newestBranchName({ runs }: PromotionReview): string | null {
	const newest = runs.toSorted(
		(a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
	)[0];
	if (!newest) return null;
	const details = promotionRunDetailsSchemas[newest.type].safeParse(newest.details);
	return details.success ? details.data.branchName : null;
}

/**
 * A project review shows only its project. In a repository that several projects share, the
 * other projects are not the approver's to see, and the target branch can hold their newer changes.
 * A review of the whole instance spans every team project that its commits hold.
 */
function reviewProjectIds(
	review: PromotionReview,
	...manifests: Array<PackageManifest | null>
): string[] {
	return review.projectId ? [review.projectId] : projectIdsOf(...manifests);
}

function projectIdsOf(...manifests: Array<PackageManifest | null>): string[] {
	return [
		...new Set(manifests.flatMap((manifest) => manifest?.projects?.map(({ id }) => id) ?? [])),
	];
}

function sameCommit(commits: { baseline: PackageCommit; head: PackageCommit }): boolean {
	return commits.baseline.commitSha === commits.head.commitSha;
}
