import type { OperationContext, Transaction, TransactionRunner } from '@n8n/db';
import { NotFoundError } from '@n8n/errors';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'vitest-mock-extended';

import { makeKnowledgeAvailabilityService } from '../../__tests__/test-utils/knowledge-availability.service';
import type { KnowledgeCollectionCatalogService } from '../../collections/knowledge-collection-catalog.service';
import type { KnowledgeCollectionFileService } from '../../collections/knowledge-collection-file.service';
import type { AgentFile, KnowledgeCollection, KnowledgeFile } from '../../entities';
import type { KnowledgeConsumerScope } from '../../knowledge-consumer-scope';
import type { KnowledgeCollectionFileRepository } from '../../repositories/knowledge-collection-file.repository';
import type { KnowledgeCollectionRepository } from '../../repositories/knowledge-collection.repository';
import type { KnowledgeFileRepository } from '../../repositories/knowledge-file.repository';
import type { KnowledgeFileCleanupService } from '../knowledge-file-cleanup.service';
import type { KnowledgeFileService, KnowledgeWriteRunner } from '../knowledge-file.service';
import type { KnowledgeOwnFileReaderService } from '../knowledge-own-file-reader.service';
import { KnowledgeOwnFilesService } from '../knowledge-own-files.service';
import { agentStorageLimitError } from '../knowledge-storage-limit.error';
import type { KnowledgeStorageUsageService } from '../knowledge-storage-usage.service';

vi.unmock('node:fs');
vi.unmock('node:fs/promises');

const scope: KnowledgeConsumerScope = { kind: 'agent', projectId: 'project-1', agentId: 'agent-1' };
const privateCollection = mock<KnowledgeCollection>({ id: 'private-1', agentId: 'agent-1' });
const writeFence: KnowledgeWriteRunner = async (write) => await write({});
const createdAt = new Date('2026-12-01T10:00:00.000Z');

function makeService({ collectionsEnabled = true }: { collectionsEnabled?: boolean } = {}) {
	const knowledgeFileService = mock<KnowledgeFileService>();
	const catalogService = mock<KnowledgeCollectionCatalogService>();
	const collectionFileService = mock<KnowledgeCollectionFileService>();
	const collectionRepository = mock<KnowledgeCollectionRepository>();
	const collectionFileRepository = mock<KnowledgeCollectionFileRepository>();
	const storageUsage = mock<KnowledgeStorageUsageService>();
	const ownFileReader = mock<KnowledgeOwnFileReaderService>();
	const fileRepository = mock<KnowledgeFileRepository>();
	const fileCleanupService = mock<KnowledgeFileCleanupService>();
	collectionRepository.findPrivateByAgentId.mockResolvedValue(null);
	collectionFileRepository.findByCollectionId.mockResolvedValue([]);
	knowledgeFileService.listFiles.mockResolvedValue([]);
	knowledgeFileService.readFileContent.mockResolvedValue(null);
	knowledgeFileService.deleteFile.mockResolvedValue(false);

	// Records whether the transaction committed, so a test can check what runs after it.
	const transactionCtx: OperationContext = { trx: mock<Transaction>() };
	const transactions = mock<TransactionRunner>();
	const transaction = { committed: false };
	transactions.run.mockImplementation(async (_ctx, fn) => {
		const result = await fn(transactionCtx);
		transaction.committed = true;
		return result;
	});

	return {
		service: new KnowledgeOwnFilesService(
			makeKnowledgeAvailabilityService({ collectionsFlag: collectionsEnabled }),
			knowledgeFileService,
			catalogService,
			collectionFileService,
			collectionRepository,
			collectionFileRepository,
			storageUsage,
			ownFileReader,
			fileRepository,
			transactions,
			fileCleanupService,
		),
		knowledgeFileService,
		catalogService,
		collectionFileService,
		collectionRepository,
		collectionFileRepository,
		storageUsage,
		ownFileReader,
		fileRepository,
		fileCleanupService,
		transactions,
		transactionCtx,
		transaction,
	};
}

