import { mock } from 'vitest-mock-extended';

import type { AgentFile, KnowledgeFile } from '../../entities';
import type { KnowledgeAvailabilityService } from '../../knowledge-availability.service';
import type { KnowledgeCollectionFileRepository } from '../../repositories/knowledge-collection-file.repository';
import type { KnowledgeFileRepository } from '../../repositories/knowledge-file.repository';
import { KnowledgeOwnFileSourceService, type AgentOwnFile } from '../own-file-source.service';
import { toAgentFileDto } from '../storage-naming';

const agentId = 'agent-1';
const createdAt = new Date('2024-02-01T00:00:00.000Z');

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
	knowledgeCollectionId: 'collection-1',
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

function makeService(collectionsEnabled: boolean) {
	const availabilityService = mock<KnowledgeAvailabilityService>();
	availabilityService.isCollectionsEnabled.mockResolvedValue(collectionsEnabled);
	const agentFileRepository = mock<KnowledgeFileRepository>();
	const collectionFileRepository = mock<KnowledgeCollectionFileRepository>();
	const service = new KnowledgeOwnFileSourceService(
		availabilityService,
		agentFileRepository,
		collectionFileRepository,
	);

	return { service, availabilityService, agentFileRepository, collectionFileRepository };
}

describe('KnowledgeOwnFileSourceService', () => {
	describe('with collections off', () => {
		it('reads agent_files and never the private collection', async () => {
			const { service, agentFileRepository, collectionFileRepository } = makeService(false);
			agentFileRepository.findByAgentId.mockResolvedValue([agentFile]);
			agentFileRepository.hasFilesForAgent.mockResolvedValue(true);
			agentFileRepository.findByIdAndAgentId.mockResolvedValue(agentFile);
			agentFileRepository.getKnowledgeTotalsByAgentIds.mockResolvedValue(
				new Map([[agentId, { fileCount: 1, totalBytes: 10 }]]),
			);

			const own = await service.forAgent(agentId);

			await expect(own.list()).resolves.toEqual([agentFile]);
			await expect(own.hasFiles()).resolves.toBe(true);
			await expect(own.findById('file-1')).resolves.toBe(agentFile);
			await own.deleteById('file-1');
			await expect(own.getTotals()).resolves.toEqual({ fileCount: 1, totalBytes: 10 });
			await expect(service.getTotalsByAgentIds([agentId])).resolves.toEqual(
				new Map([[agentId, { fileCount: 1, totalBytes: 10 }]]),
			);

			expect(agentFileRepository.findByIdAndAgentId).toHaveBeenCalledWith('file-1', agentId, {});
			expect(agentFileRepository.deleteByIdAndAgentId).toHaveBeenCalledWith('file-1', agentId, {});
			expect(agentFileRepository.getKnowledgeTotalsByAgentIds).toHaveBeenCalledWith([agentId], {});
			expect(collectionFileRepository.findByAgentId).not.toHaveBeenCalled();
			expect(collectionFileRepository.hasFilesByAgentId).not.toHaveBeenCalled();
			expect(collectionFileRepository.findByIdAndAgentId).not.toHaveBeenCalled();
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
	});

	it('keeps a reader on the table it was resolved with when the flag flips', async () => {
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
