import type { OperationContext, Transaction } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { KnowledgeFileCleanupService } from '../../files/knowledge-file-cleanup.service';
import type { KnowledgeFileStorageReference } from '../../files/knowledge-file-store';
import type { KnowledgeCollectionFileRepository } from '../../repositories/knowledge-collection-file.repository';
import type { KnowledgeMcpServerFileRepository } from '../../repositories/knowledge-mcp-server-file.repository';
import type { KnowledgeProjectDeletionRepository } from '../../repositories/knowledge-project-deletion.repository';
import { KnowledgeProjectDeletionService } from '../knowledge-project-deletion.service';

describe('KnowledgeProjectDeletionService', () => {
	// The integration tests check the result of each delete. This test checks when each step runs.
	it('deletes the database content of a user in the account transaction, and the rest after the commit', async () => {
		const projectId = 'project-1';
		const files: KnowledgeFileStorageReference[] = [
			{ storedAt: 'db', storageKey: 'uuid-1' },
			{ storedAt: 's3', storageKey: 'mcp-servers/s1/files/f2/content' },
		];
		const deletionRepository = mock<KnowledgeProjectDeletionRepository>();
		const fileRepository = mock<KnowledgeCollectionFileRepository>();
		const serverFileRepository = mock<KnowledgeMcpServerFileRepository>();
		const fileCleanupService = mock<KnowledgeFileCleanupService>();
		const ctx: OperationContext = { trx: mock<Transaction>() };
		fileRepository.findStorageReferencesByProjectId.mockResolvedValue([files[0]]);
		// The files of the custom MCP servers of the project go with the collection files.
		serverFileRepository.findStorageReferencesByProjectId.mockResolvedValue([files[1]]);
		const service = new KnowledgeProjectDeletionService(
			deletionRepository,
			fileRepository,
			serverFileRepository,
			fileCleanupService,
		);

		const afterCommit = await service.deleteFilesInUserDeletion(projectId, ctx);

		expect(fileRepository.deleteDatabaseContent).toHaveBeenCalledWith(['uuid-1'], ctx);
		expect(serverFileRepository.findStorageReferencesByProjectId).toHaveBeenCalledWith(
			projectId,
			ctx,
		);
		expect(fileCleanupService.deleteStoredFiles).not.toHaveBeenCalled();
		expect(deletionRepository.lockProject.mock.invocationCallOrder[0]).toBeLessThan(
			fileRepository.findStorageReferencesByProjectId.mock.invocationCallOrder[0],
		);

		await afterCommit();

		expect(fileCleanupService.deleteStoredFiles).toHaveBeenCalledWith([files[1]], { projectId });
	});
});
