import { Service } from '@n8n/di';
import type { EntityManager } from '@n8n/typeorm';
import { DataSource, In } from '@n8n/typeorm';

import {
	CredentialsEntity,
	DeletedCredential,
	DeletedCredentialSharing,
	SharedCredentials,
} from '../entities';
import type { OperationContext } from '../services/transaction';
import { TransactionRunner } from '../services/transaction';
import { chunkIds } from '../utils/chunk-ids';
import { BaseRepository } from './base-repository';
import type { CredentialAccessRoles } from './credential-access.repository';

class DeletedCredentialTable extends BaseRepository<DeletedCredential> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(DeletedCredential, dataSource.manager, transactionRunner);
	}
}

/**
 * Who could use a credential when it was deleted. A deletion copies the credential's
 * sharing rows and its `isGlobal` flag here, so that execution redaction can answer
 * "could this user use the credential" after the credential is gone, with the same
 * rules and the user's current project memberships.
 */
@Service()
export class DeletedCredentialAccessRepository {
	private readonly table: DeletedCredentialTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new DeletedCredentialTable(dataSource, transactionRunner);
	}

	/**
	 * Copies the access of project credentials that are about to be deleted. Call it in
	 * the transaction that deletes them, before the delete removes the sharing rows.
	 * The record of an earlier deletion of the same id is replaced.
	 */
	async recordDeletion(credentialIds: string[], ctx: OperationContext = {}): Promise<void> {
		if (credentialIds.length === 0) return;
		const manager = this.table.managerFor(ctx);
		// The rows stay locked until the deletion commits, so that the record has the access
		// at the deletion. SQLite has no row locks and runs one write transaction at a time.
		const lock =
			manager.connection.options.type === 'postgres'
				? { lock: { mode: 'pessimistic_write' as const } }
				: {};

		for (const chunk of chunkIds([...new Set(credentialIds)])) {
			// Instance-scoped credentials never reach a workflow, so no execution needs them.
			const credentials = await manager.find(CredentialsEntity, {
				select: { id: true, isGlobal: true },
				where: { id: In(chunk), usageScope: 'project' },
				...lock,
			});
			if (credentials.length === 0) continue;
			const recordedIds = credentials.map((c) => c.id);

			const sharings = await manager.find(SharedCredentials, {
				select: { credentialsId: true, projectId: true, role: true },
				where: { credentialsId: In(recordedIds) },
				...lock,
			});

			const deletedAt = new Date();
			await manager.upsert(
				DeletedCredential,
				credentials.map((c) => ({ credentialId: c.id, isGlobal: c.isGlobal, deletedAt })),
				['credentialId'],
			);
			await manager.delete(DeletedCredentialSharing, { credentialId: In(recordedIds) });
			if (sharings.length > 0) {
				await manager.insert(
					DeletedCredentialSharing,
					sharings.map((s) => ({
						credentialId: s.credentialsId,
						projectId: s.projectId,
						role: s.role,
					})),
				);
			}
		}
	}

	/**
	 * Moves the recorded access of one project to another, with the rules that
	 * `CredentialsService.transferAll` uses for live credentials. An owner sharing
	 * replaces the sharing that the target project has. Another sharing moves only when
	 * the target project has no sharing for the credential.
	 */
	async transferAll(fromProjectId: string, toProjectId: string, trx: EntityManager): Promise<void> {
		const sharings = await trx.find(DeletedCredentialSharing, {
			select: { credentialId: true, projectId: true, role: true },
			where: { projectId: In([fromProjectId, toProjectId]) },
		});
		const fromSharings = sharings.filter((s) => s.projectId === fromProjectId);
		if (fromSharings.length === 0) return;

		const sharedWithTarget = new Set(
			sharings.filter((s) => s.projectId === toProjectId).map((s) => s.credentialId),
		);
		const moved = fromSharings
			.filter((s) => s.role === 'credential:owner' || !sharedWithTarget.has(s.credentialId))
			.map((s) => ({ credentialId: s.credentialId, projectId: toProjectId, role: s.role }));

		await trx.delete(DeletedCredentialSharing, { projectId: fromProjectId });
		for (const chunk of chunkIds(moved)) {
			await trx.upsert(DeletedCredentialSharing, chunk, ['credentialId', 'projectId']);
		}
	}

	/**
	 * Makes `toProjectId` the owner of the deleted credentials that `fromProjectId`
	 * owned, like `SharedCredentialsRepository.makeOwner` does for live credentials
	 * when a project is deleted with a transfer. The other sharings of
	 * `fromProjectId` go with the project.
	 */
	async moveOwnedToProject(
		fromProjectId: string,
		toProjectId: string,
		ctx: OperationContext = {},
	): Promise<void> {
		const manager = this.table.managerFor(ctx);
		const owned = await manager.find(DeletedCredentialSharing, {
			select: { credentialId: true },
			where: { projectId: fromProjectId, role: 'credential:owner' },
		});
		const moved = owned.map((s) => ({
			credentialId: s.credentialId,
			projectId: toProjectId,
			role: 'credential:owner' as const,
		}));
		for (const chunk of chunkIds(moved)) {
			await manager.upsert(DeletedCredentialSharing, chunk, ['credentialId', 'projectId']);
		}
	}

	/** The ids among `credentialIds` whose access was recorded when they were deleted. */
	async findRecordedIds(credentialIds: string[], ctx: OperationContext = {}): Promise<Set<string>> {
		const result = new Set<string>();
		const manager = this.table.managerFor(ctx);
		for (const chunk of chunkIds(credentialIds)) {
			const rows = await manager.find(DeletedCredential, {
				select: { credentialId: true },
				where: { credentialId: In(chunk) },
			});
			for (const row of rows) result.add(row.credentialId);
		}
		return result;
	}

	/**
	 * The recorded ids that `access` reaches through a project the user belongs to.
	 * The deleted-credential counterpart of
	 * `CredentialAccessRepository.findProjectCredentialIdsForUser`.
	 */
	async findIdsSharedWithUser(
		credentialIds: string[],
		access: CredentialAccessRoles,
		ctx: OperationContext = {},
	): Promise<Set<string>> {
		const result = new Set<string>();
		if (access.credentialRoles.length === 0 || access.projectRoles.length === 0) return result;
		const manager = this.table.managerFor(ctx);
		for (const chunk of chunkIds(credentialIds)) {
			const rows = await manager.find(DeletedCredentialSharing, {
				select: { credentialId: true },
				where: {
					credentialId: In(chunk),
					role: In(access.credentialRoles),
					project: {
						projectRelations: { role: In(access.projectRoles), userId: access.userId },
					},
				},
			});
			for (const row of rows) result.add(row.credentialId);
		}
		return result;
	}

	/**
	 * The recorded ids that were shared with a team project. The deleted-credential
	 * counterpart of `CredentialAccessRepository.findTeamProjectCredentialIds`.
	 */
	async findIdsSharedWithTeamProject(
		credentialIds: string[],
		credentialRoles: string[],
		ctx: OperationContext = {},
	): Promise<Set<string>> {
		const result = new Set<string>();
		if (credentialRoles.length === 0) return result;
		const manager = this.table.managerFor(ctx);
		for (const chunk of chunkIds(credentialIds)) {
			const rows = await manager.find(DeletedCredentialSharing, {
				select: { credentialId: true },
				where: {
					credentialId: In(chunk),
					role: In(credentialRoles),
					project: { type: 'team' },
				},
			});
			for (const row of rows) result.add(row.credentialId);
		}
		return result;
	}

	/** The recorded ids that were global, which every user could use. */
	async findGlobalIds(credentialIds: string[], ctx: OperationContext = {}): Promise<Set<string>> {
		const result = new Set<string>();
		const manager = this.table.managerFor(ctx);
		for (const chunk of chunkIds(credentialIds)) {
			const rows = await manager.find(DeletedCredential, {
				select: { credentialId: true },
				where: { credentialId: In(chunk), isGlobal: true },
			});
			for (const row of rows) result.add(row.credentialId);
		}
		return result;
	}
}
