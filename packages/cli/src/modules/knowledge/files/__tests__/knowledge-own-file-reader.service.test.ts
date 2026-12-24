import type { Logger } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';

import type { AgentFile, KnowledgeCollection, KnowledgeFile } from '../../entities';
import type { KnowledgeConsumerScope } from '../../knowledge-consumer-scope';
import type { KnowledgeCollectionFileRepository } from '../../repositories/knowledge-collection-file.repository';
import type { KnowledgeCollectionRepository } from '../../repositories/knowledge-collection.repository';
import type { KnowledgeFileRepository } from '../../repositories/knowledge-file.repository';
import { KnowledgeOwnFileReaderService } from '../knowledge-own-file-reader.service';

const scope: KnowledgeConsumerScope = { kind: 'agent', projectId: 'project-1', agentId: 'agent-1' };
const privateCollection = mock<KnowledgeCollection>({ id: 'private-1', agentId: 'agent-1' });
const createdAt = new Date('2026-12-01T10:00:00.000Z');

function makeReader() {
	const collectionRepository = mock<KnowledgeCollectionRepository>();
	const collectionFileRepository = mock<KnowledgeCollectionFileRepository>();
	const fileRepository = mock<KnowledgeFileRepository>();
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	collectionRepository.findPrivateByAgentId.mockResolvedValue(null);
	fileRepository.hasFilesForAgent.mockResolvedValue(false);
	fileRepository.findByAgentId.mockResolvedValue([]);

	return {
		reader: new KnowledgeOwnFileReaderService(
			collectionRepository,
			collectionFileRepository,
			fileRepository,
			logger,
		),
		collectionRepository,
		collectionFileRepository,
		fileRepository,
		logger,
	};
}

function makeCollectionFile(id: string, name: string): KnowledgeFile {
	return mock<KnowledgeFile>({
		id,
		knowledgeCollectionId: 'private-1',
		name,
		storedAt: 'fs',
		storageKey: `content-${id}`,
		mimeType: 'text/plain',
		fileSizeBytes: 5,
		createdAt,
	});
}

const agentFile = mock<AgentFile>({
	id: 'agent-file-1',
	agentId: 'agent-1',
	fileName: 'notes.md',
	storedAt: 'fs',
	storageKey: 'content-agent-file-1',
	mimeType: 'text/markdown',
	fileSizeBytes: 7,
	createdAt,
});

const agentFileReference = {
	file: 'notes.md',
	fileId: 'agent-file-1',
	storedAt: 'fs',
	storageKey: 'content-agent-file-1',
	displayName: 'notes.md',
	mimeType: 'text/markdown',
	fileSizeBytes: 7,
	createdAt: '2026-12-01T10:00:00.000Z',
};

const collectionFileReference = {
	file: 'guide.txt',
	fileId: 'file-1',
	storedAt: 'fs',
	storageKey: 'content-file-1',
	displayName: 'guide.txt',
	mimeType: 'text/plain',
	fileSizeBytes: 5,
	createdAt: '2026-12-01T10:00:00.000Z',
};

describe('KnowledgeOwnFileReaderService', () => {
	it('reads no files for an agent without a private collection', async () => {
		const { reader, collectionFileRepository } = makeReader();

		await expect(reader.hasFiles(scope.agentId)).resolves.toBe(false);
		await expect(reader.listAgentReferences(scope.agentId)).resolves.toEqual([]);
		expect(collectionFileRepository.existsByCollectionId).not.toHaveBeenCalled();
	});

	it('gives the mirror the files of the private collection at the root', async () => {
		const { reader, collectionRepository, collectionFileRepository, logger } = makeReader();
		collectionRepository.findPrivateByAgentId.mockResolvedValue(privateCollection);
		collectionFileRepository.existsByCollectionId.mockResolvedValue(true);
		collectionFileRepository.findByCollectionId.mockResolvedValue([
			makeCollectionFile('file-bad', '..'),
			makeCollectionFile('file-1', 'guide.txt'),
		]);

		await expect(reader.hasFiles(scope.agentId)).resolves.toBe(true);
		await expect(reader.listAgentReferences(scope.agentId)).resolves.toEqual([
			collectionFileReference,
		]);
		expect(collectionFileRepository.existsByCollectionId).toHaveBeenCalledWith('private-1', {});
		expect(logger.warn).toHaveBeenCalledWith(
			'Skipped an agent knowledge file with an invalid name',
			{ agentId: 'agent-1', fileId: 'file-bad' },
		);
	});

	it('gives the mirror the agent files for an agent without a private collection', async () => {
		const { reader, fileRepository } = makeReader();
		fileRepository.hasFilesForAgent.mockResolvedValue(true);
		fileRepository.findByAgentId.mockResolvedValue([agentFile]);

		await expect(reader.hasFiles(scope.agentId)).resolves.toBe(true);
		await expect(reader.listAgentReferences(scope.agentId)).resolves.toEqual([agentFileReference]);
		expect(fileRepository.hasFilesForAgent).toHaveBeenCalledWith('agent-1', {});
	});

	it('gives the mirror the agent files and the files of the private collection, all at the root', async () => {
		const { reader, fileRepository, collectionRepository, collectionFileRepository } = makeReader();
		fileRepository.hasFilesForAgent.mockResolvedValue(true);
		fileRepository.findByAgentId.mockResolvedValue([agentFile]);
		collectionRepository.findPrivateByAgentId.mockResolvedValue(privateCollection);
		collectionFileRepository.existsByCollectionId.mockResolvedValue(true);
		collectionFileRepository.findByCollectionId.mockResolvedValue([
			makeCollectionFile('file-1', 'guide.txt'),
		]);

		await expect(reader.hasFiles(scope.agentId)).resolves.toBe(true);
		await expect(reader.listAgentReferences(scope.agentId)).resolves.toEqual([
			agentFileReference,
			collectionFileReference,
		]);
	});

	it('gives the mirror only the file of the private collection when both places have its name', async () => {
		const { reader, fileRepository, collectionRepository, collectionFileRepository, logger } =
			makeReader();
		fileRepository.findByAgentId.mockResolvedValue([agentFile]);
		collectionRepository.findPrivateByAgentId.mockResolvedValue(privateCollection);
		collectionFileRepository.findByCollectionId.mockResolvedValue([
			makeCollectionFile('file-1', 'notes.md'),
		]);

		const references = await reader.listAgentReferences(scope.agentId);

		expect(references.map(({ file, fileId }) => ({ file, fileId }))).toEqual([
			{ file: 'notes.md', fileId: 'file-1' },
		]);
		expect(logger.warn).toHaveBeenCalledWith(
			'Skipped an agent knowledge file whose name is also in the private collection',
			{ agentId: 'agent-1', fileId: 'agent-file-1' },
		);
	});
});
