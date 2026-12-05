import { readFile } from 'fs/promises';
import type { IExecuteFunctions } from 'n8n-workflow';
import { Readable } from 'stream';
import { mockDeep } from 'vitest-mock-extended';

const { connectMock, putFileMock, disposeMock, tmpFileMock } = vi.hoisted(() => ({
	connectMock: vi.fn(),
	putFileMock: vi.fn(),
	disposeMock: vi.fn(),
	tmpFileMock: vi.fn(),
}));

vi.mock('node-ssh', () => ({
	NodeSSH: vi.fn().mockImplementation(function () {
		return {
			connect: connectMock,
			putFile: putFileMock,
			dispose: disposeMock,
		};
	}),
}));

vi.mock('tmp-promise', async () => {
	const actual = await vi.importActual<typeof import('tmp-promise')>('tmp-promise');
	return {
		...actual,
		file: tmpFileMock,
	};
});

import { Ssh } from '../Ssh.node';

describe('Ssh file upload stream cleanup', () => {
	const node = new Ssh();
	let executeFunctions: ReturnType<typeof mockDeep<IExecuteFunctions>>;

	beforeEach(() => {
		vi.clearAllMocks();
		connectMock.mockResolvedValue(undefined);
		putFileMock.mockResolvedValue(undefined);
		executeFunctions = mockDeep<IExecuteFunctions>();
		executeFunctions.getInputData.mockReturnValue([{ json: {} }]);
		executeFunctions.continueOnFail.mockReturnValue(false);
		executeFunctions.getCredentials.mockResolvedValue({
			host: 'example.com',
			port: 22,
			username: 'user',
			password: 'secret',
		});
		executeFunctions.getNodeParameter.mockImplementation((name, _idx, fallback) => {
			const params: Record<string, unknown> = {
				authentication: 'password',
				resource: 'file',
				operation: 'upload',
				path: '/remote/dir',
				'options.fileName': 'upload.txt',
				binaryPropertyName: 'data',
			};
			return name in params ? params[name] : fallback;
		});
		executeFunctions.helpers.assertBinaryData.mockReturnValue({
			id: 'bin-1',
			data: '',
			fileName: 'upload.txt',
			mimeType: 'text/plain',
		});
	});

	it('should not open the stream when tmpFile fails', async () => {
		tmpFileMock.mockRejectedValueOnce(new Error('ENOSPC: temp file creation failed'));

		await expect(node.execute.call(executeFunctions)).rejects.toThrow(
			'ENOSPC: temp file creation failed',
		);

		expect(executeFunctions.helpers.getBinaryStream).not.toHaveBeenCalled();
	});

	it('should destroy the stream and clean up the temp file when writeFile fails', async () => {
		const cleanup = vi.fn().mockResolvedValue(undefined);
		tmpFileMock.mockResolvedValueOnce({
			path: '/nonexistent-dir-for-ssh-test/file.tmp',
			cleanup,
		});
		const stream = Readable.from([Buffer.from('ssh-data')]);
		executeFunctions.helpers.getBinaryStream.mockResolvedValueOnce(stream);

		await expect(node.execute.call(executeFunctions)).rejects.toThrow();

		expect(stream.destroyed).toBe(true);
		expect(cleanup).toHaveBeenCalled();
	});

	it('should read the full stream and upload via ssh.putFile on success (control)', async () => {
		const actualTmp = await vi.importActual<typeof import('tmp-promise')>('tmp-promise');
		tmpFileMock.mockImplementationOnce(async (opts) => await actualTmp.file(opts));
		const stream = Readable.from([Buffer.from('hello '), Buffer.from('ssh')]);
		executeFunctions.helpers.getBinaryStream.mockResolvedValueOnce(stream);

		let uploadedContent = '';
		putFileMock.mockImplementationOnce(async (localPath: string) => {
			uploadedContent = await readFile(localPath, 'utf8');
		});

		const result = await node.execute.call(executeFunctions);

		expect(uploadedContent).toBe('hello ssh');
		expect(putFileMock).toHaveBeenCalledWith(expect.any(String), '/remote/dir/upload.txt');
		expect(result[0][0].json).toEqual({ success: true });
	});
});
