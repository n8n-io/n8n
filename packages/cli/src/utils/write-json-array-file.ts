import { createWriteStream } from 'node:fs';

/**
 * Writes an array as JSON with one entry on each line. It serializes one entry at a time, so a
 * large array needs no second copy in memory.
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

		stream.write('[\n');
		data.forEach((entry, index) => {
			stream.write(JSON.stringify(transform(entry)));
			if (index !== data.length - 1) stream.write(',');
			stream.write('\n');
		});
		stream.write(']\n');
		stream.end();
	});
}
