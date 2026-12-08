import { Service } from '@n8n/di';
import {
	IMPLICIT_TEAM_PROJECT_MEMBER_ROLE_SLUGS,
	PROJECT_ADMIN_ROLE_SLUG,
	PROJECT_OWNER_ROLE_SLUG,
	type ProjectRole,
	type Scope,
} from '@n8n/permissions';
import { DataSource, type FindOptionsWhere, In, Not } from '@n8n/typeorm';

import { BaseRepository } from './base-repository';
import { Project, ProjectRelation, Role, User } from '../entities';
import { TransactionRunner, type OperationContext } from '../services/transaction';
import { chunkIds } from '../utils/chunk-ids';

@Service()
export class ProjectRelationRepository extends BaseRepository<ProjectRelation> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(ProjectRelation, dataSource.manager, transactionRunner);
	}

	async findByUserAndProjects(userId: string, projectIds: string[]): Promise<ProjectRelation[]> {
		return await this.find({
			where: { userId, projectId: In(projectIds) },
			relations: ['role'],
		});
	}

	async findPersonalOwnerEmails(projectIds: string[]): Promise<Map<string, string>> {
		const ownerEmails = new Map<string, string>();
		for (const chunk of chunkIds([...new Set(projectIds)])) {
			const rows = await this.createQueryBuilder('projectRelation')
				.innerJoin('projectRelation.user', 'user')
				.select('projectRelation.projectId', 'projectId')
				.addSelect('user.email', 'email')
				.where('projectRelation.projectId IN (:...projectIds)', { projectIds: chunk })
				.andWhere('projectRelation.role = :role', { role: PROJECT_OWNER_ROLE_SLUG })
				.getRawMany<{ projectId: string; email: string }>();
			for (const { projectId, email } of rows) ownerEmails.set(projectId, email);
		}
		return ownerEmails;
	}

	async getPersonalProjectOwners(projectIds: string[]) {
		return await this.find({
			where: {
				projectId: In(projectIds),
				role: { slug: PROJECT_OWNER_ROLE_SLUG },
			},
			relations: {
				user: {
					role: true,
				},
			},
		});
	}

	/** Admin user ids per project, sorted, keyed by project id. Projects without an admin are absent. */
	async findAdminUserIdsByProjectIds(projectIds: string[]): Promise<Map<string, string[]>> {
		const admins = new Map<string, string[]>();
		if (projectIds.length === 0) return admins;

		for (const chunk of chunkIds([...new Set(projectIds)])) {
			const rows = await this.find({
				select: ['projectId', 'userId'],
				where: { projectId: In(chunk), role: { slug: PROJECT_ADMIN_ROLE_SLUG } },
				order: { projectId: 'ASC', userId: 'ASC' },
			});
			for (const row of rows) {
				const ids = admins.get(row.projectId) ?? [];
				ids.push(row.userId);
				admins.set(row.projectId, ids);
			}
		}
		return admins;
	}

	async getPersonalProjectsForUsers(userIds: string[]) {
		const projectRelations = await this.find({
			where: {
				userId: In(userIds),
				role: { slug: PROJECT_OWNER_ROLE_SLUG },
			},
		});

		return projectRelations.map((pr) => pr.projectId);
	}

	async getAccessibleProjectsByRoles(userId: string, roles: string[], ctx: OperationContext = {}) {
		const projectRelations = await this.managerFor(ctx).find(ProjectRelation, {
			where: { userId, role: { slug: In(roles) } },
		});

		return projectRelations.map((pr) => pr.projectId);
	}

	async hasAnyRoleInProject(
		userId: string,
		projectId: string,
		roleSlugs: string[],
	): Promise<boolean> {
		if (roleSlugs.length === 0) return false;
		return await this.existsBy({ userId, projectId, role: { slug: In(roleSlugs) } });
	}

	async findPersonMemberIds(projectId: string, userIds: string[], ctx: OperationContext) {
		if (userIds.length === 0) return [];
		const manager = this.managerFor(ctx);
		const person = { id: In(userIds), kind: 'person' as const };
		const where: Array<FindOptionsWhere<User>> = [{ ...person, projectRelations: { projectId } }];
		if (await manager.existsBy(Project, { id: projectId, type: 'team' })) {
			where.push({ ...person, role: { slug: In(IMPLICIT_TEAM_PROJECT_MEMBER_ROLE_SLUGS) } });
		}
		const members = await manager.find(User, { select: { id: true }, where });
		return members.map(({ id }) => id);
	}

	async findPersonIdsWithRole(
		projectId: string,
		roleSlug: string,
		ctx: OperationContext,
		exceptUserId?: string,
	) {
		const relations = await this.managerFor(ctx).find(ProjectRelation, {
			select: { userId: true },
			where: {
				projectId,
				userId: exceptUserId && Not(exceptUserId),
				role: { slug: roleSlug },
				user: { kind: 'person' },
			},
			order: { createdAt: 'ASC', userId: 'ASC' },
		});
		return relations.map(({ userId }) => userId);
	}

	async hasScopeInProject(userId: string, projectId: string, scope: Scope, ctx: OperationContext) {
		return await this.managerFor(ctx).exists(ProjectRelation, {
			where: { userId, projectId, role: { scopes: { slug: scope } } },
		});
	}

	/**
	 * Find the role of a user in a project.
	 */
	async findProjectRole({ userId, projectId }: { userId: string; projectId: string }) {
		// `role` is a relation with no plain column, so it loads only when asked for.
		const relation = await this.findOne({
			where: { projectId, userId },
			relations: { role: true },
		});

		return relation?.role ?? null;
	}

	/**
	 * Counts the people in each project role, e.g. `{ 'project:admin': 2 }`.
	 * Service accounts are left out, because each agent has one with a personal project.
	 */
	async countPeopleByRole() {
		const rows = await this.createQueryBuilder('relation')
			.innerJoin('relation.user', 'user')
			.select('relation.role', 'role')
			.addSelect('COUNT(*)', 'count')
			.where('user.kind = :kind', { kind: 'person' })
			.groupBy('relation.role')
			.getRawMany<{ role: ProjectRole; count: string }>();
		return rows.reduce(
			(acc, row) => {
				acc[row.role] = parseInt(row.count, 10);
				return acc;
			},
			{} as Record<ProjectRole, number>,
		);
	}

	async findUserIdsByProjectId(projectId: string): Promise<string[]> {
		const rows = await this.find({
			select: ['userId'],
			where: { projectId },
		});

		return [...new Set(rows.map((r) => r.userId))];
	}

	/**
	 * Every relation of a user, with its role and the role's scopes, and with the
	 * project when `withProject` is set.
	 *
	 * `Role.scopes` is eager, so a plain `find` with `role` joins every scope of every
	 * role: the database returns (relations x scopes of the role) rows, about 70 per
	 * project for `project:admin`. A user in hundreds of projects pays tens of
	 * thousands of rows to transfer and hydrate on every call. Load the relations
	 * without the eager join and attach the scopes from one query over the distinct
	 * roles instead, so the row count follows the number of relations.
	 */
	async findAllByUser(
		userId: string,
		{ withProject = false }: { withProject?: boolean } = {},
	): Promise<ProjectRelation[]> {
		const relations = await this.find({
			where: { userId },
			relations: { role: true, project: withProject },
			loadEagerRelations: false,
		});
		await this.attachRoleScopes(relations);
		return relations;
	}

	private async attachRoleScopes(relations: ProjectRelation[]): Promise<void> {
		const slugs = [...new Set(relations.map((relation) => relation.role.slug))];
		if (slugs.length === 0) return;

		const roles = await this.manager.find(Role, {
			where: { slug: In(slugs) },
			relations: ['scopes'],
		});
		const scopesBySlug = new Map(roles.map((role) => [role.slug, role.scopes]));
		for (const relation of relations) {
			relation.role.scopes = scopesBySlug.get(relation.role.slug) ?? [];
		}
	}

	/**
	 * The project ids each of `userIds` belongs to, in any role, as a map from
	 * user id to their project ids. One query for every user, instead of one
	 * query per user.
	 */
	async findProjectIdsByUserIds(userIds: string[]): Promise<Map<string, string[]>> {
		const result = new Map<string, string[]>();
		if (userIds.length === 0) return result;

		for (const chunk of chunkIds([...new Set(userIds)])) {
			const rows = await this.find({
				select: ['userId', 'projectId'],
				where: { userId: In(chunk) },
			});
			for (const { userId, projectId } of rows) {
				const projectIds = result.get(userId);
				if (projectIds) projectIds.push(projectId);
				else result.set(userId, [projectId]);
			}
		}

		return result;
	}
}
