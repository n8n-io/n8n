import type { Logger } from '@n8n/backend-common';
import type { OperationContext, Transaction, User } from '@n8n/db';
import { BadRequestError, NotFoundError } from '@n8n/errors';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { makeKnowledgeAvailabilityService } from '@/modules/knowledge/__tests__/test-utils/knowledge-availability.service';
import type {
	KnowledgeCollectionCatalogService,
	KnowledgeCollectionLinkChange,
} from '@/modules/knowledge/collections/knowledge-collection-catalog.service';
import type { KnowledgeFileCleanupService } from '@/modules/knowledge/files/knowledge-file-cleanup.service';
import { KnowledgeOwnFilesService } from '@/modules/knowledge/files/knowledge-own-files.service';
import type {
	KnowledgeFileService,
	KnowledgeFileUploadResult,
} from '@/modules/knowledge/files/knowledge-file.service';
import type { KnowledgeAvailabilityService } from '@/modules/knowledge/knowledge-availability.service';
import type { KnowledgeConsumerScope } from '@/modules/knowledge/knowledge-consumer-scope';
import type { KnowledgeRetrievalService } from '@/modules/knowledge/retrieval/knowledge-retrieval.service';

import { AgentKnowledgeService } from '../agent-knowledge.service';
import type { AgentProjectDeletionRepository } from '../repositories/agent-project-deletion.repository';
import type { AgentRepository } from '../repositories/agent.repository';

vi.unmock('node:fs');
vi.unmock('node:fs/promises');

const agentId = 'agent-1';
const projectId = 'project-1';
const scope: KnowledgeConsumerScope = { kind: 'agent', projectId, agentId };
const user = mock<User>({ id: 'user-1' });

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

const linkChange: KnowledgeCollectionLinkChange = {
	changed: true,
	counts: { collectionAgentCount: 2, agentCollectionCount: 3, collectionFileCount: 4 },
};

const uploadedFile: KnowledgeFileUploadResult = {
	file: {
		id: 'file-1',
		agentId,
		fileName: 'document.txt',
		mimeType: 'text/plain',
		fileSizeBytes: 5,
		createdAt: '2026-06-01T10:00:00.000Z',
	},
	contentHash: 'hash',
};

