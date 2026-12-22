import type { InboxCounts, PromotionReviewState } from '@n8n/api-types';
import { BaseRepository, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In, IsNull, LessThan, Not, Or } from '@n8n/typeorm';

import type { InboxSourceQuery } from '../../../inbox/inbox-source.registry';
import { PromotionReview } from '../entities/promotion-review.entity';

/** The caller supplies the id, so the review link can exist before the row does. */
export type NewPromotionReview = Pick<
	PromotionReview,
	'id' | 'environmentId' | 'projectId' | 'type' | 'remoteReviewId' | 'createdById'
>;

/** The reviews a user can read: all of them, or the reviews of some projects. */
export type PromotionReviewVisibility =
	| { scope: 'all' }
	| { scope: 'projects'; projectIds: string[] };

/** One admin's approval in progress. The time tells it apart from a later claim by the same admin. */
export type ApprovalClaim = Readonly<{ reviewId: string; approvedById: string; approvedAt: Date }>;

/** Still on the host. The open tab shows both. */
const OPEN_STATES: PromotionReviewState[] = ['open', 'changes_requested'];
const TERMINAL_STATES: PromotionReviewState[] = ['merged', 'closed'];

// The Inbox orders every source by its latest activity. A review has no updatedAt column.
const activityAt = 'COALESCE(review.lastStateChangeAt, review.createdAt)';

/**
 * Loaded only for one review. The newest run carries the branch, the commit, and the environment
 * name. The run creators decide who can approve.
 */
const DETAIL_RELATIONS = {
	environment: true,
	createdBy: true,
	approvedBy: true,
	runs: { createdBy: true, environment: true },
} as const;

@Service()
export class PromotionReviewRepository extends BaseRepository<PromotionReview> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(PromotionReview, dataSource.manager, transactionRunner);
	}

	async insertReview(
		review: NewPromotionReview,
		ctx: OperationContext = {},
	): Promise<PromotionReview> {
		return await this.managerFor(ctx).save(PromotionReview, this.create(review));
	}

	async findOpenReviews(): Promise<PromotionReview[]> {
		return await this.find({ where: { state: In(OPEN_STATES) }, relations: { environment: true } });
	}

	/** Reviews of one environment that still wait on the host. The promote gate reads these. */
	async findOpenByEnvironmentId(environmentId: string): Promise<PromotionReview[]> {
		return await this.find({
			where: { environmentId, state: In(OPEN_STATES) },
			relations: { environment: true },
			order: { createdAt: 'DESC' },
		});
	}

	/** Writes a host state only while the row is open, so a terminal row never changes. */
	async recordHostState(id: string, state: PromotionReviewState, at: Date): Promise<boolean> {
		const result = await this.update(
			{ id, state: In(OPEN_STATES) },
			{ state, lastStateChangeAt: at },
		);
		return (result.affected ?? 0) > 0;
	}

	/**
	 * Closes one review for a user. It changes a row only while the row is still on the host and
	 * has no live approval claim, so a merge in progress is never hidden. Returns whether it closed.
	 */
	async closeByUser(
		id: string,
		at: Date,
		staleBefore: Date,
		ctx: OperationContext,
	): Promise<boolean> {
		const result = await this.managerFor(ctx).update(
			PromotionReview,
			{ id, state: In(OPEN_STATES), approvedAt: Or(IsNull(), LessThan(staleBefore)) },
			{ state: 'closed', lastStateChangeAt: at },
		);
		return (result.affected ?? 0) > 0;
	}

	/**
	 * Closes the open reviews of an environment inside the change that ends them. A terminal row
	 * never changes. Returns how many reviews closed.
	 */
	async closeOpenByEnvironmentId(
		environmentId: string,
		at: Date,
		ctx: OperationContext,
	): Promise<number> {
		const result = await this.managerFor(ctx).update(
			PromotionReview,
			{ environmentId, state: In(OPEN_STATES) },
			{ state: 'closed', lastStateChangeAt: at },
		);
		return result.affected ?? 0;
	}

	/**
	 * Claims the approval of an open review for one admin. A claim older than `staleBefore`
	 * belongs to a request that stopped, so another admin can take it.
	 */
	async claimApproval(
		{ reviewId, approvedById, approvedAt }: ApprovalClaim,
		staleBefore: Date,
	): Promise<boolean> {
		const result = await this.update(
			{ id: reviewId, state: 'open', approvedAt: Or(IsNull(), LessThan(staleBefore)) },
			{ approvedById, approvedAt },
		);
		return (result.affected ?? 0) > 0;
	}

	/**
	 * Undoes a claim when the host surely did not merge. A sync can close the review in the
	 * meantime, so only a merged review keeps its approver. A newer claim stays.
	 */
	async releaseApproval({ reviewId, approvedById, approvedAt }: ApprovalClaim): Promise<void> {
		await this.update(
			{ id: reviewId, approvedById, approvedAt, state: Not('merged') },
			{ approvedById: null, approvedAt: null },
		);
	}

	async findByIdWithRelations(id: string): Promise<PromotionReview | null> {
		return await this.findOne({ where: { id }, relations: DETAIL_RELATIONS });
	}

	/** The caller returns early for a `projects` visibility without projects. */
	async findForInbox(
		{ state, limit, boundary }: InboxSourceQuery,
		visibility: PromotionReviewVisibility,
	): Promise<PromotionReview[]> {
		const query = this.createQueryBuilder('review')
			.leftJoinAndSelect('review.environment', 'environment')
			.leftJoinAndSelect('review.createdBy', 'createdBy')
			.leftJoinAndSelect('review.approvedBy', 'approvedBy')
			// A query builder skips eager relations, and a service account's name is in `details`.
			.leftJoinAndSelect('createdBy.details', 'createdByDetails')
			.leftJoinAndSelect('approvedBy.details', 'approvedByDetails')
			.where('review.state IN (:...states)', {
				states: state === 'open' ? OPEN_STATES : TERMINAL_STATES,
			})
			.orderBy(activityAt, 'DESC')
			.addOrderBy('review.id', 'ASC')
			.limit(limit);
		if (visibility.scope === 'projects') {
			query.andWhere('review.projectId IN (:...projectIds)', {
				projectIds: visibility.projectIds,
			});
		}
		if (boundary?.mode === 'afterItem') {
			query.andWhere(`(${activityAt} < :at OR (${activityAt} = :at AND review.id > :id))`, {
				at: boundary.updatedAt,
				id: boundary.id,
			});
		} else if (boundary) {
			const operator = boundary.mode === 'beforeOrAtTime' ? '<=' : '<';
			query.andWhere(`${activityAt} ${operator} :at`, { at: boundary.updatedAt });
		}
		return await query.getMany();
	}

	/** The caller returns early for a `projects` visibility without projects. */
	async countForInbox(visibility: PromotionReviewVisibility): Promise<InboxCounts> {
		// One statement, so a merge during the count cannot count a review twice.
		const query = this.createQueryBuilder('review')
			.select('review.state', 'state')
			.addSelect('COUNT(*)', 'count')
			.groupBy('review.state');
		if (visibility.scope === 'projects') {
			query.where('review.projectId IN (:...projectIds)', { projectIds: visibility.projectIds });
		}
		const rows = await query.getRawMany<{ state: PromotionReviewState; count: string | number }>();
		const total = (states: PromotionReviewState[]) =>
			rows
				.filter(({ state }) => states.includes(state))
				.reduce((sum, { count }) => sum + Number(count), 0);
		return { open: total(OPEN_STATES), closed: total(TERMINAL_STATES) };
	}
}
