import { DatabaseConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { BaseRepository } from './base-repository';
import {
	ServiceAccountClientCredential,
	type ServiceAccountClientCredentialType,
} from '../entities/service-account-client-credential';
import { type OperationContext, TransactionRunner } from '../services/transaction';

class ServiceAccountClientCredentialTable extends BaseRepository<ServiceAccountClientCredential> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(ServiceAccountClientCredential, dataSource.manager, transactionRunner);
	}
}

export type NewServiceAccountClientCredential = {
	serviceAccountId: string;
	trustedSourceId: string;
	clientId: string;
	type: ServiceAccountClientCredentialType;
	/** The secret, already encrypted. The repository never encrypts or decrypts. */
	secret: string;
};

/** The client credentials that n8n presents as a service account at a trusted source. */
@Service()
export class ServiceAccountClientCredentialRepository {
	private readonly table: ServiceAccountClientCredentialTable;

	constructor(
		dataSource: DataSource,
		transactionRunner: TransactionRunner,
		private readonly databaseConfig: DatabaseConfig,
	) {
		this.table = new ServiceAccountClientCredentialTable(dataSource, transactionRunner);
	}

	async findForSource(
		serviceAccountId: string,
		trustedSourceId: string,
		ctx: OperationContext,
	): Promise<ServiceAccountClientCredential | null> {
		return await this.table
			.managerFor(ctx)
			.findOneBy(ServiceAccountClientCredential, { serviceAccountId, trustedSourceId });
	}

	/**
	 * Stores the credential, or replaces the one that the account already has at
	 * this trusted source. Two requests at the same time do not fail: the later
	 * one wins. Returns `false` and stores nothing when the trusted source does
	 * not exist, so that the caller can go on without the credential.
	 */
	async upsertIfSourceExists(
		credential: NewServiceAccountClientCredential,
		ctx: OperationContext,
	): Promise<boolean> {
		const manager = this.table.managerFor(ctx);
		// The entity of a trusted source belongs to a module that can be off, so read the table.
		const source: unknown = await manager
			.createQueryBuilder()
			.select('1', 'found')
			.from(`${this.databaseConfig.tablePrefix}trusted_source`, 'source')
			.where('source.id = :id', { id: credential.trustedSourceId })
			.getRawOne();
		if (!source) return false;

		await manager.upsert(ServiceAccountClientCredential, { ...credential, updatedAt: new Date() }, [
			'serviceAccountId',
			'trustedSourceId',
		]);
		return true;
	}

	/**
	 * Deletes the credential only if it still holds this encrypted secret, so
	 * that a credential that another request stored in the meantime stays.
	 * Returns `true` when this call deleted it.
	 */
	async deleteIfUnchanged(
		serviceAccountId: string,
		trustedSourceId: string,
		secret: string,
		ctx: OperationContext,
	): Promise<boolean> {
		const { affected } = await this.table
			.managerFor(ctx)
			.delete(ServiceAccountClientCredential, { serviceAccountId, trustedSourceId, secret });
		return (affected ?? 0) > 0;
	}
}