describe('AgentKnowledgeService', () => {
	let agentRepository: Mocked<AgentRepository>;
	let knowledgeFileService: Mocked<KnowledgeFileService>;
	let knowledgeRetrievalService: Mocked<KnowledgeRetrievalService>;
	let projectDeletion: Mocked<AgentProjectDeletionRepository>;
	let knowledgeFileCleanupService: Mocked<KnowledgeFileCleanupService>;
	let collectionCatalogService: Mocked<KnowledgeCollectionCatalogService>;
	let logger: Mocked<Logger>;
	let ownFilesService: KnowledgeOwnFilesService;
	let service: AgentKnowledgeService;

	function makeService(
		knowledgeAvailabilityService: KnowledgeAvailabilityService = makeKnowledgeAvailabilityService({
			collectionsFlag: false,
		}),
	) {
		ownFilesService = new KnowledgeOwnFilesService(
			knowledgeAvailabilityService,
			knowledgeFileService,
			mock(),
			mock(),
			mock(),
			mock(),
			mock(),
			mock(),
			mock(),
			mock(),
			mock(),
		);
		vi.spyOn(ownFilesService, 'deleteAll').mockResolvedValue();
		return new AgentKnowledgeService(
			agentRepository,
			knowledgeFileService,
			knowledgeRetrievalService,
			knowledgeAvailabilityService,
			projectDeletion,
			knowledgeFileCleanupService,
			collectionCatalogService,
			ownFilesService,
			logger,
		);
	}

	beforeEach(() => {
		vi.clearAllMocks();
		agentRepository = mock<AgentRepository>();
		agentRepository.findByIdAndProjectId.mockResolvedValue({ id: agentId, projectId } as never);
		knowledgeFileService = mock<KnowledgeFileService>();
		knowledgeFileService.listFiles.mockResolvedValue([]);
		knowledgeRetrievalService = mock<KnowledgeRetrievalService>();
		projectDeletion = mock<AgentProjectDeletionRepository>();
		projectDeletion.withWritableProject.mockImplementation(
			async (_projectId, write, ctx = {}) => await write(ctx),
		);
		knowledgeFileCleanupService = mock<KnowledgeFileCleanupService>();
		collectionCatalogService = mock<KnowledgeCollectionCatalogService>();
		collectionCatalogService.addAgent.mockResolvedValue(linkChange);
		collectionCatalogService.removeAgent.mockResolvedValue(linkChange);
		logger = mock<Logger>();
		logger.scoped.mockReturnValue(logger);
		service = makeService();
	});

	it('uploads with the agent scope and reserves each row inside the project-deletion fence', async () => {
		const ctx: OperationContext = { trx: mock<Transaction>() };
		projectDeletion.withWritableProject.mockImplementation(
			async (_projectId, write) => await write(ctx),
		);
		const files = [makeMulterFile()];
		knowledgeFileService.uploadFiles.mockImplementation(async (_scope, _files, reserveRow) => {
			await expect(reserveRow(async (writeCtx) => writeCtx)).resolves.toBe(ctx);
			return [uploadedFile];
		});

		await expect(service.uploadFiles(user, agentId, projectId, files)).resolves.toEqual([
			uploadedFile,
		]);

		expect(knowledgeFileService.uploadFiles).toHaveBeenCalledWith(
			scope,
			files,
			expect.any(Function),
		);
		expect(projectDeletion.withWritableProject).toHaveBeenCalledWith(
			projectId,
			expect.any(Function),
		);
	});

	it('uploads text files with the agent scope, inside the project-deletion fence', async () => {
		const ctx: OperationContext = { trx: mock<Transaction>() };
		projectDeletion.withWritableProject.mockImplementation(
			async (_projectId, write) => await write(ctx),
		);
		const files = [{ fileName: 'checkin.md', content: 'Check-in starts at 3 pm.' }];
		knowledgeFileService.uploadTextFiles.mockImplementation(async (_scope, _files, fence) => {
			await expect(fence(async (writeCtx) => writeCtx)).resolves.toBe(ctx);
			return [uploadedFile];
		});

		await expect(service.uploadTextFiles(agentId, projectId, files)).resolves.toEqual([
			uploadedFile,
		]);

		expect(knowledgeFileService.uploadTextFiles).toHaveBeenCalledWith(
			scope,
			files,
			expect.any(Function),
		);
	});

	it('refuses text files for an archived agent and writes nothing', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: agentId,
			projectId,
			isArchived: true,
		} as never);

		await expect(
			service.uploadTextFiles(agentId, projectId, [{ fileName: 'a.md', content: 'a' }]),
		).rejects.toThrow(BadRequestError);
		expect(knowledgeFileService.uploadTextFiles).not.toHaveBeenCalled();
	});

	it('lists the files of the agent through the knowledge module', async () => {
		knowledgeFileService.listFiles.mockResolvedValue([uploadedFile.file]);

		await expect(service.listFiles(agentId, projectId)).resolves.toEqual([uploadedFile.file]);

		expect(knowledgeFileService.listFiles).toHaveBeenCalledWith(scope);
	});

	it('reads the content of a file of the agent through the knowledge module', async () => {
		knowledgeFileService.readFileContent.mockResolvedValue({ content: 'hello', truncated: false });

		await expect(service.readFileContent(agentId, projectId, 'file-1')).resolves.toEqual({
			content: 'hello',
			truncated: false,
		});

		expect(knowledgeFileService.readFileContent).toHaveBeenCalledWith(scope, 'file-1');
	});

	it('answers not found for a file that the agent does not have', async () => {
		knowledgeFileService.readFileContent.mockResolvedValue(null);

		const read = service.readFileContent(agentId, projectId, 'missing-file');

		await expect(read).rejects.toThrow(NotFoundError);
		await expect(read).rejects.toThrow('Knowledge file not found');
	});

	it('reads the content of a file of an archived agent', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: agentId,
			projectId,
			isArchived: true,
		} as never);
		knowledgeFileService.readFileContent.mockResolvedValue({ content: 'hello', truncated: false });

		await expect(service.readFileContent(agentId, projectId, 'file-1')).resolves.toEqual({
			content: 'hello',
			truncated: false,
		});
	});

	it('warms the knowledge sandbox of the agent through the knowledge module', async () => {
		await expect(service.warmKnowledgeSandbox(agentId, projectId)).resolves.toBeUndefined();

		expect(knowledgeRetrievalService.warmSandbox).toHaveBeenCalledWith(scope);
	});

	it.each([true, false])(
		'deletes a file with the agent scope and the project-deletion fence, and returns %s from the knowledge module',
		async (deleted) => {
			const ctx: OperationContext = { trx: mock<Transaction>() };
			projectDeletion.withWritableProject.mockImplementation(
				async (_projectId, write) => await write(ctx),
			);
			knowledgeFileService.deleteFile.mockImplementation(async (_scope, _fileId, writeFence) => {
				await expect(writeFence(async (writeCtx) => writeCtx)).resolves.toBe(ctx);
				return deleted;
			});

			await expect(service.deleteFile(agentId, projectId, 'file-1')).resolves.toBe(deleted);

			expect(knowledgeFileService.deleteFile).toHaveBeenCalledWith(
				scope,
				'file-1',
				expect.any(Function),
			);
			expect(projectDeletion.withWritableProject).toHaveBeenCalledWith(
				projectId,
				expect.any(Function),
			);
		},
	);

	it('deletes all own files of the agent through the knowledge module', async () => {
		await expect(service.deleteAllFilesForAgent(projectId, agentId)).resolves.toBeUndefined();

		expect(ownFilesService.deleteAll).toHaveBeenCalledWith(scope);
		expect(knowledgeFileCleanupService.deleteStoredBytes).not.toHaveBeenCalled();
	});

	it('destroys the knowledge sandbox on request', async () => {
		await service.destroyKnowledgeSandbox(projectId, agentId);

		expect(knowledgeRetrievalService.destroySandbox).toHaveBeenCalledWith(scope);
	});

	it.each([
		[
			'uploadFiles',
			async () => await service.uploadFiles(user, agentId, projectId, [makeMulterFile()]),
		],
		['listFiles', async () => await service.listFiles(agentId, projectId)],
		['readFileContent', async () => await service.readFileContent(agentId, projectId, 'file-1')],
		['warmKnowledgeSandbox', async () => await service.warmKnowledgeSandbox(agentId, projectId)],
		['deleteFile', async () => await service.deleteFile(agentId, projectId, 'file-1')],
	])('rejects %s for an agent outside the project before delegating', async (_name, call) => {
		agentRepository.findByIdAndProjectId.mockResolvedValue(null);

		await expect(call()).rejects.toThrow(NotFoundError);

		expect(knowledgeFileService.uploadFiles).not.toHaveBeenCalled();
		expect(knowledgeFileService.listFiles).not.toHaveBeenCalled();
		expect(knowledgeFileService.readFileContent).not.toHaveBeenCalled();
		expect(knowledgeRetrievalService.warmSandbox).not.toHaveBeenCalled();
		expect(knowledgeFileService.deleteFile).not.toHaveBeenCalled();
	});

	it.each([
		[
			'uploadFiles',
			async () => await service.uploadFiles(user, agentId, projectId, [makeMulterFile()]),
		],
		['deleteFile', async () => await service.deleteFile(agentId, projectId, 'file-1')],
	])('rejects %s for an archived agent, and still lists its files', async (_name, call) => {
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: agentId,
			projectId,
			isArchived: true,
		} as never);

		await expect(call()).rejects.toThrow('Cannot update an archived agent');
		expect(knowledgeFileService.uploadFiles).not.toHaveBeenCalled();
		expect(knowledgeFileService.deleteFile).not.toHaveBeenCalled();

		await service.listFiles(agentId, projectId);
		expect(knowledgeFileService.listFiles).toHaveBeenCalled();
	});

	it('removes the temp files of an upload that is rejected before it reaches the knowledge module', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue(null);
		const tempDirectory = await mkdtemp(path.join(tmpdir(), 'agent-knowledge-facade-'));
		try {
			const tempFilePath = path.join(tempDirectory, 'notes.txt');
			await writeFile(tempFilePath, 'hello');

			await expect(
				service.uploadFiles(user, agentId, projectId, [makeMulterFile({ path: tempFilePath })]),
			).rejects.toThrow(NotFoundError);

			await expect(access(tempFilePath)).rejects.toThrow();
		} finally {
			await rm(tempDirectory, { recursive: true, force: true });
		}
	});

	describe('with the knowledge module inactive', () => {
		beforeEach(() => {
			service = makeService(makeKnowledgeAvailabilityService({ isKnowledgeActive: false }));
		});

		it.each([
			[
				'uploadFiles',
				async () => await service.uploadFiles(user, agentId, projectId, [makeMulterFile()]),
			],
			[
				'uploadTextFiles',
				async () =>
					await service.uploadTextFiles(agentId, projectId, [{ fileName: 'a.md', content: 'a' }]),
			],
			['listFiles', async () => await service.listFiles(agentId, projectId)],
			['readFileContent', async () => await service.readFileContent(agentId, projectId, 'file-1')],
			['warmKnowledgeSandbox', async () => await service.warmKnowledgeSandbox(agentId, projectId)],
			['deleteFile', async () => await service.deleteFile(agentId, projectId, 'file-1')],
		])('rejects %s before delegating', async (_name, call) => {
			await expect(call()).rejects.toThrow(NotFoundError);

			expect(agentRepository.findByIdAndProjectId).not.toHaveBeenCalled();
			expect(knowledgeFileService.uploadFiles).not.toHaveBeenCalled();
			expect(knowledgeFileService.uploadTextFiles).not.toHaveBeenCalled();
			expect(knowledgeFileService.listFiles).not.toHaveBeenCalled();
			expect(knowledgeFileService.readFileContent).not.toHaveBeenCalled();
			expect(knowledgeFileService.deleteFile).not.toHaveBeenCalled();
			expect(knowledgeRetrievalService.warmSandbox).not.toHaveBeenCalled();
		});

		it('deletes stored bytes without the file entity before the agent deletion cascade', async () => {
			await service.deleteAllFilesForAgent(projectId, agentId);

			expect(ownFilesService.deleteAll).not.toHaveBeenCalled();
			expect(knowledgeFileCleanupService.deleteStoredBytes).toHaveBeenCalledWith(scope);
		});

		it('still destroys the sandbox, which needs no module entity', async () => {
			await service.destroyKnowledgeSandbox(projectId, agentId);

			expect(knowledgeRetrievalService.destroySandbox).toHaveBeenCalledWith(scope);
		});
	});

	describe('collections', () => {
		const collectionRef = { projectId, collectionId: 'collection-1' };

		it('lists the collections of an agent of the project', async () => {
			const collections = [
				{
					id: 'collection-1',
					name: 'Docs',
					description: 'd',
					fileCount: 1,
					totalSizeBytes: 10,
					usedByAgent: true,
				},
			];
			collectionCatalogService.listForAgent.mockResolvedValue(collections);

			await expect(service.listCollections(user, agentId, projectId)).resolves.toEqual(collections);
			expect(collectionCatalogService.listForAgent).toHaveBeenCalledWith(user, projectId, agentId);
		});

		it('answers not found for an agent that is not in the project', async () => {
			agentRepository.findByIdAndProjectId.mockResolvedValue(null);

			await expect(service.listCollections(user, agentId, projectId)).rejects.toThrow(
				NotFoundError,
			);
			expect(collectionCatalogService.listForAgent).not.toHaveBeenCalled();
		});

		describe.each([
			['addCollection', 'addAgent'],
			['removeCollection', 'removeAgent'],
		] as const)('%s', (method, catalogMethod) => {
			it('writes through the project-deletion fence', async () => {
				const ctx: OperationContext = { trx: mock<Transaction>() };
				projectDeletion.withWritableProject.mockImplementation(
					async (_projectId, write) => await write(ctx),
				);
				collectionCatalogService[catalogMethod].mockImplementation(
					async (_user, _ref, _agentId, writeFence) => {
						await expect(writeFence(async (writeCtx) => writeCtx)).resolves.toBe(ctx);
						return linkChange;
					},
				);

				await service[method](user, agentId, projectId, 'collection-1');

				expect(collectionCatalogService[catalogMethod]).toHaveBeenCalledWith(
					user,
					collectionRef,
					agentId,
					expect.any(Function),
				);
				expect(projectDeletion.withWritableProject).toHaveBeenCalledWith(
					projectId,
					expect.any(Function),
				);
			});

			it('refuses an archived agent and writes nothing', async () => {
				agentRepository.findByIdAndProjectId.mockResolvedValue({
					id: agentId,
					projectId,
					isArchived: true,
				} as never);

				await expect(service[method](user, agentId, projectId, 'collection-1')).rejects.toThrow(
					BadRequestError,
				);
				expect(collectionCatalogService[catalogMethod]).not.toHaveBeenCalled();
				expect(knowledgeRetrievalService.destroySandboxWithoutFiles).not.toHaveBeenCalled();
			});
		});

		it.each([
			['addCollection', 'addAgent', { id: agentId, projectId, activeVersionId: 'version-1' }, true],
			['addCollection', 'addAgent', { id: agentId, projectId, activeVersionId: null }, false],
			['removeCollection', 'removeAgent', { id: agentId, projectId, activeVersionId: 'v' }, true],
			['removeCollection', 'removeAgent', { id: agentId, projectId, activeVersionId: null }, false],
		] as const)(
			'%s returns the change of the link and whether the agent is published',
			async (method, catalogMethod, agent, agentPublished) => {
				agentRepository.findByIdAndProjectId.mockResolvedValue(agent as never);
				collectionCatalogService[catalogMethod].mockResolvedValue({
					...linkChange,
					changed: false,
				});

				await expect(service[method](user, agentId, projectId, 'collection-1')).resolves.toEqual({
					...linkChange,
					changed: false,
					agentPublished,
				});
			},
		);

		it('keeps the sandbox as it is after an add', async () => {
			await service.addCollection(user, agentId, projectId, 'collection-1');

			expect(knowledgeRetrievalService.destroySandboxWithoutFiles).not.toHaveBeenCalled();
			expect(knowledgeRetrievalService.destroySandbox).not.toHaveBeenCalled();
		});

		it('drops a sandbox left without files after a remove', async () => {
			const calls: string[] = [];
			collectionCatalogService.removeAgent.mockImplementation(async () => {
				calls.push('remove');
				return linkChange;
			});
			knowledgeRetrievalService.destroySandboxWithoutFiles.mockImplementation(async () => {
				calls.push('sandbox');
			});

			await service.removeCollection(user, agentId, projectId, 'collection-1');

			expect(knowledgeRetrievalService.destroySandboxWithoutFiles).toHaveBeenCalledExactlyOnceWith(
				scope,
			);
			expect(calls).toEqual(['remove', 'sandbox']);
		});

		it('keeps the sandbox when the remove fails', async () => {
			collectionCatalogService.removeAgent.mockRejectedValue(new NotFoundError('gone'));

			await expect(
				service.removeCollection(user, agentId, projectId, 'collection-1'),
			).rejects.toThrow(NotFoundError);
			expect(knowledgeRetrievalService.destroySandboxWithoutFiles).not.toHaveBeenCalled();
		});

		it('logs a failed sandbox check after the remove and still resolves, so the caller clears the runtime', async () => {
			knowledgeRetrievalService.destroySandboxWithoutFiles.mockRejectedValue(
				new Error('database is locked'),
			);

			await expect(
				service.removeCollection(user, agentId, projectId, 'collection-1'),
			).resolves.toMatchObject({ changed: true });

			expect(collectionCatalogService.removeAgent).toHaveBeenCalledOnce();
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to check the knowledge sandbox after a collection remove',
				{ agentId, projectId, error: 'database is locked' },
			);
		});
	});
});
