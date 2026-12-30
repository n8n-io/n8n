import {
	BaseRepository,
	TransactionRunner,
	chunkIds,
	isUniqueConstraintError,
	type OperationContext,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import { UnexpectedError } from '@n8n/errors';
import {
	DataSource,
	Equal,
	In,
	IsNull,
	LessThan,
	LessThanOrEqual,
	Like,
	Not,
	Or,
} from '@n8n/typeorm';
import type { QueryDeepPartialEntity } from '@n8n/typeorm/query-builder/QueryPartialEntity';

import {
	SkillSourceConnection,
	type OpaqueSourceValue,
	type SkillSourceType,
	type UnlinkedSkill,
} from '../entities/skill-source-connection.entity';
import { SkillSourceLink, type SkillSourceLinkState } from '../entities/skill-source-link.entity';

class SkillSourceTable extends BaseRepository<SkillSourceConnection> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(SkillSourceConnection, dataSource.manager, transactionRunner);
	}
}

class SkillSourceLinkTable extends BaseRepository<SkillSourceLink> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(SkillSourceLink, dataSource.manager, transactionRunner);
	}
}

/** A source in one repository, including its saved discovery root. */
export type SameSource = Pick<SkillSourceConnection, 'id' | 'projectId' | 'locator'>;

/** The source of a synced skill, and where the skill is in it. */
export type SyncedFromRow = Pick<
	SkillSourceConnection,
	'type' | 'locator' | 'projectId' | 'credentialId'
> & {
	sourceId: string;
	remoteRef: Record<string, unknown>;
};

/** An update from the source that waits for review on one link. */
export type PendingUpdate = {
	/** Null when n8n cannot parse the SKILL.md: the update is blocked and has nothing to accept. */
	content: Record<string, unknown> | null;
	contentHash: string;
	scan: Record<string, unknown>;
	revision: string;
	state: Extract<SkillSourceLinkState, 'update_available' | 'update_blocked'>;
};

export type SkillSyncSnapshot = Pick<
	SkillSourceLink,
	'sourceId' | 'baseContentHash' | 'pendingContentHash' | 'skippedContentHash'
>;

function snapshotCondition(skillId: string, read: SkillSyncSnapshot) {
	return {
		skillId,
		sourceId: read.sourceId,
		baseContentHash: read.baseContentHash,
		pendingContentHash: read.pendingContentHash ?? IsNull(),
		skippedContentHash: read.skippedContentHash ?? IsNull(),
	};
}

const clearedPending = {
	pendingContent: null,
	pendingContentHash: null,
	pendingScan: null,
	pendingRevision: null,
	state: 'up_to_date',
} as const;

/** Two sources for one identity in one scope. The partial unique indexes refuse the second. */
export class DuplicateSkillSourceError extends Error {}

/**
 * Persistence for skill sources (`skill_source`) and the links that make skills synced skills
 * (`skill_source_link`). A link has no meaning without its source, so one repository holds both.
 */
@Service()
export class SkillSourceRepository {
	private readonly sources: SkillSourceTable;

	private readonly links: SkillSourceLinkTable;

	constructor(
		dataSource: DataSource,
		private readonly transactionRunner: TransactionRunner,
	) {
		this.sources = new SkillSourceTable(dataSource, transactionRunner);
		this.links = new SkillSourceLinkTable(dataSource, transactionRunner);
	}

	/** Includes legacy repository keys and folder keys, without rewriting existing sources. */
	async findSourcesInRepository(
		repositoryKey: string,
		folderKeyPrefix: string,
		ctx: OperationContext = {},
	): Promise<SameSource[]> {
		return await this.sources.managerFor(ctx).find(SkillSourceConnection, {
			select: ['id', 'projectId', 'locator'],
			where: { identityKey: Or(Equal(repositoryKey), Like(`${folderKeyPrefix}%`)) },
		});
	}

