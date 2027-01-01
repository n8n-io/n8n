import { Readable } from 'node:stream';
import { createGzip } from 'node:zlib';
import { WriteEntry, createSync } from 'tar';

import type { PackageWriter } from '../package-writer';

const FIXED_MTIME = new Date(0);
const FILE_MODE = 0o644;
const DIRECTORY_MODE = 0o755;
const MANIFEST_PATH = 'manifest.json';
const BATCH_BYTES = 128 * 1024;

function normaliseEntryPath(path: string): string {
	return path.startsWith('./') ? path.slice(2) : path;
}

function fileEntry(path: string, content: Buffer): WriteEntry {
	return new WriteEntry(
		{
			path,
			size: content.length,
			mode: FILE_MODE,
			mtime: FIXED_MTIME,
			type: 'File',
		},
		content,
	);
}

function directoryEntry(path: string): WriteEntry {
	const normalised = path.endsWith('/') ? path : `${path}/`;
	return new WriteEntry({
		path: normalised,
		size: 0,
		mode: DIRECTORY_MODE,
		mtime: FIXED_MTIME,
		type: 'Directory',
	});
}

/** Group small tar blocks for gzip. Pass large file bodies through without a copy. */
function* batchBlocks(blocks: Iterable<Uint8Array>) {
	let batch: Uint8Array[] = [];
	let bytes = 0;
	for (const block of blocks) {
		if (bytes > 0 && bytes + block.length > BATCH_BYTES) {
			yield Buffer.concat(batch, bytes);
			batch = [];
			bytes = 0;
		}
		if (block.length >= BATCH_BYTES) {
			yield block;
		} else {
			batch.push(block);
			bytes += block.length;
		}
	}
	if (bytes > 0) yield Buffer.concat(batch, bytes);
}

async function* portableGzip(blocks: Iterable<Uint8Array>) {
	const compressed: AsyncIterable<Buffer> = Readable.from(batchBlocks(blocks)).compose(
		createGzip(),
	);
	let offset = 0;
	for await (const chunk of compressed) {
		// RFC 1952 specifies 255 for an unknown OS. Keep the header identical across hosts.
		if (offset <= 9 && offset + chunk.length > 9) chunk[9 - offset] = 255;
		offset += chunk.length;
		yield chunk;
	}
}

export class TarPackageWriter implements PackageWriter {
	private readonly entries: WriteEntry[] = [];

	private manifest: WriteEntry | null = null;

	writeFile(path: string, content: string | Buffer): void {
		const buffer = typeof content === 'string' ? Buffer.from(content, 'utf-8') : content;
		const normalised = normaliseEntryPath(path);
		const entry = fileEntry(normalised, buffer);

		if (normalised === MANIFEST_PATH) {
			this.manifest = entry;
			return;
		}

		this.entries.push(entry);
	}

	writeDirectory(path: string): void {
		this.entries.push(directoryEntry(normaliseEntryPath(path)));
	}

	finalize(): Readable {
		// The iterator only encodes in-memory entries as the stream requests each batch.
		const entries = this.manifest ? [this.manifest, ...this.entries] : [...this.entries];
		const blocks = createSync({ mtime: FIXED_MTIME }, entries);
		return Readable.from(portableGzip(blocks));
	}
}
