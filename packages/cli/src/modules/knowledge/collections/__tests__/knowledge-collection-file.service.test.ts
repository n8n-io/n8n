import { MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { OperationContext, Transaction, User } from '@n8n/db';
import { BadRequestError, NotFoundError } from '@n8n/errors';
import { QueryFailedError } from '@n8n/typeorm';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'vitest-mock-extended';

import type { KnowledgeCollection, KnowledgeFile } from '../../entities';
import type { KnowledgeFileStore } from '../../files/knowledge-file-store';
import type {
	KnowledgeFileService,
	KnowledgeWriteRunner,
} from '../../files/knowledge-file.service';
import {
	agentsStorageLimitError,
	KnowledgeStorageLimitError,
} from '../../files/knowledge-storage-limit.error';
import type { KnowledgeStorageUsageService } from '../../files/knowledge-storage-usage.service';
import { KnowledgeUploadError } from '../../files/knowledge-upload.error';
import type { KnowledgeConfig } from '../../knowledge.config';
import type { KnowledgeCollectionFileRepository } from '../../repositories/knowledge-collection-file.repository';
import type { KnowledgeCollectionRepository } from '../../repositories/knowledge-collection.repository';
import type { KnowledgeProjectDeletionRepository } from '../../repositories/knowledge-project-deletion.repository';
import { KnowledgeCollectionFileService } from '../knowledge-collection-file.service';
import type { KnowledgeCollectionCatalogService } from '../knowledge-collection-catalog.service';

vi.unmock('node:fs');
vi.unmock('node:fs/promises');

const user = mock<User>({ id: 'user-1' });
const projectId = 'project-1';
const collectionId = 'collection-1';

function makeMulterFile(overrides: Partial<Express.Multer.File> = {}): Express.Multer.File {
	return {
		fieldname: 'files',
		originalname: 'document.txt',
		encoding: '7bit',
		mimetype: 'text/plain',
		buffer: Buffer.from('hello'),
		size: 5,
		stream: null as never,
		destination: '',
		filename: '',
		path: '',
		...overrides,
	};
}

function makeFile(overrides: Partial<KnowledgeFile> = {}): KnowledgeFile {
	const createdAt = new Date('2026-06-01T10:00:00.000Z');
	return {
		id: 'file-1',
		knowledgeCollectionId: collectionId,
		name: 'first.txt',
		description: null,
		storedAt: 'fs',
		storageKey: `knowledge-collections/${collectionId}/files/${overrides.id ?? 'file-1'}/content`,
		mimeType: 'text/plain',
		fileSizeBytes: 4,
		createdById: 'user-1',
		createdAt,
		updatedAt: createdAt,
		...overrides,
	} as KnowledgeFile;
}

function makeUniqueViolation() {
	return new QueryFailedError('INSERT', [], {
		code: 'SQLITE_CONSTRAINT_UNIQUE',
	} as unknown as Error);
}

function makeService({
	maxTotalSizeBytes = MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES,
}: { maxTotalSizeBytes?: number } = {}) {
	const catalogService = mock<KnowledgeCollectionCatalogService>();
	const fileRepository = mock<KnowledgeCollectionFileRepository>();
	const fileStore = mock<KnowledgeFileStore>();
	const knowledgeFileService = mock<KnowledgeFileService>();
	const config = mock<KnowledgeConfig>({ maxTotalSizeBytes });
	const projectDeletionRepository = mock<KnowledgeProjectDeletionRepository>();
	const collectionRepository = mock<KnowledgeCollectionRepository>();
	const storageUsage = mock<KnowledgeStorageUsageService>();
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);

	projectDeletionRepository.withWritableProject.mockImplementation(
		async (_projectId, write, ctx) => await write(ctx),
	);
	collectionRepository.lockInProject.mockResolvedValue(true);
	catalogService.getInProject.mockImplementation(
		async (_user, ref) =>
			({ id: ref.collectionId, projectId: ref.projectId, kind: 'shared' }) as KnowledgeCollection,
	);

	fileRepository.findByCollectionId.mockResolvedValue([]);
	fileRepository.saveUploadedFile.mockImplementation(async (file) => makeFile(file));
	fileRepository.deleteByIdAndCollectionId.mockResolvedValue();
	fileStore.write.mockImplementation(async (ref) => ({
		storedAt: 'fs',
		storageKey: `key-of-${ref.fileId}`,
	}));
	fileStore.delete.mockResolvedValue();

	knowledgeFileService.prepareUploadContent.mockResolvedValue(Buffer.from('content'));

	return {
		service: new KnowledgeCollectionFileService(
			catalogService,
			fileRepository,
			fileStore,
			knowledgeFileService,
			config,
			projectDeletionRepository,
			collectionRepository,
			storageUsage,
			logger,
		),
		catalogService,
		storageUsage,
		collectionRepository,
		fileRepository,
		fileStore,
		knowledgeFileService,
		projectDeletionRepository,
		logger,
	};
}

