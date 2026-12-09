import { Service } from '@n8n/di';
import type { CredentialSharingRole, Scope } from '@n8n/permissions';
import { hasGlobalScope, PERSONAL_PROJECT_OWNER_ROLE_SLUGS } from '@n8n/permissions';
import type { EntityManager, FindOptionsWhere, SelectQueryBuilder } from '@n8n/typeorm';
import { DataSource, In, Not, Repository } from '@n8n/typeorm';

import { BaseRepository } from './base-repository';
import type { CredentialsEntity, User } from '../entities';
import { Project, ProjectRelation, SharedCredentials } from '../entities';
import { type OperationContext, TransactionRunner } from '../services/transaction';
import { chunkIds } from '../utils/chunk-ids';

// private to this file; only the ctx methods below use it
class SharedCredentialsTable extends BaseRepository<SharedCredentials> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(SharedCredentials, dataSource.manager, transactionRunner);
	}

	override managerFor(ctx: OperationContext) {
		return super.managerFor(ctx);
	}
}

@Service()
export class SharedCredentialsRepository extends Repository<SharedCredentials> {
	// ponytail: hybrid until the generic callers move to composition; the table is the only ctx seam
	private readonly table: SharedCredentialsTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(SharedCredentials, dataSource.manager);
		this.table = new SharedCredentialsTable(dataSource, transactionRunner);
	}

	async findByCredentialIds(credentialIds: string[], role: CredentialSharingRole) {
		return await this.find({
			relations: { credentials: true },
			where: {
				credentialsId: In(credentialIds),
				role,
			},
		});
	}

	/** Credentials owned by any of the given projects. */
	async findOwnedCredentialsByProjects(projectIds: string[]): Promise<CredentialsEntity[]> {
		if (projectIds.length === 0) return [];

		const rows = await this.find({
			relations: { credentials: true },
			where: { projectId: In(projectIds), role: 'credential:owner' },
		});

		return rows.map(({ credentials }) => credentials);
	}

	/** Credentials shared with the project for use, not owned by it. */
	async findSharedCredentialsByProject(projectId: string): Promise<CredentialsEntity[]> {
		const rows = await this.find({
			relations: { credentials: true },
			where: { projectId, role: 'credential:user' },
		});

		return rows.map(({ credentials }) => credentials);
	}

	async findOwnerProjectsByCredentialIds(credentialIds: string[]): Promise<Map<string, Project>> {
		const ownerProjects = new Map<string, Project>();
		for (const chunk of chunkIds(credentialIds)) {
			const rows = await this.find({
				where: { credentialsId: In(chunk), role: 'credential:owner' },
				relations: { project: true },
			});
			for (const { credentialsId, project } of rows) ownerProjects.set(credentialsId, project);
		}
		return ownerProjects;
	}

	async makeOwnerOfAllCredentials(project: Project) {
		return await this.update(
			{
				projectId: Not(project.id),
				role: 'credential:owner',
			},
			{ project },
		);
	}

	async makeOwner(credentialIds: string[], projectId: string, trx?: EntityManager) {
		trx = trx ?? this.manager;
		return await trx.upsert(
			SharedCredentials,
			credentialIds.map(
				(credentialsId) =>
					({
						projectId,
						credentialsId,
						role: 'credential:owner',
					}) as const,
			),
			['projectId', 'credentialsId'],
		);
	}

	/** Make another project the owner of a credential. Other shares stay. */
	async moveOwner(credentialId: string, fromProjectId: string, toProjectId: string) {
		await this.manager.transaction(async (trx) => {
			await this.deleteByIds([credentialId], fromProjectId, trx);
			await this.makeOwner([credentialId], toProjectId, trx);
		});
	}

	async deleteByIds(sharedCredentialsIds: string[], projectId: string, trx?: EntityManager) {
		trx = trx ?? this.manager;

		return await trx.delete(SharedCredentials, {
			projectId,
			credentialsId: In(sharedCredentialsIds),
		});
	}

	async getFilteredAccessibleCredentials(
		projectIds: string[],
		credentialsIds: string[],
	): Promise<string[]> {
		return (
			await this.find({
				where: {
					projectId: In(projectIds),
					credentialsId: In(credentialsIds),
				},
				select: ['credentialsId'],
			})
		).map((s) => s.credentialsId);
	}

	async findCredentialOwningProject(credentialsId: string, ctx: OperationContext = {}) {
		return (
			await this.table.managerFor(ctx).findOne(SharedCredentials, {
				where: { credentialsId, role: 'credential:owner' },
				relations: { project: true },
			})
		)?.project;
	}

	/** Instance credentials are instance-owned and keep no project sharing rows. */
	async removeAllForCredential(credentialsId: string, ctx: OperationContext = {}) {
		await this.table.managerFor(ctx).delete(SharedCredentials, { credentialsId });
	}

	/** Gives `projectId` ownership only when the credential has no owner yet. */
	async ensureOwner(credentialsId: string, projectId: string, ctx: OperationContext = {}) {
		const manager = this.table.managerFor(ctx);
		const owned = await manager.existsBy(SharedCredentials, {
			credentialsId,
			role: 'credential:owner',
		});
		if (owned) return;

		await manager.upsert(
			SharedCredentials,
			{ credentialsId, projectId, role: 'credential:owner' },
			['credentialsId', 'projectId'],
		);
	}

	async getAllRelationsForCredentials(credentialIds: string[]) {
		return await this.find({
			where: {
				credentialsId: In(credentialIds),
			},
			relations: ['project'],
		});
	}

	async getSharedPersonalCredentialsCount(): Promise<number> {
		return await this.createQueryBuilder('sc')
			.innerJoin('sc.project', 'project')
			.where('sc.role = :role', { role: 'credential:owner' })
			.andWhere('project.type = :type', { type: 'personal' })
			.andWhere((qb) => {
				const subQuery = qb
					.subQuery()
					.select('1')
					.from(SharedCredentials, 'other')
					.where('other.credentialsId = sc.credentialsId')
					.andWhere('other.projectId != sc.projectId')
					.getQuery();
				return `EXISTS ${subQuery}`;
			})
			.getCount();
	}

	async findCredentialsWithOptions(
		where: FindOptionsWhere<SharedCredentials> = {},
		trx?: EntityManager,
	) {
		trx = trx ?? this.manager;

		return await trx.find(SharedCredentials, {
			where,
			relations: {
				credentials: {
					shared: { project: true },
				},
			},
		});
	}

	async findCredentialsByRoles(
		userIds: string[],
		projectRoles: string[],
		credentialRoles: string[],
		trx?: EntityManager,
	) {
		trx = trx ?? this.manager;

		return await trx.find(SharedCredentials, {
			where: {
				role: In(credentialRoles),
				project: {
					projectRelations: {
						userId: In(userIds),
						role: { slug: In(projectRoles) },
					},
				},
			},
		});
	}

	/**
	 * Given a list of `(credentialId, userId)` pairs, returns the subset that
	 * still retains `scope` on the credential through a project membership path:
	 *
	 *   SharedCredentials (credential ↔ project)
	 *     ← ProjectRelation (project ↔ user, project role must grant `scope`)
	 */
	async findPairsWithCredentialAccess(
		pairs: Array<{ credentialId: string; userId: string }>,
		scope: Scope,
		credentialRoles: string[],
		trx?: EntityManager,
	): Promise<Array<{ credentialId: string; userId: string }>> {
		if (pairs.length === 0 || credentialRoles.length === 0) return [];

		const manager = trx ?? this.manager;
		const credentialIds = [...new Set(pairs.map((p) => p.credentialId))];
		const userIds = [...new Set(pairs.map((p) => p.userId))];

		const rows = await manager
			.createQueryBuilder(SharedCredentials, 'sc')
			.select(['sc.credentialsId AS "credentialId"', 'pr.userId AS "userId"'])
			.distinct(true)
			.innerJoin(ProjectRelation, 'pr', 'pr.projectId = sc.projectId')
			.innerJoin('pr.role', 'pr_role')
			.innerJoin('pr_role.scopes', 'pr_scope')
			.where('sc.credentialsId IN (:...credentialIds)', { credentialIds })
			.andWhere('pr.userId IN (:...userIds)', { userIds })
			.andWhere('pr_scope.slug = :scope', { scope })
			.andWhere('sc.role IN (:...credentialRoles)', { credentialRoles })
			.getRawMany<{ credentialId: string; userId: string }>();

		const requested = new Set(pairs.map((p) => `${p.credentialId}|${p.userId}`));
		return rows.filter((r) => requested.has(`${r.credentialId}|${r.userId}`));
	}

	/**
	 * Build a subquery that returns credential IDs based on sharing permissions.
	 * This replicates the logic from CredentialsFinderService but as a subquery.
	 *
	 * This is used to optimize credential queries at scale by combining the sharing logic
	 * into a single database query instead of fetching IDs first and then querying credentials.
	 */
	buildSharedCredentialIdsSubquery(
		user: User,
		sharingOptions: {
			scopes?: Scope[];
			projectRoles?: string[];
			credentialRoles?: string[];
			isPersonalProject?: boolean;
			personalProjectOwnerId?: string;
			onlySharedWithMe?: boolean;
			projectId?: string;
		},
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
	): SelectQueryBuilder<any> {
		const {
			projectRoles,
			credentialRoles,
			isPersonalProject,
			personalProjectOwnerId,
			onlySharedWithMe,
			projectId,
		} = sharingOptions;

		const subquery = this.manager
			.createQueryBuilder()
			.select('sc.credentialsId')
			.from(SharedCredentials, 'sc');

		// Handle different sharing scenarios
		// Check explicit filters first (isPersonalProject, onlySharedWithMe) before falling back to user's global permissions
		if (isPersonalProject) {
			// Personal project - get owned credentials using the project owner's ID (not the requesting user's)
			const ownerUserId = personalProjectOwnerId ?? user.id;
			subquery
				.innerJoin(Project, 'p', 'sc.projectId = p.id')
				.innerJoin(ProjectRelation, 'pr', 'pr.projectId = p.id')
				.where('sc.role = :ownerRole', { ownerRole: 'credential:owner' })
				.andWhere('pr.userId = :subqueryUserId', { subqueryUserId: ownerUserId })
				.andWhere('pr.role IN (:...projectOwnerRoles)', {
					projectOwnerRoles: PERSONAL_PROJECT_OWNER_ROLE_SLUGS,
				});

			// Filter by the specific project ID when specified
			if (projectId && typeof projectId === 'string' && projectId !== '') {
				subquery.andWhere('sc.projectId = :subqueryProjectId', { subqueryProjectId: projectId });
			}
		} else if (onlySharedWithMe) {
			// Shared with me - credentials shared (as user) to user's personal project
			subquery
				.innerJoin(Project, 'p', 'sc.projectId = p.id')
				.innerJoin(ProjectRelation, 'pr', 'pr.projectId = p.id')
				.where('sc.role = :userRole', { userRole: 'credential:user' })
				.andWhere('pr.userId = :subqueryUserId', { subqueryUserId: user.id })
				.andWhere('pr.role IN (:...projectOwnerRoles)', {
					projectOwnerRoles: PERSONAL_PROJECT_OWNER_ROLE_SLUGS,
				});
		} else if (hasGlobalScope(user, 'credential:read')) {
			// User has global scope - return all credential IDs in the specified project (if any)
			if (projectId && typeof projectId === 'string' && projectId !== '') {
				subquery.where('sc.projectId = :subqueryProjectId', { subqueryProjectId: projectId });
			}
		} else {
			// Standard sharing based on roles
			if (!credentialRoles || !projectRoles) {
				throw new Error(
					'credentialRoles and projectRoles are required when not using special cases',
				);
			}

			subquery
				.innerJoin(Project, 'p', 'sc.projectId = p.id')
				.innerJoin(ProjectRelation, 'pr', 'pr.projectId = p.id')
				.where('sc.role IN (:...credentialRoles)', { credentialRoles })
				.andWhere('pr.userId = :subqueryUserId', { subqueryUserId: user.id })
				.andWhere('pr.role IN (:...projectRoles)', { projectRoles });

			// Filter by the specific project ID when specified
			if (projectId && typeof projectId === 'string' && projectId !== '') {
				subquery.andWhere('sc.projectId = :subqueryProjectId', { subqueryProjectId: projectId });
			}
		}

		return subquery;
	}
}
