import { Service } from '@n8n/di';
import {
	GLOBAL_AGENT_ROLE_SLUG,
	PROJECT_AGENT_OWNER_ROLE_SLUG,
	PROJECT_OWNER_ROLE_SLUG,
} from '@n8n/permissions';
import { DataSource, In, Not, Raw } from '@n8n/typeorm';
import { UnexpectedError } from '@n8n/errors';

import { BaseRepository } from './base-repository';
import {
	Project,
	ProjectRelation,
	type Role,
	ServiceAccount,
	ServiceAccountDetails,
} from '../entities';
import { type OperationContext, TransactionRunner } from '../services/transaction';
import { escapeLike, LIKE_ESCAPE_CLAUSE } from '../utils/escape-like';

class ServiceAccountTable extends BaseRepository<ServiceAccount> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(ServiceAccount, dataSource.manager, transactionRunner);
	}

	override managerFor(ctx: OperationContext) {
		return super.managerFor(ctx);
	}
}

/** The roles that an account can have in its own personal project. */
export type PersonalProjectOwnerRoleSlug =
	| typeof PROJECT_OWNER_ROLE_SLUG
	| typeof PROJECT_AGENT_OWNER_ROLE_SLUG;

export type NewServiceAccount = {
	name: string;
	role: Role;
	description?: string | null;
	/** The user who creates the account. Absent when n8n creates it. */
	createdById?: string | null;
};

/**
 * A standalone account is a service account that does not belong to an agent,
 * for example one that an admin created. The accounts of agents have the agent
 * role, and a standalone account never has it.
 */
const standaloneAccount = { role: { slug: Not(GLOBAL_AGENT_ROLE_SLUG) } };

/**
 * Loads service accounts only. Each query filters on `kind = 'service'`. The
 * service account comes back with its `details`.
 */
