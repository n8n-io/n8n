import { ensureError } from '@n8n/utils/errors/ensure-error';
import { createWriteStream } from 'node:fs';

/**
 * Writes an array as JSON with one entry on each line. It serializes one entry at a time, so it
 * builds no single string of the full array. It does not wait for the disk between the entries,
 * so the serialized entries stay in memory until the disk has them.
 *
 * If an entry throws, the promise rejects after the file is closed. The file is then incomplete,
 * and the caller must remove it.
 */
export async function writeJsonArrayFile<T>(
	filePath: string,
	data: T[],
	transform: (entry: T) => unknown = (entry) => entry,
): Promise<void> {
	const stream = createWriteStream(filePath, 'utf-8');

	return await new Promise<void>((resolve, reject) => {
		stream.on('error', reject);
		stream.on('finish', resolve);

		try {
			stream.write('[\n');
			data.forEach((entry, index) => {
				stream.write(JSON.stringify(transform(entry)));
				if (index !== data.length - 1) stream.write(',');
				stream.write('\n');
			});
			stream.write(']\n');
			stream.end();
		} catch (error) {
			// Wait for the close, so that the caller can remove the file and it does not come back.
			stream.once('close', () => reject(ensureError(error)));
			stream.destroy();
		}
	});
}