describe('KnowledgeCollectionFileService', () => {
	describe('listFiles', () => {
		it('returns the files of the collection with their count and total size', async () => {
			const { service, catalogService, fileRepository } = makeService();
			fileRepository.findByCollectionId.mockResolvedValue([
				makeFile({ id: 'file-1', name: 'first.txt', fileSizeBytes: 4 }),
				makeFile({ id: 'file-2', name: 'second.pdf', fileSizeBytes: 6 }),
			]);

			await expect(service.listFiles(user, { projectId, collectionId })).resolves.toEqual({
				count: 2,
				totalSizeBytes: 10,
				data: [
					{
						id: 'file-1',
						collectionId,
						fileName: 'first.txt',
						mimeType: 'text/plain',
						fileSizeBytes: 4,
						createdAt: '2026-06-01T10:00:00.000Z',
					},
					expect.objectContaining({ id: 'file-2', fileName: 'second.pdf' }),
				],
			});
			expect(catalogService.getInProject).toHaveBeenCalledWith(
				user,
				{ projectId, collectionId },
				'agent:read',
			);
		});

		it('reads no files when the collection is not in the project', async () => {
			const { service, catalogService, fileRepository } = makeService();
			catalogService.getInProject.mockRejectedValue(new NotFoundError('not found'));

			await expect(service.listFiles(user, { projectId, collectionId })).rejects.toThrow(
				NotFoundError,
			);
			expect(fileRepository.findByCollectionId).not.toHaveBeenCalled();
		});
	});

	describe('uploadFiles', () => {
		it('stores the bytes, then the row, and returns the new files', async () => {
			const { service, catalogService, fileRepository, fileStore, knowledgeFileService } =
				makeService();
			const file = makeMulterFile({ originalname: 'report.pdf', mimetype: 'application/pdf' });

			const uploaded = await service.uploadFiles({ user, projectId, collectionId, files: [file] });

			expect(catalogService.getInProject).toHaveBeenCalledWith(
				user,
				{ projectId, collectionId },
				'agent:update',
			);
			expect(knowledgeFileService.validateUploadMetadata).toHaveBeenCalledWith([file]);
			const [ref, content, metadata] = fileStore.write.mock.calls[0];
			expect(ref).toEqual({ collectionId, fileId: expect.any(String) });
			expect(content).toEqual(Buffer.from('content'));
			// A PDF is stored as its extracted text.
			expect(metadata).toEqual({ fileName: 'report.txt', mimeType: 'application/pdf' });
			expect(fileRepository.saveUploadedFile).toHaveBeenCalledWith(
				{
					id: ref.fileId,
					knowledgeCollectionId: collectionId,
					name: 'report.pdf',
					storedAt: 'fs',
					storageKey: `key-of-${ref.fileId}`,
					mimeType: 'application/pdf',
					fileSizeBytes: 5,
					createdById: 'user-1',
				},
				{},
			);
			expect(uploaded).toEqual([
				{
					file: expect.objectContaining({ id: ref.fileId, collectionId, fileName: 'report.pdf' }),
					contentHash: undefined,
				},
			]);
		});

		it('returns the telemetry hash of each file with the stored file', async () => {
			const { service, knowledgeFileService } = makeService();
			knowledgeFileService.hashUploadedFileForTelemetry
				.mockResolvedValueOnce('hash-1')
				.mockResolvedValueOnce(undefined);
			const files = [
				makeMulterFile({ originalname: 'a.txt' }),
				makeMulterFile({ originalname: 'b.txt' }),
			];

			const uploaded = await service.uploadFiles({ user, projectId, collectionId, files });

			expect(knowledgeFileService.hashUploadedFileForTelemetry).toHaveBeenNthCalledWith(
				1,
				files[0],
			);
			expect(knowledgeFileService.hashUploadedFileForTelemetry).toHaveBeenNthCalledWith(
				2,
				files[1],
			);
			expect(uploaded.map(({ file, contentHash }) => [file.fileName, contentHash])).toEqual([
				['a.txt', 'hash-1'],
				['b.txt', undefined],
			]);
		});

		it('stores nothing when the collection is not in the project', async () => {
			const { service, catalogService, fileStore } = makeService();
			catalogService.getInProject.mockRejectedValue(new NotFoundError('not found'));

			await expect(
				service.uploadFiles({ user, projectId, collectionId, files: [makeMulterFile()] }),
			).rejects.toThrow(NotFoundError);
			expect(fileStore.write).not.toHaveBeenCalled();
		});

		it('refuses a file above the knowledge base size limit, before it stores anything', async () => {
			const { service, fileRepository, fileStore } = makeService();

			const upload = service.uploadFiles({
				user,
				projectId,
				collectionId,
				files: [makeMulterFile({ size: MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES + 1 })],
			});

			await expect(upload).rejects.toThrow(KnowledgeUploadError);
			await expect(upload).rejects.toMatchObject({
				reason: 'file_size',
				message: expect.stringContaining('1.5 GB'),
			});
			expect(fileStore.write).not.toHaveBeenCalled();
			expect(fileRepository.saveUploadedFile).not.toHaveBeenCalled();
		});

		it('refuses an upload that takes the collection above the total size limit', async () => {
			const { service, fileRepository, fileStore } = makeService({ maxTotalSizeBytes: 10 });
			fileRepository.findByCollectionId.mockResolvedValue([makeFile({ fileSizeBytes: 6 })]);

			const upload = service.uploadFiles({
				user,
				projectId,
				collectionId,
				files: [makeMulterFile({ size: 2 }), makeMulterFile({ originalname: 'more.txt', size: 3 })],
			});

			await expect(upload).rejects.toThrow(KnowledgeStorageLimitError);
			await expect(upload).rejects.toMatchObject({
				reason: 'total_limit',
				meta: { limit: 'storage', scope: 'collection', limitBytes: 10 },
			});
			expect(fileStore.write).not.toHaveBeenCalled();
		});

		it('asks whether each agent of the collection has room for the whole upload', async () => {
			const { service, storageUsage } = makeService();

			await service.uploadFiles({
				user,
				projectId,
				collectionId,
				files: [makeMulterFile({ size: 2 }), makeMulterFile({ originalname: 'more.txt', size: 3 })],
			});

			expect(storageUsage.assertCollectionAgentsHaveRoom).toHaveBeenCalledWith(collectionId, 5, {});
		});

		it('stores nothing when an agent of the collection goes over its limit', async () => {
			const { service, storageUsage, fileStore } = makeService();
			const refusal = agentsStorageLimitError(10, [
				{ id: 'agent-1', name: 'Alpha', projectId, usedBytes: 9 },
			]);
			storageUsage.assertCollectionAgentsHaveRoom.mockRejectedValue(refusal);

			await expect(
				service.uploadFiles({ user, projectId, collectionId, files: [makeMulterFile()] }),
			).rejects.toBe(refusal);
			expect(fileStore.write).not.toHaveBeenCalled();
		});

		it('accepts an upload that takes the collection to the total size limit', async () => {
			const { service, fileRepository } = makeService({ maxTotalSizeBytes: 10 });
			fileRepository.findByCollectionId.mockResolvedValue([makeFile({ fileSizeBytes: 6 })]);

			await expect(
				service.uploadFiles({
					user,
					projectId,
					collectionId,
					files: [makeMulterFile({ size: 4 })],
				}),
			).resolves.toHaveLength(1);
		});

		it.each([
			['the same name as a file of the collection', ['first.txt'], 'first.txt'],
			// A PDF is stored as text, so `first.pdf` and `first.txt` have the same stored name.
			['the same stored name as a file of the collection', ['first.pdf'], 'first.pdf'],
			['the same name as another file of the upload', ['new.txt', 'new.txt'], 'new.txt'],
			['the same stored name as another file of the upload', ['new.txt', 'new.pdf'], 'new.pdf'],
		])('refuses a file with %s', async (_case, uploadNames, refusedName) => {
			const { service, fileRepository, fileStore } = makeService();
			fileRepository.findByCollectionId.mockResolvedValue([makeFile({ name: 'first.txt' })]);

			const upload = service.uploadFiles({
				user,
				projectId,
				collectionId,
				files: uploadNames.map((originalname) => makeMulterFile({ originalname })),
			});

			await expect(upload).rejects.toThrow(KnowledgeUploadError);
			await expect(upload).rejects.toMatchObject({
				reason: 'duplicate_name',
				message: expect.stringContaining(`"${refusedName}"`),
			});
			expect(fileStore.write).not.toHaveBeenCalled();
		});

		it('saves the row inside the check that the project is not being deleted', async () => {
			const { service, fileRepository, projectDeletionRepository } = makeService();
			const projectWriteCtx: OperationContext = { trx: mock<Transaction>() };
			projectDeletionRepository.withWritableProject.mockImplementationOnce(
				async (_projectId, write) => await write(projectWriteCtx),
			);

			await service.uploadFiles({ user, projectId, collectionId, files: [makeMulterFile()] });

			expect(projectDeletionRepository.withWritableProject).toHaveBeenCalledWith(
				projectId,
				expect.any(Function),
				{},
			);
			expect(fileRepository.saveUploadedFile).toHaveBeenCalledWith(
				expect.objectContaining({ knowledgeCollectionId: collectionId }),
				projectWriteCtx,
			);
		});

		it('checks the project again under the collection lock, before it saves the row', async () => {
			const { service, collectionRepository, fileRepository, projectDeletionRepository } =
				makeService();
			const projectWriteCtx: OperationContext = { trx: mock<Transaction>() };
			projectDeletionRepository.withWritableProject.mockImplementationOnce(
				async (_projectId, write) => await write(projectWriteCtx),
			);

			await service.uploadFiles({ user, projectId, collectionId, files: [makeMulterFile()] });

			expect(collectionRepository.lockInProject).toHaveBeenCalledWith(
				collectionId,
				projectId,
				'shared',
				projectWriteCtx,
			);
			expect(collectionRepository.lockInProject.mock.invocationCallOrder[0]).toBeLessThan(
				fileRepository.saveUploadedFile.mock.invocationCallOrder[0],
			);
		});

		it('answers not found, saves no row and deletes the bytes when a move took the collection out of the project first', async () => {
			const { service, collectionRepository, fileRepository, fileStore } = makeService();
			collectionRepository.lockInProject.mockResolvedValue(false);

			await expect(
				service.uploadFiles({ user, projectId, collectionId, files: [makeMulterFile()] }),
			).rejects.toThrow(NotFoundError);
			expect(fileRepository.saveUploadedFile).not.toHaveBeenCalled();
			const { fileId } = fileStore.write.mock.calls[0][0];
			expect(fileStore.delete).toHaveBeenCalledWith([
				{ storedAt: 'fs', storageKey: `key-of-${fileId}` },
			]);
		});

		it('deletes the bytes and refuses the upload when the database rejects the name', async () => {
			const { service, fileRepository, fileStore } = makeService();
			fileRepository.saveUploadedFile.mockRejectedValue(makeUniqueViolation());

			const upload = service.uploadFiles({
				user,
				projectId,
				collectionId,
				files: [makeMulterFile()],
			});

			await expect(upload).rejects.toMatchObject({ reason: 'duplicate_name' });
			const { fileId } = fileStore.write.mock.calls[0][0];
			expect(fileStore.delete).toHaveBeenCalledWith([
				{ storedAt: 'fs', storageKey: `key-of-${fileId}` },
			]);
		});

		it('refuses a file whose stored name another upload saved after the first check', async () => {
			const { service, fileRepository, fileStore } = makeService();
			// The first check sees no file. Under the collection lock, a concurrent `report.txt` is there.
			fileRepository.findByCollectionId
				.mockResolvedValueOnce([])
				.mockResolvedValueOnce([makeFile({ id: 'other-file', name: 'report.txt' })]);

			await expect(
				service.uploadFiles({
					user,
					projectId,
					collectionId,
					files: [makeMulterFile({ originalname: 'report.pdf' })],
				}),
			).rejects.toMatchObject({ reason: 'duplicate_name' });
			expect(fileRepository.saveUploadedFile).not.toHaveBeenCalled();
			const { fileId } = fileStore.write.mock.calls[0][0];
			expect(fileStore.delete).toHaveBeenCalledWith([
				{ storedAt: 'fs', storageKey: `key-of-${fileId}` },
			]);
		});

		it('logs a failed delete of the bytes and still refuses the upload with the name error', async () => {
			const { service, fileRepository, fileStore, logger } = makeService();
			fileRepository.saveUploadedFile.mockRejectedValue(makeUniqueViolation());
			fileStore.delete.mockRejectedValue(new Error('store down'));

			await expect(
				service.uploadFiles({ user, projectId, collectionId, files: [makeMulterFile()] }),
			).rejects.toMatchObject({ reason: 'duplicate_name' });
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to delete knowledge collection file blob',
				expect.objectContaining({ collectionId, error: 'store down' }),
			);
		});

		it('logs failed deletes of the stored files and still throws the upload error', async () => {
			const { service, fileRepository, fileStore, logger } = makeService();
			const failure = new Error('write failed');
			fileStore.write
				.mockResolvedValueOnce({ storedAt: 'fs', storageKey: 'key-of-first' })
				.mockRejectedValueOnce(failure);
			fileStore.delete.mockRejectedValue(new Error('store down'));
			fileRepository.deleteByIdAndCollectionId.mockRejectedValue(new Error('db down'));

			await expect(
				service.uploadFiles({
					user,
					projectId,
					collectionId,
					files: [
						makeMulterFile({ originalname: 'first.txt' }),
						makeMulterFile({ originalname: 'second.txt' }),
					],
				}),
			).rejects.toThrow(failure);
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to delete knowledge collection file blob',
				expect.objectContaining({ collectionId, error: 'store down' }),
			);
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to delete knowledge collection file row',
				expect.objectContaining({ collectionId, error: 'db down' }),
			);
		});

		it('removes the files it stored when a later file of the upload fails', async () => {
			const { service, fileRepository, fileStore } = makeService();
			const failure = new Error('write failed');
			fileStore.write
				.mockResolvedValueOnce({ storedAt: 'fs', storageKey: 'key-of-first' })
				.mockRejectedValueOnce(failure);

			await expect(
				service.uploadFiles({
					user,
					projectId,
					collectionId,
					files: [
						makeMulterFile({ originalname: 'first.txt' }),
						makeMulterFile({ originalname: 'second.txt' }),
					],
				}),
			).rejects.toThrow(failure);

			const firstFileId = fileStore.write.mock.calls[0][0].fileId;
			expect(fileStore.delete).toHaveBeenCalledWith([
				{ storedAt: 'fs', storageKey: 'key-of-first' },
			]);
			expect(fileRepository.deleteByIdAndCollectionId).toHaveBeenCalledWith(
				{ fileId: firstFileId, collectionId },
				{},
			);
		});

		describe('temp files', () => {
			let tempDir: string;

			beforeEach(async () => {
				tempDir = await mkdtemp(path.join(tmpdir(), 'n8n-collection-upload-'));
			});

			afterEach(async () => {
				await rm(tempDir, { recursive: true, force: true });
			});

			async function makeTempUpload() {
				const tempPath = path.join(tempDir, 'upload');
				await writeFile(tempPath, 'hello');
				return makeMulterFile({ path: tempPath });
			}

			it('removes the temp files after an upload', async () => {
				const { service } = makeService();
				const file = await makeTempUpload();

				await service.uploadFiles({ user, projectId, collectionId, files: [file] });

				await expect(access(file.path)).rejects.toThrow();
			});

			it('removes the temp files when the upload is refused', async () => {
				const { service, catalogService } = makeService();
				catalogService.getInProject.mockRejectedValue(new NotFoundError('not found'));
				const file = await makeTempUpload();

				await expect(
					service.uploadFiles({ user, projectId, collectionId, files: [file] }),
				).rejects.toThrow(NotFoundError);

				await expect(access(file.path)).rejects.toThrow();
			});
		});
	});

	describe('uploadPrivateFiles', () => {
		const privateCollection = {
			id: 'private-1',
			projectId: 'personal-1',
			kind: 'agent',
		} as KnowledgeCollection;

		it('locks the private collection and runs the project fence inside the fence of the agent, in its transaction', async () => {
			const {
				service,
				catalogService,
				collectionRepository,
				fileRepository,
				projectDeletionRepository,
			} = makeService();
			const agentCtx: OperationContext = { trx: mock<Transaction>() };
			const writeFence = vi.fn(async (write) => await write(agentCtx)) as KnowledgeWriteRunner;

			await service.uploadPrivateFiles(privateCollection, [makeMulterFile()], {
				createdById: 'user-1',
				writeFence,
				agentFiles: [],
			});

			expect(catalogService.getInProject).not.toHaveBeenCalled();
			expect(projectDeletionRepository.withWritableProject).toHaveBeenCalledWith(
				'personal-1',
				expect.any(Function),
				agentCtx,
			);
			expect(collectionRepository.lockInProject).toHaveBeenCalledWith(
				'private-1',
				'personal-1',
				'agent',
				agentCtx,
			);
			expect(fileRepository.saveUploadedFile).toHaveBeenCalledWith(
				expect.objectContaining({ knowledgeCollectionId: 'private-1', createdById: 'user-1' }),
				agentCtx,
			);
		});

		it('counts the files of the agent for the total size limit', async () => {
			const { service, fileStore } = makeService({ maxTotalSizeBytes: 10 });

			await expect(
				service.uploadPrivateFiles(privateCollection, [makeMulterFile({ size: 5 })], {
					createdById: 'user-1',
					writeFence: async (write) => await write({}),
					agentFiles: [{ name: 'old.txt', fileSizeBytes: 6 }],
				}),
			).rejects.toMatchObject({ reason: 'total_limit' });
			expect(fileStore.write).not.toHaveBeenCalled();
		});

		it('refuses a stored name that a file of the agent has, with the agent wording', async () => {
			const { service, fileStore } = makeService();

			await expect(
				service.uploadPrivateFiles(
					privateCollection,
					[makeMulterFile({ originalname: 'old.pdf' })],
					{
						createdById: 'user-1',
						writeFence: async (write) => await write({}),
						agentFiles: [{ name: 'old.txt', fileSizeBytes: 3 }],
					},
				),
			).rejects.toThrow('A knowledge file named "old.pdf" already exists for this agent');
			expect(fileStore.write).not.toHaveBeenCalled();
		});
	});

	describe('replaceFile', () => {
		const oldFile = makeFile({ id: 'old-file', name: 'report.txt', fileSizeBytes: 6 });

		function makeReplaceService(options?: { maxTotalSizeBytes?: number }) {
			const setup = makeService(options);
			// The rows of the collection, so the check in the transaction sees the delete of the old row.
			let rows = [oldFile, makeFile({ id: 'other-file', name: 'other.txt', fileSizeBytes: 2 })];
			setup.fileRepository.findByIdAndCollectionId.mockResolvedValue(oldFile);
			setup.fileRepository.findByCollectionId.mockImplementation(async () => rows);
			setup.fileRepository.deleteByIdAndCollectionId.mockImplementation(async ({ fileId }) => {
				rows = rows.filter(({ id }) => id !== fileId);
			});
			return setup;
		}

		it('swaps the row in one transaction, then deletes the old bytes', async () => {
			const {
				service,
				fileRepository,
				fileStore,
				knowledgeFileService,
				projectDeletionRepository,
			} = makeReplaceService();
			knowledgeFileService.hashUploadedFileForTelemetry.mockResolvedValue('hash-1');
			const projectWriteCtx: OperationContext = { trx: mock<Transaction>() };
			projectDeletionRepository.withWritableProject.mockImplementationOnce(
				async (_projectId, write) => await write(projectWriteCtx),
			);
			// A PDF replaces the text file with the same stored name.
			const file = makeMulterFile({ originalname: 'report.pdf', mimetype: 'application/pdf' });

			const replaced = await service.replaceFile({
				user,
				projectId,
				collectionId,
				fileId: 'old-file',
				file,
			});

			const { fileId: newFileId } = fileStore.write.mock.calls[0][0];
			expect(newFileId).not.toBe('old-file');
			expect(fileRepository.deleteByIdAndCollectionId).toHaveBeenCalledWith(
				{ fileId: 'old-file', collectionId },
				projectWriteCtx,
			);
			expect(fileRepository.saveUploadedFile).toHaveBeenCalledWith(
				expect.objectContaining({ id: newFileId, name: 'report.pdf' }),
				projectWriteCtx,
			);
			expect(fileRepository.deleteByIdAndCollectionId.mock.invocationCallOrder[0]).toBeLessThan(
				fileRepository.saveUploadedFile.mock.invocationCallOrder[0],
			);
			expect(fileStore.delete).toHaveBeenCalledTimes(1);
			expect(fileStore.delete).toHaveBeenCalledWith([
				{ storedAt: 'fs', storageKey: oldFile.storageKey },
			]);
			expect(replaced).toEqual({
				file: expect.objectContaining({ id: newFileId, fileName: 'report.pdf' }),
				contentHash: 'hash-1',
			});
		});

		it('answers not found and stores nothing when the collection has no such file', async () => {
			const { service, fileRepository, fileStore } = makeReplaceService();
			fileRepository.findByIdAndCollectionId.mockResolvedValue(null);

			const replace = service.replaceFile({
				user,
				projectId,
				collectionId,
				fileId: 'missing',
				file: makeMulterFile(),
			});

			await expect(replace).rejects.toThrow(NotFoundError);
			await expect(replace).rejects.toThrow('Knowledge file not found');
			expect(fileStore.write).not.toHaveBeenCalled();
		});

		it('does not count the replaced file against the total size limit', async () => {
			const { service } = makeReplaceService({ maxTotalSizeBytes: 10 });

			await expect(
				service.replaceFile({
					user,
					projectId,
					collectionId,
					fileId: 'old-file',
					file: makeMulterFile({ originalname: 'report.txt', size: 8 }),
				}),
			).resolves.toMatchObject({ file: { fileName: 'report.txt' } });
		});

		it('refuses a replace that takes the collection above the total size limit', async () => {
			const { service, fileStore } = makeReplaceService({ maxTotalSizeBytes: 10 });

			await expect(
				service.replaceFile({
					user,
					projectId,
					collectionId,
					fileId: 'old-file',
					file: makeMulterFile({ originalname: 'report.txt', size: 9 }),
				}),
			).rejects.toMatchObject({ reason: 'total_limit' });
			expect(fileStore.write).not.toHaveBeenCalled();
		});

		it('asks the agents of the collection for room for the added bytes only', async () => {
			const { service, storageUsage } = makeReplaceService();

			await service.replaceFile({
				user,
				projectId,
				collectionId,
				fileId: 'old-file',
				file: makeMulterFile({ originalname: 'report.txt', size: 9 }),
			});

			expect(storageUsage.assertCollectionAgentsHaveRoom).toHaveBeenCalledWith(collectionId, 3, {});
		});

		it.each([
			['the same size', 6],
			['a smaller size', 2],
		])('checks no limit when the new file has %s', async (_case, size) => {
			// The collection is over its limit and its agents are over theirs: a replace makes room.
			const { service, storageUsage } = makeReplaceService({ maxTotalSizeBytes: 1 });
			storageUsage.assertCollectionAgentsHaveRoom.mockRejectedValue(
				agentsStorageLimitError(1, [{ id: 'agent-1', name: 'Alpha', projectId, usedBytes: 8 }]),
			);

			await expect(
				service.replaceFile({
					user,
					projectId,
					collectionId,
					fileId: 'old-file',
					file: makeMulterFile({ originalname: 'report.txt', size }),
				}),
			).resolves.toMatchObject({ file: { fileName: 'report.txt' } });
			expect(storageUsage.assertCollectionAgentsHaveRoom).not.toHaveBeenCalled();
		});

		it('refuses a larger file when an agent of the collection would go over its limit', async () => {
			const { service, storageUsage, fileStore } = makeReplaceService();
			const refusal = agentsStorageLimitError(10, [
				{ id: 'agent-1', name: 'Alpha', projectId, usedBytes: 8 },
			]);
			storageUsage.assertCollectionAgentsHaveRoom.mockRejectedValue(refusal);

			await expect(
				service.replaceFile({
					user,
					projectId,
					collectionId,
					fileId: 'old-file',
					file: makeMulterFile({ originalname: 'report.txt', size: 7 }),
				}),
			).rejects.toBe(refusal);
			expect(fileStore.write).not.toHaveBeenCalled();
		});

		it.each([
			['another name', 'budget.md'],
			['the name of another file of the collection', 'other.txt'],
			['a name that differs only in case', 'Report.txt'],
		])('refuses a file with %s and stores nothing', async (_case, originalname) => {
			const { service, fileRepository, fileStore } = makeReplaceService();

			const replace = service.replaceFile({
				user,
				projectId,
				collectionId,
				fileId: 'old-file',
				file: makeMulterFile({ originalname }),
			});

			await expect(replace).rejects.toThrow(BadRequestError);
			await expect(replace).rejects.toThrow(
				`"${originalname}" can't replace "report.txt". A file can replace only a file with the same name.`,
			);
			expect(fileStore.write).not.toHaveBeenCalled();
			expect(fileRepository.deleteByIdAndCollectionId).not.toHaveBeenCalled();
		});

		it('keeps the old bytes and deletes the new bytes when the row swap fails', async () => {
			const { service, fileRepository, fileStore } = makeReplaceService();
			fileRepository.saveUploadedFile.mockRejectedValue(makeUniqueViolation());

			await expect(
				service.replaceFile({
					user,
					projectId,
					collectionId,
					fileId: 'old-file',
					file: makeMulterFile({ originalname: 'report.txt' }),
				}),
			).rejects.toMatchObject({ reason: 'duplicate_name' });

			const { fileId: newFileId } = fileStore.write.mock.calls[0][0];
			expect(fileStore.delete).toHaveBeenCalledTimes(1);
			expect(fileStore.delete).toHaveBeenCalledWith([
				{ storedAt: 'fs', storageKey: `key-of-${newFileId}` },
			]);
		});

		it('keeps the old file when a move took the collection out of the project first', async () => {
			const { service, collectionRepository, fileRepository, fileStore } = makeReplaceService();
			collectionRepository.lockInProject.mockResolvedValue(false);

			await expect(
				service.replaceFile({
					user,
					projectId,
					collectionId,
					fileId: 'old-file',
					file: makeMulterFile({ originalname: 'report.txt' }),
				}),
			).rejects.toThrow(NotFoundError);

			expect(fileRepository.deleteByIdAndCollectionId).not.toHaveBeenCalled();
			expect(fileRepository.saveUploadedFile).not.toHaveBeenCalled();
			const { fileId: newFileId } = fileStore.write.mock.calls[0][0];
			expect(fileStore.delete).toHaveBeenCalledTimes(1);
			expect(fileStore.delete).toHaveBeenCalledWith([
				{ storedAt: 'fs', storageKey: `key-of-${newFileId}` },
			]);
		});

		it('logs a failed delete of the old bytes and still returns the new file', async () => {
			const { service, fileStore, logger } = makeReplaceService();
			fileStore.delete.mockRejectedValue(new Error('store down'));

			await expect(
				service.replaceFile({
					user,
					projectId,
					collectionId,
					fileId: 'old-file',
					file: makeMulterFile({ originalname: 'report.txt' }),
				}),
			).resolves.toMatchObject({ file: { fileName: 'report.txt' } });
			expect(logger.warn).toHaveBeenCalledWith('Failed to delete knowledge collection file blob', {
				collectionId,
				fileId: 'old-file',
				error: 'store down',
			});
		});

		it('removes the temp file when the replace is refused', async () => {
			const tempDir = await mkdtemp(path.join(tmpdir(), 'n8n-collection-replace-'));
			try {
				const tempPath = path.join(tempDir, 'upload');
				await writeFile(tempPath, 'hello');
				const { service, fileRepository } = makeReplaceService();
				fileRepository.findByIdAndCollectionId.mockResolvedValue(null);

				await expect(
					service.replaceFile({
						user,
						projectId,
						collectionId,
						fileId: 'missing',
						file: makeMulterFile({ path: tempPath }),
					}),
				).rejects.toThrow(NotFoundError);

				await expect(access(tempPath)).rejects.toThrow();
			} finally {
				await rm(tempDir, { recursive: true, force: true });
			}
		});
	});

	describe('readFileContent', () => {
		const ref = { user, projectId, collectionId, fileId: 'file-1' };

		it('reads the stored text of a file of the collection for a user who can see the collection', async () => {
			const { service, catalogService, fileRepository, knowledgeFileService } = makeService();
			const file = makeFile({ id: 'file-1' });
			fileRepository.findByIdAndCollectionId.mockResolvedValue(file);
			knowledgeFileService.readStoredContent.mockResolvedValue({
				content: 'Check-in starts at 3 pm.',
				truncated: false,
			});

			await expect(service.readFileContent(ref)).resolves.toEqual({
				content: 'Check-in starts at 3 pm.',
				truncated: false,
			});

			expect(catalogService.getInProject).toHaveBeenCalledWith(
				user,
				{ projectId, collectionId },
				'agent:read',
			);
			expect(fileRepository.findByIdAndCollectionId).toHaveBeenCalledWith(
				{ fileId: 'file-1', collectionId },
				{},
			);
			expect(knowledgeFileService.readStoredContent).toHaveBeenCalledWith(file);
		});

		it('answers not found when the collection has no such file', async () => {
			const { service, fileRepository, knowledgeFileService } = makeService();
			fileRepository.findByIdAndCollectionId.mockResolvedValue(null);

			const read = service.readFileContent({ ...ref, fileId: 'missing' });

			await expect(read).rejects.toThrow(NotFoundError);
			await expect(read).rejects.toThrow('Knowledge file not found');
			expect(knowledgeFileService.readStoredContent).not.toHaveBeenCalled();
		});

		it('reads nothing when the collection is not in the project', async () => {
			const { service, catalogService, fileRepository } = makeService();
			catalogService.getInProject.mockRejectedValue(new NotFoundError('not found'));

			await expect(service.readFileContent(ref)).rejects.toThrow(NotFoundError);
			expect(fileRepository.findByIdAndCollectionId).not.toHaveBeenCalled();
		});
	});

	describe('deleteFile', () => {
		it('deletes the row and the bytes of the file', async () => {
			const { service, catalogService, fileRepository, fileStore } = makeService();
			const file = makeFile({ id: 'file-1' });
			fileRepository.findByIdAndCollectionId.mockResolvedValue(file);

			await expect(
				service.deleteFile({ user, projectId, collectionId, fileId: 'file-1' }),
			).resolves.toBeUndefined();

			expect(catalogService.getInProject).toHaveBeenCalledWith(
				user,
				{ projectId, collectionId },
				'agent:update',
			);
			expect(fileRepository.deleteByIdAndCollectionId).toHaveBeenCalledWith(
				{ fileId: 'file-1', collectionId },
				{},
			);
			expect(fileStore.delete).toHaveBeenCalledWith([
				{ storedAt: 'fs', storageKey: file.storageKey },
			]);
		});

		it('deletes nothing when the collection has no such file', async () => {
			const { service, fileRepository, fileStore } = makeService();
			fileRepository.findByIdAndCollectionId.mockResolvedValue(null);

			await expect(
				service.deleteFile({ user, projectId, collectionId, fileId: 'missing' }),
			).resolves.toBeUndefined();

			expect(fileRepository.deleteByIdAndCollectionId).not.toHaveBeenCalled();
			expect(fileStore.delete).not.toHaveBeenCalled();
		});

		it('deletes the row and logs a warning when the bytes cannot be deleted', async () => {
			const { service, fileRepository, fileStore, logger } = makeService();
			fileRepository.findByIdAndCollectionId.mockResolvedValue(makeFile());
			fileStore.delete.mockRejectedValue(new Error('storage is down'));

			await expect(
				service.deleteFile({ user, projectId, collectionId, fileId: 'file-1' }),
			).resolves.toBeUndefined();

			expect(fileRepository.deleteByIdAndCollectionId).toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalled();
		});

		it('deletes nothing when the collection is not in the project', async () => {
			const { service, catalogService, fileRepository } = makeService();
			catalogService.getInProject.mockRejectedValue(new NotFoundError('not found'));

			await expect(
				service.deleteFile({ user, projectId, collectionId, fileId: 'file-1' }),
			).rejects.toThrow(NotFoundError);
			expect(fileRepository.findByIdAndCollectionId).not.toHaveBeenCalled();
		});
	});
});
