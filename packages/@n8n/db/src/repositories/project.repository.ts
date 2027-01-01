import { UNLIMITED_LICENSE_QUOTA } from '@n8n/constants';
import { Service } from '@n8n/di';
import {
	GLOBAL_AGENT_ROLE_SLUG,
	PROJECT_ADMIN_ROLE_SLUG,
	PROJECT_OWNER_ROLE_SLUG,
} from '@n8n/permissions';
import type { EntityManager, FindOptionsWhere, SelectQueryBuilder } from '@n8n/typeorm';
import { Brackets, DataSource, In, Not } from '@n8n/typeorm';
import { UserError } from '@n8n/errors';

import { BaseRepository } from './base-repository';
import { Project, ProjectRelation } from '../entities';
import { type OperationContext, TransactionRunner } from '../services/transaction';
import { chunkIds } from '../utils/chunk-ids';
import { escapeLike, LIKE_ESCAPE_CLAUSE } from '../utils/escape-like';
import { isUniqueConstraintError } from '../utils/is-unique-constraint-error';

/** A team project as the project policy list shows it. */
export type TeamProjectWithMemberCount = Pick<Project, 'id' | 'name' | 'icon'> & {
	memberCount: number;
};

export class ProjectIdConflictError extends UserError {
	constructor() {
		super('A project with this ID already exists');
	}
}

@Service()
export class ProjectRepository extends BaseRepository<Project> {
	constructor(
		dataSource: DataSource,
		private readonly txRunner: TransactionRunner,
	) {
		super(Project, dataSource.manager, txRunner);
	}

	async removeProjectForDeletion(project: Project, ctx: OperationContext): Promise<Project> {
		return await this.managerFor(ctx).remove(Project, project);
	}

	/** Returns null when the team project quota is full. */
	async insertTeamProjectWithAdmin(
		data: Pick<Project, 'name'> &
			Partial<Pick<Project, 'id' | 'icon' | 'description' | 'customTelemetryTags'>>,
		creatorId: string,
		limit: number,
	): Promise<Project | null> {
		// Keep the quota check and both inserts in one serializable transaction.
		return await this.txRunner.run(
			{},
			async (ctx) => {
				const manager = this.managerFor(ctx);
				if (limit !== UNLIMITED_LICENSE_QUOTA) {
					const count = await manager.count(Project, { where: { type: 'team' } });
					if (count >= limit) {
						if (data.id && (await manager.existsBy(Project, { id: data.id }))) {
							throw new ProjectIdConflictError();
						}
						return null;
					}
				}

				const project = this.create({ ...data, type: 'team', creatorId });
				try {
					await manager.insert(Project, project);
				} catch (error) {
					if (isUniqueConstraintError(error)) throw new ProjectIdConflictError();
					throw error;
				}
				await manager.insert(ProjectRelation, {
					projectId: project.id,
					userId: creatorId,
					role: { slug: 'project:admin' },
				});
				return await manager.findOneByOrFail(Project, { id: project.id });
			},
			{ isolationLevel: 'SERIALIZABLE' },
		);
	}

	async findById(projectId: string, ctx: OperationContext = {}): Promise<Project | null> {
		return await this.managerFor(ctx).findOneBy(Project, { id: projectId });
	}

	async getPersonalProjectForUser(userId: string, entityManager?: EntityManager) {
		const em = entityManager ?? this.manager;

		return await em.findOne(Project, {
			where: {
				type: 'personal',
				creatorId: userId,
			},
			relations: ['projectRelations.role'],
		});
	}

	async getPersonalProjectForUserOrFail(userId: string, entityManager?: EntityManager) {
		const em = entityManager ?? this.manager;

		return await em.findOneOrFail(Project, {
			where: {
				type: 'personal',
				creatorId: userId,
			},
		});
	}

	/** IDs of every team project, ordered for a stable export. */
	async findTeamProjectIds(): Promise<string[]> {
		const rows = await this.find({
			where: { type: 'team' },
			select: { id: true },
			order: { id: 'ASC' },
		});
		return rows.map(({ id }) => id);
	}