	/**
	 * Inserts a connected source. Throws `DuplicateSkillSourceError` when its scope already has
	 * a source with the same identity, also when two connects race.
	 */
	async insertConnected(
		source: {
			id: string;
			type: SkillSourceType;
			locator: OpaqueSourceValue;
			identityKey: string;
			projectId: string | null;
			/** Null for a public source. */
			credentialId: string | null;
			createdById: string;
			/** The revision that the import read, so the first check fetches nothing if it holds. */
			probeCursor: string | null;
		},
		ctx: OperationContext = {},
	): Promise<void> {
		// `save`, not `insert`: the partial-entity type of `insert` rejects free-form JSON.
		const manager = this.sources.managerFor(ctx);
		try {
			await manager.save(
				manager.create(SkillSourceConnection, {
					...source,
					credentialRequired: source.credentialId !== null,
					status: 'connected',
					lastCheckedAt: new Date(),
					lastErrorReason: null,
				}),
			);
		} catch (error) {
			if (isUniqueConstraintError(error)) throw new DuplicateSkillSourceError();
			throw error;
		}
	}

	/** Links a skill that an import just created to its source. Nothing waits for review. */
	async insertImported(
		link: {
			skillId: string;
			sourceId: string;
			remoteRef: Record<string, unknown>;
			baseRevision: string;
			baseContentHash: string;
			skippedFiles: string[];
		},
		ctx: OperationContext = {},
	): Promise<void> {
		// `save`, not `insert`: the partial-entity type of `insert` rejects free-form JSON.
		const manager = this.links.managerFor(ctx);
		await manager.save(
			manager.create(SkillSourceLink, {
				...link,
				pendingContent: null,
				pendingContentHash: null,
				pendingScan: null,
				pendingRevision: null,
				skippedContentHash: null,
				state: 'up_to_date',
			}),
		);
	}

	async findById(id: string, ctx: OperationContext = {}): Promise<SkillSourceConnection | null> {
		return await this.sources.managerFor(ctx).findOneBy(SkillSourceConnection, { id });
	}

	/** Stores a complete discovery only while its source snapshot still holds. */
	async storeUnlinkedSkills(
		source: SkillSourceConnection,
		skills: UnlinkedSkill[],
	): Promise<boolean> {
		return await this.transactionRunner.run({}, async (ctx) => {
			const current = await this.findForDelete(source.id, ctx);
			if (
				!current ||
				current.probeCursor !== source.probeCursor ||
				current.credentialId !== source.credentialId ||
				current.projectId !== source.projectId ||
				JSON.stringify(current.unlinkedSkills) !== JSON.stringify(source.unlinkedSkills)
			)
				return false;
			const linked = new Set(
				(await this.findLinksBySource(source.id, ctx)).map(({ remoteRef }) =>
					JSON.stringify(remoteRef),
				),
			);
			await this.saveUnlinkedSkills(
				source.id,
				skills.filter(({ key }) => !linked.has(key)),
				ctx,
			);
			return true;
		});
	}

	/** Call inside the transaction that holds the source lock or creates the source. */
	async saveUnlinkedSkills(
		sourceId: string,
		skills: UnlinkedSkill[],
		ctx: OperationContext,
	): Promise<void> {
		await this.sources
			.managerFor(ctx)
			.update(SkillSourceConnection, { id: sourceId }, { unlinkedSkills: skills });
	}

	/** A removed link needs discovery even when the remote revision stays the same. */
	async invalidateSourceForSkill(skillId: string, ctx: OperationContext): Promise<void> {
		const link = await this.findLinkBySkillId(skillId, ctx);
		if (!link) return;
		// A unique cursor also invalidates a check that started with a null cursor.
		await this.sources
			.managerFor(ctx)
			.update(
				SkillSourceConnection,
				{ id: link.sourceId },
				{ probeCursor: `local-change:${generateNanoId()}` },
			);
	}

	async lockForMove(sourceId: string, ctx: OperationContext): Promise<void> {
		if (!ctx.trx) throw new UnexpectedError('Source row locks need a transaction');
		if (this.sources.manager.connection.options.type !== 'postgres') return;
		await this.sources.managerFor(ctx).findOne(SkillSourceConnection, {
			where: { id: sourceId },
			lock: { mode: 'pessimistic_write' },
		});
	}