@Service()
export class ServiceAccountRepository {
	private readonly table: ServiceAccountTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new ServiceAccountTable(dataSource, transactionRunner);
	}

	async findById(id: string, ctx: OperationContext = {}): Promise<ServiceAccount | null> {
		return await this.table.managerFor(ctx).findOne(ServiceAccount, {
			where: { id },
			relations: { details: true },
		});
	}

	/** The account with its role, so that a caller can build its principal. */
	async findWithRoleById(id: string, ctx: OperationContext = {}): Promise<ServiceAccount | null> {
		return await this.table.managerFor(ctx).findOne(ServiceAccount, {
			where: { id },
			relations: { role: true },
		});
	}

	/**
	 * The id of the personal project of the account. Reads through `ctx`, so a
	 * caller in the transaction that creates the account sees the project.
	 */
	async findPersonalProjectId(
		accountId: string,
		ctx: OperationContext = {},
	): Promise<string | null> {
		const project = await this.table.managerFor(ctx).findOne(Project, {
			select: { id: true },
			where: { type: 'personal', creatorId: accountId },
		});
		return project?.id ?? null;
	}

	/**
	 * Creates the `user` row and the details row in one transaction. If one
	 * insert fails, neither row is saved. The name must not be blank.
	 */
	async create(
		{ name, role, description = null, createdById = null }: NewServiceAccount,
		ctx: OperationContext = {},
	) {
		if (name.trim() === '') {
			throw new UnexpectedError('A service account needs a name');
		}

		return await this.table.runInTransaction(ctx, async (tx) => {
			const serviceAccount = await tx.save(tx.create(ServiceAccount, { role }));
			serviceAccount.details = await tx.save(
				tx.create(ServiceAccountDetails, {
					userId: serviceAccount.id,
					name,
					description,
					createdById,
				}),
			);
			return serviceAccount;
		});
	}

	/**
	 * A page of the standalone accounts, newest first, with their role and
	 * creator, and the total count.
	 */
	async findStandaloneAccountsAndCount(
		{ skip, take }: { skip: number; take: number },
		ctx: OperationContext = {},
	): Promise<[ServiceAccount[], number]> {
		return await this.table.managerFor(ctx).findAndCount(ServiceAccount, {
			where: standaloneAccount,
			relations: { details: { createdBy: true }, role: true },
			order: { createdAt: 'DESC', id: 'ASC' },
			skip,
			take,
		});
	}

	/**
	 * A page of every service account, the accounts of agents included, newest
	 * first, with role and details. `search` matches the name, case ignored:
	 * the database folds both sides, so non-ASCII text matches on SQLite too.
	 * `excludeIds` leaves out those accounts, so the count and the pages stay right.
	 */
	async findAccountsAndCount(
		{
			skip,
			take,
			search,
			excludeIds = [],
		}: { skip: number; take: number; search?: string; excludeIds?: string[] },
		ctx: OperationContext = {},
	): Promise<[ServiceAccount[], number]> {
		const name = search
			? Raw((column) => `LOWER(${column}) LIKE LOWER(:nameSearch) ${LIKE_ESCAPE_CLAUSE}`, {
					nameSearch: `%${escapeLike(search)}%`,
				})
			: undefined;
		return await this.table.managerFor(ctx).findAndCount(ServiceAccount, {
			where: {
				...(excludeIds.length > 0 && { id: Not(In(excludeIds)) }),
				...(name && { details: { name } }),
			},
			relations: { details: true, role: true },
			order: { createdAt: 'DESC', id: 'ASC' },
			skip,
			take,
		});
	}

	/** The standalone account with this ID, with its role and creator. Null for the account of an agent. */
	async findStandaloneAccountById(
		id: string,
		ctx: OperationContext = {},
	): Promise<ServiceAccount | null> {
		return await this.table.managerFor(ctx).findOne(ServiceAccount, {
			where: { id, ...standaloneAccount },
			relations: { details: { createdBy: true }, role: true },
		});
	}

	/**
	 * Creates the account, its details, its personal project and the owner
	 * relation in one transaction. The project takes the account name, because a
	 * service account has no email.
	 *
	 * The account of an agent gets the read-only `project:agentOwner` role in its
	 * personal project. Full ownership is opt-in. Other accounts get
	 * `project:personalOwner`.
	 */
	async createWithPersonalProject(account: NewServiceAccount, ctx: OperationContext = {}) {
		return await this.table.runInTransaction(ctx, async (tx, txCtx) => {
			const serviceAccount = await this.create(account, txCtx);
			const project = await tx.save(
				tx.create(Project, {
					type: 'personal',
					name: account.name,
					creatorId: serviceAccount.id,
				}),
			);
			await tx.save(
				tx.create(ProjectRelation, {
					projectId: project.id,
					userId: serviceAccount.id,
					role: {
						slug:
							account.role.slug === GLOBAL_AGENT_ROLE_SLUG
								? PROJECT_AGENT_OWNER_ROLE_SLUG
								: PROJECT_OWNER_ROLE_SLUG,
					},
				}),
			);
			return { serviceAccount, project };
		});
	}

	/**
	 * Renames the account and its personal project in one transaction, because
	 * the project takes the account name. The name must not be blank.
	 */
	async rename(id: string, name: string, ctx: OperationContext = {}) {
		if (name.trim() === '') {
			throw new UnexpectedError('A service account needs a name');
		}

		await this.table.runInTransaction(ctx, async (tx) => {
			await tx.update(ServiceAccountDetails, { userId: id }, { name });
			await tx.update(Project, { type: 'personal', creatorId: id }, { name });
		});
	}

	/** The role of the account in its own personal project. Null when it has no personal project. */
	async findPersonalProjectRoleSlug(
		accountId: string,
		ctx: OperationContext = {},
	): Promise<string | null> {
		const relation = await this.table.managerFor(ctx).findOne(ProjectRelation, {
			select: { role: { slug: true } },
			where: { userId: accountId, project: { type: 'personal', creatorId: accountId } },
			relations: { role: true },
		});
		return relation?.role.slug ?? null;
	}

	/**
	 * Sets the role of the account in its own personal project. Returns false
	 * when the account has no personal project.
	 */
	async setPersonalProjectRole(
		accountId: string,
		roleSlug: PersonalProjectOwnerRoleSlug,
		ctx: OperationContext = {},
	): Promise<boolean> {
		return await this.table.runInTransaction(ctx, async (tx) => {
			const project = await tx.findOne(Project, {
				select: { id: true },
				where: { type: 'personal', creatorId: accountId },
			});
			if (!project) return false;

			const result = await tx.update(
				ProjectRelation,
				{ projectId: project.id, userId: accountId },
				{ role: { slug: roleSlug } },
			);
			return (result.affected ?? 0) > 0;
		});
	}
}
