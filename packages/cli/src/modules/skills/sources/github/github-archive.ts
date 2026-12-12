import {
	AGENT_SKILL_REFERENCE_CONTENT_MAX_LENGTH,
	AGENT_SKILL_REFERENCE_MAX_COUNT,
	AGENT_SKILL_REFERENCES_TOTAL_MAX_LENGTH,
} from '@n8n/api-types';
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { entries as readTarEntries } from 'tar';

import { isInside, SKILL_FILE, type SkillFileSelectionLimits } from './skill-discovery';
import { SkillSourceReadError } from '../../errors/skill-source-read.error';

export type ArchiveLimits = {
	/** Compressed bytes of the whole repository. Files outside the folder count here too. */
	maxDownloadBytes: number;
	/** Files and folders under the folder of the link. */
	maxEntries: number;
	/** Uncompressed bytes under the folder of the link. */
	maxUncompressedBytes: number;
	/** File bytes that one archive keeps. */
	maxRetainedBytes: number;
	/** Raw byte limit before decoding a file. Larger files keep only their paths. */
	maxFileBytes: number;
};

export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = {
	maxDownloadBytes: 512 * 1024 * 1024,
	maxEntries: 50_000,
	maxUncompressedBytes: 200 * 1024 * 1024,
	maxRetainedBytes: 20 * 1024 * 1024,
	// One UTF-16 code unit can use up to three bytes in UTF-8.
	maxFileBytes: 3 * AGENT_SKILL_REFERENCE_CONTENT_MAX_LENGTH,
};

/** The limits for the choice of the files that a reader keeps. Sizes are bytes before decoding. */
export function fileSelectionLimits(limits: ArchiveLimits): SkillFileSelectionLimits {
	return {
		maxFiles: AGENT_SKILL_REFERENCE_MAX_COUNT,
		// A skill stores this many characters, and one character can use three bytes. The rest
		// is room for a file that the size check of one file leaves out after the read.
		maxSkillBytes: 4 * AGENT_SKILL_REFERENCES_TOTAL_MAX_LENGTH,
		maxTotalBytes: limits.maxRetainedBytes,
		maxFileBytes: limits.maxFileBytes,
	};
}

/**
 * The files of a repository folder at one commit. Every file keeps its path, so the picker can
 * list the files that an import skips. Read the file bytes before deciding how to store them.
 */
export type RepositoryArchive = {
	paths: string[];
	files: Map<string, Buffer>;
	/** Oversized files. Keep a SHA-256 hash only for SKILL.md. */
	oversized: Map<string, string | null>;
	/** Skill folders that lost supporting files only because other skills filled `maxRetainedBytes`. */
	starvedFolders?: ReadonlySet<string>;
};

/** About the bytes that an archive holds in memory, for the cache budget. */
export function archiveSize(archive: RepositoryArchive): number {
	let bytes = 0;
	for (const path of archive.paths) bytes += path.length;
	for (const file of archive.files.values()) bytes += file.length;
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
	options: {
		root?: string;
		signal?: AbortSignal;
		limits?: ArchiveLimits;
		/** The files whose bytes the archive keeps. Every other file keeps its path only. */
		keep?: (path: string) => boolean;
		/**
		 * What happens when the kept files pass `maxRetainedBytes`. `fail` rejects. `paths`
		 * drops every file, reads on for the paths, and sets `overflowed`.
		 */
		onRetainedOverflow?: 'fail' | 'paths';
	} = {},
): Promise<RepositoryArchive & { overflowed: boolean; sizes: Map<string, number> }> {
	const {
		root = '',
		signal,
		limits = DEFAULT_ARCHIVE_LIMITS,
		keep = () => true,
		onRetainedOverflow = 'fail',
	} = options;
	let overflowed = false;
	const paths: string[] = [];
	// The size of every file, so the caller can choose the files of a second read.
	const sizes = new Map<string, number>();
	const files = new Map<string, Buffer>();
	const oversized = new Map<string, string | null>();
	let downloaded = 0;
	let entries = 0;
	let bytes = 0;
	let retainedBytes = 0;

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
		for await (const entry of readTarEntries(boundedSource(), {
			strict: true,
			maxDecompressionRatio: Infinity,
		})) {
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
			sizes.set(path, entry.size);
			if (overflowed || !keep(path)) {
				continue;
			}
			if (entry.size > limits.maxFileBytes) {
				if (path.split('/').at(-1) !== SKILL_FILE) {
					oversized.set(path, null);
					continue;
				}
				const hash = createHash('sha256');
				for await (const chunk of entry.body) {
					hash.update(chunk);
				}
				if (!overflowed) oversized.set(path, hash.digest('hex'));
				continue;
			}
			retainedBytes += entry.size;
			if (retainedBytes > limits.maxRetainedBytes) {
				if (onRetainedOverflow === 'fail') throw archiveTooLarge(root);
				overflowed = true;
				files.clear();
				oversized.clear();
				continue;
			}
			const content = Buffer.from(await entry.bytes());
			if (!overflowed) files.set(path, content);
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

	return { paths, files, oversized, overflowed, sizes };
}

/** `repo-<sha>/skills/a/SKILL.md` to `skills/a/SKILL.md`. Undefined for the top folder. */
function withoutTopFolder(path: string): string | undefined {
	const slash = path.indexOf('/');
	// A tarball names a folder with a slash at the end.
	const rest = slash === -1 ? '' : path.slice(slash + 1).replace(/\/$/, '');
	return rest === '' ? undefined : rest;
}
