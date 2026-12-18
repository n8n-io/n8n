import { Service } from '@n8n/di';
<<<<<<< HEAD
import { PROJECT_OWNER_ROLE_SLUG } from '@n8n/permissions';
import { DataSource } from '@n8n/typeorm';
=======
import { GLOBAL_AGENT_ROLE_SLUG, PROJECT_OWNER_ROLE_SLUG } from '@n8n/permissions';
import { DataSource, In, Not, Raw } from '@n8n/typeorm';
>>>>>>> d1a2ed89d (feat(core, editor): Show who started an execution in the execution lists (#46235))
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
};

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
	async create({ name, role }: NewServiceAccount, ctx: OperationContext = {}) {
		if (name.trim() === '') {
			throw new UnexpectedError('A service account needs a name');
		}

		return await this.table.runInTransaction(ctx, async (tx) => {
			const serviceAccount = await tx.save(tx.create(ServiceAccount, { role }));
			serviceAccount.details = await tx.save(
				tx.create(ServiceAccountDetails, { userId: serviceAccount.id, name }),
			);
			return serviceAccount;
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
