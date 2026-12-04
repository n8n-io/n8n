import { createHash } from 'crypto';
import type { IExecuteFunctions, INodeTypeBaseDescription } from 'n8n-workflow';
import { Readable } from 'stream';
import { mockDeep } from 'vitest-mock-extended';

import { CryptoV1 } from '../CryptoV1.node';

describe('CryptoV1 binary stream cleanup', () => {
	const baseDescription: INodeTypeBaseDescription = {
		displayName: 'Crypto',
		name: 'crypto',
		group: ['transform'],
		description: 'Provide cryptographic utilities',
	};

	const setupContext = (encoding: string) => {
		const context = mockDeep<IExecuteFunctions>();
		context.getInputData.mockReturnValue([{ json: {} }]);
		context.continueOnFail.mockReturnValue(false);
		context.getNodeParameter.mockImplementation((name: string) => {
			const params: Record<string, unknown> = {
				action: 'hash',
				type: 'SHA256',
				encoding,
				dataPropertyName: 'hash',
				binaryData: true,
				binaryPropertyName: 'data',
			};
			return params[name] as never;
		});
		context.helpers.assertBinaryData.mockReturnValue({
			id: 'bin-1',
			data: '',
			mimeType: 'application/octet-stream',
		});
		return context;
	};

	it('should not open the stream when encoding is invalid', async () => {
		const node = new CryptoV1(baseDescription);
		const context = setupContext('not-a-valid-encoding');

		await expect(node.execute.call(context)).rejects.toThrow();

		expect(context.helpers.getBinaryStream).not.toHaveBeenCalled();
	});

	it('should destroy the stream when reading fails', async () => {
		const node = new CryptoV1(baseDescription);
		const context = setupContext('hex');
		const stream = new Readable({
			read() {
				this.destroy(new Error('Read failed'));
			},
		});
		context.helpers.getBinaryStream.mockResolvedValueOnce(stream);

		await expect(node.execute.call(context)).rejects.toThrow('Read failed');

		expect(stream.destroyed).toBe(true);
	});

	it('should hash the full binary stream on success (control)', async () => {
		const node = new CryptoV1(baseDescription);
		const context = setupContext('hex');
		const stream = Readable.from([Buffer.from('hello '), Buffer.from('crypto')]);
		context.helpers.getBinaryStream.mockResolvedValueOnce(stream);

		const result = await node.execute.call(context);

		const expected = createHash('SHA256').update('hello crypto').digest('hex');
		expect(result[0][0].json.hash).toBe(expected);
	});
});
