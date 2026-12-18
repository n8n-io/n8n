import { isRecord } from '@n8n/utils/is-record';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

export type LocaleFileResult =
	| { status: 'ok'; content: Record<string, unknown> }
	| { status: 'missing' }
	| { status: 'skipped'; reason: string; error?: unknown };

export const isFileNotFoundError = (error: unknown) =>
	error instanceof Error && 'code' in error && error.code === 'ENOENT';

export const isSameOrInside = (target: string, folder: string) =>
	target === folder || target.startsWith(folder + path.sep);

/**
 * Reads a JSON object from a file of the operator. The result names the reason for a file that
 * n8n must not use, so that the caller can log it.
 *
 * @param realLocalesDir The locales folder with its symlinks resolved.
 */
export async function readLocaleFile(
	file: string,
	realLocalesDir: string,
	maxSizeMb: number,
): Promise<LocaleFileResult> {
	let parsed: unknown;
	try {
		// A link in the locales folder must not make n8n serve a file from a different place.
		const realFile = await realpath(file);
		if (!isSameOrInside(realFile, realLocalesDir)) {
			return { status: 'skipped', reason: 'it is outside the locales folder' };
		}

		const stats = await stat(realFile);
		if (!stats.isFile()) return { status: 'skipped', reason: 'it is not a file' };
		if (stats.size > maxSizeMb * 1024 * 1024) {
			return { status: 'skipped', reason: `it is larger than ${maxSizeMb} MB` };
		}

		const text = await readFile(realFile, 'utf-8');
		// Some editors start a file with a byte order mark, which is not valid JSON.
		parsed = JSON.parse(text.startsWith('\uFEFF') ? text.slice(1) : text);
	} catch (error) {
		if (isFileNotFoundError(error)) return { status: 'missing' };

		return { status: 'skipped', reason: 'n8n could not read it', error };
	}

	if (!isRecord(parsed)) return { status: 'skipped', reason: 'it is not a JSON object' };

	return { status: 'ok', content: parsed };
}
