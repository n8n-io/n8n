import type { Logger } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import type { Request } from 'express';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'vitest-mock-extended';

import type { KnowledgeAvailabilityService } from '@/modules/knowledge/knowledge-availability.service';
import { KnowledgeMcpServerFileService } from '@/modules/knowledge/mcp-server-files/knowledge-mcp-server-file.service';

import { FileAdapter } from '../file.adapter';

const ref = { projectId: 'project-1', serverId: 'server-1' };

describe('FileAdapter', () => {
	const service = mock<KnowledgeMcpServerFileService>();

	function setup(active: boolean) {
		const availability = mock<KnowledgeAvailabilityService>();
		availability.isModuleActive.mockReturnValue(active);
		const logger = mock<Logger>();
		return { adapter: new FileAdapter(availability, logger), logger };
	}

	beforeEach(() => {
		vi.clearAllMocks();
		Container.set(KnowledgeMcpServerFileService, service);
	});

	it('answers that a server has no files while the knowledge module is off', async () => {
		const { adapter } = setup(false);

		expect(adapter.isAvailable()).toBe(false);
		await expect(adapter.list(ref)).resolves.toEqual([]);
		await expect(adapter.read({ ...ref, fileId: 'f1' })).resolves.toBeNull();
		await expect(adapter.delete({ ...ref, fileId: 'f1' })).resolves.toBe(false);
		await adapter.deleteAll(ref);

		expect(service.listFiles).not.toHaveBeenCalled();
		expect(service.readFile).not.toHaveBeenCalled();
		expect(service.deleteFile).not.toHaveBeenCalled();
		expect(service.deleteAll).not.toHaveBeenCalled();
	});

	it('reads the files through the knowledge module while it is on', async () => {
		const { adapter } = setup(true);
		const file = {
			id: 'f1',
			fileName: 'policy.md',
			mimeType: 'text/markdown',
			fileSizeBytes: 20,
			createdAt: '2026-12-11T10:00:00.000Z',
		};
		service.listFiles.mockResolvedValue([file]);

		await expect(adapter.list(ref)).resolves.toEqual([file]);

		expect(service.listFiles).toHaveBeenCalledWith(ref);
	});

	it('does not fail a server delete when the file delete fails', async () => {
		const { adapter, logger } = setup(true);
		service.deleteAll.mockRejectedValue(new Error('storage down'));

		await expect(adapter.deleteAll(ref)).resolves.toBeUndefined();

		expect(logger.warn).toHaveBeenCalledOnce();
	});

	it('reads no upload while the knowledge module is off', () => {
		const { adapter } = setup(false);
		const next = vi.fn();

		void adapter.uploadMiddleware()(mock<Request>(), mock(), next);

		expect(next).toHaveBeenCalledExactlyOnceWith();
	});

	it('removes the temp files of a refused upload', async () => {
		const { adapter } = setup(true);
		const dir = await mkdtemp(path.join(tmpdir(), 'mcp-server-upload-'));
		const tempFile = path.join(dir, 'upload');
		await writeFile(tempFile, 'x');

		await adapter.discardUpload({ files: [{ path: tempFile }] } as unknown as Request);

		await expect(access(tempFile)).rejects.toThrow();
		await rm(dir, { recursive: true, force: true });
	});

	it('refuses an upload without files', async () => {
		const { adapter } = setup(true);

		await expect(
			adapter.upload({ ...ref, userId: 'user-1' }, { files: [] } as unknown as Request),
		).rejects.toThrow('No files uploaded');
		expect(service.uploadFiles).not.toHaveBeenCalled();
	});
});