	async moveScope(
		sourceId: string,
		projectId: string | null,
		credentialId: string | null,
		identityKey: string,
		ctx: OperationContext,
	): Promise<void> {
		try {
			await this.sources.managerFor(ctx).update(
				SkillSourceConnection,
				{ id: sourceId },
				{
					projectId,
					credentialId,
					identityKey,
					credentialRequired: credentialId !== null,
					probeCursor: null,
				},
			);
		} catch (error) {
			if (isUniqueConstraintError(error)) throw new DuplicateSkillSourceError();
			throw error;
		}
	}

	/** Replaces validated access only while the source still has the scope and credential read. */
	async replaceCredential(
		source: Pick<SkillSourceConnection, 'id' | 'projectId' | 'credentialId'>,
		credentialId: string,
	): Promise<boolean> {
		const result = await this.sources.managerFor({}).update(
			SkillSourceConnection,
			{
				id: source.id,
				projectId: source.projectId ?? IsNull(),
				credentialId: source.credentialId ?? IsNull(),
			},
			{
				credentialId,
				credentialRequired: true,
				lastErrorReason: null,
				lastCheckedAt: new Date(),
				probeCursor: null,
			},
		);
		return (result.affected ?? 0) > 0;
	}

	/** Missing folders among visible sources. No skill content is needed. */
	async findMissingLinks(
		sourceIds: string[],
	): Promise<Array<Pick<SkillSourceLink, 'sourceId' | 'skillId'>>> {
		const links: Array<Pick<SkillSourceLink, 'sourceId' | 'skillId'>> = [];
		for (const chunk of chunkIds(sourceIds)) {
			links.push(
				...(await this.links.managerFor({}).find(SkillSourceLink, {
					select: ['sourceId', 'skillId'],
					where: { sourceId: In(chunk), state: 'source_unavailable' },
				})),
			);
		}
		return links;
	}

	/** Changes folder availability without discarding an update that waits for review. */
	async setLinkAvailability(link: SkillSourceLink, missing: boolean): Promise<boolean> {
		const state = missing
			? 'source_unavailable'
			: link.pendingContentHash === null
				? 'up_to_date'
				: link.pendingScan?.verdict === 'blocked'
					? 'update_blocked'
					: 'update_available';
		const manager = this.links.managerFor({});
		const read = {
			skillId: link.skillId,
			state: link.state,
			pendingContentHash: link.pendingContentHash ?? IsNull(),
		};
		if (state === link.state) return await manager.existsBy(SkillSourceLink, read);
		const result = await manager.update(SkillSourceLink, read, { state });
		return (result.affected ?? 0) > 0;
	}

	/** Serializes source deletion with other changes to this source. */
	async findForDelete(id: string, ctx: OperationContext): Promise<SkillSourceConnection | null> {
		const manager = this.sources.managerFor(ctx);
		return await manager.findOne(SkillSourceConnection, {
			where: { id },
			...(manager.connection.options.type === 'postgres'
				? { lock: { mode: 'pessimistic_write' as const } }
				: {}),
		});
	}

	/** Deletes the source and its links. Callers can delete its skills first or keep them. */
	async deleteSource(sourceId: string, ctx: OperationContext): Promise<void> {
		await this.sources.managerFor(ctx).delete(SkillSourceConnection, { id: sourceId });
	}

	/** The source of a synced skill, in one query. Null for a skill without a source. */
	async findSyncedFrom(skillId: string, ctx: OperationContext = {}): Promise<SyncedFromRow | null> {
		const link = await this.links
			.managerFor(ctx)
			.createQueryBuilder(SkillSourceLink, 'link')
			.innerJoinAndMapOne(
				'link.source',
				SkillSourceConnection,
				'source',
				'source.id = link.sourceId',
			)
			.where('link.skillId = :skillId', { skillId })
			.getOne();
		// The entities declare no relation, so the join maps the source onto an extra property.
		const source: unknown = link && Reflect.get(link, 'source');
		if (!link || !(source instanceof SkillSourceConnection)) return null;
		return {
			sourceId: source.id,
			type: source.type,
			locator: source.locator,
			projectId: source.projectId,
			credentialId: source.credentialId,
			remoteRef: link.remoteRef,
		};
	}

