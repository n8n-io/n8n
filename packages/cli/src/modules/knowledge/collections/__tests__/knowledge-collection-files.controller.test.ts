import type { KnowledgeCollectionFileDto } from '@n8n/api-types';
import type { TelemetryProxy } from '@n8n/backend-services';
import { BadRequestError, ForbiddenError, NotFoundError } from '@n8n/errors';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import multer from 'multer';
import { mock } from 'vitest-mock-extended';

import { getRouteCases } from '@test/controller-route-metadata';

import { KnowledgeUploadError } from '../../files/knowledge-upload.error';
import type {
	KnowledgeCollectionFileService,
	KnowledgeCollectionFileUploadResult,
} from '../knowledge-collection-file.service';
import { KnowledgeCollectionFilesController } from '../knowledge-collection-files.controller';

vi.unmock('node:fs');
vi.unmock('node:fs/promises');

type UploadRequest = Parameters<KnowledgeCollectionFilesController['uploadFiles']>[0];

const user = { id: 'user-1' };
const projectId = 'project-1';
const collectionId = 'collection-1';

// A mock() request answers every unset property, so `fileUploadError` would always be set.
function fakeUploadRequest(overrides: Partial<UploadRequest> = {}): UploadRequest {
	return {
		user,
		files: [{ path: '/tmp/uploaded-file' }],
		...overrides,
	} as unknown as UploadRequest;
}

function makeController() {
	const fileService = mock<KnowledgeCollectionFileService>();
	const telemetry = mock<TelemetryProxy>();
	return {
		controller: new KnowledgeCollectionFilesController(fileService, telemetry),
		fileService,
		telemetry,
	};
}

describe('KnowledgeCollectionFilesController route access scopes', () => {
	const expectedScopes: Record<string, string> = {
		listFiles: 'agent:read',
		uploadFiles: 'agent:update',
		replaceFile: 'agent:update',
		getFileContent: 'agent:read',
		createTextFile: 'agent:update',
		deleteFile: 'agent:update',
	};

	it.each(getRouteCases(KnowledgeCollectionFilesController))(
		'$handlerName is gated by its project-scoped agent check',
		({ handlerName, route }) => {
			expect(route.accessScope).toEqual({ scope: expectedScopes[handlerName], globalOnly: false });
		},
	);
});

