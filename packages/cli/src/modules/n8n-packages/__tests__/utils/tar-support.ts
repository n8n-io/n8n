import { jsonParse } from 'n8n-workflow';
import type { Readable } from 'node:stream';
import { entries as readTarEntries } from 'tar';

import type { PackageManifest } from '../../spec/manifest.schema';

export interface UnpackedEntry {
	name: string;
	type: string;
	mtime: Date | undefined;
	content: Buffer;
}

export async function streamToBuffer(stream: Readable): Promise<Buffer> {
	const chunks: Buffer[] = [];
	for await (const chunk of stream) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as ArrayBuffer));
	}
	return Buffer.concat(chunks);
}

export async function unpackTar(buffer: Buffer): Promise<UnpackedEntry[]> {
	const result: UnpackedEntry[] = [];
	for await (const entry of readTarEntries(buffer, { maxDecompressionRatio: Infinity })) {
		result.push({
			name: entry.path,
			type: entry.type,
			mtime: entry.mtime,
			content: Buffer.from(await entry.bytes()),
		});
	}
	return result;
}

export async function readExport(
	stream: Readable,
): Promise<{ manifest: PackageManifest; entries: UnpackedEntry[] }> {
	const entries = await unpackTar(await streamToBuffer(stream));
	const manifest = jsonParse<PackageManifest>(entries[0].content.toString());
	return { manifest, entries };
}
