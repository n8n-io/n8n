import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { ToolCallData } from '@utils/agent-execution';
import type { IBinaryData, IExecuteFunctions } from 'n8n-workflow';
import { Readable } from 'node:stream';
import { mock } from 'vitest-mock-extended';

import { buildToolImageMessage } from '../toolImageMessage';

vi.mock('../../../common', () => ({ getAgentBinarySizeLimit: () => 4 }));

function step(toolImages: IBinaryData[]): ToolCallData {
	return {
		action: { tool: 'Image', toolInput: {}, log: '', toolCallId: 'call_1', type: 'tool_call' },
		observation: '[]',
		toolImages,
	};
}

describe('buildToolImageMessage', () => {
	it('uses the authorized binary helper and applies one budget across results', async () => {
		const stored = { id: 'filesystem-v2:fixture', mimeType: 'image/png', data: '' };
		const oversized = { ...stored, id: 'filesystem-v2:oversized' };
		const inline = { mimeType: 'image/jpeg', data: 'Yw==' };
		const steps = [step([stored]), step([oversized, inline])];
		const oversizedStream = Readable.from([Buffer.from('xy'), Buffer.from('z')]);
		const getBinaryStream = vi
			.fn()
			.mockResolvedValueOnce(Readable.from([Buffer.from('ab')]))
			.mockResolvedValueOnce(oversizedStream);
		const getBinaryMetadata = vi.fn().mockResolvedValue({ fileSize: 2 });
		const ctx = mock<IExecuteFunctions>({ helpers: { getBinaryMetadata, getBinaryStream } });

		const result = await buildToolImageMessage(ctx, steps);

		expect(getBinaryStream.mock.calls.map(([id]) => id)).toEqual([stored.id, oversized.id]);
		expect(oversizedStream.destroyed).toBe(true);
		expect(result?.content).toEqual([
			{ type: 'text', text: 'Images returned by tools in this turn, in tool call order:' },
			{ type: 'image_url', image_url: { url: 'data:image/png;base64,YWI=' } },
			{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,Yw==' } },
			{
				type: 'text',
				text: 'Some tool images were unavailable or exceeded the attachment size limit.',
			},
		]);
		expect(steps[1].toolImages).toEqual([inline]);
	});

	it('checks the stored size before opening a binary stream', async () => {
		const steps = [step([{ id: 'database:oversized', mimeType: 'image/png', data: '', bytes: 1 }])];
		const getBinaryMetadata = vi.fn().mockResolvedValue({ fileSize: 5 });
		const getBinaryStream = vi.fn();
		const ctx = mock<IExecuteFunctions>({ helpers: { getBinaryMetadata, getBinaryStream } });

		await buildToolImageMessage(ctx, steps);

		expect(getBinaryMetadata).toHaveBeenCalledWith('database:oversized');
		expect(getBinaryStream).not.toHaveBeenCalled();
		expect(steps[0].toolImages).toBeUndefined();
	});

	it('closes a stalled image stream when the execution is cancelled', async () => {
		const controller = new AbortController();
		const started = createDeferredPromise<undefined>();
		const stream = new Readable({ read: () => started.resolve(undefined) });
		const ctx = mock<IExecuteFunctions>({
			getExecutionCancelSignal: vi.fn(() => controller.signal),
			helpers: {
				getBinaryMetadata: vi.fn().mockResolvedValue({ fileSize: 1 }),
				getBinaryStream: vi.fn().mockResolvedValue(stream),
			},
		});
		const steps = [step([{ id: 'filesystem-v2:fixture', mimeType: 'image/png', data: '' }])];
		const result = buildToolImageMessage(ctx, steps);
		await started.promise;

		const cancellation = new Error('Cancelled');
		controller.abort(cancellation);

		await expect(result).rejects.toBe(cancellation);
		expect(stream.destroyed).toBe(true);
	});

	it('keeps the tool observation when an image is no longer accessible', async () => {
		const steps = [step([{ id: 'filesystem-v2:missing', mimeType: 'image/png', data: '' }])];
		const getBinaryMetadata = vi.fn().mockRejectedValue(new Error('restricted location'));
		const getBinaryStream = vi.fn();
		const ctx = mock<IExecuteFunctions>({ helpers: { getBinaryMetadata, getBinaryStream } });

		const result = await buildToolImageMessage(ctx, steps);

		expect(result?.content).toEqual([
			{
				type: 'text',
				text: 'Some tool images were unavailable or exceeded the attachment size limit.',
			},
		]);
		expect(getBinaryStream).not.toHaveBeenCalled();
		expect(steps[0].observation).toBe('[]');
		expect(steps[0].toolImages).toBeUndefined();
	});
});
