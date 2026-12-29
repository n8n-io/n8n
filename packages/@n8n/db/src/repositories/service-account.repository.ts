import { Service } from '@n8n/di';
import { GLOBAL_AGENT_ROLE_SLUG, PROJECT_OWNER_ROLE_SLUG } from '@n8n/permissions';
import { DataSource, In, Not, Raw } from '@n8n/typeorm';
import { UnexpectedError } from '@n8n/errors';

import { BaseRepository } from './base-repository';
import { escapeLike, LIKE_ESCAPE_CLAUSE } from '../utils/escape-like';
import {
	Project,
	ProjectRelation,
	type Role,
	ServiceAccount,
	ServiceAccountDetails,
} from '../entities';
import { type OperationContext, TransactionRunner } from '../services/transaction';

class ServiceAccountTable extends BaseRepository<ServiceAccount> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(ServiceAccount, dataSource.manager, transactionRunner);
	}

	override managerFor(ctx: OperationContext) {
		return super.managerFor(ctx);
	}
}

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

	/** The ID and name of each service account in `ids`. */
	async findNamesByIds(
		ids: string[],
		ctx: OperationContext = {},
	): Promise<Array<{ id: string; name: string }>> {
		if (ids.length === 0) return [];
		const accounts = await this.table.managerFor(ctx).find(ServiceAccount, {
			where: { id: In(ids) },
			relations: { details: true },
		});
		return accounts.map((account) => ({ id: account.id, name: account.details.name }));
	}

	/** The account with its role, so that a caller can build its principal. */
	async findWithRoleById(id: string, ctx: OperationContext = {}): Promise<ServiceAccount | null> {
		return await this.table.managerFor(ctx).findOne(ServiceAccount, {
			where: { id },
			relations: { role: true },
		});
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
	 * creator, and the total count. `search` matches part of the name, in any case.
	 */
	async findStandaloneAccountsAndCount(
		{ skip, take, search }: { skip: number; take: number; search?: string },
		ctx: OperationContext = {},
	): Promise<[ServiceAccount[], number]> {
		return await this.table.managerFor(ctx).findAndCount(ServiceAccount, {
			where: search
				? {
						...standaloneAccount,
						details: {
							name: Raw((column) => `LOWER(${column}) LIKE LOWER(:search) ${LIKE_ESCAPE_CLAUSE}`, {
								search: `%${escapeLike(search)}%`,
							}),
						},
					}
				: standaloneAccount,
			relations: { details: { createdBy: true }, role: true },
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
	 * Like `findStandaloneAccountById`, but locks the account row until the
	 * transaction in `ctx` ends, so that two updates of the account run one
	 * after the other. Call it inside a transaction.
	 */
	async findStandaloneAccountByIdForUpdate(
		id: string,
		ctx: OperationContext,
	): Promise<ServiceAccount | null> {
		const manager = this.table.managerFor(ctx);
		return await manager.findOne(ServiceAccount, {
			where: { id, ...standaloneAccount },
			relations: { details: { createdBy: true }, role: true },
			// SQLite runs one write transaction at a time, so it needs no lock.
			// Postgres cannot lock the outer joins, so lock the account row only.
			...(manager.connection.options.type === 'postgres'
				? { lock: { mode: 'pessimistic_write' as const, tables: ['user'] } }
				: {}),
		});
	}

	/**
	 * Creates the account, its details, its personal project and the owner
	 * relation in one transaction. The project takes the account name, because a
	 * service account has no email.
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
					role: { slug: PROJECT_OWNER_ROLE_SLUG },
				}),
			);
			return { serviceAccount, project };
		});
	}

	/**
	 * Changes the name, the description and the role of an account in one
	 * transaction. A new name also renames the personal project, because the
	 * project takes the account name. A `null` description removes it.
	 *
	 * Returns `false` and changes nothing when the account no longer exists.
	 */
	async update(
		id: string,
		{ name, description, role }: { name?: string; description?: string | null; role?: Role },
		ctx: OperationContext = {},
	): Promise<boolean> {
		if (name !== undefined && name.trim() === '') {
			throw new UnexpectedError('A service account needs a name');
		}

		return await this.table.runInTransaction(ctx, async (tx) => {
			// Every update writes the details row, so a deleted account shows as no changed row.
			const { affected } = await tx.update(
				ServiceAccountDetails,
				{ userId: id },
				{
					...(name !== undefined && { name }),
					...(description !== undefined && { description }),
					updatedAt: new Date(),
				},
			);
			if (!affected) return false;

			if (name !== undefined) {
				await tx.update(Project, { type: 'personal', creatorId: id }, { name });
			}
			if (role !== undefined) {
				await tx.update(ServiceAccount, { id }, { role: { slug: role.slug } });
			}
			return true;
		});
	}

	/**
	 * Disables or enables an account, only if it is in the other state. Returns
	 * `true` when this call changed it, and `false` when the account is gone or
	 * another request changed it first.
	 */
	async setDisabled(id: string, disabled: boolean, ctx: OperationContext = {}): Promise<boolean> {
		const { affected } = await this.table
			.managerFor(ctx)
			.update(ServiceAccount, { id, disabled: !disabled }, { disabled });
		return (affected ?? 0) > 0;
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
}
