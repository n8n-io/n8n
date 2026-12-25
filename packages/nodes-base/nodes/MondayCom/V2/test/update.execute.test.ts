import type { IExecuteFunctions, INode } from 'n8n-workflow';
import { Readable } from 'stream';
import { describe, expect, it, vi } from 'vitest';

import { addFileToUpdate, buildMentionsList } from '../actions/update/update.execute';
import type { MondayGraphQLClient } from '../transport/MondayGraphQLClient';

describe('buildMentionsList', () => {
	it('maps user and team IDs to typed mentions', () => {
		expect(buildMentionsList(['1', '2'], ['30'])).toEqual([
			{ id: '1', type: 'User' },
			{ id: '2', type: 'User' },
			{ id: '30', type: 'Team' },
		]);
	});

	it('accepts CSV strings from expression mode', () => {
		expect(buildMentionsList('1, 2', '')).toEqual([
			{ id: '1', type: 'User' },
			{ id: '2', type: 'User' },
		]);
	});

	it('returns an empty list when nothing is selected', () => {
		expect(buildMentionsList(undefined, undefined)).toEqual([]);
		expect(buildMentionsList([], '')).toEqual([]);
	});
});

describe('addFileToUpdate', () => {
	function makeContext(stream: Readable) {
		const params: Record<string, unknown> = {
			updateId: '12345',
			binaryPropertyName: 'data',
		};
		return {
			getNode: () => ({ name: 'monday.com', type: 'n8n-nodes-base.mondayCom' }) as INode,
			getNodeParameter: (name: string) => params[name],
			helpers: {
				assertBinaryData: () => ({
					id: 'filesystem:abc',
					data: '',
					fileName: 'doc.pdf',
					mimeType: 'application/pdf',
				}),
				getBinaryMetadata: async () => ({ fileSize: 10, mimeType: 'application/pdf' }),
				getBinaryStream: async () => stream,
			},
		} as unknown as IExecuteFunctions;
	}

	it('should upload the file and send the binary stream', async () => {
		const stream = Readable.from([Buffer.from('pdf-bytes!')]);
		const context = makeContext(stream);
		const chunks: Buffer[] = [];
		const client = {
			uploadFile: vi.fn(async (_q: string, body: Readable) => {
				for await (const chunk of body) {
					chunks.push(Buffer.from(chunk as Buffer));
				}
				return { add_file_to_update: { id: 'asset-1', name: 'doc.pdf' } };
			}),
		} as unknown as MondayGraphQLClient;

		const result = await addFileToUpdate.call(context, client, 0);

		expect(Buffer.concat(chunks).toString()).toBe('pdf-bytes!');
		expect(result.json).toEqual({ id: 'asset-1', name: 'doc.pdf' });
	});

	it('should destroy the binary stream when client.uploadFile rejects', async () => {
		const stream = Readable.from([Buffer.from('pdf-bytes!')]);
		const context = makeContext(stream);
		const client = {
			uploadFile: vi.fn().mockRejectedValueOnce(new Error('Upload failed')),
		} as unknown as MondayGraphQLClient;

		await expect(addFileToUpdate.call(context, client, 0)).rejects.toThrow('Upload failed');

		expect(stream.destroyed).toBe(true);
	});
});