	/** Id and type of every project that exists with one of these ids. */
	async findTypesByIds(ids: string[]): Promise<Array<Pick<Project, 'id' | 'type'>>> {
		const rows: Array<Pick<Project, 'id' | 'type'>> = [];
		for (const batch of chunkIds(ids)) {
			rows.push(...(await this.find({ where: { id: In(batch) }, select: ['id', 'type'] })));
		}
		return rows;
	}

	/**
	 * Id, name, type and description of the team projects among these ids.
	 * Personal projects are excluded, because a rule must never grant access to one.
	 */
	async findTeamProjectInfoByIds(
		ids: string[],
		ctx: OperationContext = {},
	): Promise<Array<Pick<Project, 'id' | 'name' | 'type' | 'description'>>> {
		const manager = this.managerFor(ctx);
		const rows: Array<Pick<Project, 'id' | 'name' | 'type' | 'description'>> = [];
		for (const batch of chunkIds(ids)) {
			rows.push(
				...(await manager.find(Project, {
					where: { id: In(batch), type: 'team' },
					select: ['id', 'name', 'type', 'description'],
				})),
			);
		}
		return rows;
	}

	async getAccessibleProjects(userId: string) {
		return await this.find({
			where: {
				projectRelations: {
					userId,
				},
			},
		});
	}

	/**
	 * Returns every project. With `serviceAccounts`, it keeps only the personal
	 * projects of the service accounts that the filter names. Team projects and
	 * the personal projects of people always stay.
	 */
	async findAllProjects(
		options: { serviceAccounts?: ServiceAccountProjectFilter } = {},
	): Promise<Project[]> {
		const query = this.createQueryBuilder('project').leftJoin('project.creator', 'creator');
		if (options.serviceAccounts !== undefined) {
			this.limitServiceAccountProjects(query, 'project', options.serviceAccounts);
		}
		return await query.getMany();
	}

	/** An undefined role list allows global access. An empty list matches no projects. */
	async findOneWithUserRoles(
		projectId: string,
		userId: string,
		roleSlugs: string[] | undefined,
		ctx: OperationContext = {},
	): Promise<Project | null> {
		return await this.managerFor(ctx).findOne(Project, {
			where: {
				id: projectId,
				...(roleSlugs !== undefined && {
					projectRelations: { userId, role: { slug: In(roleSlugs) } },
				}),
			},
		});
	}

	async findIdsWithUserRoles(
		userId: string,
		roleSlugs: string[] | undefined,
		projectIds?: string[],
	): Promise<string[]> {
		const where: FindOptionsWhere<Project> = {};
		if (projectIds) where.id = In(projectIds);
		if (roleSlugs !== undefined) {
			where.projectRelations = { userId, role: { slug: In(roleSlugs) } };
		}

		const projects = await this.find({
			where,
			select: ['id'],
		});
		return projects.map(({ id }) => id);
	}

	async findExistingIds(ids: string[]): Promise<string[]> {
		if (ids.length === 0) return [];

		const projects = await this.find({ select: ['id'], where: { id: In(ids) } });
		return projects.map(({ id }) => id);
	}

	async findByIdsWithUserRoles(
		ids: string[],
		userId: string,
		roleSlugs: string[] | undefined,
	): Promise<Project[]> {
		if (ids.length === 0) return [];

		return await this.find({
			where: {
				id: In(ids),
				...(roleSlugs !== undefined && {
					projectRelations: { userId, role: { slug: In(roleSlugs) } },
				}),
			},
			order: { createdAt: 'ASC', id: 'ASC' },
		});
	}

	async findOwnedOrAdminByUser(userId: string): Promise<Project[]> {
		return await this.find({
			where: {
				projectRelations: {
					userId,
					role: { slug: In([PROJECT_OWNER_ROLE_SLUG, PROJECT_ADMIN_ROLE_SLUG]) },
				},
			},
		});
	}

	async findTeamProjects(): Promise<Project[]> {
		return await this.findBy({ type: 'team' });
	}

