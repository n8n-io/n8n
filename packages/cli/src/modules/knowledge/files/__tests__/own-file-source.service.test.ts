import type { OperationContext, Transaction, TransactionRunner } from '@n8n/db';
import { ConflictError, UnexpectedError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { AgentFile, KnowledgeCollection, KnowledgeFile } from '../../entities';
import type { KnowledgeAvailabilityService } from '../../knowledge-availability.service';
import type { KnowledgeCollectionRepository } from '../../repositories/knowledge-collection.repository';
import type { KnowledgeCollectionFileRepository } from '../../repositories/knowledge-collection-file.repository';
import type { KnowledgeFileRepository } from '../../repositories/knowledge-file.repository';
import {
	KnowledgeOwnFileSourceService,
	privateCollectionName,
	type AgentOwnFile,
	type NewAgentOwnFile,
	type PrivateCollectionHome,
} from '../own-file-source.service';
import { toAgentFileDto } from '../storage-naming';

const agentId = 'agent-1';
const createdAt = new Date('2024-02-01T00:00:00.000Z');
const home: PrivateCollectionHome = {
	personalProjectId: 'personal-project-1',
	agentName: 'Café FAQ',
};
const collection = { id: 'collection-1', projectId: home.personalProjectId } as KnowledgeCollection;

const agentFile = {
	id: 'file-1',
	agentId,
	fileName: 'notes.txt',
	mimeType: 'text/plain',
	fileSizeBytes: 10,
	storedAt: 'fs',
	storageKey: `agents/${agentId}/knowledge-files/file-1/content`,
	createdAt,
	updatedAt: createdAt,
} as AgentFile;

const collectionFile = {
	id: 'file-2',
	knowledgeCollectionId: collection.id,
	name: 'policy.txt',
	description: null,
	storedAt: 'db',
	storageKey: 'binary-key',
	mimeType: 'text/plain',
	fileSizeBytes: 20,
	createdById: null,
	createdAt,
	updatedAt: createdAt,
} as KnowledgeFile;

const collectionFileAsOwnFile: AgentOwnFile = {
	id: 'file-2',
	agentId,
	fileName: 'policy.txt',
	mimeType: 'text/plain',
	fileSizeBytes: 20,
	storedAt: 'db',
	storageKey: 'binary-key',
	createdAt,
};

const newFile: NewAgentOwnFile = {
	id: 'file-3',
	fileName: 'guide.md',
	mimeType: 'text/markdown',
	fileSizeBytes: 30,
	storedAt: 'fs',
	storageKey: 'some-key',
};

function makeService(collectionsEnabled: boolean) {
	const availabilityService = mock<KnowledgeAvailabilityService>();
	availabilityService.isCollectionsEnabled.mockResolvedValue(collectionsEnabled);
	const agentFileRepository = mock<KnowledgeFileRepository>();
	const collectionFileRepository = mock<KnowledgeCollectionFileRepository>();
	const collectionRepository = mock<KnowledgeCollectionRepository>();
	const ctx: OperationContext = { trx: mock<Transaction>() };
	const transactions = mock<TransactionRunner>();
	transactions.run.mockImplementation(async (_ctx, fn) => await fn(ctx));
	const service = new KnowledgeOwnFileSourceService(
		availabilityService,
		agentFileRepository,
		collectionFileRepository,
		collectionRepository,
		transactions,
	);

	return {
		service,
		availabilityService,
		agentFileRepository,
		collectionFileRepository,
		collectionRepository,
		transactions,
		ctx,
	};
}

describe('KnowledgeOwnFileSourceService', () => {
	describe('with collections off', () => {
		it('reads and writes agent_files and never the private collection', async () => {
			const { service, agentFileRepository, collectionFileRepository, collectionRepository } =
				makeService(false);
			agentFileRepository.findByAgentId.mockResolvedValue([agentFile]);
			agentFileRepository.hasFilesForAgent.mockResolvedValue(true);
			agentFileRepository.findByIdAndAgentId.mockResolvedValue(agentFile);
			agentFileRepository.saveUploadedFile.mockResolvedValue({ ...agentFile, ...newFile });
			agentFileRepository.getKnowledgeTotalsByAgentIds.mockResolvedValue(
				new Map([[agentId, { fileCount: 1, totalBytes: 10 }]]),
			);
			const ctx: OperationContext = {};

			const own = await service.forAgent(agentId);

			await expect(own.list()).resolves.toEqual([agentFile]);
			await expect(own.hasFiles()).resolves.toBe(true);
			await expect(own.findById('file-1')).resolves.toBe(agentFile);
			await expect(own.prepareUpload(home, ctx)).resolves.toEqual({ agentId });
			await expect(own.insertFile(newFile, ctx)).resolves.toEqual({ ...agentFile, ...newFile });
			await own.deleteById('file-1');
			await expect(own.getTotals()).resolves.toEqual({ fileCount: 1, totalBytes: 10 });
			await expect(service.getTotalsByAgentIds([agentId])).resolves.toEqual(
				new Map([[agentId, { fileCount: 1, totalBytes: 10 }]]),
			);

			expect(agentFileRepository.findByIdAndAgentId).toHaveBeenCalledWith('file-1', agentId, {});
			expect(agentFileRepository.saveUploadedFile).toHaveBeenCalledWith(
				{ ...newFile, agentId },
				ctx,
			);
			expect(agentFileRepository.deleteByIdAndAgentId).toHaveBeenCalledWith('file-1', agentId, {});
			expect(agentFileRepository.getKnowledgeTotalsByAgentIds).toHaveBeenCalledWith([agentId], {});
			expect(collectionRepository.findPrivateByAgentId).not.toHaveBeenCalled();
			expect(collectionRepository.insertPrivateIfMissing).not.toHaveBeenCalled();
			expect(collectionFileRepository.findByAgentId).not.toHaveBeenCalled();
			expect(collectionFileRepository.hasFilesByAgentId).not.toHaveBeenCalled();
			expect(collectionFileRepository.findByIdAndAgentId).not.toHaveBeenCalled();
			expect(collectionFileRepository.saveUploadedFile).not.toHaveBeenCalled();
			expect(collectionFileRepository.deleteByIdAndAgentId).not.toHaveBeenCalled();
			expect(collectionFileRepository.getTotalsByAgentIds).not.toHaveBeenCalled();
		});

		it('reports zeros for an agent without files', async () => {
			const { service, agentFileRepository } = makeService(false);
			agentFileRepository.getKnowledgeTotalsByAgentIds.mockResolvedValue(new Map());

			const own = await service.forAgent(agentId);

			await expect(own.getTotals()).resolves.toEqual({ fileCount: 0, totalBytes: 0 });
		});
	});

	describe('with collections on', () => {
		it('reads the private collection as own files and never agent_files', async () => {
			const { service, agentFileRepository, collectionFileRepository } = makeService(true);
			collectionFileRepository.findByAgentId.mockResolvedValue([collectionFile]);
			collectionFileRepository.hasFilesByAgentId.mockResolvedValue(true);
			collectionFileRepository.findByIdAndAgentId.mockResolvedValue(collectionFile);
			collectionFileRepository.getTotalsByAgentIds.mockResolvedValue(
				new Map([[agentId, { fileCount: 1, totalBytes: 20 }]]),
			);

			const own = await service.forAgent(agentId);

			await expect(own.list()).resolves.toEqual([collectionFileAsOwnFile]);
			await expect(own.hasFiles()).resolves.toBe(true);
			await expect(own.findById('file-2')).resolves.toEqual(collectionFileAsOwnFile);
			await own.deleteById('file-2');
			await expect(own.getTotals()).resolves.toEqual({ fileCount: 1, totalBytes: 20 });
			await expect(service.getTotalsByAgentIds([agentId])).resolves.toEqual(
				new Map([[agentId, { fileCount: 1, totalBytes: 20 }]]),
			);

			expect(collectionFileRepository.findByIdAndAgentId).toHaveBeenCalledWith(
				{ fileId: 'file-2', agentId },
				{},
			);
			expect(collectionFileRepository.deleteByIdAndAgentId).toHaveBeenCalledWith(
				{ fileId: 'file-2', agentId },
				{},
			);
			expect(agentFileRepository.findByAgentId).not.toHaveBeenCalled();
			expect(agentFileRepository.hasFilesForAgent).not.toHaveBeenCalled();
			expect(agentFileRepository.findByIdAndAgentId).not.toHaveBeenCalled();
			expect(agentFileRepository.deleteByIdAndAgentId).not.toHaveBeenCalled();
			expect(agentFileRepository.getKnowledgeTotalsByAgentIds).not.toHaveBeenCalled();
		});

		it('answers null for a file that is not in the private collection', async () => {
			const { service, collectionFileRepository } = makeService(true);
			collectionFileRepository.findByIdAndAgentId.mockResolvedValue(null);

			const own = await service.forAgent(agentId);

			await expect(own.findById('missing')).resolves.toBeNull();
		});

		it('maps a file of the private collection to the same DTO shape as an agent file', () => {
			expect(toAgentFileDto(collectionFileAsOwnFile)).toEqual({
				id: 'file-2',
				agentId,
				fileName: 'policy.txt',
				mimeType: 'text/plain',
				fileSizeBytes: 20,
				createdAt: createdAt.toISOString(),
			});
		});

		describe('prepareUpload', () => {
			it('reuses the private collection of the agent and creates none', async () => {
				const { service, collectionRepository, ctx } = makeService(true);
				collectionRepository.findPrivateByAgentId.mockResolvedValue(collection);

				const own = await service.forAgent(agentId);

				await expect(own.prepareUpload(home, ctx)).resolves.toEqual({
					collectionId: collection.id,
				});
				expect(collectionRepository.findPrivateByAgentId).toHaveBeenCalledWith(agentId, ctx);
				expect(collectionRepository.insertPrivateIfMissing).not.toHaveBeenCalled();
			});

			it('creates the private collection on the first upload, named after the agent id with a slug from the agent name', async () => {
				const { service, collectionRepository, ctx } = makeService(true);
				collectionRepository.findPrivateByAgentId.mockResolvedValue(null);
				collectionRepository.insertPrivateIfMissing.mockResolvedValue({
					status: 'ok',
					collection,
				});

				const own = await service.forAgent(agentId);

				await expect(own.prepareUpload(home, ctx)).resolves.toEqual({
					collectionId: collection.id,
				});
				expect(collectionRepository.insertPrivateIfMissing).toHaveBeenCalledExactlyOnceWith(
					{
						name: privateCollectionName(agentId),
						slug: 'cafe_faq',
						agentId,
						projectId: home.personalProjectId,
					},
					ctx,
				);
			});

			it('retries a taken slug with a suffix, and gives up after a few attempts', async () => {
				const { service, collectionRepository, ctx } = makeService(true);
				collectionRepository.findPrivateByAgentId.mockResolvedValue(null);
				collectionRepository.insertPrivateIfMissing
					.mockResolvedValueOnce({ status: 'slug_taken' })
					.mockResolvedValueOnce({ status: 'slug_taken' })
					.mockResolvedValueOnce({ status: 'ok', collection });

				const own = await service.forAgent(agentId);

				await expect(own.prepareUpload(home, ctx)).resolves.toEqual({
					collectionId: collection.id,
				});
				const slugs = collectionRepository.insertPrivateIfMissing.mock.calls.map(
					([input]) => input.slug,
				);
				expect(slugs[0]).toBe('cafe_faq');
				expect(slugs.slice(1)).toEqual([
					expect.stringMatching(/^cafe_faq_[a-z0-9]{6}$/),
					expect.stringMatching(/^cafe_faq_[a-z0-9]{6}$/),
				]);
				expect(slugs[1]).not.toBe(slugs[2]);

				collectionRepository.insertPrivateIfMissing.mockReset();
				collectionRepository.insertPrivateIfMissing.mockResolvedValue({ status: 'slug_taken' });
				await expect(own.prepareUpload(home, ctx)).rejects.toThrow(UnexpectedError);
				expect(collectionRepository.insertPrivateIfMissing).toHaveBeenCalledTimes(5);
			});

			it('refuses a taken name without a retry: a new slug does not free the name', async () => {
				const { service, collectionRepository, ctx } = makeService(true);
				collectionRepository.findPrivateByAgentId.mockResolvedValue(null);
				collectionRepository.insertPrivateIfMissing.mockResolvedValue({ status: 'name_taken' });

				const own = await service.forAgent(agentId);

				await expect(own.prepareUpload(home, ctx)).rejects.toThrow(ConflictError);
				expect(collectionRepository.insertPrivateIfMissing).toHaveBeenCalledOnce();
			});
		});

		describe('insertFile', () => {
			it('inserts the row into the prepared private collection, without a creator', async () => {
				const { service, collectionRepository, collectionFileRepository, ctx } = makeService(true);
				collectionRepository.findPrivateByAgentId.mockResolvedValue(collection);
				collectionFileRepository.saveUploadedFile.mockResolvedValue({
					...collectionFile,
					id: newFile.id,
					name: newFile.fileName,
					mimeType: newFile.mimeType,
					fileSizeBytes: newFile.fileSizeBytes,
					storedAt: newFile.storedAt,
					storageKey: newFile.storageKey,
				} as KnowledgeFile);

				const own = await service.forAgent(agentId);
				await own.prepareUpload(home, ctx);

				await expect(own.insertFile(newFile, ctx)).resolves.toEqual({
					...newFile,
					agentId,
					createdAt,
				});
				expect(collectionFileRepository.saveUploadedFile).toHaveBeenCalledWith(
					{
						id: newFile.id,
						knowledgeCollectionId: collection.id,
						name: newFile.fileName,
						storedAt: newFile.storedAt,
						storageKey: newFile.storageKey,
						mimeType: newFile.mimeType,
						fileSizeBytes: newFile.fileSizeBytes,
						createdById: null,
					},
					ctx,
				);
			});

			it('refuses a row before the upload was prepared', async () => {
				const { service, collectionFileRepository, ctx } = makeService(true);

				const own = await service.forAgent(agentId);

				await expect(own.insertFile(newFile, ctx)).rejects.toThrow(UnexpectedError);
				expect(collectionFileRepository.saveUploadedFile).not.toHaveBeenCalled();
			});
		});
	});

	describe('deleteAll', () => {
		it.each([true, false])(
			'deletes agent_files and the private collection whatever the flag says (collections on: %s), and hands back the content in a byte store',
			async (collectionsEnabled) => {
				const {
					service,
					availabilityService,
					agentFileRepository,
					collectionRepository,
					collectionFileRepository,
					transactions,
					ctx,
				} = makeService(collectionsEnabled);
				const order: string[] = [];
				agentFileRepository.findByAgentId.mockResolvedValue([
					agentFile,
					{ ...agentFile, id: 'file-db', storedAt: 'db', storageKey: 'legacy-db-key' } as AgentFile,
				]);
				agentFileRepository.deleteByAgentId.mockImplementation(async () => {
					order.push('agent_files');
				});
				collectionRepository.lockPrivateByAgentId.mockImplementation(async () => {
					order.push('lock');
					return true;
				});
				collectionFileRepository.findStorageReferencesByAgentId.mockImplementation(async () => {
					order.push('read');
					return [
						{ storedAt: 'db', storageKey: 'db-key' },
						{ storedAt: 'fs', storageKey: 'fs-key' },
						{ storedAt: 's3', storageKey: 's3-key' },
					];
				});
				collectionFileRepository.deleteDatabaseContent.mockImplementation(async () => {
					order.push('content');
				});
				collectionRepository.deletePrivateByAgentId.mockImplementation(async () => {
					order.push('collection');
				});

				await expect(service.deleteAll(agentId)).resolves.toEqual([
					{ storedAt: 'fs', storageKey: agentFile.storageKey },
					{ storedAt: 'db', storageKey: 'legacy-db-key' },
					{ storedAt: 'fs', storageKey: 'fs-key' },
					{ storedAt: 's3', storageKey: 's3-key' },
				]);
				expect(order).toEqual(['agent_files', 'lock', 'read', 'content', 'collection']);
				expect(availabilityService.isCollectionsEnabled).not.toHaveBeenCalled();
				// Both tables in the one transaction, so a failure keeps the rows and their references.
				expect(transactions.run).toHaveBeenCalledOnce();
				expect(agentFileRepository.findByAgentId).toHaveBeenCalledWith(agentId, ctx);
				expect(agentFileRepository.deleteByAgentId).toHaveBeenCalledWith(agentId, ctx);
				expect(collectionRepository.lockPrivateByAgentId).toHaveBeenCalledWith(agentId, ctx);
				expect(collectionFileRepository.deleteDatabaseContent).toHaveBeenCalledWith(
					['db-key'],
					ctx,
				);
				expect(collectionRepository.deletePrivateByAgentId).toHaveBeenCalledWith(agentId, ctx);
			},
		);

		it('deletes no collection for an agent without a private collection', async () => {
			const { service, agentFileRepository, collectionRepository, collectionFileRepository } =
				makeService(true);
			agentFileRepository.findByAgentId.mockResolvedValue([]);
			collectionRepository.lockPrivateByAgentId.mockResolvedValue(false);

			await expect(service.deleteAll(agentId)).resolves.toEqual([]);
			expect(collectionFileRepository.findStorageReferencesByAgentId).not.toHaveBeenCalled();
			expect(collectionRepository.deletePrivateByAgentId).not.toHaveBeenCalled();
		});
	});

	it('keeps a source on the table it was resolved with when the flag flips', async () => {
		const { service, availabilityService, agentFileRepository, collectionFileRepository } =
			makeService(false);
		agentFileRepository.findByIdAndAgentId.mockResolvedValue(agentFile);

		const own = await service.forAgent(agentId);
		await expect(own.findById('file-1')).resolves.toBe(agentFile);
		availabilityService.isCollectionsEnabled.mockResolvedValue(true);
		await own.deleteById('file-1');

		expect(availabilityService.isCollectionsEnabled).toHaveBeenCalledOnce();
		expect(agentFileRepository.deleteByIdAndAgentId).toHaveBeenCalledWith('file-1', agentId, {});
		expect(collectionFileRepository.deleteByIdAndAgentId).not.toHaveBeenCalled();
	});
});