describe('KnowledgeOwnFilesService with collections on', () => {
	it('shows no files for an agent without a private collection, and creates none', async () => {
		const { service, collectionFileService, catalogService, knowledgeFileService } = makeService();
		const ownFiles = await service.ownFiles(scope);

		await expect(ownFiles.list()).resolves.toEqual([]);
		await expect(ownFiles.readContent('file-1')).rejects.toThrow(NotFoundError);
		await expect(ownFiles.delete('file-1', writeFence)).resolves.toBe(false);
		expect(catalogService.getOrCreatePrivateAgentCollection).not.toHaveBeenCalled();
		expect(collectionFileService.deletePrivateFile).not.toHaveBeenCalled();
		expect(knowledgeFileService.refreshMirrorAfterDelete).not.toHaveBeenCalled();
	});

	it.each([
		{ filesLeft: true, description: 'refreshes the mirror' },
		{ filesLeft: false, description: 'lets the mirror refresh remove the sandbox' },
	])('deletes a file of the private collection and $description', async ({ filesLeft }) => {
		const {
			service,
			collectionRepository,
			collectionFileService,
			knowledgeFileService,
			ownFileReader,
		} = makeService();
		collectionRepository.findPrivateByAgentId.mockResolvedValue(privateCollection);
		collectionFileService.deletePrivateFile.mockResolvedValue(true);
		ownFileReader.hasFiles.mockResolvedValue(filesLeft);

		await expect((await service.ownFiles(scope)).delete('file-1', writeFence)).resolves.toBe(true);

		expect(collectionFileService.deletePrivateFile).toHaveBeenCalledWith(
			privateCollection,
			'file-1',
		);
		expect(knowledgeFileService.refreshMirrorAfterDelete).toHaveBeenCalledExactlyOnceWith(
			scope,
			filesLeft,
			writeFence,
		);
	});

	it('does not refresh the mirror when the private collection has no file with the id', async () => {
		const { service, collectionRepository, collectionFileService, knowledgeFileService } =
			makeService();
		collectionRepository.findPrivateByAgentId.mockResolvedValue(privateCollection);
		collectionFileService.deletePrivateFile.mockResolvedValue(false);

		await expect((await service.ownFiles(scope)).delete('missing', writeFence)).resolves.toBe(
			false,
		);

		expect(knowledgeFileService.refreshMirrorAfterDelete).not.toHaveBeenCalled();
	});

	it('lists the files of the private collection as files of the agent', async () => {
		const { service, collectionRepository, collectionFileRepository } = makeService();
		collectionRepository.findPrivateByAgentId.mockResolvedValue(privateCollection);
		collectionFileRepository.findByCollectionId.mockResolvedValue([
			mock<KnowledgeFile>({
				id: 'file-1',
				knowledgeCollectionId: 'private-1',
				name: 'guide.txt',
				mimeType: 'text/plain',
				fileSizeBytes: 5,
				createdAt,
			}),
		]);

		await expect((await service.ownFiles(scope)).list()).resolves.toEqual([
			{
				id: 'file-1',
				agentId: 'agent-1',
				fileName: 'guide.txt',
				mimeType: 'text/plain',
				fileSizeBytes: 5,
				createdAt: '2026-12-01T10:00:00.000Z',
			},
		]);
	});

	it('creates the private collection on upload, stores the files in it inside the fence of the agent, and refreshes the mirror', async () => {
		const { service, catalogService, collectionFileService, knowledgeFileService } = makeService();
		catalogService.getOrCreatePrivateAgentCollection.mockResolvedValue(privateCollection);
		collectionFileService.uploadPrivateFiles.mockResolvedValue([
			{
				file: {
					id: 'file-1',
					collectionId: 'private-1',
					fileName: 'guide.txt',
					mimeType: 'text/plain',
					fileSizeBytes: 5,
					createdAt: '2026-12-01T10:00:00.000Z',
				},
				contentHash: 'hash',
			},
		]);
		const files = [mock<Express.Multer.File>()];

		const results = await (await service.ownFiles(scope)).upload(
			files,
			{ identityId: 'service-account-1', agentName: 'Support agent', createdById: 'user-1' },
			writeFence,
		);

		expect(results).toEqual([
			{
				file: {
					id: 'file-1',
					agentId: 'agent-1',
					fileName: 'guide.txt',
					mimeType: 'text/plain',
					fileSizeBytes: 5,
					createdAt: '2026-12-01T10:00:00.000Z',
				},
				contentHash: 'hash',
			},
		]);
		expect(catalogService.getOrCreatePrivateAgentCollection).toHaveBeenCalledWith({
			agentId: 'agent-1',
			agentName: 'Support agent',
			identityId: 'service-account-1',
			createdById: 'user-1',
		});
		expect(collectionFileService.uploadPrivateFiles).toHaveBeenCalledWith(
			privateCollection,
			files,
			{ createdById: 'user-1', writeFence, agentFiles: [] },
		);
		expect(knowledgeFileService.scheduleMirrorSync).toHaveBeenCalledExactlyOnceWith(
			scope,
			writeFence,
		);
	});

	describe('files of the agent in agent_files', () => {
		const agentFile = {
			id: 'agent-file-1',
			agentId: 'agent-1',
			fileName: 'old.txt',
			mimeType: 'text/plain',
			fileSizeBytes: 3,
			createdAt: '2026-11-01T10:00:00.000Z',
		};

		it('lists them before the files of the private collection', async () => {
			const { service, knowledgeFileService, collectionRepository, collectionFileRepository } =
				makeService();
			knowledgeFileService.listFiles.mockResolvedValue([agentFile]);
			collectionRepository.findPrivateByAgentId.mockResolvedValue(privateCollection);
			collectionFileRepository.findByCollectionId.mockResolvedValue([
				mock<KnowledgeFile>({
					id: 'file-1',
					name: 'guide.txt',
					mimeType: 'text/plain',
					fileSizeBytes: 5,
					createdAt,
				}),
			]);

			const files = await (await service.ownFiles(scope)).list();

			expect(files.map(({ id }) => id)).toEqual(['agent-file-1', 'file-1']);
			expect(knowledgeFileService.listFiles).toHaveBeenCalledWith(scope);
		});

		it('lists them for an agent without a private collection', async () => {
			const { service, knowledgeFileService } = makeService();
			knowledgeFileService.listFiles.mockResolvedValue([agentFile]);

			await expect((await service.ownFiles(scope)).list()).resolves.toEqual([agentFile]);
		});

		it('reads and deletes a file that is not in the private collection from agent_files', async () => {
			const { service, knowledgeFileService, collectionRepository, collectionFileService } =
				makeService();
			collectionRepository.findPrivateByAgentId.mockResolvedValue(privateCollection);
			collectionFileService.readPrivateFileContent.mockRejectedValue(
				new NotFoundError('Knowledge file not found'),
			);
			collectionFileService.deletePrivateFile.mockResolvedValue(false);
			knowledgeFileService.readFileContent.mockResolvedValue({ content: 'old', truncated: false });
			knowledgeFileService.deleteFile.mockResolvedValue(true);
			const ownFiles = await service.ownFiles(scope);

			await expect(ownFiles.readContent('agent-file-1')).resolves.toEqual({
				content: 'old',
				truncated: false,
			});
			await expect(ownFiles.delete('agent-file-1', writeFence)).resolves.toBe(true);
			expect(knowledgeFileService.readFileContent).toHaveBeenCalledWith(scope, 'agent-file-1');
			expect(knowledgeFileService.deleteFile).toHaveBeenCalledWith(
				scope,
				'agent-file-1',
				writeFence,
			);
		});

		it('does not touch agent_files for a file of the private collection', async () => {
			const { service, knowledgeFileService, collectionRepository, collectionFileService } =
				makeService();
			collectionRepository.findPrivateByAgentId.mockResolvedValue(privateCollection);
			collectionFileService.readPrivateFileContent.mockResolvedValue({
				content: 'new',
				truncated: false,
			});
			collectionFileService.deletePrivateFile.mockResolvedValue(true);
			const ownFiles = await service.ownFiles(scope);

			await expect(ownFiles.readContent('file-1')).resolves.toEqual({
				content: 'new',
				truncated: false,
			});
			await expect(ownFiles.delete('file-1', writeFence)).resolves.toBe(true);
			expect(knowledgeFileService.readFileContent).not.toHaveBeenCalled();
			expect(knowledgeFileService.deleteFile).not.toHaveBeenCalled();
		});

		it('passes them to the upload checks of the private collection', async () => {
			const { service, knowledgeFileService, catalogService, collectionFileService } =
				makeService();
			knowledgeFileService.listFiles.mockResolvedValue([agentFile]);
			catalogService.getOrCreatePrivateAgentCollection.mockResolvedValue(privateCollection);
			collectionFileService.uploadPrivateFiles.mockResolvedValue([]);
			const files = [mock<Express.Multer.File>()];

			await (await service.ownFiles(scope)).upload(
				files,
				{ identityId: 'service-account-1', agentName: 'Support agent', createdById: 'user-1' },
				writeFence,
			);

			expect(collectionFileService.uploadPrivateFiles).toHaveBeenCalledWith(
				privateCollection,
				files,
				{ createdById: 'user-1', writeFence, agentFiles: [{ name: 'old.txt', fileSizeBytes: 3 }] },
			);
			expect(knowledgeFileService.uploadFiles).not.toHaveBeenCalled();
		});
	});

	it('refuses an upload over the storage limit of the agent, creates no collection and removes the temp files', async () => {
		const { service, catalogService, collectionFileService, storageUsage } = makeService();
		storageUsage.assertAgentHasRoomForFiles.mockRejectedValue(
			agentStorageLimitError({
				limitBytes: 10,
				usedBytes: 8,
				requiredBytes: 5,
				addition: 'files',
			}),
		);
		const tempDir = await mkdtemp(path.join(tmpdir(), 'n8n-own-files-'));
		const tempFilePath = path.join(tempDir, 'upload');
		await writeFile(tempFilePath, 'hello');

		try {
			const ownFiles = await service.ownFiles(scope);
			await expect(
				ownFiles.upload(
					[mock<Express.Multer.File>({ path: tempFilePath, size: 5 })],
					{ identityId: 'service-account-1', agentName: 'Support agent', createdById: 'user-1' },
					writeFence,
				),
			).rejects.toThrow('Not enough storage');

			expect(storageUsage.assertAgentHasRoomForFiles).toHaveBeenCalledWith('agent-1', 5, {});
			await expect(access(tempFilePath)).rejects.toThrow();
			expect(catalogService.getOrCreatePrivateAgentCollection).not.toHaveBeenCalled();
			expect(collectionFileService.uploadPrivateFiles).not.toHaveBeenCalled();
		} finally {
			await rm(tempDir, { recursive: true, force: true });
		}
	});

	it('removes the temp files when the private collection cannot be created', async () => {
		const { service, catalogService, collectionFileService, knowledgeFileService } = makeService();
		catalogService.getOrCreatePrivateAgentCollection.mockRejectedValue(
			new Error('No personal project'),
		);
		const tempDir = await mkdtemp(path.join(tmpdir(), 'n8n-own-files-'));
		const tempFilePath = path.join(tempDir, 'upload');
		await writeFile(tempFilePath, 'hello');

		try {
			const ownFiles = await service.ownFiles(scope);
			await expect(
				ownFiles.upload(
					[mock<Express.Multer.File>({ path: tempFilePath })],
					{ identityId: 'service-account-1', agentName: 'Support agent', createdById: 'user-1' },
					writeFence,
				),
			).rejects.toThrow('No personal project');

			await expect(access(tempFilePath)).rejects.toThrow();
			expect(collectionFileService.uploadPrivateFiles).not.toHaveBeenCalled();
			expect(knowledgeFileService.scheduleMirrorSync).not.toHaveBeenCalled();
		} finally {
			await rm(tempDir, { recursive: true, force: true });
		}
	});
});