	/** Whether the skill is a synced skill: a link makes it one. */
	async isLinked(skillId: string, ctx: OperationContext = {}): Promise<boolean> {
		return await this.links.managerFor(ctx).existsBy(SkillSourceLink, { skillId });
	}

	async findLinkBySkillId(
		skillId: string,
		ctx: OperationContext = {},
	): Promise<SkillSourceLink | null> {
		return await this.links.managerFor(ctx).findOneBy(SkillSourceLink, { skillId });
	}

	/**
	 * Stop syncing: the skill becomes a normal skill and keeps its versions. Answers false when
	 * the skill had no link, for example after a stop at the same time.
	 */
	async deleteLink(skillId: string, ctx: OperationContext = {}): Promise<boolean> {
		const result = await this.links.managerFor(ctx).delete(SkillSourceLink, { skillId });
		return (result.affected ?? 0) > 0;
	}

	async hasAnySource(): Promise<boolean> {
		return await this.sources.managerFor({}).exists(SkillSourceConnection);
	}

	/**
	 * Every source, the longest unchecked first, for the check task. A run that times out
	 * checks the others first next time.
	 */
	async findAllSources(): Promise<SkillSourceConnection[]> {
		const sources = await this.sources.managerFor({}).find(SkillSourceConnection);
		const time = (source: SkillSourceConnection) => source.lastCheckedAt?.getTime() ?? 0;
		return sources.sort((a, b) => time(a) - time(b));
	}

	async findLinksBySource(
		sourceId: string,
		ctx: OperationContext = {},
	): Promise<SkillSourceLink[]> {
		return await this.links.managerFor(ctx).find(SkillSourceLink, { where: { sourceId } });
	}

	/** Saved folder identities, without file content or pending updates. */
	async findInstalledSkills(sourceIds: string[]) {
		const links: Array<Pick<SkillSourceLink, 'sourceId' | 'skillId' | 'remoteRef'>> = [];
		for (const chunk of chunkIds(sourceIds)) {
			links.push(
				...(await this.links.managerFor({}).find(SkillSourceLink, {
					select: ['sourceId', 'skillId', 'remoteRef'],
					where: { sourceId: In(chunk) },
				})),
			);
		}
		return links;
	}

	/** Claims the reviewed update in the transaction that saves its next skill version. */
	async acceptPending(
		skillId: string,
		read: SkillSyncSnapshot,
		revision: string,
		ctx: OperationContext,
	): Promise<boolean> {
		if (!read.pendingContentHash) return false;
		const result = await this.links
			.managerFor(ctx)
			.update(SkillSourceLink, snapshotCondition(skillId, read), {
				...clearedPending,
				baseContentHash: read.pendingContentHash,
				baseRevision: revision,
				skippedContentHash: null,
			});
		return (result.affected ?? 0) > 0;
	}

	/**
	 * The sync state and the source of each synced skill among `skillIds`. A skill without a
	 * link is absent.
	 */
	async findSyncStates(
		skillIds: string[],
	): Promise<Map<string, { state: SkillSourceLinkState; sourceId: string }>> {
		const states = new Map<string, { state: SkillSourceLinkState; sourceId: string }>();
		for (const chunk of chunkIds(skillIds)) {
			const links = await this.links.managerFor({}).find(SkillSourceLink, {
				select: ['skillId', 'state', 'sourceId'],
				where: { skillId: In(chunk) },
			});
			for (const { skillId, state, sourceId } of links) states.set(skillId, { state, sourceId });
		}
		return states;
	}

