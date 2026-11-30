import type { OperationContext, Transaction, TransactionRunner } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { KnowledgeFileCleanupService } from '../../files/knowledge-file-cleanup.service';
import type { KnowledgeFileStorageReference } from '../../files/knowledge-file-store';
import type { KnowledgeCollectionFileRepository } from '../../repositories/knowledge-collection-file.repository';
import type { KnowledgeProjectDeletionRepository } from '../../repositories/knowledge-project-deletion.repository';
import { KnowledgeProjectDeletionService } from '../knowledge-project-deletion.service';

describe('KnowledgeProjectDeletionService', () => {
	// The integration tests check the result of each delete. This test checks the order of the steps.
	it('deletes the files of a user in a safe order and keeps the marker for the account transaction', async () => {
		const projectId = 'project-1';
		const files: KnowledgeFileStorageReference[] = [
			{ storedAt: 'db', storageKey: 'uuid-1' },
			{ storedAt: 's3', storageKey: 'knowledge-collections/c1/files/f2/content' },
		];
		const deletionRepository = mock<KnowledgeProjectDeletionRepository>();
		const fileRepository = mock<KnowledgeCollectionFileRepository>();
		const fileCleanupService = mock<KnowledgeFileCleanupService>();
		const transactions = mock<TransactionRunner>();
		const ctx: OperationContext = { trx: mock<Transaction>() };
		transactions.run.mockImplementation(async (_ctx, run) => await run(ctx));
		fileRepository.findStorageReferencesByProjectId.mockResolvedValue(files);
		const service = new KnowledgeProjectDeletionService(
			deletionRepository,
			fileRepository,
			fileCleanupService,
			transactions,
		);

		await service.deleteFilesBeforeUserDeletion(projectId);

		expect(fileRepository.deleteDatabaseContent).toHaveBeenCalledWith(['uuid-1'], ctx);
		expect(fileRepository.deleteByProjectId).toHaveBeenCalledWith(projectId, ctx);
		expect(fileCleanupService.deleteStoredFiles).toHaveBeenCalledWith([files[1]], { projectId });
		expect(deletionRepository.completeDeletion).not.toHaveBeenCalled();

		const callOrder = (fn: { mock: { invocationCallOrder: number[] } }) =>
			fn.mock.invocationCallOrder[0];
		expect(callOrder(deletionRepository.beginDeletion)).toBeLessThan(
			callOrder(fileRepository.findStorageReferencesByProjectId),
		);
		expect(callOrder(fileRepository.deleteByProjectId)).toBeLessThan(
			callOrder(fileCleanupService.deleteStoredFiles),
		);
	});
});