	/**
	 * Every team project, or only the one with `projectId` when it is given. Members count every
	 * project relation, people and service accounts alike.
	 */
	async findTeamProjectsWithMemberCount(projectId?: string): Promise<TeamProjectWithMemberCount[]> {
		const projects = await this.find({
			where: { type: 'team', ...(projectId !== undefined && { id: projectId }) },
			select: ['id', 'name', 'icon'],
			order: { name: 'ASC' },
		});
		if (projects.length === 0) return [];

		const query = this.manager
			.createQueryBuilder(ProjectRelation, 'relation')
			.select('relation.projectId', 'projectId')
			.addSelect('COUNT(relation.userId)', 'memberCount')
			.innerJoin('relation.project', 'project')
			.where('project.type = :type', { type: 'team' });
		if (projectId !== undefined) query.andWhere('project.id = :projectId', { projectId });

		const counts = await query
			.groupBy('relation.projectId')
			.getRawMany<{ projectId: string; memberCount: string | number }>();
		const memberCountByProject = new Map(
			counts.map((row) => [row.projectId, Number(row.memberCount)]),
		);

		return projects.map(({ id, name, icon }) => ({
			id,
			name,
			icon,
			memberCount: memberCountByProject.get(id) ?? 0,
		}));
	}

	async findTeamProjectsExcluding(excludedProjectIds: string[]): Promise<Project[]> {
		return await this.findBy({ type: 'team', id: Not(In(excludedProjectIds)) });
	}

	async getAccessibleProjectsByExactName(
		userId: string,
		name: string,
		type?: 'personal' | 'team',
	): Promise<Project[]> {
		const idsQuery = this.createQueryBuilder('p')
			.select('p.id', 'id')
			.innerJoin('p.projectRelations', 'pr')
			.where('pr.userId = :userId', { userId })
			.andWhere('LOWER(p.name) = LOWER(:name)', { name });

		if (type) {
			idsQuery.andWhere('p.type = :type', { type });
		}

		const query = this.createQueryBuilder('project')
			.leftJoin('project.creator', 'creator')
			.where(`project.id IN (${idsQuery.getQuery()})`)
			.setParameters(idsQuery.getParameters());
		this.applyActivationOrder(query);

		return await query.getMany();
	}

	async findAllProjectsByExactName(
		name: string,
		options: Pick<ProjectListOptions, 'type' | 'serviceAccounts'>,
	): Promise<Project[]> {
		const query = this.createQueryBuilder('project')
			.leftJoin('project.creator', 'creator')
			.where('LOWER(project.name) = LOWER(:name)', { name });
		this.applyFilters(query, options);
		this.applyActivationOrder(query);
		return await query.getMany();
	}

	async findAllProjectsAndCount(options: ProjectListOptions): Promise<[Project[], number]> {
		const query = this.createQueryBuilder('project').leftJoin('project.creator', 'creator');

		this.applyFilters(query, options);
		this.applyActivationOrder(query);
		this.applyPagination(query, options);

		return await query.getManyAndCount();
	}

	// Strict semantics: returns only projects the user has a relation to
	// (their personal project + projects they are explicitly a member of).
	// Do not broaden — peer-personal-project discovery for the share modal lives
	// in `getShareableProjectsAndCount` below; conflating the two has regressed
	// the share dropdown before (see IAM-591).
	async getAccessibleProjectsAndCount(
		userId: string,
		options: ProjectListOptions,
	): Promise<[Project[], number]> {
		const idsQuery = this.createQueryBuilder('p')
			.select('p.id', 'id')
			.innerJoin('p.projectRelations', 'pr')
			.where('pr.userId = :userId', { userId });

		this.applyIdsQueryFilters(idsQuery, options);
		return await this.runProjectListByIdsQuery(idsQuery, options);
	}

