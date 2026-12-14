import { ensureError } from '@n8n/utils/errors/ensure-error';
import { isSafeObjectProperty, setSafeObjectProperty } from 'n8n-workflow';
import { UserError } from '@n8n/errors';
import path from 'node:path';

import { DecompressedSizeExceededError } from './DecompressedSizeExceededError';

/**
 * Whether an entry path is absolute or escapes the archive root via `..`.
 * Such entries are skipped rather than surfaced.
 */
function escapesRoot(entryPath: string): boolean {
	const trimmed = entryPath.endsWith('/') ? entryPath.slice(0, -1) : entryPath;
	if (trimmed.startsWith('/')) return true;

	const normalized = path.posix.normalize(trimmed);
	return (
		normalized === '..' ||
		normalized.startsWith('../') ||
		normalized.includes('/../') ||
		normalized.endsWith('/..')
	);
}

/**
 * Decompress a tar archive (optionally gzip-compressed, e.g. .tar.gz/.tgz) with
 * upper bounds on total output size and number of entries.
 *
 * Only regular files are returned; directories, symbolic links and other special
 * entry types are skipped. The size limit is enforced from each entry's declared
 * header size, before its body is read, so an oversized archive is rejected
 * without buffering its contents. Gzip compression is detected automatically.
 */
export async function boundedUntar(
	data: Buffer,
	maxOutputSize: number,
	maxEntries: number,
): Promise<Record<string, Buffer>> {
	// Lazy-load tar since it is only needed on this decompress path.
	const { entries } = await import('tar');

	const result: Record<string, Buffer> = {};
	let entryCount = 0;
	let totalSize = 0;

	try {
		const archive = entries(data, {
			onwarn(code, message, details) {
				// tar 8 also warns at end of input for an empty archive, which this node accepts.
				if (code === 'TAR_BAD_ARCHIVE' && !('header' in details) && entryCount === 0) return;
				throw new UserError(message);
			},
		});
		for await (const entry of archive) {
			// Only surface regular files, mirroring how the zip path skips directories.
			if (entry.type !== 'File' && entry.type !== 'OldFile' && entry.type !== 'ContiguousFile') {
				continue;
			}

			// Skip entries that are absolute or reach outside the archive root.
			if (escapesRoot(entry.path)) {
				continue;
			}

			// Skip entries whose path would write to an unsafe object key (e.g. __proto__).
			if (!isSafeObjectProperty(entry.path)) {
				continue;
			}

			if (++entryCount > maxEntries) {
				throw new UserError(`The archive contains more than ${maxEntries} entries`);
			}

			totalSize += entry.size;
			if (totalSize > maxOutputSize) {
				throw new DecompressedSizeExceededError(maxOutputSize);
			}

			const content = Buffer.from(await entry.bytes());
			setSafeObjectProperty(result, entry.path, content);
		}
	} catch (error) {
		throw ensureError(error);
	}

	return result;
}