	/** The sources in Global and in these projects, for the skills table. `all` for every source. */
	async findVisibleSourcesForGrouping(
		projectIds: string[] | 'all',
	): Promise<Array<Pick<SkillSourceConnection, 'id' | 'type' | 'locator' | 'projectId'>>> {
		const scopes =
			projectIds === 'all'
				? [{}]
				: [{ projectId: IsNull() }, ...chunkIds(projectIds).map((ids) => ({ projectId: In(ids) }))];
		const sources: Array<Pick<SkillSourceConnection, 'id' | 'type' | 'locator' | 'projectId'>> = [];
		for (const where of scopes) {
			sources.push(
				...(await this.sources.managerFor({}).find(SkillSourceConnection, {
					select: ['id', 'type', 'locator', 'projectId'],
					where,
				})),
			);
		}
		return sources;
	}

	async findVisibleSources(projectIds: string[] | 'all'): Promise<SkillSourceConnection[]> {
		const manager = this.sources.managerFor({});
		if (projectIds === 'all') {
			return await manager.find(SkillSourceConnection, { order: { createdAt: 'ASC' } });
		}
		const sources = [
			...(await manager.find(SkillSourceConnection, { where: { projectId: IsNull() } })),
		];
		for (const chunk of chunkIds(projectIds)) {
			sources.push(
				...(await manager.find(SkillSourceConnection, { where: { projectId: In(chunk) } })),
			);
		}
		return sources.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
	}

	/** The synced skills of each source, and its updates by state, in one query. */
	async countLinksBySource(
		sourceIds: string[],
	): Promise<Map<string, { skills: number; available: number; blocked: number }>> {
		const counts = new Map<string, { skills: number; available: number; blocked: number }>();
		for (const chunk of chunkIds(sourceIds)) {
			const rows = await this.links
				.managerFor({})
				.createQueryBuilder(SkillSourceLink, 'link')
				.select('link.sourceId', 'sourceId')
				.addSelect('link.state', 'state')
				.addSelect('COUNT(*)', 'count')
				.where('link.sourceId IN (:...chunk)', { chunk })
				.groupBy('link.sourceId')
				.addGroupBy('link.state')
				.getRawMany<{ sourceId: string; state: SkillSourceLinkState; count: string | number }>();
			for (const { sourceId, state, count } of rows) {
				const entry = counts.get(sourceId) ?? { skills: 0, available: 0, blocked: 0 };
				const n = Number(count);
				entry.skills += n;
				if (state === 'update_available') entry.available += n;
				if (state === 'update_blocked') entry.blocked += n;
				counts.set(sourceId, entry);
			}
		}
		return counts;
	}

	/** Synced skills of the source with an update that waits for review. */
	async countPendingUpdates(sourceId: string): Promise<number> {
		return await this.links.managerFor({}).countBy(SkillSourceLink, {
			sourceId,
			pendingContentHash: Not(IsNull()),
		});
	}

	/**
	 * Claims Check now for a source: sets `lastCheckedAt` to `now` only when the last check is
	 * older than `intervalMs`, in one conditional update. Answers false when another click or
	 * a check, also on another main, came first.
	 */
	async claimCheckNow(sourceId: string, now: Date, intervalMs: number): Promise<boolean> {
		const result = await this.sources.managerFor({}).update(
			SkillSourceConnection,
			{
				id: sourceId,
				lastCheckedAt: Or(IsNull(), LessThan(new Date(now.getTime() - intervalMs))),
			},
			{ lastCheckedAt: now },
		);
		return (result.affected ?? 0) > 0;
	}

	/**
	 * A check that did not read the source, because its access still waits after a rate limit.
	 * Only the reason changes: `lastCheckedAt` keeps the time of the last read.
	 */
	async recordDelayed(source: SkillSourceConnection): Promise<boolean> {
		const result = await this.sources.managerFor({}).update(
			SkillSourceConnection,
			{
				id: source.id,
				projectId: source.projectId ?? IsNull(),
				credentialId: source.credentialId ?? IsNull(),
				lastErrorReason: source.lastErrorReason ?? IsNull(),
			},
			{ lastErrorReason: 'rate_limited' },
		);
		return (result.affected ?? 0) > 0;
	}

