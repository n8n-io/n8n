import { Service } from '@n8n/di';
import { DataSource, EntityManager, In } from '@n8n/typeorm';
import { UserError } from '@n8n/errors';

import { BaseRepository } from './base-repository';
import { Project, ProjectRelation, Role, User, type UserKind } from '../entities';
import { type OperationContext, TransactionRunner } from '../services/transaction';
import { accountSummary } from '../utils/account-display-name';

/** An account that holds a role, as a role member list shows it. */
export type RoleMemberEntry = {
	userId: string;
	firstName: string | null;
	lastName: string | null;
	email: string;
	role: string;
	kind: UserKind;
};

function toRoleMember(user: User, roleSlug: string): RoleMemberEntry {
	const { id, email, firstName, lastName } = accountSummary(user);
	return {
		userId: id,
		firstName,
		lastName,
		email: email ?? '',
		role: roleSlug,
		kind: user.kind,
	};
}

@Service()
export class RoleRepository extends BaseRepository<Role> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(Role, dataSource.manager, transactionRunner);
	}

	async findAll(context?: EntityManager | OperationContext) {
		const em = context instanceof EntityManager ? context : this.managerFor(context ?? {});
		return await em.find(Role, { relations: ['scopes'] });
	}

	async countUsersWithRole(role: Role): Promise<number> {
		if (role.roleType === 'global') {
			return await this.manager.getRepository(User).count({
				where: {
					role: {
						slug: role.slug,
					},
				},
			});
		} else if (role.roleType === 'project') {
			return await this.manager.getRepository(ProjectRelation).count({
				where: { role: { slug: role.slug } },
			});
		}

		return 0;
	}

	async findUserIdsWithRole(
		role: Pick<Role, 'slug' | 'roleType'>,
		ctx: OperationContext = {},
	): Promise<string[]> {
		const em = this.managerFor(ctx);
		if (role.roleType === 'global') {
			const rows = await em
				.createQueryBuilder(User, 'user')
				.select('user.id', 'userId')
				.where('user.roleSlug = :roleSlug', { roleSlug: role.slug })
				.getRawMany<{ userId: string }>();
			return rows.map((row) => row.userId);
		}

		if (role.roleType === 'project') {
			const rows = await em
				.createQueryBuilder(ProjectRelation, 'pr')
				.select('pr.userId', 'userId')
				.distinct(true)
				.where('pr.role = :roleSlug', { roleSlug: role.slug })
				.getRawMany<{ userId: string }>();
			return rows.map((row) => row.userId);
		}

		return [];
	}

	async findAllRoleCounts() {
		const userCount = await this.manager
			.createQueryBuilder(User, 'user')
			.select('user.roleSlug', 'roleSlug')
			.addSelect('COUNT(user.id)', 'count')
			.groupBy('user.roleSlug')
			.getRawMany<{ roleSlug: string; count: string }>();

		const projectCount = await this.manager
			.createQueryBuilder(ProjectRelation, 'projectRelation')
			.select('projectRelation.role', 'roleSlug')
			.addSelect('COUNT(projectRelation.user)', 'count')
			.groupBy('projectRelation.role')
			.getRawMany<{ roleSlug: string; count: string }>();

		return userCount.concat(projectCount).reduce(
			(acc, { roleSlug, count }) => {
				if (!acc[roleSlug]) {
					acc[roleSlug] = 0;
				}
				acc[roleSlug] += parseInt(count, 10);
				return acc;
			},
			{} as Record<string, number>,
		);
	}

	async findAllProjectCounts(): Promise<Record<string, number>> {
		const results = await this.manager
			.createQueryBuilder(ProjectRelation, 'pr')
			.select('pr.role', 'roleSlug')
			.addSelect('COUNT(DISTINCT pr.projectId)', 'count')
			.groupBy('pr.role')
			.getRawMany<{ roleSlug: string; count: string }>();

		return results.reduce(
			(acc, { roleSlug, count }) => {
				acc[roleSlug] = parseInt(count, 10);
				return acc;
			},
			{} as Record<string, number>,
		);
	}

	async findProjectAssignments(roleSlug: string): Promise<
		Array<{
			projectId: string;
			projectName: string;
			projectIcon: { type: string; value: string } | null;
			memberCount: number;
			lastAssigned: string | null;
		}>
	> {
		// First get member counts per project for this role
		const counts = await this.manager
			.createQueryBuilder(ProjectRelation, 'pr')
			.select('pr.projectId', 'projectId')
			.addSelect('COUNT(pr.userId)', 'memberCount')
			.addSelect('MAX(pr.createdAt)', 'lastAssigned')
			.where('pr.role = :roleSlug', { roleSlug })
			.groupBy('pr.projectId')
			.getRawMany<{
				projectId: string;
				memberCount: string;
				lastAssigned: string | Date | null;
			}>();

		if (counts.length === 0) return [];

		// Then fetch project details separately to avoid JSON GROUP BY issues
		const projectIds = counts.map((c) => c.projectId);
		const projects = await this.manager.getRepository(Project).findBy({ id: In(projectIds) });

		const projectMap = new Map(projects.map((p) => [p.id, p]));

		return counts
			.map((c) => {
				const project = projectMap.get(c.projectId);
				if (!project) return null;
				return {
					projectId: project.id,
					projectName: project.name,
					projectIcon: project.icon,
					memberCount: parseInt(c.memberCount, 10),
					lastAssigned:
						c.lastAssigned instanceof Date
							? c.lastAssigned.toISOString()
							: (c.lastAssigned ?? null),
				};
			})
			.filter((r) => r !== null);
	}

	async findUsersWithGlobalRole(roleSlug: string): Promise<RoleMemberEntry[]> {
		// Load entities, not raw columns: a service account keeps its name in its details.
		const users = await this.manager.find(User, { where: { role: { slug: roleSlug } } });

		return users.map((user) => toRoleMember(user, roleSlug));
	}

	async findAllProjectMembers(projectId: string, roleSlug: string): Promise<RoleMemberEntry[]> {
		// Load entities, not raw columns: a service account keeps its name in its details.
		// Do not load `role`: its scopes load eagerly, and the slug is already known.
		const relations = await this.manager.find(ProjectRelation, {
			where: { projectId, role: { slug: roleSlug } },
			relations: { user: true },
		});

		return relations.map(({ user }) => toRoleMember(user, roleSlug));
	}

	async findBySlug(slug: string) {
		return await this.findOne({
			where: { slug },
			relations: ['scopes'],
		});
	}

	async findBySlugs(slugs: string[], roleType: 'global' | 'project' | 'workflow' | 'credential') {
		return await this.find({
			where: { slug: In(slugs), roleType },
			relations: ['scopes'],
		});
	}

	async removeBySlug(slug: string) {
		const result = await this.delete({ slug });
		if (result.affected !== 1) {
			throw new Error(`Failed to delete role "${slug}"`);
		}
	}

	/**
	 * Reassign every user currently holding `role` to `toSlug`, then delete `role`,
	 * all within a single transaction so users are never left orphaned by a partial failure.
	 */
	async reassignUsersAndRemove(role: Role, toSlug: string, ctx: OperationContext = {}) {
		await this.runInTransaction(ctx, async (trx) => {
			if (role.roleType === 'global') {
				await trx
					.createQueryBuilder()
					.update(User)
					.set({ role: { slug: toSlug } })
					.where('roleSlug = :fromSlug', { fromSlug: role.slug })
					.execute();
			} else if (role.roleType === 'project') {
				await trx
					.createQueryBuilder()
					.update(ProjectRelation)
					.set({ role: { slug: toSlug } })
					.where('role = :fromSlug', { fromSlug: role.slug })
					.execute();
			}

			const result = await trx.delete(Role, { slug: role.slug });
			if (result.affected !== 1) {
				throw new Error(`Failed to delete role "${role.slug}"`);
			}
		});
	}

	private async updateEntityWithManager(
		entityManager: EntityManager,
		slug: string,
		newData: Partial<Pick<Role, 'description' | 'scopes' | 'displayName'>>,
	) {
		const role = await entityManager.findOne(Role, {
			where: { slug },
			relations: ['scopes'],
		});
		if (!role) {
			throw new UserError('Role not found');
		}
		if (role.systemRole) {
			throw new UserError('Cannot update system roles');
		}

		// Only update fields that are explicitly provided (not undefined)
		// This preserves existing scopes when scopes is undefined
		if (newData.displayName !== undefined) {
			role.displayName = newData.displayName;
		}

		if (newData.description !== undefined) {
			role.description = newData.description;
		}

		if (newData.scopes !== undefined) {
			role.scopes = newData.scopes;
		}

		return await entityManager.save<Role>(role);
	}

	async updateRole(
		slug: string,
		newData: Partial<Pick<Role, 'description' | 'scopes' | 'displayName'>>,
		ctx?: OperationContext,
	) {
		if (ctx) {
			return await this.runInTransaction(ctx, async (transactionManager) => {
				return await this.updateEntityWithManager(transactionManager, slug, newData);
			});
		}

		return await this.manager.transaction(async (transactionManager) => {
			return await this.updateEntityWithManager(transactionManager, slug, newData);
		});
	}
}
