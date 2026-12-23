import { OperationalError } from '@n8n/errors';
import type { Readable } from 'node:stream';

export class CodeTaskOutputDownloadError extends OperationalError {
	constructor(cause: unknown) {
		super('Failed to download an output file of the code task from the code sandbox', { cause });
	}
}

export class CodeTaskOutputSizeMismatchError extends OperationalError {
	constructor(expectedBytes: number, receivedBytes: number) {
		super('An output file of the code task does not have the size that the code sandbox reported', {
			extra: { expectedBytes, receivedBytes },
		});
	}
}

export class InvalidCodeTaskOutputSizeError extends OperationalError {
	constructor(sizeBytes: unknown) {
		super('The code sandbox reported no valid size for an output file of the code task', {
			extra: { sizeBytes },
		});
	}
}

/** A byte count is a whole number that is not negative. */
export function isByteCount(value: unknown): value is number {
	return Number.isSafeInteger(value) && Number(value) >= 0;
}

/**
 * Returns the content of a downloaded output file. Keeps at most `sizeBytes` in memory.
 *
 * @throws {InvalidCodeTaskOutputSizeError} when `sizeBytes` is not a byte count.
 * The stream is destroyed before a read.
 * @throws {CodeTaskOutputSizeMismatchError} when the stream has more or less than `sizeBytes`.
 * A longer stream is destroyed at the first chunk that exceeds the size.
 */
export async function readOutputContent(stream: Readable, sizeBytes: number): Promise<Buffer> {
	if (!isByteCount(sizeBytes)) {
		stream.destroy();
		throw new InvalidCodeTaskOutputSizeError(sizeBytes);
	}

	const content = Buffer.allocUnsafe(sizeBytes);
	let receivedBytes = 0;

	for await (const chunk of stream.iterator()) {
		const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		if (receivedBytes + bytes.length > sizeBytes) {
			throw new CodeTaskOutputSizeMismatchError(sizeBytes, receivedBytes + bytes.length);
		}
		receivedBytes += bytes.copy(content, receivedBytes);
	}

	if (receivedBytes !== sizeBytes) {
		throw new CodeTaskOutputSizeMismatchError(sizeBytes, receivedBytes);
	}

	return content;
}