	// Wide semantics: returns peer personal projects in addition to projects
	// the user has a relation to. Used only by the sharing-discovery endpoint
	// (`GET /rest/projects/sharing-candidates`) so the workflow / credential
	// share dropdowns can list other users as share targets.
	async getShareableProjectsAndCount(
		userId: string,
		options: ProjectListOptions,
	): Promise<[Project[], number]> {
		// DISTINCT + LEFT JOIN avoids duplicate rows from the relation join
		// while still allowing personal projects with no caller relation to match.
		const idsQuery = this.createQueryBuilder('p')
			.select('DISTINCT p.id', 'id')
			.leftJoin('p.projectRelations', 'pr')
			.where(
				new Brackets((qb) => {
					qb.where('p.type = :personalType', { personalType: 'personal' }).orWhere(
						'pr.userId = :userId',
						{ userId },
					);
				}),
			);

		this.applyIdsQueryFilters(idsQuery, options);
		return await this.runProjectListByIdsQuery(idsQuery, options);
	}

	private applyIdsQueryFilters(
		idsQuery: SelectQueryBuilder<Project>,
		options: ProjectListOptions,
	): void {
		if (options.search) {
			idsQuery.andWhere(`LOWER(p.name) LIKE LOWER(:search) ${LIKE_ESCAPE_CLAUSE}`, {
				search: `%${escapeLike(options.search)}%`,
			});
		}

		if (options.type) {
			idsQuery.andWhere('p.type = :type', { type: options.type });
		}

		if (options.activated === true || options.serviceAccounts !== undefined) {
			idsQuery.leftJoin('p.creator', 'creator');
		}

		if (options.activated === true) {
			idsQuery.andWhere(
				new Brackets((qb) => {
					qb.where('p.type != :personalTypeFilter', {
						personalTypeFilter: 'personal',
					}).orWhere('creator.password IS NOT NULL');
				}),
			);
		}

		if (options.serviceAccounts !== undefined) {
			this.limitServiceAccountProjects(idsQuery, 'p', options.serviceAccounts);
		}
	}

	/**
	 * Keeps the personal projects of the service accounts that the filter names,
	 * and of no other. It tells the kinds apart by the role of the owner, so the
	 * query needs no list of IDs. The `creator` relation must already be joined.
	 */
	private limitServiceAccountProjects(
		query: SelectQueryBuilder<Project>,
		alias: string,
		{ agents, standalone, accountIds = [] }: ServiceAccountProjectFilter,
	): void {
		query.andWhere(
			new Brackets((qb) => {
				qb.where(`${alias}.type != :personalTypeLimit`, { personalTypeLimit: 'personal' })
					.orWhere('creator.id IS NULL')
					.orWhere('creator.kind != :serviceKind', { serviceKind: 'service' });
				if (agents) {
					qb.orWhere('creator.roleSlug = :agentRoleSlug', {
						agentRoleSlug: GLOBAL_AGENT_ROLE_SLUG,
					});
				}
				if (standalone) {
					qb.orWhere('creator.roleSlug != :agentRoleSlug', {
						agentRoleSlug: GLOBAL_AGENT_ROLE_SLUG,
					});
				}
				if (accountIds.length > 0) {
					qb.orWhere('creator.id IN (:...serviceAccountIds)', { serviceAccountIds: accountIds });
				}
			}),
		);
	}

	private async runProjectListByIdsQuery(
		idsQuery: SelectQueryBuilder<Project>,
		options: ProjectListOptions,
	): Promise<[Project[], number]> {
		const query = this.createQueryBuilder('project')
			.leftJoin('project.creator', 'creator')
			.where(`project.id IN (${idsQuery.getQuery()})`);
		query.setParameters(idsQuery.getParameters());

		// Sort: team projects first, then activated personal projects, then pending ones
		this.applyActivationOrder(query);
		this.applyPagination(query, options);

		return await query.getManyAndCount();
	}

