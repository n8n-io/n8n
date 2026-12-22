import type { SkillScope } from '@n8n/api-types';
import {
	BaseRepository,
	DbLock,
	LIKE_ESCAPE_CLAUSE,
	Project,
	TransactionRunner,
	chunkIds,
	escapeLike,
	parseDbTime,
	type OperationContext,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { Brackets, DataSource, In, type EntityManager } from '@n8n/typeorm';
import { UnexpectedError } from '@n8n/errors';
import { randomUUID } from 'node:crypto';

import {
	compareSkillFilePaths,
	skillContentHash,
	type SkillContent,
} from '../../utils/skill-content-hash';
import type {
	AssistantSkillSummary,
	ResolvedSkillRow,
	SkillFileReadOptions,
	SkillTarget,
} from '../../utils/skill-content';
import { SkillFile } from '../entities/skill-file.entity';
import { SkillSourceLink } from '../entities/skill-source-link.entity';
import { SkillVersion } from '../entities/skill-version.entity';
import { Skill, type SkillSource } from '../entities/skill.entity';

/** The scope fields checked by Assistant reads. */
export type AssistantSkillAccess = Pick<Skill, 'id' | 'projectId' | 'availableToAssistant'>;

type AssistantSkillAccessRow = {
	assistantProjectId: string | null;
	assistantAvailableToAssistant: boolean | number;
};

/** Which skills one user may list: instance skills always, plus the skills of these projects. */
export type SkillVisibility = {
	projectIds: string[] | 'all';
};

/** Narrows the visible skills of `findVisiblePage` and cuts one page. */
export type SkillListFilter = {
	/** Only the skills that no source syncs. */
	withoutSource?: boolean;
	scope?: SkillScope;
	/** The skills of this project. */
	projectId?: string;
	/** What an agent of this project may attach: instance skills and the project's skills. */
	attachableToProjectId?: string;
	/** The skills an agent uses. */
	usedBySkillIds?: string[];
	createdById?: string;
	/** Restrict results to these connected sources. An empty array matches nothing. */
	sourceIds?: string[];
	/** Sources whose labels match the search, in addition to skill names and descriptions. */
	searchSourceIds?: string[];
	search?: string;
	availableToMCP?: boolean;
	/** Most recently changed first when absent. */
	sort?: SkillListSort;
	skip: number;
	take?: number;
};

/** The part of `SkillListFilter` that decides which skills match, without the page. */
export type SkillMatchFilter = Omit<SkillListFilter, 'skip' | 'take'>;

/** Name sorts by the latest version, without case. */
export type SkillListSort = { by: 'name' | 'updatedAt'; order: 'ASC' | 'DESC' };

/** The matching skills of one source, or of no source when `sourceId` is null. */
export type SkillGroupSize = {
	sourceId: string | null;
	count: number;
	/** Epoch milliseconds. Use it to order groups. */
	firstUpdatedAt: number;
	/** Epoch milliseconds. Use it to order groups. */
	lastUpdatedAt: number;
};

/** Latest version of a skill without its content. */
export type SkillSummary = { name: string; description: string; version: number };

class SkillTable extends BaseRepository<Skill> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(Skill, dataSource.manager, transactionRunner);
	}
}

