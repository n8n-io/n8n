import type { Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import { MAX_AGENT_FILE_SIZE_BYTES, MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { GlobalConfig } from '@n8n/config';
import type { OperationContext, Transaction, TransactionRunner } from '@n8n/db';
import type { InstanceSettings } from 'n8n-core';

import type { AgentFile } from '../../entities';
import { KnowledgeConfig } from '../../knowledge.config';
import type { KnowledgeConsumerScope } from '../../knowledge-consumer-scope';
import type { KnowledgeSandboxProviderProxy } from '../../knowledge-sandbox-provider-proxy';
import { createKnowledgeTelemetryHmac } from '../../telemetry/helpers';
import type { KnowledgeAvailabilityService } from '../../knowledge-availability.service';
import type { KnowledgeCollectionRepository } from '../../repositories/knowledge-collection.repository';
import type { KnowledgeCollectionFileRepository } from '../../repositories/knowledge-collection-file.repository';
import type { KnowledgeFileRepository } from '../../repositories/knowledge-file.repository';
import type { KnowledgeCollectionSourceService } from '../../retrieval/collection-source.service';
import type { KnowledgeMirrorService } from '../../retrieval/mirror.service';
import type { KnowledgeFileStore } from '../knowledge-file-store';
import {
	KnowledgeFileService,
	type KnowledgeOwnFileWrite,
	type KnowledgeWriteRunner,
} from '../knowledge-file.service';
import { KnowledgeUploadError } from '../knowledge-upload.error';
import {
	KnowledgeOwnFileSourceService,
	type AgentOwnFile,
	type AgentOwnFileSource,
	type PrivateCollectionHome,
} from '../own-file-source.service';

const instanceSecret = 'instance-secret';

function knowledgeHash(content: string, secret = instanceSecret) {
	return createKnowledgeTelemetryHmac(secret).update(content).digest('hex');
}

vi.unmock('node:fs');
vi.unmock('node:fs/promises');

const loadMock = vi.fn();
vi.mock('@n8n/ai-utilities', () => ({
	N8nPdfLoader: vi.fn().mockImplementation(function () {
		return {
			load: loadMock,
		};
	}),
}));

/**
 * The knowledge file store writes streams by consuming them; mock
 * implementations must too, or an unconsumed `createReadStream` lazily opens
 * after the test's temp-file cleanup runs and throws an unhandled ENOENT.
 */
async function drainIfStream(content: unknown): Promise<void> {
	if (content instanceof Readable) {
		for await (const _chunk of content) {
			// no-op
		}
	}
}

const agentId = 'agent-1';
const projectId = 'project-1';
const scope: KnowledgeConsumerScope = { kind: 'agent', projectId, agentId };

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

function makeAgentFile(overrides: Partial<AgentFile> = {}): AgentFile {
	const createdAt = overrides.createdAt ?? new Date('2026-06-01T10:00:00.000Z');
	return {
		id: 'file-1',
		agentId,
		storedAt: 'fs',
		storageKey: `agents/${agentId}/knowledge-files/${overrides.id ?? 'file-1'}/content`,
		fileName: 'first.txt',
		mimeType: 'text/plain',
		fileSizeBytes: 4,
		createdAt,
		updatedAt: createdAt,
		agent: undefined as never,
		...overrides,
	} as unknown as AgentFile;
}

class InMemoryKnowledgeFileRepository {
	private readonly files = new Map<string, AgentFile>();

	private create(input: Partial<AgentFile>): AgentFile {
		const createdAt = new Date();
		return {
			id: input.id ?? 'generated-id',
			agentId: input.agentId ?? agentId,
			storedAt: input.storedAt ?? 'fs',
			storageKey: input.storageKey ?? '',
			fileName: input.fileName ?? '',
			mimeType: input.mimeType ?? '',
			fileSizeBytes: input.fileSizeBytes ?? 0,
			createdAt,
			updatedAt: createdAt,
			agent: undefined as never,
		} as unknown as AgentFile;
	}

	async save(file: AgentFile): Promise<AgentFile> {
		this.files.set(file.id, { ...file });
		return file;
	}

	async saveUploadedFile(
		input: Parameters<KnowledgeFileRepository['saveUploadedFile']>[0],
	): Promise<AgentFile> {
		return await this.save(this.create(input));
	}

	async findByAgentId(agentIdToFind: string): Promise<AgentFile[]> {
		return [...this.files.values()]
			.filter((file) => file.agentId === agentIdToFind)
			.sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());
	}

	async hasFilesForAgent(agentIdToFind: string): Promise<boolean> {
		return [...this.files.values()].some((file) => file.agentId === agentIdToFind);
	}

	async findByIdAndAgentId(fileId: string, agentIdToFind: string): Promise<AgentFile | null> {
		const file = this.files.get(fileId);
		if (!file || file.agentId !== agentIdToFind) {
			return null;
		}
		return file;
	}

	async deleteByIdAndAgentId(fileId: string, agentIdToFind: string): Promise<void> {
		await this.delete({ id: fileId, agentId: agentIdToFind });
	}

	async deleteByAgentId(agentIdToFind: string): Promise<void> {
		await this.delete({ agentId: agentIdToFind });
	}

	private async delete(criteria: { id?: string; agentId?: string }): Promise<void> {
		for (const [id, file] of this.files.entries()) {
			if (criteria.id && file.id !== criteria.id) continue;
			if (criteria.agentId && file.agentId !== criteria.agentId) continue;
			this.files.delete(id);
		}
	}

	all(): AgentFile[] {
		return [...this.files.values()];
	}
}

/** The consumer's fence is the facade's job; here the row write runs as it is. */
const writeFence: KnowledgeWriteRunner = async (write) => await write({});
const home: PrivateCollectionHome = { personalProjectId: 'personal-project-1', agentName: 'Agent' };
const ownFileWrite: KnowledgeOwnFileWrite = { writeFence, home };

describe('KnowledgeFileService', () => {
	let fileRepository: InMemoryKnowledgeFileRepository;
	let fileStore: Mocked<KnowledgeFileStore>;
	let mirrorService: Mocked<KnowledgeMirrorService>;
	let sandboxProviderProxy: Mocked<KnowledgeSandboxProviderProxy>;
	let collectionSourceService: Mocked<KnowledgeCollectionSourceService>;
	let logger: Mocked<Logger>;
	let service: KnowledgeFileService;

	/** The own files of the agent are in `agent_files`: collections are off, and the agent has no private collection. */
	function makeOwnFileSource() {
		const availabilityService = mock<KnowledgeAvailabilityService>();
		availabilityService.isCollectionsEnabled.mockResolvedValue(false);
		const collectionRepository = mock<KnowledgeCollectionRepository>();
		collectionRepository.lockPrivateByAgentId.mockResolvedValue(false);
		const transactions = mock<TransactionRunner>();
		transactions.run.mockImplementation(async (ctx, fn) => await fn(ctx));
		return new KnowledgeOwnFileSourceService(
			availabilityService,
			fileRepository as unknown as KnowledgeFileRepository,
			mock<KnowledgeCollectionFileRepository>(),
			collectionRepository,
			transactions,
		);
	}

	function makeService(diagnosticsEnabled = true, limits: Partial<KnowledgeConfig> = {}) {
		return new KnowledgeFileService(
			makeOwnFileSource(),
			fileStore,
			mirrorService,
			sandboxProviderProxy,
			collectionSourceService,
			mock<InstanceSettings>({ hmacSignatureSecret: instanceSecret }),
			mock<GlobalConfig>({ diagnostics: { enabled: diagnosticsEnabled } }),
			// A fresh instance keeps the defaults; the getters derive the byte limits from the overrides.
			Object.assign(new KnowledgeConfig(), limits),
			logger,
		);
	}

	beforeEach(() => {
		vi.clearAllMocks();
		fileRepository = new InMemoryKnowledgeFileRepository();
		fileStore = mock<KnowledgeFileStore>();
		fileStore.write.mockImplementation(async (ref, content) => {
			await drainIfStream(content);
			return {
				storedAt: 'fs',
				storageKey: `agents/${ref.agentId}/knowledge-files/${ref.fileId}/content`,
			};
		});
		fileStore.delete.mockResolvedValue(undefined);
		mirrorService = mock<KnowledgeMirrorService>();
		sandboxProviderProxy = mock<KnowledgeSandboxProviderProxy>();
		collectionSourceService = mock<KnowledgeCollectionSourceService>();
		collectionSourceService.hasSearchableCollectionFile.mockResolvedValue(false);
		logger = mock<Logger>();
		logger.scoped.mockReturnValue(logger);
		service = makeService();
		loadMock.mockResolvedValue([{ pageContent: 'extracted pdf text' }]);
	});

	it('stores text and PDF files via the knowledge file store, creates DB rows, and cleans temp files', async () => {
		const tempDirectory = await mkdtemp(path.join(tmpdir(), 'agent-knowledge-upload-'));
		try {
			const textFilePath = path.join(tempDirectory, 'notes.txt');
			const pdfFilePath = path.join(tempDirectory, 'report.pdf');
			await writeFile(textFilePath, 'hello world');
			await writeFile(pdfFilePath, '%PDF-1.4');

			const result = await service.uploadFiles(
				scope,
				[
					makeMulterFile({
						originalname: 'notes.txt',
						mimetype: 'text/plain',
						path: textFilePath,
						size: 11,
						buffer: undefined,
					}),
					makeMulterFile({
						originalname: 'report.pdf',
						mimetype: 'application/pdf',
						path: pdfFilePath,
						size: 8,
						buffer: undefined,
					}),
				],
				ownFileWrite,
			);

			expect(result.map(({ file }) => file)).toEqual([
				expect.objectContaining({
					agentId,
					fileName: 'notes.txt',
					mimeType: 'text/plain',
					fileSizeBytes: 11,
				}),
				expect.objectContaining({
					agentId,
					fileName: 'report.pdf',
					mimeType: 'application/pdf',
					fileSizeBytes: 8,
				}),
			]);

			expect(result.map(({ contentHash }) => contentHash)).toEqual([
				knowledgeHash('hello world'),
				knowledgeHash('%PDF-1.4'),
			]);
			expect(fileStore.write).toHaveBeenCalledTimes(2);
			const [textCall, pdfCall] = fileStore.write.mock.calls;
			expect(textCall[0]).toEqual({ agentId, fileId: expect.any(String) });
			expect(textCall[1]).toBeInstanceOf(Readable);
			expect(textCall[2]).toEqual(
				expect.objectContaining({ mimeType: 'text/plain', fileName: 'notes.txt' }),
			);
			expect(pdfCall[1]).toEqual(Buffer.from('extracted pdf text', 'utf-8'));
			expect(pdfCall[2]).toEqual(
				expect.objectContaining({ mimeType: 'application/pdf', fileName: 'report.txt' }),
			);

			const [storedTextFile, storedPdfFile] = fileRepository.all();
			expect(storedTextFile.storedAt).toBe('fs');
			expect(storedPdfFile.storedAt).toBe('fs');

			await expect(access(textFilePath)).rejects.toThrow();
			await expect(access(pdfFilePath)).rejects.toThrow();
		} finally {
			await rm(tempDirectory, { recursive: true, force: true });
		}
	});

	it('reserves each row through the consumer write runner and passes its context to the repository', async () => {
		const saveUploadedFile = vi.spyOn(fileRepository, 'saveUploadedFile');
		const ctx: OperationContext = { trx: mock<Transaction>() };
		const reservations = vi.fn();
		const writeFenceWithContext: KnowledgeWriteRunner = async (write) => {
			reservations();
			return await write(ctx);
		};
		const tempDirectory = await mkdtemp(path.join(tmpdir(), 'agent-knowledge-upload-'));
		try {
			const files = ['first.txt', 'second.txt'].map((fileName) => ({
				fileName,
				filePath: path.join(tempDirectory, fileName),
			}));
			for (const { filePath } of files) await writeFile(filePath, 'hello');

			await service.uploadFiles(
				scope,
				files.map(({ fileName, filePath }) =>
					makeMulterFile({ originalname: fileName, path: filePath, size: 5, buffer: undefined }),
				),
				{ writeFence: writeFenceWithContext, home },
			);

			// One for the owner of the batch, one for each row.
			expect(reservations).toHaveBeenCalledTimes(3);
			expect(saveUploadedFile).toHaveBeenCalledTimes(2);
			expect(saveUploadedFile).toHaveBeenCalledWith(expect.objectContaining({ agentId }), ctx);
		} finally {
			await rm(tempDirectory, { recursive: true, force: true });
		}
	});

	it('matches original bytes across names and agents and distinguishes different content', async () => {
		const directory = await mkdtemp(path.join(tmpdir(), 'knowledge-hash-'));
		try {
			const hashes: Array<string | undefined> = [];
			for (const [index, content] of ['hello', 'hello', 'different'].entries()) {
				const filePath = path.join(directory, `file-${index}.txt`);
				await writeFile(filePath, content);
				const [result] = await service.uploadFiles(
					{ ...scope, agentId: `agent-${index}` },
					[
						makeMulterFile({
							path: filePath,
							originalname: `renamed-${index}.txt`,
							size: content.length,
						}),
					],
					ownFileWrite,
				);
				hashes.push(result.contentHash);
				await expect(access(filePath)).rejects.toThrow();
			}
			expect(hashes[0]).toBe(knowledgeHash('hello'));
			expect(hashes[0]).not.toBe(knowledgeHash('hello', 'other-instance-secret'));
			expect(hashes[1]).toBe(hashes[0]);
			expect(hashes[2]).not.toBe(hashes[0]);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	it('does not hash uploads when telemetry is off', async () => {
		service = makeService(false);
		const directory = await mkdtemp(path.join(tmpdir(), 'knowledge-hash-disabled-'));
		try {
			const filePath = path.join(directory, 'notes.txt');
			await writeFile(filePath, 'hello');

			const [result] = await service.uploadFiles(
				scope,
				[makeMulterFile({ path: filePath, originalname: 'notes.txt', size: 5 })],
				ownFileWrite,
			);

			expect(result.contentHash).toBeUndefined();
			expect(fileRepository.all()).toHaveLength(1);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	it('continues storage when the telemetry read fails', async () => {
		const directory = await mkdtemp(path.join(tmpdir(), 'knowledge-hash-failure-'));
		try {
			// The PDF loader is mocked, so storage can succeed after a failed telemetry read.
			const [result] = await service.uploadFiles(
				scope,
				[makeMulterFile({ path: path.join(directory, 'missing.pdf'), originalname: 'report.pdf' })],
				ownFileWrite,
			);
			expect(result.contentHash).toBeUndefined();
			expect(fileRepository.all()).toHaveLength(1);
			expect(logger.warn).toHaveBeenCalledWith(
				'Could not hash an agent knowledge upload for telemetry',
			);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	it('rejects uploads whose file name would escape the knowledge files directory', async () => {
		await expect(
			service.uploadFiles(scope, [makeMulterFile({ originalname: '..' })], ownFileWrite),
		).rejects.toThrow('Invalid knowledge file name');

		expect(fileRepository.all()).toEqual([]);
		expect(fileStore.write).not.toHaveBeenCalled();
	});

	// The mirror tells a file of the agent from a collection directory by the `.` of the extension.
	it('rejects uploads whose file name has no allowed extension, without the middleware', async () => {
		await expect(
			service.uploadFiles(scope, [makeMulterFile({ originalname: 'handbook' })], ownFileWrite),
		).rejects.toThrow('Only CSV, PDF, Markdown, and TXT files are allowed');

		expect(fileRepository.all()).toEqual([]);
		expect(fileStore.write).not.toHaveBeenCalled();
	});

	it('cleans up already-stored files when a later upload in the batch fails', async () => {
		const tempDirectory = await mkdtemp(path.join(tmpdir(), 'agent-knowledge-upload-'));
		const firstPath = path.join(tempDirectory, 'first.txt');
		const secondPath = path.join(tempDirectory, 'second.txt');
		await writeFile(firstPath, 'hello');
		await writeFile(secondPath, 'world');
		fileStore.write
			.mockReset()
			.mockImplementationOnce(async (ref, content) => {
				await drainIfStream(content);
				return {
					storedAt: 'fs',
					storageKey: `agents/${ref.agentId}/knowledge-files/${ref.fileId}/content`,
				};
			})
			.mockImplementationOnce(async (_ref, content) => {
				await drainIfStream(content);
				throw new Error('store failed');
			});

		await expect(
			service.uploadFiles(
				scope,
				[
					makeMulterFile({
						originalname: 'first.txt',
						path: firstPath,
						size: 5,
						buffer: undefined,
					}),
					makeMulterFile({
						originalname: 'second.txt',
						path: secondPath,
						size: 5,
						buffer: undefined,
					}),
				],
				ownFileWrite,
			),
		).rejects.toThrow('store failed');

		expect(fileRepository.all()).toEqual([]);
		expect(fileStore.delete).toHaveBeenCalledWith([
			expect.objectContaining({ storedAt: 'fs', storageKey: expect.any(String) }),
		]);
	});

	it('allows uploads that bring the knowledge base exactly to the size limit', async () => {
		await fileRepository.save(
			makeAgentFile({
				id: 'existing-file',
				fileName: 'existing.txt',
				fileSizeBytes: MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES - 1,
			}),
		);
		const tempDirectory = await mkdtemp(path.join(tmpdir(), 'agent-knowledge-upload-'));
		const tempFilePath = path.join(tempDirectory, 'notes.txt');
		await writeFile(tempFilePath, 'x');

		await expect(
			service.uploadFiles(
				scope,
				[
					makeMulterFile({
						originalname: 'notes.txt',
						path: tempFilePath,
						size: 1,
						buffer: undefined,
					}),
				],
				ownFileWrite,
			),
		).resolves.toEqual([
			{
				file: expect.objectContaining({
					agentId,
					fileName: 'notes.txt',
					fileSizeBytes: 1,
				}),
				contentHash: knowledgeHash('x'),
			},
		]);
		expect(fileRepository.all()).toHaveLength(2);
		expect(fileStore.write).toHaveBeenCalledTimes(1);
	});

	it('rejects uploads that would exceed the knowledge base size limit', async () => {
		await fileRepository.save(
			makeAgentFile({
				id: 'existing-file',
				fileName: 'existing.txt',
				fileSizeBytes: MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES,
			}),
		);

		await expect(
			service.uploadFiles(
				scope,
				[
					makeMulterFile({
						originalname: 'notes.txt',
						size: 1,
					}),
				],
				ownFileWrite,
			),
		).rejects.toThrow('Knowledge base limit reached');
		expect(fileRepository.all()).toHaveLength(1);
		expect(fileStore.write).not.toHaveBeenCalled();
	});

	it('rejects uploads when existing knowledge files already exceed the size limit', async () => {
		await fileRepository.save(
			makeAgentFile({
				id: 'existing-file',
				fileName: 'existing.txt',
				fileSizeBytes: MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES + 1,
			}),
		);

		await expect(
			service.uploadFiles(
				scope,
				[
					makeMulterFile({
						originalname: 'notes.txt',
						size: 1,
					}),
				],
				ownFileWrite,
			),
		).rejects.toThrow('Knowledge base limit reached');
		expect(fileRepository.all()).toHaveLength(1);
		expect(fileStore.write).not.toHaveBeenCalled();
	});

	it('states the default total size limit in gigabytes', async () => {
		await fileRepository.save(
			makeAgentFile({ fileSizeBytes: MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES }),
		);

		await expect(
			service.uploadFiles(scope, [makeMulterFile({ size: 1 })], ownFileWrite),
		).rejects.toThrow("Knowledge base limit reached. The total size can't be larger than 1.5 GB.");
	});

	describe('configured limits', () => {
		it('rejects a total above a lower configured limit that the default would accept, stated in megabytes', async () => {
			service = makeService(true, { maxTotalSizeMb: 500 });
			await fileRepository.save(makeAgentFile({ fileSizeBytes: 500 * 1024 * 1024 }));

			await expect(
				service.uploadFiles(scope, [makeMulterFile({ size: 1 })], ownFileWrite),
			).rejects.toThrow(
				"Knowledge base limit reached. The total size can't be larger than 500 MB.",
			);
			expect(fileStore.write).not.toHaveBeenCalled();
		});

		it('states a configured limit above one gigabyte in gigabytes', async () => {
			service = makeService(true, { maxTotalSizeMb: 2000 });
			await fileRepository.save(makeAgentFile({ fileSizeBytes: 2000 * 1024 * 1024 }));

			await expect(
				service.uploadFiles(scope, [makeMulterFile({ size: 1 })], ownFileWrite),
			).rejects.toThrow(
				"Knowledge base limit reached. The total size can't be larger than 1.95 GB.",
			);
		});

		it('accepts a total above the default limit when the configured limit is higher', async () => {
			service = makeService(true, { maxTotalSizeMb: 2000 });
			await fileRepository.save(
				makeAgentFile({ fileSizeBytes: MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES }),
			);
			const tempDirectory = await mkdtemp(path.join(tmpdir(), 'agent-knowledge-upload-'));
			try {
				const tempFilePath = path.join(tempDirectory, 'notes.txt');
				await writeFile(tempFilePath, 'x');

				await expect(
					service.uploadFiles(
						scope,
						[makeMulterFile({ originalname: 'notes.txt', path: tempFilePath, size: 1 })],
						ownFileWrite,
					),
				).resolves.toHaveLength(1);
			} finally {
				await rm(tempDirectory, { recursive: true, force: true });
			}
		});

		it('rejects PDF text above a lower configured file size limit', async () => {
			service = makeService(true, { maxFileSizeMb: 1 });
			loadMock.mockResolvedValue([{ pageContent: 'a'.repeat(1024 * 1024 + 1) }]);
			const tempDirectory = await mkdtemp(path.join(tmpdir(), 'agent-knowledge-upload-'));
			try {
				const pdfFilePath = path.join(tempDirectory, 'large.pdf');
				await writeFile(pdfFilePath, '%PDF-1.4');

				await expect(
					service.uploadFiles(
						scope,
						[
							makeMulterFile({
								originalname: 'large.pdf',
								mimetype: 'application/pdf',
								path: pdfFilePath,
							}),
						],
						ownFileWrite,
					),
				).rejects.toThrow('The text in "large.pdf" is larger than 1 MB');
			} finally {
				await rm(tempDirectory, { recursive: true, force: true });
			}
		});

		it('accepts PDF text above the default file size limit when the configured limit is higher', async () => {
			service = makeService(true, { maxFileSizeMb: 50 });
			loadMock.mockResolvedValue([{ pageContent: 'a'.repeat(MAX_AGENT_FILE_SIZE_BYTES + 1) }]);
			const tempDirectory = await mkdtemp(path.join(tmpdir(), 'agent-knowledge-upload-'));
			try {
				const pdfFilePath = path.join(tempDirectory, 'large.pdf');
				await writeFile(pdfFilePath, '%PDF-1.4');

				await expect(
					service.uploadFiles(
						scope,
						[
							makeMulterFile({
								originalname: 'large.pdf',
								mimetype: 'application/pdf',
								path: pdfFilePath,
							}),
						],
						ownFileWrite,
					),
				).resolves.toHaveLength(1);
			} finally {
				await rm(tempDirectory, { recursive: true, force: true });
			}
		});
	});

	describe('rejection reasons', () => {
		beforeEach(() => {});

		it('gives an unsafe file name the invalid_file_name reason', async () => {
			await expect(
				service.uploadFiles(scope, [makeMulterFile({ originalname: '..' })], ownFileWrite),
			).rejects.toMatchObject({ reason: 'invalid_file_name' });
		});

		it('gives a too long file name the invalid_file_name reason', async () => {
			await expect(
				service.uploadFiles(
					scope,
					[makeMulterFile({ originalname: 'a'.repeat(256) })],
					ownFileWrite,
				),
			).rejects.toMatchObject({ reason: 'invalid_file_name' });
		});

		it('gives a file name without an allowed extension the file_type reason', async () => {
			await expect(
				service.uploadFiles(scope, [makeMulterFile({ originalname: 'tool.exe' })], ownFileWrite),
			).rejects.toMatchObject({ reason: 'file_type' });
		});

		it('gives a too long MIME type no reason, so it is reported as unknown', async () => {
			const upload = service.uploadFiles(
				scope,
				[makeMulterFile({ mimetype: 'a'.repeat(256) })],
				ownFileWrite,
			);

			await expect(upload).rejects.toThrow('MIME type must be');
			await expect(upload).rejects.not.toBeInstanceOf(KnowledgeUploadError);
		});

		it('gives a full knowledge base the total_limit reason', async () => {
			await fileRepository.save(
				makeAgentFile({ fileSizeBytes: MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES }),
			);

			await expect(
				service.uploadFiles(scope, [makeMulterFile({ size: 1 })], ownFileWrite),
			).rejects.toMatchObject({ reason: 'total_limit' });
		});

		it('gives an existing file name the duplicate_name reason', async () => {
			await fileRepository.save(makeAgentFile({ fileName: 'notes.txt' }));

			await expect(
				service.uploadFiles(scope, [makeMulterFile({ originalname: 'notes.txt' })], ownFileWrite),
			).rejects.toMatchObject({ reason: 'duplicate_name' });
		});

		it('gives a PDF without text the pdf_no_text reason', async () => {
			loadMock.mockResolvedValue([{ pageContent: '   ' }]);
			const tempDirectory = await mkdtemp(path.join(tmpdir(), 'agent-knowledge-upload-'));
			try {
				const pdfFilePath = path.join(tempDirectory, 'scan.pdf');
				await writeFile(pdfFilePath, '%PDF-1.4');

				await expect(
					service.uploadFiles(
						scope,
						[
							makeMulterFile({
								originalname: 'scan.pdf',
								mimetype: 'application/pdf',
								path: pdfFilePath,
							}),
						],
						ownFileWrite,
					),
				).rejects.toMatchObject({ reason: 'pdf_no_text' });
			} finally {
				await rm(tempDirectory, { recursive: true, force: true });
			}
		});

		it('gives a PDF whose text is above the file size limit the file_size reason', async () => {
			loadMock.mockResolvedValue([{ pageContent: 'a'.repeat(MAX_AGENT_FILE_SIZE_BYTES + 1) }]);
			const tempDirectory = await mkdtemp(path.join(tmpdir(), 'agent-knowledge-upload-'));
			try {
				const pdfFilePath = path.join(tempDirectory, 'large.pdf');
				await writeFile(pdfFilePath, '%PDF-1.4');

				await expect(
					service.uploadFiles(
						scope,
						[
							makeMulterFile({
								originalname: 'large.pdf',
								mimetype: 'application/pdf',
								path: pdfFilePath,
							}),
						],
						ownFileWrite,
					),
				).rejects.toMatchObject({ reason: 'file_size' });
			} finally {
				await rm(tempDirectory, { recursive: true, force: true });
			}
		});
	});

	it('returns false and deletes nothing when the agent has no such file', async () => {
		await expect(service.deleteFile(scope, 'missing-file', writeFence)).resolves.toBe(false);

		expect(fileStore.delete).not.toHaveBeenCalled();
		expect(mirrorService.syncMirrorInBackground).not.toHaveBeenCalled();
		expect(sandboxProviderProxy.destroy).not.toHaveBeenCalled();
	});

	it('syncs the mirror after an upload, behind the write fence of the consumer', async () => {
		let fenceCalls = 0;
		let fenceError: Error | undefined;
		const fence: KnowledgeWriteRunner = async (write) => {
			fenceCalls++;
			if (fenceError) {
				throw fenceError;
			}
			return await write({});
		};
		const tempDirectory = await mkdtemp(path.join(tmpdir(), 'knowledge-prewarm-'));
		try {
			const tempFilePath = path.join(tempDirectory, 'notes.txt');
			await writeFile(tempFilePath, 'hello');

			await service.uploadFiles(scope, [makeMulterFile({ path: tempFilePath })], {
				writeFence: fence,
				home,
			});
		} finally {
			await rm(tempDirectory, { recursive: true, force: true });
		}

		expect(mirrorService.syncMirrorInBackground).toHaveBeenCalledExactlyOnceWith(
			scope,
			expect.any(Function),
		);
		const assertWritable = mirrorService.syncMirrorInBackground.mock.calls[0][1];
		fenceCalls = 0;
		await assertWritable();
		expect(fenceCalls).toBe(1);
		fenceError = new Error('project is being deleted');
		await expect(assertWritable()).rejects.toThrow('project is being deleted');
	});

	it('does not sync the mirror when the upload is rejected', async () => {
		await expect(
			service.uploadFiles(scope, [makeMulterFile({ originalname: '..' })], ownFileWrite),
		).rejects.toThrow();

		expect(mirrorService.syncMirrorInBackground).not.toHaveBeenCalled();
	});

	it('syncs the mirror when files remain after a deletion', async () => {
		await fileRepository.save(makeAgentFile({ id: 'file-1' }));
		await fileRepository.save(makeAgentFile({ id: 'file-2', fileName: 'second.txt' }));

		await expect(service.deleteFile(scope, 'file-1', writeFence)).resolves.toBe(true);

		expect(mirrorService.syncMirrorInBackground).toHaveBeenCalledExactlyOnceWith(
			scope,
			expect.any(Function),
		);
		expect(sandboxProviderProxy.destroy).not.toHaveBeenCalled();
	});

	it('destroys the sandbox after the final file is deleted', async () => {
		await fileRepository.save(makeAgentFile({ id: 'file-1' }));

		await expect(service.deleteFile(scope, 'file-1', writeFence)).resolves.toBe(true);

		expect(collectionSourceService.hasSearchableCollectionFile).toHaveBeenCalledWith(scope);
		expect(sandboxProviderProxy.destroy).toHaveBeenCalledExactlyOnceWith(scope);
		expect(mirrorService.syncMirrorInBackground).not.toHaveBeenCalled();
	});

	it('keeps the sandbox after the final file is deleted when a collection of the scope has files', async () => {
		await fileRepository.save(makeAgentFile({ id: 'file-1' }));
		collectionSourceService.hasSearchableCollectionFile.mockResolvedValue(true);

		await expect(service.deleteFile(scope, 'file-1', writeFence)).resolves.toBe(true);

		expect(sandboxProviderProxy.destroy).not.toHaveBeenCalled();
		expect(mirrorService.syncMirrorInBackground).toHaveBeenCalledExactlyOnceWith(
			scope,
			expect.any(Function),
		);
	});

	it('decides on the files of the collections, not on the collections, after the final file is deleted', async () => {
		await fileRepository.save(makeAgentFile({ id: 'file-1' }));
		// A collection without files keeps the tools attached, but not the sandbox.
		collectionSourceService.hasSearchableCollection.mockResolvedValue(true);
		collectionSourceService.hasSearchableCollectionFile.mockResolvedValue(false);

		await expect(service.deleteFile(scope, 'file-1', writeFence)).resolves.toBe(true);

		expect(collectionSourceService.hasSearchableCollection).not.toHaveBeenCalled();
		expect(collectionSourceService.hasSearchableCollectionFile).toHaveBeenCalledWith(scope);
		expect(sandboxProviderProxy.destroy).toHaveBeenCalledExactlyOnceWith(scope);
		expect(mirrorService.syncMirrorInBackground).not.toHaveBeenCalled();
	});

	it('deletes the file and its blob', async () => {
		await fileRepository.save(makeAgentFile({ id: 'file-1', storedAt: 'fs' }));
		await fileRepository.save(makeAgentFile({ id: 'file-2', fileName: 'second.txt' }));

		await expect(service.deleteFile(scope, 'file-1', writeFence)).resolves.toBe(true);

		expect(fileRepository.all().map((file) => file.id)).toEqual(['file-2']);
		expect(fileStore.delete).toHaveBeenCalledWith([
			{ storedAt: 'fs', storageKey: `agents/${agentId}/knowledge-files/file-1/content` },
		]);
	});

	it('logs blob deletion failures without restoring the DB row', async () => {
		await fileRepository.save(makeAgentFile({ id: 'file-1', storedAt: 'fs' }));
		fileStore.delete.mockRejectedValueOnce(new Error('delete failed'));

		await expect(service.deleteFile(scope, 'file-1', writeFence)).resolves.toBe(true);

		expect(fileRepository.all()).toEqual([]);
		expect(logger.warn).toHaveBeenCalledWith('Failed to delete knowledge file blob', {
			agentId,
			fileId: 'file-1',
			error: 'delete failed',
		});
	});

	it('deletes all files of the scope and their blobs', async () => {
		await fileRepository.save(makeAgentFile({ id: 'file-1', storedAt: 'fs' }));
		await fileRepository.save(
			makeAgentFile({
				id: 'file-2',
				storedAt: 's3',
				fileName: 'guide.md',
				mimeType: 'text/markdown',
			}),
		);
		await fileRepository.save(
			makeAgentFile({ id: 'other-agent-file', agentId: 'agent-2', fileName: 'other.txt' }),
		);

		await expect(service.deleteAll(scope)).resolves.toBeUndefined();

		expect(fileRepository.all().map((file) => file.id)).toEqual(['other-agent-file']);
		expect(fileStore.delete).toHaveBeenCalledWith([
			{ storedAt: 'fs', storageKey: `agents/${agentId}/knowledge-files/file-1/content` },
			{ storedAt: 's3', storageKey: `agents/${agentId}/knowledge-files/file-2/content` },
		]);
	});

	it('logs blob deletion failures when deleting all files', async () => {
		await fileRepository.save(makeAgentFile({ id: 'file-1', storedAt: 'fs' }));
		fileStore.delete.mockRejectedValueOnce(new Error('delete failed'));

		await expect(service.deleteAll(scope)).resolves.toBeUndefined();

		expect(fileRepository.all()).toEqual([]);
		expect(logger.warn).toHaveBeenCalledWith('Failed to delete knowledge file blobs', {
			agentId,
			error: 'delete failed',
		});
	});

	it('lists the files of the scope as DTOs', async () => {
		const createdAt = new Date('2026-06-01T10:00:00.000Z');
		await fileRepository.save(makeAgentFile({ id: 'file-1', createdAt }));
		await fileRepository.save(makeAgentFile({ id: 'other', agentId: 'agent-2' }));

		await expect(service.listFiles(scope)).resolves.toEqual([
			{
				id: 'file-1',
				agentId,
				fileName: 'first.txt',
				mimeType: 'text/plain',
				fileSizeBytes: 4,
				createdAt: createdAt.toISOString(),
			},
		]);
	});

	describe('text uploads', () => {
		it('stores each text as a file of the scope, typed by its extension, and syncs the mirror', async () => {
			const result = await service.uploadTextFiles(
				scope,
				[
					{ fileName: 'checkin.md', content: 'Check-in starts at 3 pm.' },
					{ fileName: 'rates.csv', content: 'room,price\nsingle,90' },
					{ fileName: 'notes.txt', content: 'Café closes at 10.' },
				],
				ownFileWrite,
			);

			expect(result.map(({ file }) => file)).toEqual([
				expect.objectContaining({ agentId, fileName: 'checkin.md', mimeType: 'text/markdown' }),
				expect.objectContaining({ agentId, fileName: 'rates.csv', mimeType: 'text/csv' }),
				// The size is in bytes: "é" takes two.
				expect.objectContaining({
					fileName: 'notes.txt',
					mimeType: 'text/plain',
					fileSizeBytes: 19,
				}),
			]);
			expect(fileStore.write.mock.calls[0][1]).toEqual(Buffer.from('Check-in starts at 3 pm.'));
			expect(fileRepository.all()).toHaveLength(3);
			expect(mirrorService.syncMirrorInBackground).toHaveBeenCalledExactlyOnceWith(
				scope,
				expect.any(Function),
			);
		});

		it('hashes the text for telemetry like the bytes of an upload', async () => {
			const [{ contentHash }] = await service.uploadTextFiles(
				scope,
				[{ fileName: 'checkin.md', content: 'hello' }],
				ownFileWrite,
			);

			expect(contentHash).toBe(knowledgeHash('hello'));
		});

		it('rejects a PDF name, because the text is not a PDF', async () => {
			const upload = service.uploadTextFiles(
				scope,
				[{ fileName: 'manual.pdf', content: 'not a pdf' }],
				ownFileWrite,
			);

			await expect(upload).rejects.toMatchObject({ reason: 'file_type' });
			expect(fileStore.write).not.toHaveBeenCalled();
		});

		it('rejects a text above the configured file size limit', async () => {
			service = makeService(true, { maxFileSizeMb: 1 });

			const upload = service.uploadTextFiles(
				scope,
				[{ fileName: 'big.md', content: 'x'.repeat(1024 * 1024 + 1) }],
				ownFileWrite,
			);

			await expect(upload).rejects.toMatchObject({ reason: 'file_size' });
			expect(fileStore.write).not.toHaveBeenCalled();
		});

		it('rejects a name that the scope already has', async () => {
			await fileRepository.save(makeAgentFile({ fileName: 'checkin.md' }));

			const upload = service.uploadTextFiles(
				scope,
				[{ fileName: 'checkin.md', content: 'hello' }],
				ownFileWrite,
			);

			await expect(upload).rejects.toMatchObject({ reason: 'duplicate_name' });
			expect(mirrorService.syncMirrorInBackground).not.toHaveBeenCalled();
		});
	});

	describe('with the own files in the private collection of the agent', () => {
		const collectionId = 'collection-1';
		let own: Mocked<AgentOwnFileSource>;
		let ownFileSource: Mocked<KnowledgeOwnFileSourceService>;

		function makeOwnFile(overrides: Partial<AgentOwnFile> = {}): AgentOwnFile {
			return {
				id: 'file-1',
				agentId,
				fileName: 'first.txt',
				mimeType: 'text/plain',
				fileSizeBytes: 4,
				storedAt: 'fs',
				storageKey: `knowledge-collections/${collectionId}/files/file-1/content`,
				createdAt: new Date('2026-06-01T10:00:00.000Z'),
				...overrides,
			};
		}

		beforeEach(() => {
			own = mock<AgentOwnFileSource>();
			own.list.mockResolvedValue([]);
			own.prepareUpload.mockResolvedValue({ collectionId });
			own.insertFile.mockImplementation(async (file) => makeOwnFile(file));
			own.deleteById.mockResolvedValue();
			ownFileSource = mock<KnowledgeOwnFileSourceService>();
			ownFileSource.forAgent.mockResolvedValue(own);
			fileStore.write.mockImplementation(async (ref, content) => {
				await drainIfStream(content);
				return {
					storedAt: 'fs',
					storageKey: `knowledge-collections/${ref.collectionId}/files/${ref.fileId}/content`,
				};
			});
			service = new KnowledgeFileService(
				ownFileSource,
				fileStore,
				mirrorService,
				sandboxProviderProxy,
				collectionSourceService,
				mock<InstanceSettings>({ hmacSignatureSecret: instanceSecret }),
				mock<GlobalConfig>({ diagnostics: { enabled: false } }),
				new KnowledgeConfig(),
				logger,
			);
		});

		it('prepares the collection once in the fence, before the bytes, then stores each file under it', async () => {
			const order: string[] = [];
			const ctx: OperationContext = { trx: mock<Transaction>() };
			const fence: KnowledgeWriteRunner = async (write) => {
				order.push('fence');
				return await write(ctx);
			};
			own.prepareUpload.mockImplementation(async () => {
				order.push('prepare');
				return { collectionId };
			});
			fileStore.write.mockImplementation(async (ref) => {
				order.push(`bytes:${ref.collectionId}`);
				return { storedAt: 'fs', storageKey: `knowledge-collections/${collectionId}/files/x` };
			});
			own.insertFile.mockImplementation(async (file) => {
				order.push('row');
				return makeOwnFile(file);
			});

			const results = await service.uploadTextFiles(
				scope,
				[
					{ fileName: 'a.md', content: 'a' },
					{ fileName: 'b.md', content: 'b' },
				],
				{ writeFence: fence, home },
			);

			expect(order).toEqual([
				'fence',
				'prepare',
				`bytes:${collectionId}`,
				'fence',
				'row',
				`bytes:${collectionId}`,
				'fence',
				'row',
			]);
			expect(own.prepareUpload).toHaveBeenCalledExactlyOnceWith(home, ctx);
			expect(own.insertFile).toHaveBeenCalledWith(
				expect.objectContaining({ fileName: 'a.md', storedAt: 'fs' }),
				ctx,
			);
			expect(results.map(({ file }) => file.fileName)).toEqual(['a.md', 'b.md']);
			expect(mirrorService.syncMirrorInBackground).toHaveBeenCalledOnce();
		});

		it('writes no bytes when the collection cannot be prepared', async () => {
			own.prepareUpload.mockRejectedValue(new Error('This project is being deleted.'));

			await expect(
				service.uploadTextFiles(scope, [{ fileName: 'a.md', content: 'a' }], ownFileWrite),
			).rejects.toThrow('This project is being deleted.');

			expect(fileStore.write).not.toHaveBeenCalled();
			expect(own.insertFile).not.toHaveBeenCalled();
		});

		it('refuses a name that the private collection already has, before any write', async () => {
			own.list.mockResolvedValue([makeOwnFile({ fileName: 'a.md' })]);

			await expect(
				service.uploadTextFiles(scope, [{ fileName: 'a.md', content: 'a' }], ownFileWrite),
			).rejects.toMatchObject({ reason: 'duplicate_name' });

			expect(own.prepareUpload).not.toHaveBeenCalled();
			expect(fileStore.write).not.toHaveBeenCalled();
		});

		it('removes the stored files of a batch that fails half-way through the same source', async () => {
			own.insertFile
				.mockImplementationOnce(async (file) => makeOwnFile(file))
				.mockRejectedValueOnce(new Error('row insert failed'));

			await expect(
				service.uploadTextFiles(
					scope,
					[
						{ fileName: 'a.md', content: 'a' },
						{ fileName: 'b.md', content: 'b' },
					],
					ownFileWrite,
				),
			).rejects.toThrow('row insert failed');

			expect(own.deleteById).toHaveBeenCalledExactlyOnceWith(expect.any(String));
			expect(fileStore.delete).toHaveBeenCalledTimes(2);
			expect(mirrorService.syncMirrorInBackground).not.toHaveBeenCalled();
		});

		it('lists, finds and deletes a file through the same source', async () => {
			const file = makeOwnFile();
			own.list.mockResolvedValue([file]);
			own.findById.mockResolvedValue(file);
			own.hasFiles.mockResolvedValue(false);

			await expect(service.listFiles(scope)).resolves.toEqual([
				expect.objectContaining({ id: 'file-1', fileName: 'first.txt' }),
			]);
			await expect(service.deleteFile(scope, 'file-1', writeFence)).resolves.toBe(true);

			expect(own.deleteById).toHaveBeenCalledWith('file-1');
			expect(fileStore.delete).toHaveBeenCalledWith([
				{ storedAt: 'fs', storageKey: file.storageKey },
			]);
			expect(sandboxProviderProxy.destroy).toHaveBeenCalledWith(scope);
		});

		it('deletes the content that the source hands back after it deleted the rows of both tables', async () => {
			ownFileSource.deleteAll.mockResolvedValue([{ storedAt: 's3', storageKey: 'left-over' }]);

			await service.deleteAll(scope);

			expect(ownFileSource.deleteAll).toHaveBeenCalledWith(agentId);
			expect(ownFileSource.forAgent).not.toHaveBeenCalled();
			expect(fileStore.delete).toHaveBeenCalledWith([{ storedAt: 's3', storageKey: 'left-over' }]);
		});

		it('deletes no content when the source handed back none', async () => {
			ownFileSource.deleteAll.mockResolvedValue([]);

			await service.deleteAll(scope);

			expect(fileStore.delete).not.toHaveBeenCalled();
		});
	});
});
