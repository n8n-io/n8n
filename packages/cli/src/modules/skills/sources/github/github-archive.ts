import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { entries as readTarEntries } from 'tar';

import { isInside } from './skill-discovery';
import { SkillSourceReadError } from '../../errors/skill-source-read.error';

export type ArchiveLimits = {
	/** Compressed bytes of the whole repository. Files outside the folder count here too. */
	maxDownloadBytes: number;
	/** Files and folders under the folder of the link. */
	maxEntries: number;
	/** Uncompressed bytes under the folder of the link. */
	maxUncompressedBytes: number;
	/** Text that one archive keeps, over all its files. */
	maxTextBytes: number;
	/** A larger file keeps its path, without its text. */
	maxTextFileBytes: number;
};

export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = {
	maxDownloadBytes: 512 * 1024 * 1024,
	maxEntries: 50_000,
	maxUncompressedBytes: 200 * 1024 * 1024,
	maxTextBytes: 20 * 1024 * 1024,
	maxTextFileBytes: 1024 * 1024,
};

/**
 * The files of a repository folder at one commit. Every file keeps its path, so the picker can
 * list the files that an import skips. Only the files that can become skill content keep their
 * text: SKILL.md files and markdown under a `references` folder.
 */
export type RepositoryArchive = {
	paths: string[];
	text: Map<string, string>;
	/** SHA-256 hashes for files over the size limit. Null means the reader did not fetch the file. */
	oversized: Map<string, string | null>;
};

/** About the bytes that an archive holds in memory, for the cache budget. */
export function archiveSize(archive: RepositoryArchive): number {
	let bytes = 0;
	for (const path of archive.paths) bytes += path.length;
	for (const text of archive.text.values()) bytes += text.length;
	for (const hash of archive.oversized.values()) bytes += hash?.length ?? 0;
	return bytes;
}

export function archiveTooLarge(root: string): SkillSourceReadError {
	return new SkillSourceReadError(
		'archive_too_large',
		root === ''
			? 'The repository is too large for n8n to read. Link to the folder of the skills.'
			: 'The folder is too large for n8n to read. Link to a smaller folder.',
	);
}

/**
 * Reads a GitHub tarball (`codeload.github.com/<owner>/<repo>/tar.gz/<sha>`) as it streams in.
 * GitHub puts every file under one folder named after the repository and the commit. The paths
 * here leave it out. Only the entries under `root` are kept, and only they count toward the
 * entry and size limits. Links, folders and other entries that are not files are left out.
 */
export async function readRepositoryArchive(
	source: Readable,
	options: { root?: string; signal?: AbortSignal; limits?: ArchiveLimits } = {},
): Promise<RepositoryArchive> {
	const { root = '', signal, limits = DEFAULT_ARCHIVE_LIMITS } = options;
	const paths: string[] = [];
	const text = new Map<string, string>();
	const oversized = new Map<string, string>();
	let downloaded = 0;
	let entries = 0;
	let bytes = 0;
	let textBytes = 0;

	const abortError = () =>
		new SkillSourceReadError('unreachable', 'GitHub took too long to send the files.');

	if (signal?.aborted) {
		source.destroy();
		throw abortError();
	}

	const onAbort = () => source.destroy(abortError());
	signal?.addEventListener('abort', onAbort, { once: true });

	async function* boundedSource(): AsyncGenerator<Uint8Array> {
		try {
			for await (const rawChunk of source) {
				if (signal?.aborted) throw abortError();
				const chunk =
					rawChunk instanceof Uint8Array
						? rawChunk
						: Buffer.from(typeof rawChunk === 'string' ? rawChunk : String(rawChunk));
				downloaded += chunk.length;
				if (downloaded > limits.maxDownloadBytes) {
					throw new SkillSourceReadError(
						'archive_too_large',
						'The repository is too large for n8n to download.',
					);
				}
				yield chunk;
			}
		} catch (error) {
			if (error instanceof SkillSourceReadError) throw error;
			if (signal?.aborted) throw abortError();
			throw new SkillSourceReadError(
				'unreachable',
				'n8n could not download the files from GitHub.',
				{
					cause: error,
				},
			);
		}
	}

	try {
		for await (const entry of readTarEntries(boundedSource(), { strict: true })) {
			if (signal?.aborted) throw abortError();
			const path = withoutTopFolder(entry.path);
			if (path === undefined || !isInside(path, root)) {
				continue;
			}
			entries += 1;
			bytes += entry.size;
			if (entries > limits.maxEntries || bytes > limits.maxUncompressedBytes) {
				throw archiveTooLarge(root);
			}
			if (entry.type !== 'File') {
				continue;
			}
			paths.push(path);
			if (!keepsText(path)) continue;
			if (entry.size > limits.maxTextFileBytes) {
				const hash = createHash('sha256');
				for await (const chunk of entry.body) {
					hash.update(chunk);
				}
				oversized.set(path, hash.digest('hex'));
				continue;
			}
			textBytes += entry.size;
			if (textBytes > limits.maxTextBytes) throw archiveTooLarge(root);
			text.set(path, Buffer.from(await entry.bytes()).toString('utf8'));
		}
	} catch (error) {
		if (error instanceof SkillSourceReadError) throw error;
		if (signal?.aborted) throw abortError();
		throw new SkillSourceReadError('unreachable', 'GitHub sent an archive that n8n cannot read.', {
			cause: error,
		});
	} finally {
		signal?.removeEventListener('abort', onAbort);
		source.destroy();
	}

	return { paths, text, oversized };
}

/** `repo-<sha>/skills/a/SKILL.md` to `skills/a/SKILL.md`. Undefined for the top folder. */
function withoutTopFolder(path: string): string | undefined {
	const slash = path.indexOf('/');
	// A tarball names a folder with a slash at the end.
	const rest = slash === -1 ? '' : path.slice(slash + 1).replace(/\/$/, '');
	return rest === '' ? undefined : rest;
}

export function keepsText(path: string): boolean {
	const segments = path.split('/');
	const name = segments.at(-1) ?? '';
	if (name === 'SKILL.md') return true;
	return segments.includes('references') && /\.(md|markdown)$/i.test(name);
}
