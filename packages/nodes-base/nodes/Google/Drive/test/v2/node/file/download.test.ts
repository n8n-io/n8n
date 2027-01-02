import { requestPath } from 'n8n-workflow';
import * as download from '../../../../v2/actions/file/download.operation';
import * as transport from '../../../../v2/transport';
import { createMockExecuteFunction, driveNode } from '../helpers';
import type { Mock } from 'vitest';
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

describe('test GoogleDriveV2: file download', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('should be called with', async () => {
		const nodeParameters = {
			operation: 'download',
			fileId: {
				__rl: true,
				value: 'fileIDxxxxxx',
				mode: 'list',
				cachedResultName: 'test.txt',
				cachedResultUrl: 'https://drive.google.com/file/d/fileIDxxxxxx/view?usp=drivesdk',
			},
			options: {},
		};

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, driveNode);

		await download.execute.call(fakeExecuteFunction, 0, { json: {} });

		expect(transport.googleApiRequest).toBeCalledTimes(2);
		expect(transport.googleApiRequest).toHaveBeenCalledWith(
			'GET',
			requestPath`/drive/v3/files/fileIDxxxxxx`,
			{},
			{ fields: 'mimeType,name', supportsTeamDrives: true, supportsAllDrives: true },
		);
		expect(transport.googleApiRequest).toHaveBeenCalledWith(
			'GET',
			requestPath`/drive/v3/files/fileIDxxxxxx`,
			{},
			{ alt: 'media', supportsAllDrives: true },
			undefined,
			{ encoding: 'arraybuffer', json: false, returnFullResponse: true, useStream: true },
		);
	});

	it('should export Google Docs as Markdown', async () => {
		const nodeParameters = {
			operation: 'download',
			fileId: {
				__rl: true,
				value: 'fileIDxxxxxx',
				mode: 'list',
			},
			options: {
				googleFileConversion: {
					conversion: {
						docsToFormat: 'text/markdown',
					},
				},
			},
		};

		(transport.googleApiRequest as Mock)
			.mockResolvedValueOnce({ mimeType: 'application/vnd.google-apps.document', name: 'test' })
			.mockResolvedValueOnce({
				headers: { 'content-type': 'text/markdown' },
				body: Buffer.from(''),
			});

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, driveNode);
		await download.execute.call(fakeExecuteFunction, 0, { json: {} });

		expect(transport.googleApiRequest).toHaveBeenCalledTimes(2);
		expect(transport.googleApiRequest).toHaveBeenNthCalledWith(
			2,
			'GET',
			requestPath`/drive/v3/files/fileIDxxxxxx/export`,
			{},
			{ mimeType: 'text/markdown', supportsAllDrives: true },
			undefined,
			{ encoding: 'arraybuffer', json: false, returnFullResponse: true, useStream: true },
		);
	});

	it('should export Google Sheets with a supported format by default', async () => {
		const nodeParameters = {
			operation: 'download',
			fileId: {
				__rl: true,
				value: 'fileIDxxxxxx',
				mode: 'list',
			},
			options: {},
		};

		(transport.googleApiRequest as Mock)
			.mockResolvedValueOnce({ mimeType: 'application/vnd.google-apps.spreadsheet', name: 'test' })
			.mockResolvedValueOnce({
				headers: {
					'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
				},
				body: Buffer.from(''),
			});

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, driveNode);
		await download.execute.call(fakeExecuteFunction, 0, { json: {} });

		expect(transport.googleApiRequest).toHaveBeenCalledTimes(2);
		expect(transport.googleApiRequest).toHaveBeenNthCalledWith(
			2,
			'GET',
			requestPath`/drive/v3/files/fileIDxxxxxx/export`,
			{},
			{
				mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
				supportsAllDrives: true,
			},
			undefined,
			{ encoding: 'arraybuffer', json: false, returnFullResponse: true, useStream: true },
		);
	});

	it('should trim surrounding whitespace from file ID', async () => {
		const nodeParameters = {
			operation: 'download',
			fileId: {
				__rl: true,
				value: ' fileIDxxxxxx ',
				mode: 'id',
			},
			options: {},
		};

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, driveNode);

		await download.execute.call(fakeExecuteFunction, 0, { json: {} });

		expect(transport.googleApiRequest).toHaveBeenCalledTimes(2);
		expect(transport.googleApiRequest).toHaveBeenNthCalledWith(
			1,
			'GET',
			requestPath`/drive/v3/files/fileIDxxxxxx`,
			{},
			{ fields: 'mimeType,name', supportsTeamDrives: true, supportsAllDrives: true },
		);
		expect(transport.googleApiRequest).toHaveBeenNthCalledWith(
			2,
			'GET',
			requestPath`/drive/v3/files/fileIDxxxxxx`,
			{},
			{ alt: 'media', supportsAllDrives: true },
			undefined,
			{ encoding: 'arraybuffer', json: false, returnFullResponse: true, useStream: true },
		);
	});

	it('should trim surrounding whitespace from file ID when exporting Google Docs', async () => {
		const nodeParameters = {
			operation: 'download',
			fileId: {
				__rl: true,
				value: 'fileIDxxxxxx ',
				mode: 'id',
			},
			options: {},
		};

		(transport.googleApiRequest as Mock)
			.mockResolvedValueOnce({ mimeType: 'application/vnd.google-apps.document', name: 'test' })
			.mockResolvedValueOnce({
				headers: {
					'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
				},
				body: Buffer.from(''),
			});

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, driveNode);

		await download.execute.call(fakeExecuteFunction, 0, { json: {} });

		expect(transport.googleApiRequest).toHaveBeenCalledTimes(2);
		expect(transport.googleApiRequest).toHaveBeenNthCalledWith(
			1,
			'GET',
			requestPath`/drive/v3/files/fileIDxxxxxx`,
			{},
			{ fields: 'mimeType,name', supportsTeamDrives: true, supportsAllDrives: true },
		);
		expect(transport.googleApiRequest).toHaveBeenNthCalledWith(
			2,
			'GET',
			requestPath`/drive/v3/files/fileIDxxxxxx/export`,
			{},
			{
				mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
				supportsAllDrives: true,
			},
			undefined,
			{ encoding: 'arraybuffer', json: false, returnFullResponse: true, useStream: true },
		);
	});
});
