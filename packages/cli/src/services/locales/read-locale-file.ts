import { isContainedWithin } from '@n8n/backend-common';
import { isRecord } from '@n8n/utils/is-record';
import { readFile, realpath, stat } from 'node:fs/promises';

export type LocaleFileResult =
	| { status: 'ok'; content: Record<string, unknown> }
	| { status: 'missing' }
	| { status: 'skipped'; reason: string; error?: unknown };

export const isFileNotFoundError = (error: unknown) =>
	error instanceof Error && 'code' in error && error.code === 'ENOENT';

/**
 * Reads a JSON object from a translation file. The result names the reason for a file that
 * n8n must not use, so that the caller can log it.
 *
 * @param realRootDir The folder that must contain the file, with its symlinks resolved.
 */
export async function readLocaleFile(
	file: string,
	realRootDir: string,
	maxSizeMb: number,
): Promise<LocaleFileResult> {
	let parsed: unknown;
	try {
		// A link in the folder must not make n8n serve a file from a different place.
		const realFile = await realpath(file);
		if (!isContainedWithin(realRootDir, realFile)) {
			return { status: 'skipped', reason: 'its real path is outside its folder' };
		}

		const stats = await stat(realFile);
		if (!stats.isFile()) return { status: 'skipped', reason: 'it is not a file' };
		if (stats.size > maxSizeMb * 1024 * 1024) {
			return { status: 'skipped', reason: `it is larger than ${maxSizeMb} MB` };
		}

		parsed = JSON.parse(await readFile(realFile, 'utf-8'));
	} catch (error) {
		if (isFileNotFoundError(error)) return { status: 'missing' };

		return { status: 'skipped', reason: 'n8n could not read it', error };
	}

	if (!isRecord(parsed)) return { status: 'skipped', reason: 'it is not a JSON object' };

	return { status: 'ok', content: parsed };
}
