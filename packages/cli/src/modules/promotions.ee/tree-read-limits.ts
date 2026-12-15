import { BadRequestError } from '@n8n/errors';

/** The package import limits that a read of package files checks. */
export type TreeReadLimits = {
	maxEntries: number;
	maxEntryBytes: number;
	maxUncompressedBytes: number;
	maxPathLength: number;
};

/**
 * The package import limits, with the messages of `DirectoryPackageReader`. A message here also
 * names the path, so a person can find the file to repair on the branch.
 */
export function assertWithinLimits(
	entries: ReadonlyArray<{ path: string; size: number }>,
	limits: TreeReadLimits,
) {
	if (entries.length > limits.maxEntries) {
		throw new BadRequestError('Package contains too many entries');
	}
	let totalBytes = 0;
	for (const { path: entryPath, size } of entries) {
		if (entryPath.length > limits.maxPathLength) {
			throw new BadRequestError(
				`Package entry path "${entryPath}" exceeds the maximum allowed length`,
			);
		}
		if (size > limits.maxEntryBytes) {
			throw new BadRequestError(
				`Package entry "${entryPath}" exceeds the maximum allowed uncompressed size per entry`,
			);
		}
		totalBytes += size;
	}
	if (totalBytes > limits.maxUncompressedBytes) {
		throw new BadRequestError('Package exceeds the maximum allowed uncompressed size');
	}
}