	private applyFilters(query: SelectQueryBuilder<Project>, options: ProjectListOptions): void {
		if (options.search) {
			query.andWhere(`LOWER(project.name) LIKE LOWER(:search) ${LIKE_ESCAPE_CLAUSE}`, {
				search: `%${escapeLike(options.search)}%`,
			});
		}

		if (options.type) {
			query.andWhere('project.type = :type', { type: options.type });
		}

		if (options.activated === true) {
			query.andWhere(
				new Brackets((qb) => {
					qb.where('project.type != :personalTypeFilter', {
						personalTypeFilter: 'personal',
					}).orWhere('creator.password IS NOT NULL');
				}),
			);
		}

		if (options.serviceAccounts !== undefined) {
			this.limitServiceAccountProjects(query, 'project', options.serviceAccounts);
		}
	}

	/**
	 * Sort: team projects first, then activated personal projects, then pending ones.
	 * Uses addSelect + alias so TypeORM doesn't try to parse the CASE as a property path.
	 * The `creator` relation must already be joined on the query.
	 */
	private applyActivationOrder(query: SelectQueryBuilder<Project>): void {
		query
			.addSelect(
				"CASE WHEN project.type != 'personal' THEN 0 WHEN creator.password IS NOT NULL THEN 1 ELSE 2 END",
				'activation_order',
			)
			.orderBy('activation_order', 'ASC')
			.addOrderBy('project.name', 'ASC');
	}

	private applyPagination(query: SelectQueryBuilder<Project>, options: ProjectListOptions): void {
		query.skip(options.skip ?? 0);
		if (options.take !== undefined) {
			query.take(options.take);
		}
	}

	async deleteByIds(ids: string[]): Promise<void> {
		if (ids.length === 0) return;

		await this.delete({ id: In(ids) });
	}

	/** Maps each of `projectIds` that is the personal project of a service account to that account. */
	async findServiceAccountIdsByProject(projectIds: string[]): Promise<Map<string, string>> {
		const accountIdByProject = new Map<string, string>();
		for (const batch of chunkIds(projectIds)) {
			const rows = await this.createQueryBuilder('project')
				.select('project.id', 'projectId')
				.addSelect('project.creatorId', 'accountId')
				.innerJoin('project.creator', 'creator')
				.where('project.id IN (:...batch)', { batch })
				.andWhere('project.type = :type', { type: 'personal' })
				.andWhere('creator.kind = :kind', { kind: 'service' })
				.getRawMany<{ projectId: string; accountId: string }>();
			for (const { projectId, accountId } of rows) accountIdByProject.set(projectId, accountId);
		}
		return accountIdByProject;
	}

	async getProjectCounts() {
		return {
			personal: await this.count({ where: { type: 'personal' } }),
			team: await this.count({ where: { type: 'team' } }),
		};
	}

	/**
	 * Email of the user who created the project.
	 * Returns null when the project or the creator is gone, or the creator has no email.
	 */
	async findCreatorContact(
		projectId: string,
	): Promise<{ email: string; firstName: string | null } | null> {
		const row = await this.createQueryBuilder('project')
			.innerJoin('project.creator', 'creator')
			.select('creator.email', 'email')
			.addSelect('creator.firstName', 'firstName')
			.where('project.id = :projectId', { projectId })
			.getRawOne<{ email: string | null; firstName: string | null }>();
		if (!row?.email) return null;
		return { email: row.email, firstName: row.firstName ?? null };
	}
}

export interface ProjectListOptions {
	skip?: number;
	take?: number;
	search?: string;
	type?: 'personal' | 'team';
	activated?: boolean;
	/**
	 * Limits the personal projects of service accounts to those that the filter
	 * names. Team projects and the personal projects of persons stay.
	 * `undefined` keeps all of them.
	 */
	serviceAccounts?: ServiceAccountProjectFilter;
}

/**
 * Which personal projects of service accounts a project list keeps. The accounts
 * of agents have the agent role. A standalone account has any other role.
 */
export interface ServiceAccountProjectFilter {
	/** Keep the projects of every agent account. */
	agents: boolean;
	/** Keep the projects of every standalone account. */
	standalone: boolean;
	/** Also keep the projects of these accounts, for example the agents of a member's own projects. */
	accountIds?: string[];
}