	/**
	 * The result of one check of a source. `lastCheckedAt` and `lastErrorReason` change only
	 * when no check that started later wrote them first, so a slow check never hides a newer
	 * result. `probeCursor` moves only from the cursor that the check started from. When
	 * another check moved it first, the cursor is cleared instead, so the next check reads
	 * every skill again and fixes a link that the slower check could not write.
	 */
	async recordCheck(
		sourceId: string,
		result: {
			checkedAt: Date;
			readScope?: Pick<SkillSourceConnection, 'projectId' | 'credentialId'>;
			errorReason: string | null;
			/** `to` null clears the cursor, so the next check reads every skill again. */
			probeCursor?: { from: string | null; to: string | null };
			/** A result from an old credential must not overwrite its replacement. */
			credentialId?: string | null;
		},
	): Promise<boolean> {
		const manager = this.sources.managerFor({});
		const { checkedAt, errorReason, probeCursor, readScope } = result;
		const unchanged = {
			id: sourceId,
			lastCheckedAt: Or(IsNull(), LessThanOrEqual(checkedAt)),
			...(result.credentialId !== undefined
				? { credentialId: result.credentialId ?? IsNull() }
				: {}),
			...(readScope
				? {
						projectId: readScope.projectId ?? IsNull(),
						credentialId: readScope.credentialId ?? IsNull(),
					}
				: {}),
		};
		const written = await manager.update(SkillSourceConnection, unchanged, {
			lastCheckedAt: checkedAt,
			lastErrorReason: errorReason,
		});
		if ((written.affected ?? 0) === 0) return false;
		if (!probeCursor) return true;
		const moved = await manager.update(
			SkillSourceConnection,
			{ ...unchanged, probeCursor: probeCursor.from ?? IsNull() },
			{ probeCursor: probeCursor.to },
		);
		if ((moved.affected ?? 0) === 0) {
			await manager.update(SkillSourceConnection, unchanged, { probeCursor: null });
		}
		return true;
	}

	/**
	 * The source has the base content at this revision: the base moves to it, and an update
	 * that waited for review is dropped, as the source reverted it. The snapshot holds the base,
	 * pending and skipped hashes that the check read. Answers false when another action
	 * changed the link since: the check then clears the cursor, so the next one reads again.
	 */
	async moveBase(skillId: string, revision: string, read: SkillSyncSnapshot): Promise<boolean> {
		const result = await this.links
			.managerFor({})
			.update(SkillSourceLink, snapshotCondition(skillId, read), {
				baseRevision: revision,
				pendingContent: null,
				pendingContentHash: null,
				pendingScan: null,
				pendingRevision: null,
				state: 'up_to_date',
			});
		return (result.affected ?? 0) > 0;
	}

	/**
	 * Stores an update that waits for review, in place of the one that the check read
	 * in the read snapshot. Answers false, and writes nothing, when another action changed the
	 * link since, such as a check on another main: with the same content the update is
	 * reported once, and with other content the cleared cursor makes the next check read the
	 * skill again. Also false when the link is gone.
	 */
	async storePending(
		skillId: string,
		pending: PendingUpdate,
		read: SkillSyncSnapshot,
	): Promise<boolean> {
		const result = await this.links.managerFor({}).update(
			SkillSourceLink,
			snapshotCondition(skillId, read),
			// The partial-entity type of `update` rejects free-form JSON, as for `insert` above.
			{
				pendingContent: pending.content,
				pendingContentHash: pending.contentHash,
				pendingScan: pending.scan,
				pendingRevision: pending.revision,
				state: pending.state,
			} as QueryDeepPartialEntity<SkillSourceLink>,
		);
		return (result.affected ?? 0) > 0;
	}

	/** Marks the link of one skill as having an update with this content hash. For test fixtures. */
	async setPendingContentHashForFixture(
		skillId: string,
		pendingContentHash: string,
	): Promise<void> {
		await this.links
			.managerFor({})
			.update(SkillSourceLink, { skillId }, { pendingContentHash, state: 'update_available' });
	}
}
