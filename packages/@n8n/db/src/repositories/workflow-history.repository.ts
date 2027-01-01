import { Service } from '@n8n/di';
import { DataSource, In, IsNull, LessThan } from '@n8n/typeorm';
import type { WhereExpressionBuilder } from '@n8n/typeorm';
import { DiffMetaData, DiffRule, groupWorkflows, SKIP_RULES } from 'n8n-workflow';
import type { StoredVersionedSettings } from 'n8n-workflow';

import {
	WorkflowHistory,
	WorkflowEntity,
	WorkflowPublishedVersion,
	WorkflowPublishHistory,
} from '../entities';
import { BaseRepository } from './base-repository';
import { chunkIds } from '../utils/chunk-ids';
import { WorkflowReviewRequestWorkflow } from '../entities/workflow-review-request-workflow.ee';
import { WorkflowReviewRequest } from '../entities/workflow-review-request.ee';
import type { OperationContext } from '../services/transaction';
import { TransactionRunner } from '../services/transaction';

@Service()
export class WorkflowHistoryRepository extends BaseRepository<WorkflowHistory> {
	/** Versions deleted per statement by the history prune, so the SQLite write lock is held briefly. */
	readonly pruneBatchSize = 100;

	/** Versions read per page by the disposable compaction. */
	private readonly disposableCompactionPageSize = 1_000;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(WorkflowHistory, dataSource.manager, transactionRunner);
	}

	/** Copy each graph from the workflow saved in this transaction. Only version settings go into history. */
	async insertImportedVersions(
		versions: Array<
			Pick<
				WorkflowHistory,
				'workflowId' | 'versionId' | 'authors' | 'autosaved' | 'isDisposable'
			> & {
				settings: StoredVersionedSettings;
			}
		>,
		ctx: OperationContext,
	) {
		const manager = this.managerFor(ctx);
		const { driver } = manager.connection;
		const workflows = driver.escape(manager.connection.getMetadata(WorkflowEntity).tableName);
		const history = driver.escape(this.metadata.tableName);
		const records =
			driver.options.type === 'postgres'
				? `SELECT * FROM json_to_recordset($1::json) AS r(
					"workflowId" text, "versionId" text, authors text, autosaved boolean, "isDisposable" boolean, settings json)`
				: `SELECT json_extract(value, '$.workflowId') AS "workflowId",
					json_extract(value, '$.versionId') AS "versionId",
					json_extract(value, '$.authors') AS authors,
					json_extract(value, '$.autosaved') AS autosaved,
					json_extract(value, '$.isDisposable') AS "isDisposable",
					json_extract(value, '$.settings') AS settings
					FROM json_each(?)`;
		// If a workflow or its version is missing, the required graph columns fail the insert.
		await manager.query(
			`INSERT INTO ${history} (
				"workflowId", "versionId", authors, autosaved, "isDisposable", settings, nodes, connections, "nodeGroups"
			)
			SELECT v."workflowId", v."versionId", v.authors, v.autosaved, v."isDisposable", v.settings,
				w.nodes, w.connections, w."nodeGroups"
			FROM (${records}) v
			LEFT JOIN ${workflows} w ON w.id = v."workflowId" AND w."versionId" = v."versionId"`,
			[JSON.stringify(versions)],
		);
	}

	async insertVersion(
		version: Pick<
			WorkflowHistory,
			'authors' | 'connections' | 'nodes' | 'versionId' | 'workflowId' | 'autosaved'
		> & {
			name?: string;
			description?: string;
			nodeGroups?: WorkflowHistory['nodeGroups'];
			settings: StoredVersionedSettings;
			isDisposable?: boolean;
		},
		ctx: OperationContext,
	) {
		await this.managerFor(ctx).insert(WorkflowHistory, version);
	}

	/**
	 * The authors of the newest versions per workflow, newest first and at most
	 * `perWorkflow` each, keyed by workflow id. `authors` is the display name
	 * recorded at save time, not a user id. Workflows without a version are absent.
	 */
	async findRecentAuthorsByWorkflowIds(
		workflowIds: string[],
		perWorkflow: number,
	): Promise<Map<string, Array<{ authors: string; at: Date }>>> {
		const recent = new Map<string, Array<{ authors: string; at: Date }>>();
		if (workflowIds.length === 0 || perWorkflow <= 0) return recent;

		for (const chunk of chunkIds([...new Set(workflowIds)])) {
			const rows = await this.find({
				select: ['versionId', 'workflowId', 'authors', 'createdAt'],
				where: { workflowId: In(chunk) },
				order: { createdAt: 'DESC' },
			});
			for (const row of rows) {
				const entries = recent.get(row.workflowId) ?? [];
				if (entries.length >= perWorkflow) continue;
				entries.push({ authors: row.authors, at: row.createdAt });
				recent.set(row.workflowId, entries);
			}
		}
		return recent;
	}

	async deleteEarlierThan(date: Date) {
		return await this.delete({ createdAt: LessThan(date) });
	}

	/**
	 * The newest `limit` versions of a workflow, with only their nodes, for a
	 * caller that looks for a node as a recent version stored it.
	 */
	async findNewestVersionNodes(
		workflowId: string,
		limit: number,
	): Promise<Array<Pick<WorkflowHistory, 'versionId' | 'nodes'>>> {
		return await this.find({
			select: ['versionId', 'nodes'],
			where: { workflowId },
			order: { createdAt: 'DESC', versionId: 'DESC' },
			take: limit,
		});
	}

	/** The version-scoped settings of a version, or `null` when the version no longer exists. */
	async findVersionSettings(versionId: string): Promise<WorkflowHistory['settings'] | null> {
		const version = await this.findOne({ select: ['versionId', 'settings'], where: { versionId } });
		return version?.settings ?? null;
	}

	/** The nodes of the given versions. A version that no longer exists is absent. */
	async findNodesByVersionIds(
		versionIds: string[],
	): Promise<Array<Pick<WorkflowHistory, 'versionId' | 'nodes'>>> {
		const versions: Array<Pick<WorkflowHistory, 'versionId' | 'nodes'>> = [];
		for (const chunk of chunkIds(versionIds)) {
			versions.push(
				...(await this.find({ select: ['versionId', 'nodes'], where: { versionId: In(chunk) } })),
			);
		}
		return versions;
	}

	async findVersionSummaries(
		workflowId: string,
		versionIds: string[],
	): Promise<Array<{ versionId: string; name: string | null; createdAt: Date }>> {
		return await this.find({
			where: { workflowId, versionId: In(versionIds) },
			select: ['versionId', 'name', 'createdAt'],
			order: { createdAt: 'DESC' },
		});
	}

	/**
	 * Name and optionally describe a single version. Scoped by `workflowId` too
	 * so a version of another workflow can never be touched, and returns the
	 * affected row count so callers running inside a transaction can treat `0`
	 * as "already pruned". An omitted description leaves the column untouched.
	 */
	async updateVersionMetadata(
		{
			workflowId,
			versionId,
			name,
			description,
		}: { workflowId: string; versionId: string; name: string; description?: string | null },
		ctx: OperationContext,
	): Promise<number | undefined> {
		const result = await this.managerFor(ctx).update(
			WorkflowHistory,
			{ workflowId, versionId },
			{ name, isDisposable: false, ...(description !== undefined ? { description } : {}) },
		);
		return result.affected ?? undefined;
	}

	/**
	 * Deletes versions created before `date` that no workflow, publication, or open review uses,
	 * in batches of `pruneBatchSize`, and stops before the next batch when `signal` aborts.
	 * @param preserveNamedVersions - If true, also keeps versions with a name
	 */
	async deleteEarlierThanExceptCurrentAndActive(
		date: Date,
		preserveNamedVersions: boolean,
		signal: AbortSignal,
	): Promise<void> {
		let after: string | undefined;
		let hasMore = true;

		while (hasMore && !signal.aborted) {
			const versionIds = await this.findPrunableVersionIds(date, preserveNamedVersions, after);
			if (versionIds.length > 0 && !signal.aborted) {
				// The keep rules apply again, so a version protected after the select stays.
				const query = this.manager
					.createQueryBuilder()
					.delete()
					.from(WorkflowHistory)
					.where('versionId IN (:...versionIds)', { versionIds });
				this.wherePrunable(query, '', date, preserveNamedVersions);
				await query.execute();
			}
			hasMore = versionIds.length === this.pruneBatchSize;
			after = versionIds.at(-1);
		}
	}

	/** Reads on a read connection, so the scan of the table does not hold the SQLite write lock. */
	private async findPrunableVersionIds(
		date: Date,
		preserveNamedVersions: boolean,
		after: string | undefined,
	): Promise<string[]> {
		const query = this.manager
			.createQueryBuilder(WorkflowHistory, 'wh')
			.select('wh.versionId', 'versionId')
			.orderBy('wh.versionId', 'ASC')
			.limit(this.pruneBatchSize);
		this.wherePrunable(query, 'wh.', date, preserveNamedVersions);
		if (after !== undefined) {
			query.andWhere('wh.versionId > :after', { after });
		}
		const rows = await query.getRawMany<{ versionId: string }>();
		return rows.map((row) => row.versionId);
	}

	/** A delete builder quotes bare column names and a select builder quotes only aliased ones, hence `prefix`. */
	private wherePrunable(
		query: WhereExpressionBuilder,
		prefix: '' | 'wh.',
		date: Date,
		preserveNamedVersions: boolean,
	): void {
		query.andWhere(`${prefix}createdAt < :date`, { date });
		for (const subquery of Object.values(this.inUseVersionIdSubqueries())) {
			query.andWhere(`${prefix}versionId NOT IN (${subquery})`);
		}

		if (preserveNamedVersions) {
			query.andWhere(`(${prefix}name IS NULL OR ${prefix}isDisposable = :isDisposable)`, {
				isDisposable: true,
			});
		}
	}

	/**
	 * The ids of the versions that a workflow, a publication or an open review uses.
	 * With `scope: 'workflow'` each subquery reads only the rows of the `:workflowId` parameter.
	 */
	private inUseVersionIdSubqueries(scope: 'all' | 'workflow' = 'all') {
		const subquery = () => this.manager.createQueryBuilder().subQuery();
		const scoped = scope === 'workflow';

		const current = subquery().select('w.versionId').from(WorkflowEntity, 'w');
		if (scoped) current.where('w.id = :workflowId');

		const active = subquery()
			.select('w.activeVersionId')
			.from(WorkflowEntity, 'w')
			.where('w.activeVersionId IS NOT NULL');
		if (scoped) active.andWhere('w.id = :workflowId');

		// Published versions carry an ON DELETE RESTRICT FK; deleting one aborts the
		// whole statement, so they must be excluded like current and active versions.
		const published = subquery()
			.select('wpv.publishedVersionId')
			.from(WorkflowPublishedVersion, 'wpv');
		if (scoped) published.where('wpv.workflowId = :workflowId');

		// Versions pinned by an open review request must stay reviewable and
		// publishable-on-approval. Closed reviews don't need it.
		const openReview = subquery()
			.select('wrrw.workflowVersionId')
			.from(WorkflowReviewRequestWorkflow, 'wrrw')
			.innerJoin(WorkflowReviewRequest, 'wrr', 'wrr.id = wrrw.workflowReviewRequestId')
			.where("wrr.state = 'open'")
			.andWhere('wrrw.workflowVersionId IS NOT NULL');
		if (scoped) openReview.andWhere('wrrw.workflowId = :workflowId');

		return {
			current: current.getQuery(),
			active: active.getQuery(),
			published: published.getQuery(),
			openReview: openReview.getQuery(),
		};
	}

	/** The subqueries of the versions of the `:workflowId` parameter that the disposable compaction keeps: in use or ever published. */
	private disposableCompactionKeptVersionIdSubqueries(): string[] {
		const everPublished = this.manager
			.createQueryBuilder()
			.subQuery()
			.select('wph.versionId')
			.from(WorkflowPublishHistory, 'wph')
			.where('wph.workflowId = :workflowId')
			.andWhere('wph.versionId IS NOT NULL')
			.getQuery();
		return [...Object.values(this.inUseVersionIdSubqueries('workflow')), everPublished];
	}

	/** A name or a description protects a version only if it is not disposable. */
	private makeSkipActiveAndNamedVersionsRule(activeVersions: Set<string>) {
		return (prev: WorkflowHistory, _next: WorkflowHistory): boolean =>
			(!prev.isDisposable && (prev.name !== null || prev.description !== null)) ||
			activeVersions.has(prev.versionId);
	}

	async findWorkflowIdsWithDisposableVersions(olderThan: Date): Promise<string[]> {
		const rows = await this.manager
			.createQueryBuilder(WorkflowHistory, 'wh')
			.select('wh.workflowId', 'workflowId')
			.distinct(true)
			.where('wh.isDisposable = :isDisposable', { isDisposable: true })
			.andWhere('wh.createdAt < :olderThan', { olderThan })
			.getRawMany<{ workflowId: string }>();
		return rows.map((row) => row.workflowId);
	}

	/**
	 * Groups the versions of a workflow older than `olderThan` by `rules` and `skipRules`, keeps every
	 * version in use or ever published, and never reads the workflow content.
	 * Reads newest first in pages and carries the oldest kept version into the next page, so
	 * the result is the same as one `groupWorkflows` call on all versions.
	 */
	async compactDisposableVersions(
		workflowId: string,
		olderThan: Date,
		rules: Array<DiffRule<WorkflowHistory>>,
		skipRules: Array<DiffRule<WorkflowHistory>>,
		signal: AbortSignal,
	): Promise<{ seen: number; deleted: number }> {
		let seen = 0;
		let deleted = 0;
		let carried: WorkflowHistory | undefined;
		let cursor: Pick<WorkflowHistory, 'createdAt' | 'versionId'> | undefined;
		let hasMore = true;

		while (hasMore && !signal.aborted) {
			const pageIds = await this.findDisposableCompactionPageIds(workflowId, olderThan, cursor);
			hasMore = pageIds.length === this.disposableCompactionPageSize;
			seen += pageIds.length;
			if (pageIds.length > 0 && !signal.aborted) {
				const { versions, protectedIds } = await this.findDisposableCompactionVersions(
					workflowId,
					pageIds,
				);
				cursor = versions[0] ?? cursor;
				const { removed, remaining } = await this.groupDisposableVersions(
					carried ? [...versions, carried] : versions,
					protectedIds,
					rules,
					skipRules,
				);
				carried = remaining[0];
				deleted += await this.deleteInChunks(
					workflowId,
					removed.map((version) => version.versionId),
					signal,
				);
			}
		}
		return { seen, deleted };
	}

	/** Reads only columns stored before `nodes`, so SQLite does not read the workflow content. */
	private async findDisposableCompactionPageIds(
		workflowId: string,
		olderThan: Date,
		cursor: Pick<WorkflowHistory, 'createdAt' | 'versionId'> | undefined,
	): Promise<string[]> {
		const query = this.manager
			.createQueryBuilder(WorkflowHistory, 'wh')
			.select('wh.versionId', 'versionId')
			.where('wh.workflowId = :workflowId', { workflowId })
			.andWhere('wh.createdAt < :olderThan', { olderThan })
			.orderBy('wh.createdAt', 'DESC')
			.addOrderBy('wh.versionId', 'DESC')
			.limit(this.disposableCompactionPageSize);
		if (cursor) {
			query.andWhere(
				'(wh.createdAt < :cursorAt OR (wh.createdAt = :cursorAt AND wh.versionId < :cursorId))',
				{ cursorAt: cursor.createdAt, cursorId: cursor.versionId },
			);
		}
		const rows = await query.getRawMany<{ versionId: string }>();
		return rows.map((row) => row.versionId);
	}

	/** The versions oldest first, with empty content for the diff rules, and the ids a rule protects. */
	private async findDisposableCompactionVersions(
		workflowId: string,
		versionIds: string[],
	): Promise<{ versions: WorkflowHistory[]; protectedIds: Set<string> }> {
		const protectedChecks = this.disposableCompactionKeptVersionIdSubqueries().map(
			(subquery) => `wh.versionId IN (${subquery})`,
		);
		const { entities, raw } = await this.manager
			.createQueryBuilder(WorkflowHistory, 'wh')
			.select(['wh.versionId', 'wh.createdAt', 'wh.authors', 'wh.isDisposable'])
			.addSelect(`CASE WHEN ${protectedChecks.join(' OR ')} THEN 1 ELSE 0 END`, 'isProtected')
			.where('wh.versionId IN (:...versionIds)', { versionIds })
			.setParameter('workflowId', workflowId)
			.orderBy('wh.createdAt', 'ASC')
			.addOrderBy('wh.versionId', 'ASC')
			.getRawAndEntities<{ wh_versionId: string; isProtected: number }>();
		for (const version of entities) {
			version.nodes = [];
			version.connections = {};
		}
		const protectedIds = new Set(
			raw.filter((row) => Number(row.isProtected) === 1).map((row) => row.wh_versionId),
		);
		return { versions: entities, protectedIds };
	}

	/** Reads `settings` only when the first grouping removes a version, because SQLite stores it after `nodes`. */
	private async groupDisposableVersions(
		versions: WorkflowHistory[],
		protectedIds: Set<string>,
		rules: Array<DiffRule<WorkflowHistory>>,
		callerSkipRules: Array<DiffRule<WorkflowHistory>>,
	): Promise<{ removed: WorkflowHistory[]; remaining: WorkflowHistory[] }> {
		const skipRules: Array<DiffRule<WorkflowHistory>> = [
			(prev) => protectedIds.has(prev.versionId),
			...callerSkipRules,
		];
		let grouped = groupWorkflows<WorkflowHistory>(versions, rules, skipRules);
		if (grouped.removed.length > 0) {
			const settings = await this.find({
				select: ['versionId', 'settings'],
				where: { versionId: In(versions.map((version) => version.versionId)) },
			});
			const settingsById = new Map(settings.map((row) => [row.versionId, row.settings]));
			for (const version of versions) {
				version.settings = settingsById.get(version.versionId) ?? {};
			}
			grouped = groupWorkflows<WorkflowHistory>(versions, rules, [
				...skipRules,
				SKIP_RULES.skipDifferentVersionedSettings,
			]);
		}
		return grouped;
	}

	private async deleteInChunks(
		workflowId: string,
		versionIds: string[],
		signal: AbortSignal,
	): Promise<number> {
		let deleted = 0;
		for (
			let start = 0;
			start < versionIds.length && !signal.aborted;
			start += this.pruneBatchSize
		) {
			deleted += await this.deleteCompactedDisposableVersions(
				workflowId,
				versionIds.slice(start, start + this.pruneBatchSize),
			);
		}
		return deleted;
	}

	/** Repeats the flag and every protection, so a version named, used or published after the read stays. */
	private async deleteCompactedDisposableVersions(
		workflowId: string,
		versionIds: string[],
	): Promise<number> {
		const query = this.manager
			.createQueryBuilder()
			.delete()
			.from(WorkflowHistory)
			.where('versionId IN (:...versionIds)', { versionIds })
			.andWhere('isDisposable = :isDisposable', { isDisposable: true })
			.setParameter('workflowId', workflowId);
		for (const subquery of this.disposableCompactionKeptVersionIdSubqueries()) {
			query.andWhere(`versionId NOT IN (${subquery})`);
		}
		const { affected } = await query.execute();
		return affected ?? 0;
	}

	async getWorkflowIdsInRange(startDate: Date, endDate: Date) {
		const result = await this.manager
			.createQueryBuilder(WorkflowHistory, 'wh')
			.select('wh.workflowId', 'workflowId')
			.distinct(true)
			.where('wh.createdAt <= :endDate', {
				endDate,
			})
			.andWhere('wh.createdAt >= :startDate', {
				startDate,
			})
			.groupBy('wh.workflowId')
			.getRawMany<{ workflowId: string }>();

		return result.map((x) => x.workflowId);
	}

	/**
	 * @returns The amount of seen and deleted versions
	 */
	async pruneHistory(
		workflowId: string,
		startDate: Date,
		endDate: Date,
		rules: DiffRule[] = [],
		skipRules: DiffRule[] = [],
		metaData?: Partial<Record<keyof DiffMetaData, boolean>>,
	): Promise<{ seen: number; deleted: number }> {
		const publishedVersionSubquery = this.manager
			.createQueryBuilder()
			.subQuery()
			.select('1')
			.from(WorkflowPublishHistory, 'wph')
			.where('wph.workflowId = wh.workflowId')
			.andWhere('wph.versionId = wh.versionId')
			.getQuery();
		const { entities: workflows, raw } = await this.manager
			.createQueryBuilder(WorkflowHistory, 'wh')
			.leftJoin(WorkflowEntity, 'w', 'w.id = wh.workflowId')
			.addSelect(
				`CASE WHEN w.versionId = wh.versionId OR EXISTS ${publishedVersionSubquery} OR wh.versionId IN (${this.inUseVersionIdSubqueries().openReview}) THEN 1 ELSE 0 END`,
				'isProtected',
			)
			.where('wh.workflowId = :workflowId', { workflowId })
			.andWhere('wh.createdAt <= :endDate', {
				endDate,
			})
			.andWhere('wh.createdAt >= :startDate', {
				startDate,
			})
			.orderBy('wh.createdAt', 'ASC')
			.addOrderBy('wh.versionId', 'ASC')
			.getRawAndEntities<{ wh_versionId: string; isProtected: number }>();

		// The current version, every version that was ever published and each version of an open review stay.
		const protectedVersions = new Set(
			raw.filter((row) => Number(row.isProtected) === 1).map((row) => row.wh_versionId),
		);
		const grouped = groupWorkflows<WorkflowHistory>(
			workflows,
			rules,
			[
				this.makeSkipActiveAndNamedVersionsRule(protectedVersions),
				SKIP_RULES.skipDifferentUsers,
				...skipRules,
			],
			metaData,
		);

		// A version named by a person after the read above stays, like one named before it.
		const removedIds = In(grouped.removed.map((x) => x.versionId));
		const unnamed = await this.delete({
			versionId: removedIds,
			name: IsNull(),
			description: IsNull(),
		});
		const disposable = await this.delete({ versionId: removedIds, isDisposable: true });
		const deleted = (unnamed.affected ?? 0) + (disposable.affected ?? 0);
		return { seen: workflows.length, deleted };
	}
}
