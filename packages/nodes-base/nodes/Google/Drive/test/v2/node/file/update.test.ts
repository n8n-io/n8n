import { requestPath } from 'n8n-workflow';
import { Readable } from 'stream';
import * as update from '../../../../v2/actions/file/update.operation';
import * as transport from '../../../../v2/transport';
import { createMockExecuteFunction, driveNode } from '../helpers';
import type * as _importType0 from '../../../../v2/transport';

vi.mock('../../../../v2/transport', async () => {
	const originalModule = await vi.importActual<typeof _importType0>('../../../../v2/transport');
	return {
		...originalModule,
		googleApiRequest: vi.fn(async function () {
			return {};
		}),
	};
});

describe('test GoogleDriveV2: file update', () => {
	it('should be called with', async () => {
		const nodeParameters = {
			operation: 'update',
			fileId: {
				__rl: true,
				value: 'fileIDxxxxxx',
				mode: 'list',
				cachedResultName: 'test.txt',
				cachedResultUrl: 'https://drive.google.com/file/d/fileIDxxxxxx/view?usp=drivesdk',
			},
			newUpdatedFileName: 'test2.txt',
			options: {
				keepRevisionForever: true,
				ocrLanguage: 'en',
				useContentAsIndexableText: true,
				fields: ['hasThumbnail', 'starred'],
			},
		};

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, driveNode);

		await update.execute.call(fakeExecuteFunction, 0);

		expect(transport.googleApiRequest).toBeCalledTimes(1);
		expect(transport.googleApiRequest).toHaveBeenCalledWith(
			'PATCH',
			requestPath`/drive/v3/files/fileIDxxxxxx`,
			{ name: 'test2.txt' },
			{
				fields: 'hasThumbnail, starred',
				keepRevisionForever: true,
				ocrLanguage: 'en',
				supportsAllDrives: true,
				useContentAsIndexableText: true,
			},
		);
	});

	it('should update the file content with a resumable update and send the binary stream', async () => {
		const nodeParameters = {
			operation: 'update',
			fileId: { __rl: true, value: 'fileIDxxxxxx', mode: 'list' },
			changeFileContent: true,
			inputDataFieldName: 'data',
			newUpdatedFileName: '',
			options: {},
		};
		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, driveNode);
		const stream = Readable.from([Buffer.from('hello '), Buffer.from('world')]);
		fakeExecuteFunction.helpers.assertBinaryData = vi.fn().mockReturnValue({
			id: 'binary-id',
			data: '',
			mimeType: 'text/plain',
		});
		fakeExecuteFunction.helpers.getBinaryMetadata = vi.fn().mockResolvedValue({
			fileSize: 11,
			fileName: 'test.txt',
			mimeType: 'text/plain',
		});
		fakeExecuteFunction.helpers.getBinaryStream = vi.fn().mockResolvedValue(stream);
		vi.mocked(transport.googleApiRequest)
			.mockResolvedValueOnce({ headers: { location: 'https://upload.example.com/session' } })
			.mockResolvedValueOnce({ id: 'fileIDxxxxxx', name: 'test.txt' });
		const uploadedChunks: Buffer[] = [];
		fakeExecuteFunction.helpers.httpRequest = vi.fn(async (opts) => {
			uploadedChunks.push(Buffer.from(opts.body as Buffer));
			return {};
		});

		fakeExecuteFunction.helpers.returnJsonArray = vi.fn((data) => [{ json: data as never }]);
		fakeExecuteFunction.helpers.constructExecutionMetaData = vi.fn((data) => data as never);

		const result = await update.execute.call(fakeExecuteFunction, 0);

		expect(Buffer.concat(uploadedChunks).toString()).toBe('hello world');
		expect(result[0].json).toEqual({ id: 'fileIDxxxxxx', name: 'test.txt' });
	});

	it('should destroy the stream when resumable update initiation fails', async () => {
		const nodeParameters = {
			operation: 'update',
			fileId: { __rl: true, value: 'fileIDxxxxxx', mode: 'list' },
			changeFileContent: true,
			inputDataFieldName: 'data',
			newUpdatedFileName: '',
			options: {},
		};
		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, driveNode);
		const stream = Readable.from([Buffer.from('updated-bytes')]);
		fakeExecuteFunction.helpers.assertBinaryData = vi.fn().mockReturnValue({
			id: 'binary-id',
			data: '',
			mimeType: 'text/plain',
		});
		fakeExecuteFunction.helpers.getBinaryMetadata = vi.fn().mockResolvedValue({
			fileSize: 13,
			fileName: 'test.txt',
			mimeType: 'text/plain',
		});
		fakeExecuteFunction.helpers.getBinaryStream = vi.fn().mockResolvedValue(stream);
		vi.mocked(transport.googleApiRequest).mockRejectedValueOnce(new Error('Init failed'));

		await expect(update.execute.call(fakeExecuteFunction, 0)).rejects.toThrow('Init failed');

		expect(stream.destroyed).toBe(true);
	});
});
