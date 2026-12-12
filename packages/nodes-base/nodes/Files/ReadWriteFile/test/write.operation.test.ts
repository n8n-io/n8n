import { NodeApiError } from 'n8n-workflow';
import type { IBinaryData, IExecuteFunctions, INode, ResolvedFilePath } from 'n8n-workflow';
import { Readable } from 'stream';
import { mock, mockDeep } from 'vitest-mock-extended';

import { execute } from '../actions/write.operation';

describe('Read/Write Files from Disk, write operation', () => {
	const setup = () => {
		const stream = Readable.from([Buffer.from('content')]);
		const context = mockDeep<IExecuteFunctions>();
		context.getNode.mockReturnValue(mock<INode>({ typeVersion: 1.1 }));
		context.getNodeParameter.mockImplementation((name) =>
			name === 'fileName' ? '/home/node/out.txt' : name === 'dataPropertyName' ? 'data' : {},
		);
		context.helpers.assertBinaryData.mockReturnValue(
			mock<IBinaryData>({ id: 'filesystem-v2:workflows/w/executions/1/binary_data/b' }),
		);
		context.helpers.getBinaryStream.mockResolvedValue(stream);
		context.helpers.resolvePath.mockResolvedValue('/home/node/out.txt' as ResolvedFilePath);
		context.helpers.writeContentToFile.mockResolvedValue(undefined);
		return { context, stream };
	};

	it('destroys the binary stream when the write fails', async () => {
		const { context, stream } = setup();
		context.helpers.writeContentToFile.mockRejectedValue(new Error('write failed'));

		await expect(execute.call(context, [{ json: {} }])).rejects.toThrow(NodeApiError);

		expect(stream.destroyed).toBe(true);
	});

	it('destroys the binary stream when the path cannot be resolved', async () => {
		const { context, stream } = setup();
		context.helpers.resolvePath.mockRejectedValue(new Error('path is not allowed'));

		await expect(execute.call(context, [{ json: {} }])).rejects.toThrow(NodeApiError);

		expect(context.helpers.writeContentToFile).not.toHaveBeenCalled();
		expect(stream.destroyed).toBe(true);
	});

	it('writes the stream to the resolved path and releases it', async () => {
		const { context, stream } = setup();

		const result = await execute.call(context, [{ json: {} }]);

		expect(context.helpers.writeContentToFile).toHaveBeenCalledWith(
			'/home/node/out.txt',
			stream,
			expect.any(Number),
		);
		expect(result[0].json.fileName).toBe('/home/node/out.txt');
		expect(stream.destroyed).toBe(true);
	});
});