describe('KnowledgeOwnFilesService with collections off', () => {
	it('lists, reads and deletes the files of the private collection', async () => {
		const { service, collectionRepository, collectionFileRepository, collectionFileService } =
			makeService({ collectionsEnabled: false });
		collectionRepository.findPrivateByAgentId.mockResolvedValue(privateCollection);
		collectionFileRepository.findByCollectionId.mockResolvedValue([
			mock<KnowledgeFile>({ id: 'file-1', name: 'guide.txt', createdAt }),
		]);
		collectionFileService.readPrivateFileContent.mockResolvedValue({
			content: 'hello',
			truncated: false,
		});
		collectionFileService.deletePrivateFile.mockResolvedValue(true);
		const ownFiles = await service.ownFiles(scope);

		expect((await ownFiles.list()).map(({ id }) => id)).toEqual(['file-1']);
		await expect(ownFiles.readContent('file-1')).resolves.toEqual({
			content: 'hello',
			truncated: false,
		});
		await expect(ownFiles.delete('file-1', writeFence)).resolves.toBe(true);
	});

	it('stores an upload in agent_files and creates no private collection', async () => {
		const { service, knowledgeFileService, catalogService, collectionFileService } = makeService({
			collectionsEnabled: false,
		});
		const files = [mock<Express.Multer.File>()];

		await (await service.ownFiles(scope)).upload(
			files,
			{ identityId: 'service-account-1', agentName: 'Support agent', createdById: 'user-1' },
			writeFence,
		);

		expect(knowledgeFileService.uploadFiles).toHaveBeenCalledWith(scope, files, writeFence);
		expect(catalogService.getOrCreatePrivateAgentCollection).not.toHaveBeenCalled();
		expect(collectionFileService.uploadPrivateFiles).not.toHaveBeenCalled();
	});
});

