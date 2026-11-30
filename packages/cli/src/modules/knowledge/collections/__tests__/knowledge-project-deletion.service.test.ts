import type { OperationContext, Transaction, TransactionRunner } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { KnowledgeFileCleanupService } from '../../files/knowledge-file-cleanup.service';
import type { KnowledgeFileStorageReference } from '../../files/knowledge-file-store';
import type { KnowledgeCollectionFileRepository } from '../../repositories/knowledge-collection-file.repository';
import type { KnowledgeProjectDeletionRepository } from '../../repositories/knowledge-project-deletion.repository';
import { KnowledgeProjectDeletionService } from '../knowledge-project-deletion.service';

const projectId = 'project-1';
const files: KnowledgeFileStorageReference[] = [
	{ storedAt: 'db', storageKey: 'uuid-1' },
	{ storedAt: 's3', storageKey: 'knowledge-collections/c1/files/f2/content' },
	{ storedAt: 'fs', storageKey: 'knowledge-collections/c2/files/f3/content' },
];
const filesStoredOutsideDatabase = files.slice(1);

function makeService() {
	const deletionRepository = mock<KnowledgeProjectDeletionRepository>();
	const fileRepository = mock<KnowledgeCollectionFileRepository>();
	const fileCleanupService = mock<KnowledgeFileCleanupService>();
	const transactions = mock<TransactionRunner>();
	const transactionCtx: OperationContext = { trx: mock<Transaction>() };
	transactions.run.mockImplementation(async (_ctx, run) => await run(transactionCtx));
	fileRepository.findStorageReferencesByProjectId.mockResolvedValue(files);

	return {
		service: new KnowledgeProjectDeletionService(
			deletionRepository,
			fileRepository,
			fileCleanupService,
			transactions,
		),
		deletionRepository,
		fileRepository,
		fileCleanupService,
		transactionCtx,
	};
}

describe('KnowledgeProjectDeletionService', () => {
	it('sets the deletion marker when a project delete begins', async () => {
		const { service, deletionRepository } = makeService();

		await service.beginProjectDeletion(projectId);

		expect(deletionRepository.beginDeletion).toHaveBeenCalledExactlyOnceWith(projectId);
	});

	describe('completeProjectDeletion', () => {
		it('deletes the database content and the marker in the transaction of the caller', async () => {
			const { service, deletionRepository, fileRepository } = makeService();
			const ctx: OperationContext = { trx: mock<Transaction>() };

			const result = await service.completeProjectDeletion(projectId, ctx);

			expect(fileRepository.findStorageReferencesByProjectId).toHaveBeenCalledWith(projectId, ctx);
			expect(fileRepository.deleteDatabaseContent).toHaveBeenCalledWith(['uuid-1'], ctx);
			expect(deletionRepository.completeDeletion).toHaveBeenCalledWith(projectId, ctx);
			expect(result).toEqual(filesStoredOutsideDatabase);
		});
	});

	it('deletes the content outside the database with the project in the log context', async () => {
		const { service, fileCleanupService } = makeService();

		await service.deleteStoredFiles(projectId, filesStoredOutsideDatabase);

		expect(fileCleanupService.deleteStoredFiles).toHaveBeenCalledExactlyOnceWith(
			filesStoredOutsideDatabase,
			{ projectId },
		);
	});

	describe('deleteFilesBeforeUserDeletion', () => {
		it('sets the marker, deletes the rows and database content in one transaction, then the rest', async () => {
			const { service, deletionRepository, fileRepository, fileCleanupService, transactionCtx } =
				makeService();

			await service.deleteFilesBeforeUserDeletion(projectId);

			expect(deletionRepository.beginDeletion).toHaveBeenCalledWith(projectId);
			expect(fileRepository.findStorageReferencesByProjectId).toHaveBeenCalledWith(
				projectId,
				transactionCtx,
			);
			expect(fileRepository.deleteDatabaseContent).toHaveBeenCalledWith(['uuid-1'], transactionCtx);
			expect(fileRepository.deleteByProjectId).toHaveBeenCalledWith(projectId, transactionCtx);
			expect(fileCleanupService.deleteStoredFiles).toHaveBeenCalledWith(
				filesStoredOutsideDatabase,
				{ projectId },
			);

			const markerOrder = deletionRepository.beginDeletion.mock.invocationCallOrder[0];
			const readOrder = fileRepository.findStorageReferencesByProjectId.mock.invocationCallOrder[0];
			const rowDeleteOrder = fileRepository.deleteByProjectId.mock.invocationCallOrder[0];
			const contentDeleteOrder = fileCleanupService.deleteStoredFiles.mock.invocationCallOrder[0];
			expect(markerOrder).toBeLessThan(readOrder);
			expect(rowDeleteOrder).toBeLessThan(contentDeleteOrder);
		});

		it('keeps the marker, so that it goes with the account transaction', async () => {
			const { service, deletionRepository } = makeService();

			await service.deleteFilesBeforeUserDeletion(projectId);

			expect(deletionRepository.completeDeletion).not.toHaveBeenCalled();
		});
	});

	it('removes the marker in the account transaction', async () => {
		const { service, deletionRepository } = makeService();
		const ctx: OperationContext = { trx: mock<Transaction>() };

		await service.completeUserDeletion(projectId, ctx);

		expect(deletionRepository.completeDeletion).toHaveBeenCalledExactlyOnceWith(projectId, ctx);
	});
});
