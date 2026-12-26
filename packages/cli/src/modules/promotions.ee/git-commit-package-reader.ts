import { BadRequestError } from '@n8n/errors';

import type { PackageFileSource } from '@/modules/n8n-packages';
import type { PackageReader } from '@/modules/n8n-packages/io/package-reader';
import type { PackageManifest } from '@/modules/n8n-packages/spec/manifest.schema';

/**
 * The files of one commit, as `readTreeAtCommit` returns them. Git already checked the paths
 * and the size limits, so the source only looks files up.
 */
export function commitFileSource(files: ReadonlyMap<string, Buffer>): PackageFileSource {
	return {
		listEntries: async () => [...files.keys()],
		readFile: async (entryPath) => {
			const content = files.get(entryPath);
			if (!content) throw new BadRequestError(`Package does not contain entry: ${entryPath}`);
			return content;
		},
	};
}

/**
 * Reads a package from the files of one commit for the importer. The manifest is the one that
 * the caller derived from the files, never the committed `manifest.json`, so the importer reads
 * what the preview shows.
 */
export class GitCommitPackageReader implements PackageReader {
	private readonly source: PackageFileSource;

	constructor(
		files: ReadonlyMap<string, Buffer>,
		private readonly manifest: PackageManifest,
	) {
		this.source = commitFileSource(files);
	}

	async listEntries(): Promise<string[]> {
		return await this.source.listEntries();
	}

	async readFile(entryPath: string): Promise<Buffer> {
		return await this.source.readFile(entryPath);
	}

	async readManifest(): Promise<PackageManifest> {
		return this.manifest;
	}
}