describe('KnowledgeOwnFilesService.deleteAll', () => {
	const collection = mock<KnowledgeCollection>({
		id: 'private-1',
		agentId: 'agent-1',
		projectId: 'personal-1',
	});
	const agentFiles = [
		mock<AgentFile>({ storedAt: 'db', storageKey: 'agent-db-key' }),
		mock<AgentFile>({ storedAt: 's3', storageKey: 'agent-s3-key' }),
	];
	const collectionFiles = [
		{ storedAt: 'db' as const, storageKey: 'private-db-key' },
		{ storedAt: 'fs' as const, storageKey: 'private-fs-key' },
	];

	it.each([true, false])(
		'deletes the files of agent_files and of the private collection in one transaction with collections %s',
		async (collectionsEnabled) => {
			const {
				service,
				fileRepository,
				collectionRepository,
				collectionFileRepository,
				fileCleanupService,
				transactions,
				transactionCtx,
				transaction,
			} = makeService({ collectionsEnabled });
			fileRepository.findByAgentId.mockResolvedValue(agentFiles);
			collectionRepository.findPrivateByAgentId.mockResolvedValue(collection);
			collectionRepository.lockInProject.mockResolvedValue(true);
			collectionFileRepository.findStorageReferencesByCollectionId.mockResolvedValue(
				collectionFiles,
			);
			let committedBeforeContentDelete = false;
			fileCleanupService.deleteStoredFiles.mockImplementation(async () => {
				committedBeforeContentDelete = transaction.committed;
			});

			await service.deleteAll(scope);

			expect(transactions.run).toHaveBeenCalledOnce();
			expect(collectionRepository.lockInProject).toHaveBeenCalledWith(
				'private-1',
				'personal-1',
				'agent',
				transactionCtx,
			);
			expect(collectionFileRepository.deleteDatabaseContent).toHaveBeenCalledExactlyOnceWith(
				['agent-db-key', 'private-db-key'],
				transactionCtx,
			);
			expect(fileRepository.deleteByAgentId).toHaveBeenCalledExactlyOnceWith(
				'agent-1',
				transactionCtx,
			);
			expect(collectionRepository.deletePrivateCollection).toHaveBeenCalledExactlyOnceWith(
				'private-1',
				transactionCtx,
			);
			expect(fileCleanupService.deleteStoredFiles).toHaveBeenCalledExactlyOnceWith(
				[
					{ storedAt: 's3', storageKey: 'agent-s3-key' },
					{ storedAt: 'fs', storageKey: 'private-fs-key' },
				],
				{ agentId: 'agent-1' },
			);
			expect(committedBeforeContentDelete).toBe(true);
		},
	);

	it('deletes only the agent files when the agent has no private collection', async () => {
		const {
			service,
			fileRepository,
			collectionRepository,
			collectionFileRepository,
			fileCleanupService,
		} = makeService();
		fileRepository.findByAgentId.mockResolvedValue(agentFiles);

		await service.deleteAll(scope);

		expect(collectionRepository.lockInProject).not.toHaveBeenCalled();
		expect(collectionFileRepository.findStorageReferencesByCollectionId).not.toHaveBeenCalled();
		expect(collectionRepository.deletePrivateCollection).not.toHaveBeenCalled();
		expect(collectionFileRepository.deleteDatabaseContent).toHaveBeenCalledWith(
			['agent-db-key'],
			expect.anything(),
		);
		expect(fileCleanupService.deleteStoredFiles).toHaveBeenCalledWith(
			[{ storedAt: 's3', storageKey: 'agent-s3-key' }],
			{ agentId: 'agent-1' },
		);
	});

	it('keeps the stored content when the transaction fails', async () => {
		const { service, fileRepository, fileCleanupService } = makeService();
		fileRepository.findByAgentId.mockResolvedValue(agentFiles);
		fileRepository.deleteByAgentId.mockRejectedValue(new Error('database down'));

		await expect(service.deleteAll(scope)).rejects.toThrow('database down');

		expect(fileCleanupService.deleteStoredFiles).not.toHaveBeenCalled();
	});
});
