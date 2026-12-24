import { Readable } from 'node:stream';
import type { ZlibOptions } from 'node:zlib';
import { WriteEntry, create } from 'tar';

import type { PackageWriter } from '../package-writer';

const FIXED_MTIME = new Date(0);
const FILE_MODE = 0o644;
const DIRECTORY_MODE = 0o755;
const MANIFEST_PATH = 'manifest.json';

type Entry = { kind: 'file'; path: string; content: Buffer } | { kind: 'directory'; path: string };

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

export class TarPackageWriter implements PackageWriter {
	private readonly entries: Entry[] = [];

	private manifest: Buffer | null = null;

	writeFile(path: string, content: string | Buffer): void {
		const buffer = typeof content === 'string' ? Buffer.from(content, 'utf-8') : content;
		const normalised = normaliseEntryPath(path);

		if (normalised === MANIFEST_PATH) {
			this.manifest = buffer;
			return;
		}

		this.entries.push({ kind: 'file', path: normalised, content: buffer });
	}

	writeDirectory(path: string): void {
		this.entries.push({ kind: 'directory', path: normaliseEntryPath(path) });
	}

	finalize(): Readable {
		const packEntries: WriteEntry[] = [];

		if (this.manifest) {
			packEntries.push(fileEntry(MANIFEST_PATH, this.manifest));
		}

		for (const entry of this.entries) {
			if (entry.kind === 'file') {
				packEntries.push(fileEntry(entry.path, entry.content));
			} else {
				packEntries.push(directoryEntry(entry.path));
			}
		}

		// tar's gzip codec sets the OS byte independently of the entry timestamps.
		const gzip: ZlibOptions & { portable: boolean } = { portable: true };
		const stream = create({ gzip, mtime: FIXED_MTIME }, packEntries);
		return Readable.from(stream);
	}
}
