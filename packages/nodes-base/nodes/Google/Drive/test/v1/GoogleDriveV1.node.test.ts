import { mockDeep } from 'vitest-mock-extended';
import type { IExecuteFunctions } from 'n8n-workflow';
import { Readable } from 'stream';

import { GoogleDriveV1 } from '../../v1/GoogleDriveV1.node';

describe('GoogleDriveV1', () => {
	it('should encode the drive ID as one path segment', async () => {
		const node = new GoogleDriveV1({
			displayName: 'Google Drive',
			name: 'googleDrive',
			group: ['input'],
			description: 'Access data on Google Drive',
		});
		const context = mockDeep<IExecuteFunctions>();
		const parameters: Record<string, unknown> = {
			authentication: 'oAuth2',
			resource: 'drive',
			operation: 'get',
			options: {},
			driveId: 'team/drive?x=1',
		};
		context.getInputData.mockReturnValue([{ json: {} }]);
		context.getNodeParameter.mockImplementation((name: string) => parameters[name] as never);
		context.helpers.requestOAuth2.mockResolvedValue({ id: 'team/drive?x=1' });
		context.helpers.returnJsonArray.mockImplementation((data) => [{ json: data as never }]);
		context.helpers.constructExecutionMetaData.mockImplementation((data) => data as never);

		await node.execute.call(context);

		expect(context.helpers.requestOAuth2.mock.lastCall?.[1].uri?.toString()).toBe(
			'https://www.googleapis.com/drive/v3/drives/team%2Fdrive%3Fx=1',
		);
	});

	describe('file upload stream cleanup', () => {
		const createNode = () =>
			new GoogleDriveV1({
				displayName: 'Google Drive',
				name: 'googleDrive',
				group: ['input'],
				description: 'Access data on Google Drive',
			});

		const setupUploadContext = () => {
			const context = mockDeep<IExecuteFunctions>();
			const parameters: Record<string, unknown> = {
				authentication: 'oAuth2',
				resource: 'file',
				operation: 'upload',
				resolveData: false,
				binaryData: true,
				binaryPropertyName: 'data',
				name: 'file.txt',
				parents: [],
				options: {},
			};
			context.getNode.mockReturnValue({ typeVersion: 2 } as never);
			context.getInputData.mockReturnValue([{ json: {} }]);
			context.getNodeParameter.mockImplementation(
				(name: string, _idx?: number, fallback?: unknown) =>
					(name in parameters ? parameters[name] : fallback) as never,
			);
			context.helpers.assertBinaryData.mockReturnValue({
				id: 'binary-id',
				data: '',
				mimeType: 'text/plain',
			});
			context.helpers.returnJsonArray.mockImplementation((data) => [{ json: data as never }]);
			context.helpers.constructExecutionMetaData.mockImplementation((data) => data as never);
			return context;
		};

		it('should destroy the stream when resumable upload initiation rejects', async () => {
			const node = createNode();
			const context = setupUploadContext();
			const stream = Readable.from([Buffer.from('content')]);
			context.helpers.getBinaryMetadata.mockResolvedValue({
				fileSize: 7,
				fileName: 'file.txt',
				mimeType: 'text/plain',
			});
			context.helpers.getBinaryStream.mockResolvedValue(stream);
			context.helpers.requestOAuth2.mockRejectedValueOnce(new Error('Upload init failed'));

			await expect(node.execute.call(context)).rejects.toThrow('Upload init failed');

			expect(stream.destroyed).toBe(true);
		});

		it('should read the full stream on resumable upload success (control)', async () => {
			const node = createNode();
			const context = setupUploadContext();
			const stream = Readable.from([Buffer.from('hello '), Buffer.from('drive')]);
			context.helpers.getBinaryMetadata.mockResolvedValue({
				fileSize: 11,
				fileName: 'file.txt',
				mimeType: 'text/plain',
			});
			context.helpers.getBinaryStream.mockResolvedValue(stream);
			context.helpers.requestOAuth2
				.mockResolvedValueOnce({ headers: { location: 'https://upload.example.com/session' } })
				.mockResolvedValueOnce({ id: 'file-1', name: 'file.txt' });
			const uploaded: Buffer[] = [];
			context.helpers.httpRequest.mockImplementation(async (opts) => {
				uploaded.push(Buffer.from(opts.body as Buffer));
				return { id: 'file-1' };
			});

			const result = await node.execute.call(context);

			expect(Buffer.concat(uploaded).toString()).toBe('hello drive');
			expect(result[0][0].json).toEqual({ id: 'file-1', name: 'file.txt' });
		});
	});
});
