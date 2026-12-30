import { Readable } from 'node:stream';

import {
	CodeTaskOutputSizeMismatchError,
	InvalidCodeTaskOutputSizeError,
	readOutputContent,
} from '../task-output-download';

describe('readOutputContent', () => {
	it('returns the content of a stream of the expected size', async () => {
		const stream = Readable.from([Buffer.from('hel'), Buffer.from('lo')]);

		const content = await readOutputContent(stream, 5);

		expect(content.toString()).toBe('hello');
	});

	it('reads the bytes of a Uint8Array chunk', async () => {
		const stream = Readable.from([new Uint8Array([104, 105])]);

		const content = await readOutputContent(stream, 2);

		expect(content.toString()).toBe('hi');
	});

	it('returns an empty content for an empty file', async () => {
		const content = await readOutputContent(Readable.from([]), 0);

		expect(content).toHaveLength(0);
	});

	it('fails and destroys the stream at the first chunk that exceeds the size', async () => {
		const chunks = [Buffer.from('hel'), Buffer.from('lo!'), Buffer.from('never read')];
		const stream = Readable.from(chunks);

		const error: unknown = await readOutputContent(stream, 5).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(CodeTaskOutputSizeMismatchError);
		expect(error).toHaveProperty('extra', { expectedBytes: 5, receivedBytes: 6 });
		expect(stream.destroyed).toBe(true);
	});

	it('fails when the stream ends before the size', async () => {
		const error: unknown = await readOutputContent(Readable.from([Buffer.from('hel')]), 5).catch(
			(e: unknown) => e,
		);

		expect(error).toBeInstanceOf(CodeTaskOutputSizeMismatchError);
		expect(error).toHaveProperty('extra', { expectedBytes: 5, receivedBytes: 3 });
	});

	it.each([undefined, NaN, Infinity, -1, 1.5])(
		'fails and destroys the stream without a read when the size is %s',
		async (size) => {
			const stream = Readable.from([Buffer.from('hello')]);

			const error: unknown = await readOutputContent(stream, size as number).catch(
				(e: unknown) => e,
			);

			expect(error).toBeInstanceOf(InvalidCodeTaskOutputSizeError);
			expect(error).toHaveProperty('extra', { sizeBytes: size });
			expect(stream.destroyed).toBe(true);
		},
	);

	it('passes on an error of the stream', async () => {
		const reset = new Error('ECONNRESET');
		const stream = new Readable({ read: () => stream.destroy(reset) });

		await expect(readOutputContent(stream, 5)).rejects.toBe(reset);
	});
});
