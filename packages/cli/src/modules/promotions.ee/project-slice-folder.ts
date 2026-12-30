import { BadRequestError } from '@n8n/errors';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { MANIFEST_FILE } from '@/modules/n8n-packages';

import { isInProjectSlice } from './base-branch-files';
import { assertWithinLimits, type TreeReadLimits } from './tree-read-limits';

/**
 * Reads the slice of a project from a package folder on disk, keyed by its path in the package.
 * It checks the import limits on the slice, as a read of the slice at a commit does. It leaves out
 * `manifest.json`, which a promotion does not commit.
 */
export async function readProjectSliceFolder(
	packageFolder: string,
	projectId: string,
	limits: TreeReadLimits,
): Promise<Map<string, Buffer>> {
	const entries: Array<{ path: string; size: number }> = [];
	for (const entry of await readdir(packageFolder, { recursive: true, withFileTypes: true })) {
		if (entry.isDirectory()) continue;
		const absolutePath = path.join(entry.parentPath, entry.name);
		const entryPath = path.relative(packageFolder, absolutePath).split(path.sep).join('/');
		// The commit step removes the manifest of the export, so the slice of the commit has none.
		if (entryPath === MANIFEST_FILE || !isInProjectSlice(entryPath, projectId)) continue;
		// A commit of this folder holds only regular files, as the read at a commit requires.
		if (!entry.isFile()) {
			throw new BadRequestError(`Package contains a disallowed entry type for "${entryPath}"`);
		}
		entries.push({ path: entryPath, size: (await stat(absolutePath)).size });
	}
	assertWithinLimits(entries, limits);

	const files = new Map<string, Buffer>();
	for (const { path: entryPath } of entries) {
		files.set(entryPath, await readFile(path.join(packageFolder, entryPath)));
	}
	return files;
}