describe('KnowledgeCollectionFilesController', () => {
	it('creates a text file with the name and the text of the request', async () => {
		const { controller, fileService } = makeController();
		const created = mock<KnowledgeCollectionFileDto>({ id: 'file-1' });
		fileService.createTextFile.mockResolvedValue(created);

		await expect(
			controller.createTextFile({ user } as never, undefined as never, projectId, collectionId, {
				fileName: 'policy.md',
				content: '# Refunds',
			}),
		).resolves.toBe(created);
		expect(fileService.createTextFile).toHaveBeenCalledWith({
			user,
			projectId,
			collectionId,
			fileName: 'policy.md',
			content: '# Refunds',
		});
	});

	it('lists the files of a collection', async () => {
		const { controller, fileService } = makeController();
		const list = { count: 0, totalSizeBytes: 0, data: [] };
		fileService.listFiles.mockResolvedValue(list);

		await expect(
			controller.listFiles({ user } as never, undefined as never, projectId, collectionId),
		).resolves.toBe(list);
		expect(fileService.listFiles).toHaveBeenCalledWith(user, { projectId, collectionId });
	});

	describe('uploadFiles', () => {
		it('uploads the files and returns the new files', async () => {
			const { controller, fileService } = makeController();
			const file = mock<KnowledgeCollectionFileDto>({ id: 'file-1' });
			fileService.uploadFiles.mockResolvedValue([{ file }]);
			const request = fakeUploadRequest();

			await expect(
				controller.uploadFiles(request, undefined as never, projectId, collectionId),
			).resolves.toEqual([file]);
			expect(fileService.uploadFiles).toHaveBeenCalledWith({
				user,
				projectId,
				collectionId,
				files: request.files,
			});
		});

		it('tracks the stored files', async () => {
			const { controller, fileService, telemetry } = makeController();
			const results: KnowledgeCollectionFileUploadResult[] = [
				{
					file: mock<KnowledgeCollectionFileDto>({ mimeType: 'text/plain', fileSizeBytes: 10 }),
					contentHash: 'hash-1',
				},
				{ file: mock<KnowledgeCollectionFileDto>({ mimeType: 'text/csv', fileSizeBytes: 5 }) },
			];
			fileService.uploadFiles.mockResolvedValue(results);

			await controller.uploadFiles(
				fakeUploadRequest(),
				undefined as never,
				projectId,
				collectionId,
			);

			expect(telemetry.track).toHaveBeenCalledTimes(1);
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_UPLOADED_KNOWLEDGE_COLLECTION_FILES,
				{
					collection_id: collectionId,
					project_id: projectId,
					user_id: user.id,
					replaced: false,
					file_count: 2,
					total_bytes: 15,
					files: [
						{ content_hash: 'hash-1', mime_type: 'text/plain', size_bytes: 10 },
						{ mime_type: 'text/csv', size_bytes: 5 },
					],
				},
			);
		});

		it('tracks the reason of an upload error from the service', async () => {
			const { controller, fileService, telemetry } = makeController();
			fileService.uploadFiles.mockRejectedValue(
				new KnowledgeUploadError('Duplicate', 'duplicate_name'),
			);

			await expect(
				controller.uploadFiles(fakeUploadRequest(), undefined as never, projectId, collectionId),
			).rejects.toThrow(KnowledgeUploadError);

			expect(telemetry.track).toHaveBeenCalledTimes(1);
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_FAILED_KNOWLEDGE_COLLECTION_UPLOAD,
				{
					stage: 'server',
					collection_id: collectionId,
					project_id: projectId,
					user_id: user.id,
					file_count: 1,
					reason: 'duplicate_name',
				},
			);
		});

		it('tracks the reason of a multer error once', async () => {
			const { controller, telemetry } = makeController();

			await expect(
				controller.uploadFiles(
					fakeUploadRequest({ fileUploadError: new multer.MulterError('LIMIT_FILE_SIZE') }),
					undefined as never,
					projectId,
					collectionId,
				),
			).rejects.toThrow(KnowledgeUploadError);

			expect(telemetry.track).toHaveBeenCalledTimes(1);
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_FAILED_KNOWLEDGE_COLLECTION_UPLOAD,
				expect.objectContaining({ stage: 'server', reason: 'file_size' }),
			);
		});

		it('tracks an unknown reason for another error', async () => {
			const { controller, fileService, telemetry } = makeController();
			fileService.uploadFiles.mockRejectedValue(new Error('disk full'));

			await expect(
				controller.uploadFiles(fakeUploadRequest(), undefined as never, projectId, collectionId),
			).rejects.toThrow('disk full');

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_FAILED_KNOWLEDGE_COLLECTION_UPLOAD,
				expect.objectContaining({ stage: 'server', reason: 'unknown' }),
			);
		});

		it.each([
			['the collection is not found', new NotFoundError('Knowledge collection not found')],
			['the user lacks the permission', new ForbiddenError('Missing permission')],
		])('tracks nothing when %s', async (_name, error) => {
			const { controller, fileService, telemetry } = makeController();
			fileService.uploadFiles.mockRejectedValue(error);

			await expect(
				controller.uploadFiles(fakeUploadRequest(), undefined as never, projectId, collectionId),
			).rejects.toThrow(error);

			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it('rejects an upload without files', async () => {
			const { controller, fileService } = makeController();

			await expect(
				controller.uploadFiles(
					fakeUploadRequest({ files: [] }),
					undefined as never,
					projectId,
					collectionId,
				),
			).rejects.toThrow('No files uploaded');
			expect(fileService.uploadFiles).not.toHaveBeenCalled();
		});

		it.each([
			[new multer.MulterError('LIMIT_FILE_SIZE'), 'file_size'],
			[new multer.MulterError('LIMIT_UNEXPECTED_FILE', 'files'), 'too_many_files'],
		])('maps the multer error $code to its upload reason', async (fileUploadError, reason) => {
			const { controller, fileService } = makeController();

			const upload = controller.uploadFiles(
				fakeUploadRequest({ fileUploadError }),
				undefined as never,
				projectId,
				collectionId,
			);

			await expect(upload).rejects.toThrow(KnowledgeUploadError);
			await expect(upload).rejects.toMatchObject({ reason });
			expect(fileService.uploadFiles).not.toHaveBeenCalled();
		});

		it('maps a multer error without a reason to a bad request', async () => {
			const { controller } = makeController();

			const upload = controller.uploadFiles(
				fakeUploadRequest({ fileUploadError: new multer.MulterError('LIMIT_FILE_COUNT') }),
				undefined as never,
				projectId,
				collectionId,
			);

			await expect(upload).rejects.toThrow(BadRequestError);
			await expect(upload).rejects.not.toThrow(KnowledgeUploadError);
		});

		it('rethrows an upload error that multer did not raise', async () => {
			const { controller } = makeController();
			const error = new KnowledgeUploadError('Unsupported file type', 'file_type');

			await expect(
				controller.uploadFiles(
					fakeUploadRequest({ fileUploadError: error }),
					undefined as never,
					projectId,
					collectionId,
				),
			).rejects.toBe(error);
		});

		it('removes the temp files when it rejects the upload before the service runs', async () => {
			const { controller, fileService } = makeController();
			const tempDir = await mkdtemp(path.join(tmpdir(), 'n8n-collection-controller-'));
			const tempPath = path.join(tempDir, 'upload');
			await writeFile(tempPath, 'hello');

			try {
				await expect(
					controller.uploadFiles(
						fakeUploadRequest({
							files: [{ path: tempPath }] as Express.Multer.File[],
							fileUploadError: new multer.MulterError('LIMIT_FILE_COUNT'),
						}),
						undefined as never,
						projectId,
						collectionId,
					),
				).rejects.toThrow(BadRequestError);

				expect(fileService.uploadFiles).not.toHaveBeenCalled();
				await expect(access(tempPath)).rejects.toThrow();
			} finally {
				await rm(tempDir, { recursive: true, force: true });
			}
		});
	});

	describe('replaceFile', () => {
		it('replaces the file, returns the new file and tracks it as a replace', async () => {
			const { controller, fileService, telemetry } = makeController();
			const file = mock<KnowledgeCollectionFileDto>({
				id: 'file-2',
				mimeType: 'text/plain',
				fileSizeBytes: 10,
			});
			fileService.replaceFile.mockResolvedValue({ file, contentHash: 'hash-1' });
			const request = fakeUploadRequest();

			await expect(
				controller.replaceFile(request, undefined as never, projectId, collectionId, 'file-1'),
			).resolves.toBe(file);
			expect(fileService.replaceFile).toHaveBeenCalledWith({
				user,
				projectId,
				collectionId,
				fileId: 'file-1',
				file: request.files?.[0],
			});
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_UPLOADED_KNOWLEDGE_COLLECTION_FILES,
				{
					collection_id: collectionId,
					project_id: projectId,
					user_id: user.id,
					replaced: true,
					file_count: 1,
					total_bytes: 10,
					files: [{ content_hash: 'hash-1', mime_type: 'text/plain', size_bytes: 10 }],
				},
			);
		});

		it.each([
			['no file', []],
			['two files', [{ path: '/tmp/a' }, { path: '/tmp/b' }]],
		])('rejects a replace with %s', async (_case, files) => {
			const { controller, fileService } = makeController();

			await expect(
				controller.replaceFile(
					fakeUploadRequest({ files: files as Express.Multer.File[] }),
					undefined as never,
					projectId,
					collectionId,
					'file-1',
				),
			).rejects.toThrow('Upload one file to replace a file');
			expect(fileService.replaceFile).not.toHaveBeenCalled();
		});

		it('removes the temp files when it rejects a replace with two files', async () => {
			const { controller, fileService } = makeController();
			const tempDir = await mkdtemp(path.join(tmpdir(), 'n8n-collection-replace-'));
			const tempPaths = [path.join(tempDir, 'first'), path.join(tempDir, 'second')];
			await Promise.all(tempPaths.map(async (tempPath) => await writeFile(tempPath, 'hello')));

			try {
				await expect(
					controller.replaceFile(
						fakeUploadRequest({
							files: tempPaths.map((tempPath) => ({ path: tempPath })) as Express.Multer.File[],
						}),
						undefined as never,
						projectId,
						collectionId,
						'file-1',
					),
				).rejects.toThrow('Upload one file to replace a file');

				expect(fileService.replaceFile).not.toHaveBeenCalled();
				for (const tempPath of tempPaths) {
					await expect(access(tempPath)).rejects.toThrow();
				}
			} finally {
				await rm(tempDir, { recursive: true, force: true });
			}
		});

		it('tracks the reason of a failed replace', async () => {
			const { controller, fileService, telemetry } = makeController();
			fileService.replaceFile.mockRejectedValue(
				new KnowledgeUploadError('Limit reached', 'total_limit'),
			);

			await expect(
				controller.replaceFile(
					fakeUploadRequest(),
					undefined as never,
					projectId,
					collectionId,
					'file-1',
				),
			).rejects.toThrow(KnowledgeUploadError);
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_FAILED_KNOWLEDGE_COLLECTION_UPLOAD,
				expect.objectContaining({ stage: 'server', file_count: 1, reason: 'total_limit' }),
			);
		});
	});

	it('reads the text of one file of a collection', async () => {
		const { controller, fileService } = makeController();
		const content = { content: 'Refunds', truncated: false };
		fileService.readFileContent.mockResolvedValue(content);

		await expect(
			controller.getFileContent(
				{ user } as never,
				undefined as never,
				projectId,
				collectionId,
				'file-1',
			),
		).resolves.toBe(content);
		expect(fileService.readFileContent).toHaveBeenCalledWith({
			user,
			projectId,
			collectionId,
			fileId: 'file-1',
		});
	});

	describe('deleteFile', () => {
		it('deletes the file and answers success', async () => {
			const { controller, fileService } = makeController();
			fileService.deleteFile.mockResolvedValue();

			await expect(
				controller.deleteFile(
					{ user } as never,
					undefined as never,
					projectId,
					collectionId,
					'file-1',
				),
			).resolves.toEqual({ success: true });
			expect(fileService.deleteFile).toHaveBeenCalledWith({
				user,
				projectId,
				collectionId,
				fileId: 'file-1',
			});
		});
	});
});
