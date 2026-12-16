import { BadRequestError } from '@n8n/errors';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { credentialIdsOfOtherProjects, isInProjectSlice } from './base-branch-files';
import { PACKAGE_SUBFOLDER } from './constants';
import type { SliceOutside } from './derived-package';
import { assertWithinLimits, type TreeReadLimits } from './tree-read-limits';

/**
 * Reads the slice of a project from a package folder on disk, keyed by its path in the package.
 * It checks the import limits on the slice, as a read of the slice at a commit does. It also
 * names the credentials that the folder holds for other projects, which the slice leaves out.
 */
export async function readProjectSliceFolder(
	packageFolder: string,
	projectId: string,
	limits: TreeReadLimits,
): Promise<{ files: Map<string, Buffer>; outside: SliceOutside }> {
	const entries: Array<{ path: string; size: number }> = [];
	const otherPaths: string[] = [];
	for (const entry of await readdir(packageFolder, { recursive: true, withFileTypes: true })) {
		if (entry.isDirectory()) continue;
		const absolutePath = path.join(entry.parentPath, entry.name);
		const entryPath = path.relative(packageFolder, absolutePath).split(path.sep).join('/');
		if (!isInProjectSlice(entryPath, projectId)) {
			if (entry.isFile()) otherPaths.push(`${PACKAGE_SUBFOLDER}/${entryPath}`);
			continue;
		}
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
	return {
		files,
		outside: {
			credentialIds: credentialIdsOfOtherProjects(otherPaths, {
				exportRoot: PACKAGE_SUBFOLDER,
				projectId,
			}),
		},
	};
}