/** Persistence for skills, their versions and their files. */
@Service()
export class SkillRepository {
	private readonly table: SkillTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new SkillTable(dataSource, transactionRunner);
	}

	/**
	 * One page of the skills the user may see, newest change first unless `sort` says
	 * otherwise, and the count of all matches. The filters, the search, the sort and the page
	 * cut run in the query, so the read grows with the page, not with the skills on the
	 * instance. The search matches the name or the description of the latest version.
	 * Without `take` every match is returned.
	 */
	async findVisiblePage(
		visibility: SkillVisibility,
		filter: SkillListFilter,
		ctx: OperationContext = {},
	): Promise<{ skills: Skill[]; count: number }> {
		const query = this.filteredQuery(visibility, filter, ctx);
		if (!query) return { skills: [], count: 0 };
		const order = filter.sort?.order ?? 'DESC';
		query.orderBy(filter.sort?.by === 'name' ? 'LOWER(latest.name)' : 'skill.updatedAt', order);
		// The id breaks ties, so a skill never shows on two pages or on none.
		query.addOrderBy('skill.id', 'ASC').offset(filter.skip);
		if (filter.take !== undefined) query.limit(filter.take);
		const [skills, count] = await query.getManyAndCount();
		return { skills, count };
	}

	/**
	 * One slice of the visible skills that match the filter, in the order of `findVisiblePage`,
	 * without the count. Used for local skills after the source groups.
	 */
	async findVisibleSlice(
		visibility: SkillVisibility,
		filter: SkillListFilter,
		ctx: OperationContext = {},
	): Promise<Skill[]> {
		const query = this.filteredQuery(visibility, filter, ctx);
		if (!query) return [];
		const order = filter.sort?.order ?? 'DESC';
		query.orderBy(filter.sort?.by === 'name' ? 'LOWER(latest.name)' : 'skill.updatedAt', order);
		query.addOrderBy('skill.id', 'ASC').offset(filter.skip);
		if (filter.take !== undefined) query.limit(filter.take);
		return await query.getMany();
	}

	/** Read the page slice across its open source groups. */
	async findVisibleSourceSkills(
		visibility: SkillVisibility,
		filter: SkillMatchFilter,
		sourceIds: string[],
		slice: { skip: number; take: number },
	): Promise<Skill[]> {
		const skills: Skill[] = [];
		let skip = slice.skip;
		for (const ids of chunkIds(sourceIds)) {
			const remaining = slice.take - skills.length;
			if (remaining <= 0) break;
			const query = this.filteredQuery(visibility, filter, {});
			if (!query) return [];
			const sourceOrder = ids.map(
				(_, index) => `WHEN pageLink.sourceId = :source${index} THEN ${index}`,
			);
			const rows = await query
				.innerJoin(SkillSourceLink, 'pageLink', 'pageLink.skillId = skill.id')
				.andWhere('pageLink.sourceId IN (:...sourceIds)', { sourceIds: ids })
				.orderBy(`CASE ${sourceOrder.join(' ')} END`, 'ASC')
				.setParameters(Object.fromEntries(ids.map((id, index) => [`source${index}`, id])))
				.addOrderBy(
					filter.sort?.by === 'name' ? 'LOWER(latest.name)' : 'skill.updatedAt',
					filter.sort?.order ?? 'DESC',
				)
				.addOrderBy('skill.id', 'ASC')
				.offset(skip)
				.limit(remaining)
				.getMany();
			skills.push(...rows);
			skip = 0;
		}
		return skills;
	}

	/**
	 * Matching group sizes, with the first and the last update of each group in epoch
	 * milliseconds. Local skills have `sourceId` null. The service orders the groups.
	 */
	async findSourceGroupSizes(
		visibility: SkillVisibility,
		filter: SkillMatchFilter,
		ctx: OperationContext = {},
	): Promise<SkillGroupSize[]> {
		const query = this.filteredQuery(visibility, filter, ctx);
		if (!query) return [];
		const rows = await query
			.leftJoin(SkillSourceLink, 'groupLink', 'groupLink.skillId = skill.id')
			.select('groupLink.sourceId', 'sourceId')
			.addSelect('COUNT(*)', 'count')
			.addSelect('MIN(skill.updatedAt)', 'firstUpdatedAt')
			.addSelect('MAX(skill.updatedAt)', 'lastUpdatedAt')
			.groupBy('groupLink.sourceId')
			.getRawMany<{
				sourceId: string | null;
				count: string | number;
				firstUpdatedAt: Date | string;
				lastUpdatedAt: Date | string;
			}>();
		return rows.map((row) => ({
			sourceId: row.sourceId ?? null,
			count: Number(row.count),
			firstUpdatedAt: parseDbTime(row.firstUpdatedAt).getTime(),
			lastUpdatedAt: parseDbTime(row.lastUpdatedAt).getTime(),
		}));
	}

	/** The visible skills that match the filter, without an order or a page cut. */
	private filteredQuery(
		visibility: SkillVisibility,
		filter: SkillMatchFilter,
		ctx: OperationContext,
	) {
		const query = this.visibleQuery(visibility, filter, ctx);
		if (!query) return null;
		if (filter.projectId !== undefined) {
			query.andWhere('skill.projectId = :filterProjectId', { filterProjectId: filter.projectId });
		}
		if (filter.usedBySkillIds) {
			// An agent that uses no skill matches none.
			if (filter.usedBySkillIds.length === 0) return null;
			query.andWhere('skill.id IN (:...usedSkillIds)', { usedSkillIds: filter.usedBySkillIds });
		}

		if (filter.withoutSource) {
			query
				.leftJoin(SkillSourceLink, 'noSourceLink', 'noSourceLink.skillId = skill.id')
				.andWhere('noSourceLink.skillId IS NULL');
		}
		if (filter.createdById !== undefined) {
			query.andWhere('skill.createdById = :createdById', { createdById: filter.createdById });
		}
		if (filter.sourceIds || filter.searchSourceIds?.length) {
			query.leftJoin(SkillSourceLink, 'filterSourceLink', 'filterSourceLink.skillId = skill.id');
		}
		if (filter.sourceIds) {
			if (filter.sourceIds.length === 0) return null;
			query.andWhere('filterSourceLink.sourceId IN (:...filterSourceIds)', {
				filterSourceIds: filter.sourceIds,
			});
		}
		if (filter.availableToMCP !== undefined) {
			query.andWhere('skill.availableToMCP = :availableToMCP', {
				availableToMCP: filter.availableToMCP,
			});
		}
		if (filter.search || filter.sort?.by === 'name') {
			query.innerJoin(SkillVersion, 'latest', 'latest.skillId = skill.id').andWhere((qb) => {
				const highest = qb
					.subQuery()
					.select('MAX(later.version)')
					.from(SkillVersion, 'later')
					.where('later.skillId = skill.id')
					.getQuery();
				return `latest.version = ${highest}`;
			});
		}
		if (filter.search) {
			query.andWhere(
				new Brackets((qb) => {
					qb.where(`LOWER(latest.name) LIKE :search ${LIKE_ESCAPE_CLAUSE}`).orWhere(
						`LOWER(latest.description) LIKE :search ${LIKE_ESCAPE_CLAUSE}`,
					);
					if (filter.searchSourceIds?.length) {
						qb.orWhere('filterSourceLink.sourceId IN (:...searchSourceIds)', {
							searchSourceIds: filter.searchSourceIds,
						});
					}
				}),
				{ search: `%${escapeLike(filter.search.toLowerCase())}%` },
			);
		}
		return query;
	}

	/** The distinct creators of the skills the user may see, for the creator filter. */
	async findVisibleCreatorIds(
		visibility: SkillVisibility,
		ctx: OperationContext = {},
	): Promise<string[]> {
		const query = this.visibleQuery(visibility, {}, ctx);
		if (!query) return [];
		const rows = await query
			.andWhere('skill.createdById IS NOT NULL')
			.select('skill.createdById', 'createdById')
			.distinct(true)
			.getRawMany<{ createdById: string }>();
		return rows.map((row) => row.createdById);
	}

	/** The skills `visibility` allows, narrowed by scope or by the agent that attaches them. */
	private visibleQuery(
		visibility: SkillVisibility,
		filter: Pick<SkillListFilter, 'scope' | 'attachableToProjectId'>,
		ctx: OperationContext,
	) {
		const manager = this.table.managerFor(ctx);
		const { projectIds } = visibility;
		const branches: string[] = [];
		if (!filter.scope || filter.scope === 'instance') {
			branches.push('skill.projectId IS NULL');
		}
		const { attachableToProjectId } = filter;
		if (attachableToProjectId !== undefined) {
			if (projectIds === 'all' || projectIds.includes(attachableToProjectId)) {
				branches.push('skill.projectId = :attachProjectId');
			}
		} else if (!filter.scope || filter.scope === 'project') {
			if (projectIds === 'all') branches.push('skill.projectId IS NOT NULL');
			else if (projectIds.length > 0) branches.push('skill.projectId IN (:...projectIds)');
		}
		if (branches.length === 0) return null;

		return manager
			.createQueryBuilder(Skill, 'skill')
			.where(new Brackets((qb) => branches.forEach((branch) => qb.orWhere(`(${branch})`))))
			.setParameters({
				projectIds,
				...(attachableToProjectId !== undefined && { attachProjectId: attachableToProjectId }),
			});
	}

	async findAssistantSkillSummaries(projectId: string | null): Promise<AssistantSkillSummary[]> {
		return await assistantVersionsQuery(this.table.manager, projectId)
			.select('skill.id', 'id')
			.addSelect('skill.projectId', 'projectId')
			.addSelect('version.id', 'versionId')
			.addSelect('version.version', 'version')
			.addSelect('version.name', 'name')
			.addSelect('version.description', 'description')
			.orderBy('skill.id', 'ASC')
			.getRawMany<AssistantSkillSummary>();
	}

	/** Reads instructions and reference names without reference bodies. */
	async findAssistantSkill(
		skillId: string,
		projectId: string | null,
		versionId?: string,
	): Promise<{
		skill: AssistantSkillAccess;
		version: SkillVersion;
		files: Array<{ path: string }>;
	} | null> {
		const {
			entities: [version],
			raw: [scope],
		} = await assistantVersionsQuery(this.table.manager, projectId, versionId)
			.andWhere('skill.id = :skillId', { skillId })
			.addSelect('skill.projectId', 'assistantProjectId')
			.addSelect('skill.availableToAssistant', 'assistantAvailableToAssistant')
			.getRawAndEntities<AssistantSkillAccessRow>();
		if (!version || !scope) return null;
		const skill: AssistantSkillAccess = {
			id: skillId,
			projectId: scope.assistantProjectId,
			availableToAssistant: Boolean(scope.assistantAvailableToAssistant),
		};
		const files = await this.table.manager.find(SkillFile, {
			where: { skillVersionId: version.id, isBinary: false },
			select: { path: true },
		});
		files.sort((left, right) => compareSkillFilePaths(left.path, right.path));
		return { skill, version, files: files.map(({ path }) => ({ path })) };
	}

	async findAssistantSkillFile(
		skillId: string,
		projectId: string | null,
		versionId: string,
		path: string,
	): Promise<{ skill: AssistantSkillAccess; file: SkillFile } | null> {
		const {
			entities: [file],
			raw: [scope],
		} = await this.table.manager
			.createQueryBuilder(SkillFile, 'file')
			.innerJoin(SkillVersion, 'version', 'version.id = file.skillVersionId')
			.innerJoin(Skill, 'skill', 'skill.id = version.skillId')
			.where('version.id = :versionId AND skill.id = :skillId', { versionId, skillId })
			.andWhere('file.path = :path', { path })
			.andWhere('file.isBinary = :isBinary', { isBinary: false })
			.andWhere('skill.availableToAssistant = :enabled', { enabled: true })
			.andWhere('(skill.projectId IS NULL OR skill.projectId = :projectId)', { projectId })
			.addSelect('skill.projectId', 'assistantProjectId')
			.addSelect('skill.availableToAssistant', 'assistantAvailableToAssistant')
			.getRawAndEntities<AssistantSkillAccessRow>();
		if (!file || !scope) return null;
		return {
			skill: {
				id: skillId,
				projectId: scope.assistantProjectId,
				availableToAssistant: Boolean(scope.assistantAvailableToAssistant),
			},
			file,
		};
	}

	async setAssistantAvailability(
		skillId: string,
		available: boolean,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.managerFor(ctx).update(Skill, skillId, { availableToAssistant: available });
	}

	async findByIds(ids: string[], ctx: OperationContext = {}): Promise<Skill[]> {
		const manager = this.table.managerFor(ctx);
		return await inChunks(
			ids,
			async (chunk) => await manager.find(Skill, { where: { id: In(chunk) } }),
		);
	}

	/** The highest version of each skill, keyed by skill id. A following ref reads it. */
	async findLatestSaved(
		skillIds: string[],
		ctx: OperationContext = {},
		options: SkillFileReadOptions = {},
	): Promise<Map<string, ResolvedSkillRow>> {
		const manager = this.table.managerFor(ctx);
		const versions = await inChunks(
			skillIds,
			async (chunk) => await latestVersionsQuery(manager, chunk).getMany(),
		);
		return await this.resolveBySkill(versions, ctx, options);
	}

	/** Name, description and number of the latest version, without its content. */
	async findLatestSummaries(
		skillIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, SkillSummary>> {
		const manager = this.table.managerFor(ctx);
		const versions = await inChunks(
			skillIds,
			async (chunk) =>
				await latestVersionsQuery(manager, chunk)
					.select(['version.skillId', 'version.name', 'version.description', 'version.version'])
					.getMany(),
		);
		return new Map(
			versions.map((v) => [
				v.skillId,
				{ name: v.name, description: v.description, version: v.version },
			]),
		);
	}

	/** The id of the latest version of each skill, keyed by skill id, without its content. */
	async findLatestVersionIds(
		skillIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, string>> {
		const manager = this.table.managerFor(ctx);
		const versions = await inChunks(
			skillIds,
			async (chunk) =>
				await latestVersionsQuery(manager, chunk)
					.select(['version.id', 'version.skillId'])
					.getMany(),
		);
		return new Map(versions.map((version) => [version.skillId, version.id]));
	}

	/** One file of the latest version of a skill, with the name of that version. */
	async findLatestFile(
		skillId: string,
		path: string,
	): Promise<{ name: string; file: SkillFile } | null> {
		const { manager } = this.table;
		const [version] = await latestVersionsQuery(manager, [skillId])
			.select(['version.id', 'version.skillId', 'version.name'])
			.getMany();
		if (!version) return null;
		const file = await manager.findOne(SkillFile, {
			where: { skillVersionId: version.id, path },
		});
		return file ? { name: version.name, file } : null;
	}

	/**
	 * The name of the latest version of every skill in one target: the same project or the
	 * instance. For the name check.
	 */
	async findLatestNamesInTarget(
		target: SkillTarget,
		ctx: OperationContext = {},
	): Promise<Array<{ skillId: string; name: string }>> {
		const query = highestVersionsQuery(this.table.managerFor(ctx))
			.innerJoin(Skill, 'skill', 'skill.id = version.skillId')
			.select(['version.skillId', 'version.name']);
		if (target.projectId) {
			query.andWhere('skill.projectId = :projectId', { projectId: target.projectId });
		} else {
			query.andWhere('skill.projectId IS NULL');
		}
		const versions = await query.getMany();
		return versions.map(({ skillId, name }) => ({ skillId, name }));
	}

	/** Version rows by id, keyed by version id. A pinned ref reads them. */
	async findVersionsByIds(
		versionIds: string[],
		ctx: OperationContext = {},
		options: SkillFileReadOptions = {},
	): Promise<Map<string, ResolvedSkillRow>> {
		if (versionIds.length === 0) return new Map();
		const manager = this.table.managerFor(ctx);
		const versions = await inChunks(
			versionIds,
			async (ids) => await manager.find(SkillVersion, { where: { id: In(ids) } }),
		);
		const rows = await this.resolve(versions, ctx, options);
		return new Map(rows.map((row) => [row.version.id, row]));
	}

	/** Match retained identities, or native UUIDs on a return transfer, within one Skill. */
	async findImportSnapshots(
		skillId: string,
		originVersionIds: string[],
		ctx: OperationContext = {},
	): Promise<Array<Pick<SkillVersion, 'id' | 'originVersionId' | 'version' | 'contentHash'>>> {
		return await inChunks(
			originVersionIds,
			async (ids) =>
				await this.table
					.managerFor(ctx)
					.createQueryBuilder(SkillVersion, 'snapshot')
					.select([
						'snapshot.id',
						'snapshot.originVersionId',
						'snapshot.version',
						'snapshot.contentHash',
					])
					.where('snapshot.skillId = :skillId', { skillId })
					.andWhere('COALESCE(snapshot.originVersionId, snapshot.id) IN (:...ids)', { ids })
					.getMany(),
		);
	}

	/** The next version number of a skill: the highest version plus one, or 1. */
	async nextVersionNumber(skillId: string, ctx: OperationContext = {}): Promise<number> {
		const latest = await this.table.managerFor(ctx).findOne(SkillVersion, {
			select: ['version'],
			where: { skillId },
			order: { version: 'DESC' },
		});
		return (latest?.version ?? 0) + 1;
	}

	/** Inserts the skill with its v1 and returns the id of that version. */
	async createSkill(
		skill: {
			id: string;
			target: SkillTarget;
			source: SkillSource;
			createdById: string | null;
			/** The source revision of a synced skill, such as a commit SHA. */
			sourceRevision?: string | null;
		},
		content: SkillContent,
		ctx: OperationContext = {},
		metadata?: Pick<SkillVersion, 'originVersionId' | 'versionNote'>,
	): Promise<string> {
		return await this.table.runInTransaction(ctx, async (manager) => {
			await manager.insert(Skill, {
				id: skill.id,
				projectId: skill.target.projectId,
				source: skill.source,
				createdById: skill.createdById,
			});
			const { id, createdById, sourceRevision = null } = skill;
			return await insertVersion(manager, id, 1, content, createdById, sourceRevision, metadata);
		});
	}

	/** Inserts the next version with its files and returns its id. The skill moves up the list. */
	async insertSavedVersion(
		skillId: string,
		version: number,
		content: SkillContent,
		createdById: string | null,
		ctx: OperationContext = {},
		sourceRevision: string | null = null,
		metadata?: Pick<SkillVersion, 'originVersionId' | 'versionNote'>,
	): Promise<string> {
		return await this.table.runInTransaction(ctx, async (manager) => {
			const id = await insertVersion(
				manager,
				skillId,
				version,
				content,
				createdById,
				sourceRevision,
				metadata,
			);
			await manager.update(Skill, { id: skillId }, { updatedAt: new Date() });
			return id;
		});
	}

	/** The skill and number of each version, keyed by version id, without its content. */
	async findVersionRefs(
		versionIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, { skillId: string; version: number }>> {
		const manager = this.table.managerFor(ctx);
		const versions = await inChunks(
			versionIds,
			async (chunk) =>
				await manager.find(SkillVersion, {
					select: ['id', 'skillId', 'version'],
					where: { id: In(chunk) },
				}),
		);
		return new Map(versions.map(({ id, skillId, version }) => [id, { skillId, version }]));
	}

	/** Every version of a skill, newest first, without its content. */
	async findVersionList(
		skillId: string,
		ctx: OperationContext = {},
	): Promise<
		Array<Pick<SkillVersion, 'id' | 'version' | 'createdById' | 'createdAt' | 'versionNote'>>
	> {
		return await this.table.managerFor(ctx).find(SkillVersion, {
			select: ['id', 'version', 'createdById', 'createdAt', 'versionNote'],
			where: { skillId },
			order: { version: 'DESC' },
		});
	}

	/** One version of a skill by its number, with its files. */
	async findVersionByNumber(
		skillId: string,
		version: number,
		ctx: OperationContext = {},
	): Promise<ResolvedSkillRow | undefined> {
		const row = await this.table
			.managerFor(ctx)
			.findOne(SkillVersion, { where: { skillId, version } });
		if (!row) return undefined;
		const [resolved] = await this.resolve([row], ctx);
		return resolved;
	}

	/** Moves a skill to a project or the instance. */
	async updateTarget(skillId: string, target: SkillTarget, ctx: OperationContext = {}) {
		await this.table.managerFor(ctx).update(
			Skill,
			{ id: skillId },
			{
				projectId: target.projectId,
				updatedAt: new Date(),
			},
		);
	}

	async updateAvailableToMCP(
		skillId: string,
		availableToMCP: boolean,
		ctx: OperationContext = {},
	): Promise<void> {
		await this.table.managerFor(ctx).update(Skill, { id: skillId }, { availableToMCP });
	}

	/** Name and type of each project, keyed by project id. A missing project is absent. */
	async findProjects(
		projectIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, Pick<Project, 'name' | 'type' | 'icon'>>> {
		const manager = this.table.managerFor(ctx);
		const projects = await inChunks(
			projectIds,
			async (chunk) =>
				await manager.find(Project, {
					where: { id: In(chunk) },
					select: ['id', 'name', 'type', 'icon'],
				}),
		);
		return new Map(
			projects.map((project) => [
				project.id,
				{ name: project.name, type: project.type, icon: project.icon },
			]),
		);
	}

	/** Skill IDs in the selected projects, in a fixed order. */
	async findIdsInProjects(projectIds: string[]): Promise<string[]> {
		if (projectIds.length === 0) return [];
		const rows = await this.table.find({
			select: ['id'],
			where: { projectId: In(projectIds) },
			order: { id: 'ASC' },
		});
		return rows.map(({ id }) => id);
	}

	/** Ids of every skill, optionally of one source, in id order. For test fixtures. */
	async findAllIds(filter: { source?: SkillSource } = {}): Promise<string[]> {
		const skills = await this.table.find({ select: ['id'], where: filter, order: { id: 'ASC' } });
		return skills.map((skill) => skill.id);
	}

	/** Every row of the skill tables, in a fixed order. For test fixtures. */
	async findAllRows(): Promise<[Skill[], SkillVersion[], SkillFile[]]> {
		const { manager } = this.table;
		return await Promise.all([
			manager.find(Skill, { order: { id: 'ASC' } }),
			manager.find(SkillVersion, { order: { id: 'ASC' } }),
			manager.find(SkillFile, { order: { skillVersionId: 'ASC', path: 'ASC' } }),
		]);
	}

	/** Deletes every skill, with the same cascades as `deleteSkill`. For test fixtures. */
	async deleteAll(): Promise<void> {
		await this.table.manager.delete(Skill, {});
	}

	/**
	 * Deletes the skill. Its versions, files, dependency rows and pins go by cascade,
	 * so callers check usage first.
	 */
	async deleteSkill(skillId: string, ctx: OperationContext = {}): Promise<void> {
		await this.table.managerFor(ctx).delete(Skill, { id: skillId });
	}

	/**
	 * Holds the skill rows for writing until the transaction ends, so a save and a publish
	 * that pins the same skill run one after the other. See `lockForPublish`.
	 */
	async lockForEdit(skillIds: string[], ctx: OperationContext = {}): Promise<void> {
		await this.lock(skillIds, 'pessimistic_write', ctx);
	}

	/** Serialize name checks and writes. Take all existing skill row locks before this lock. */
	async lockNames(ctx: OperationContext): Promise<void> {
		if (!ctx.trx) throw new UnexpectedError('Skill name locks need a transaction');
		// SQLite serializes write transactions. PostgreSQL needs a lock without a schema change.
		if (this.table.manager.connection.options.type !== 'postgres') return;
		await this.table
			.managerFor(ctx)
			.query('SELECT pg_advisory_xact_lock($1)', [DbLock.SKILL_NAMES]);
	}

	/** Shared lock: publishes run side by side, a save waits for them. */
	async lockForPublish(skillIds: string[], ctx: OperationContext = {}): Promise<void> {
		await this.lock(skillIds, 'pessimistic_read', ctx);
	}

	private async lock(
		skillIds: string[],
		mode: 'pessimistic_write' | 'pessimistic_read',
		ctx: OperationContext,
	): Promise<void> {
		if (!ctx.trx) throw new UnexpectedError('Skill row locks need a transaction');
		// SQLite allows one write transaction at a time, so the rows cannot change under us.
		if (skillIds.length === 0 || this.table.manager.connection.options.type !== 'postgres') return;
		await this.table.managerFor(ctx).find(Skill, {
			select: ['id'],
			where: { id: In(unique(skillIds)) },
			// Attaches, publishes, and source deletes can lock overlapping sets of skills.
			order: { id: 'ASC' },
			lock: { mode },
		});
	}

	private async resolveBySkill(
		versions: SkillVersion[],
		ctx: OperationContext,
		options: SkillFileReadOptions,
	): Promise<Map<string, ResolvedSkillRow>> {
		const rows = await this.resolve(versions, ctx, options);
		return new Map(rows.map((row) => [row.skill.id, row]));
	}

	/** Adds the skill and the files, sorted by path, to each version row. */
	private async resolve(
		versions: SkillVersion[],
		ctx: OperationContext,
		{ textOnly = false }: SkillFileReadOptions = {},
	): Promise<ResolvedSkillRow[]> {
		if (versions.length === 0) return [];
		const manager = this.table.managerFor(ctx);
		const skills = await this.findByIds(
			versions.map((version) => version.skillId),
			ctx,
		);
		const files = await inChunks(
			versions.map((version) => version.id),
			async (chunk) =>
				await manager.find(SkillFile, {
					where: { skillVersionId: In(chunk), ...(textOnly ? { isBinary: false } : {}) },
				}),
		);
		const skillById = new Map(skills.map((skill) => [skill.id, skill]));
		const filesByVersion = new Map<string, SkillFile[]>();
		for (const file of files.sort((a, b) => compareSkillFilePaths(a.path, b.path))) {
			filesByVersion.set(file.skillVersionId, [
				...(filesByVersion.get(file.skillVersionId) ?? []),
				file,
			]);
		}
		return versions.flatMap((version) => {
			const skill = skillById.get(version.skillId);
			return skill ? [{ skill, version, files: filesByVersion.get(version.id) ?? [] }] : [];
		});
	}
}

function unique(values: string[]): string[] {
	return [...new Set(values)];
}

/** Runs `read` over the distinct ids in chunks that stay under the bind limit. */
async function inChunks<T>(ids: string[], read: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
	const results: T[] = [];
	for (const chunk of chunkIds(unique(ids))) results.push(...(await read(chunk)));
	return results;
}

/** The version rows that have the highest number of their skill. */
function highestVersionsQuery(manager: EntityManager) {
	return manager.createQueryBuilder(SkillVersion, 'version').where((qb) => {
		const highest = qb
			.subQuery()
			.select('MAX(later.version)')
			.from(SkillVersion, 'later')
			.where('later.skillId = version.skillId')
			.getQuery();
		return `version.version = ${highest}`;
	});
}

/** The version rows of these skills that have the highest number of their skill. */
function latestVersionsQuery(manager: EntityManager, skillIds: string[]) {
	return highestVersionsQuery(manager).andWhere('version.skillId IN (:...skillIds)', {
		skillIds,
	});
}

function assistantVersionsQuery(
	manager: EntityManager,
	projectId: string | null,
	versionId?: string,
) {
	const versions =
		versionId !== undefined
			? manager
					.createQueryBuilder(SkillVersion, 'version')
					.where('version.id = :versionId', { versionId })
			: highestVersionsQuery(manager);
	return versions
		.innerJoin(Skill, 'skill', 'skill.id = version.skillId')
		.andWhere('skill.availableToAssistant = :enabled', { enabled: true })
		.andWhere('(skill.projectId IS NULL OR skill.projectId = :projectId)', { projectId });
}

async function insertVersion(
	manager: EntityManager,
	skillId: string,
	version: number,
	content: SkillContent,
	createdById: string | null,
	sourceRevision: string | null,
	metadata: Pick<SkillVersion, 'originVersionId' | 'versionNote'> = {
		originVersionId: null,
		versionNote: null,
	},
): Promise<string> {
	const id = randomUUID();
	// `save`, not `insert`: the partial-entity type of `insert` rejects free-form JSON.
	await manager.save(
		manager.create(SkillVersion, {
			id,
			skillId,
			version,
			name: content.name,
			description: content.description,
			instructions: content.instructions,
			frontmatter: content.frontmatter,
			contentHash: skillContentHash(content),
			createdById,
			sourceRevision,
			...metadata,
		}),
	);
	await insertFiles(manager, id, content.files);
	return id;
}

async function insertFiles(
	manager: EntityManager,
	skillVersionId: string,
	files: SkillContent['files'],
): Promise<void> {
	if (files.length === 0) return;
	await manager.insert(
		SkillFile,
		files.map((file) => ({
			skillVersionId,
			path: file.path,
			content: file.content,
			isBinary: file.isBinary ?? false,
		})),
	);
}
