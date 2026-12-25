import type { Logger } from '@n8n/backend-common';
import type { ExecutionDataJsonStore } from '@n8n/backend-services';
import { AzureBlobService } from '@n8n/blob-storage/azure-blob';
import { ObjectStoreService } from '@n8n/blob-storage/object-store';
import type { BinaryDataRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import type { ErrorReporter, FsByteStoreService, StorageConfig } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import type { KnowledgeConsumerScope } from '../../knowledge-consumer-scope';
import type { KnowledgeFileCleanupRepository } from '../../repositories/knowledge-file-cleanup.repository';
import {
	KnowledgeFileCleanupService,
	STORED_FILE_DELETE_ATTEMPTS,
} from '../knowledge-file-cleanup.service';
import { KnowledgeFileStore, type KnowledgeFileStorageReference } from '../knowledge-file-store';

describe('KnowledgeFileCleanupService', () => {
	const scope: KnowledgeConsumerScope = {
		kind: 'agent',
		projectId: 'project-1',
		agentId: 'agent-1',
	};
	const fileCleanupRepository = mock<KnowledgeFileCleanupRepository>();
	const fsByteStore = mock<FsByteStoreService>();
	const binaryDataRepository = mock<BinaryDataRepository>();
	const objectStore = mock<ObjectStoreService>();
	const azureBlob = mock<AzureBlobService>();
	const executionDataJsonStore = mock<ExecutionDataJsonStore>();
	const errorReporter = mock<ErrorReporter>();
	const logger = mock<Logger>();
	let service: KnowledgeFileCleanupService;

	beforeEach(() => {
		vi.resetAllMocks();
		logger.scoped.mockReturnValue(logger);
		Container.set(ObjectStoreService, objectStore);
		Container.set(AzureBlobService, azureBlob);
		const fileStore = new KnowledgeFileStore(
			fsByteStore,
			mock<StorageConfig>(),
			binaryDataRepository,
			errorReporter,
		);
		service = new KnowledgeFileCleanupService(
			fileCleanupRepository,
			fileStore,
			executionDataJsonStore,
			errorReporter,
			logger,
		);
	});

	it('deletes the stored content of the agent files and of the private collection files, from each byte store', async () => {
		executionDataJsonStore.hasLocation.mockReturnValue(true);
		const legacyKey = 'agents/agent-1/knowledge-files/legacy/binary_data/file-1';
		fileCleanupRepository.findStorageReferencesByAgentId.mockResolvedValue([
			{ storedAt: 's3', storageKey: 's3-key' },
			{ storedAt: 'az', storageKey: 'azure-key' },
			{ storedAt: 'db', storageKey: 'database-key' },
			{ storedAt: 'fs', storageKey: 'filesystem-key' },
			{ storedAt: 'fs', storageKey: legacyKey },
		]);
		fileCleanupRepository.findPrivateCollectionStorageReferencesByAgentId.mockResolvedValue([
			{ storedAt: 'db', storageKey: 'private-database-key' },
			{ storedAt: 'fs', storageKey: 'private-filesystem-key' },
		]);

		await service.deleteStoredBytes(scope);

		expect(fileCleanupRepository.findStorageReferencesByAgentId).toHaveBeenCalledWith(
			scope.agentId,
		);
		expect(
			fileCleanupRepository.findPrivateCollectionStorageReferencesByAgentId,
		).toHaveBeenCalledWith(scope.agentId);
		expect(objectStore.deleteByKeys).toHaveBeenCalledExactlyOnceWith(['s3-key']);
		expect(azureBlob.delete).toHaveBeenCalledExactlyOnceWith('azure-key');
		expect(binaryDataRepository.deleteByFileIds).toHaveBeenCalledExactlyOnceWith([
			'database-key',
			'private-database-key',
		]);
		expect(fsByteStore.delete).toHaveBeenCalledExactlyOnceWith([
			'filesystem-key',
			legacyKey,
			`${legacyKey}.metadata`,
			'private-filesystem-key',
		]);
		expect(errorReporter.error).not.toHaveBeenCalled();
	});

	it('skips byte-store setup when the agent has no files in either place', async () => {
		fileCleanupRepository.findStorageReferencesByAgentId.mockResolvedValue([]);
		fileCleanupRepository.findPrivateCollectionStorageReferencesByAgentId.mockResolvedValue([]);

		await service.deleteStoredBytes(scope);

		expect(executionDataJsonStore.hasLocation).not.toHaveBeenCalled();
		expect(binaryDataRepository.deleteByFileIds).not.toHaveBeenCalled();
		expect(fsByteStore.delete).not.toHaveBeenCalled();
	});

	it('passes a storage failure to the caller that owns best-effort agent deletion', async () => {
		const error = new Error('Storage unavailable');
		fileCleanupRepository.findStorageReferencesByAgentId.mockResolvedValue([
			{ storedAt: 'fs', storageKey: 'filesystem-key' },
		]);
		fileCleanupRepository.findPrivateCollectionStorageReferencesByAgentId.mockResolvedValue([]);
		fsByteStore.delete.mockRejectedValue(error);

		await expect(service.deleteStoredBytes(scope)).rejects.toBe(error);
	});

	describe('deleteStoredFiles', () => {
		const files: KnowledgeFileStorageReference[] = [
			{ storedAt: 'fs', storageKey: 'knowledge-collections/c1/files/f1/content' },
			{ storedAt: 'fs', storageKey: 'knowledge-collections/c1/files/f2/content' },
		];
		const logContext = { collectionId: 'c1' };

		afterEach(() => {
			vi.useRealTimers();
		});

		/** Runs the delete with fake timers, so the waits between attempts take no time. */
		async function deleteStoredFiles(references: KnowledgeFileStorageReference[]) {
			vi.useFakeTimers();
			const deletion = service.deleteStoredFiles(references, logContext);
			await vi.runAllTimersAsync();
			await deletion;
		}

		it('deletes the stored content of each file', async () => {
			await deleteStoredFiles(files);

			expect(fsByteStore.delete).toHaveBeenCalledExactlyOnceWith([
				'knowledge-collections/c1/files/f1/content',
				'knowledge-collections/c1/files/f2/content',
			]);
			expect(logger.warn).not.toHaveBeenCalled();
			expect(errorReporter.error).not.toHaveBeenCalled();
		});

		it('does nothing when there are no files', async () => {
			await deleteStoredFiles([]);

			expect(executionDataJsonStore.hasLocation).not.toHaveBeenCalled();
			expect(fsByteStore.delete).not.toHaveBeenCalled();
		});

		it('tries again after a failure and stops when the delete works', async () => {
			fsByteStore.delete.mockRejectedValueOnce(new Error('Storage busy'));

			await deleteStoredFiles(files);

			expect(fsByteStore.delete).toHaveBeenCalledTimes(2);
			expect(logger.warn).not.toHaveBeenCalled();
			expect(errorReporter.error).not.toHaveBeenCalled();
		});

		it('logs and reports the error after the last attempt, and does not throw', async () => {
			const error = new Error('Storage unavailable');
			fsByteStore.delete.mockRejectedValue(error);

			await deleteStoredFiles(files);

			expect(fsByteStore.delete).toHaveBeenCalledTimes(STORED_FILE_DELETE_ATTEMPTS);
			expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
				'Failed to delete the stored content of knowledge collection files',
				{
					collectionId: 'c1',
					fileCount: 2,
					storageKeys: [
						'knowledge-collections/c1/files/f1/content',
						'knowledge-collections/c1/files/f2/content',
					],
					error: 'Storage unavailable',
				},
			);
			expect(errorReporter.error).toHaveBeenCalledExactlyOnceWith(error, {
				shouldBeLogged: false,
				extra: { collectionId: 'c1', fileCount: 2 },
			});
		});
	});
});
