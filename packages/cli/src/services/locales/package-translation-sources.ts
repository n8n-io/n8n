import { isContainedWithin } from '@n8n/backend-common';
import { CustomDirectoryLoader, PackageDirectoryLoader } from 'n8n-core';
import type { NodeLoader } from 'n8n-workflow';
import path from 'node:path';

const DIST_FOLDER = 'dist';

/** A node package that can ship translation files, and the types that it declares. */
export type PackageTranslationSource = {
	/** Prefix of the node types of the package: the package name, or `CUSTOM`. */
	packageName: string;
	/** The `dist` folder of the package. Its `translations` folder holds the files. */
	distDir: string;
	/** Node names without the package name. */
	nodeNames: Set<string>;
	credentialNames: Set<string>;
};

/** Returns the closest `dist` folder above a file, if the file has one. */
function closestDistDir(file: string): string | undefined {
	const segments = path.dirname(file).split(path.sep);
	const index = segments.lastIndexOf(DIST_FOLDER);

	return index === -1 ? undefined : segments.slice(0, index + 1).join(path.sep);
}

/**
 * A custom folder can hold more than one package, and the loader keeps no package boundary. So
 * all files that share one `dist` folder are one package.
 */
function getCustomFolderSources(loader: CustomDirectoryLoader): PackageTranslationSource[] {
	const sources = new Map<string, PackageTranslationSource>();

	const getSource = (sourcePath: string) => {
		const distDir = closestDistDir(loader.resolveSourcePath(sourcePath));
		if (distDir === undefined || !isContainedWithin(loader.directory, distDir)) return undefined;

		let source = sources.get(distDir);
		if (!source) {
			const { packageName } = loader;
			source = { packageName, distDir, nodeNames: new Set(), credentialNames: new Set() };
			sources.set(distDir, source);
		}
		return source;
	};

	for (const [name, { sourcePath }] of Object.entries(loader.known.nodes)) {
		getSource(sourcePath)?.nodeNames.add(name);
	}
	for (const [name, { sourcePath }] of Object.entries(loader.known.credentials)) {
		getSource(sourcePath)?.credentialNames.add(name);
	}

	// Sort, so that each main instance gets the same result.
	return [...sources.values()].sort((a, b) => a.distDir.localeCompare(b.distDir));
}

/**
 * Returns each loaded node package with the types that it declares. n8n applies a translation
 * of a package only to these types, so a package cannot change the text of a different package.
 */
export function getPackageTranslationSources(
	loaders: Record<string, NodeLoader>,
): PackageTranslationSource[] {
	return Object.values(loaders).flatMap((loader) => {
		if (loader instanceof CustomDirectoryLoader) return getCustomFolderSources(loader);
		if (!(loader instanceof PackageDirectoryLoader)) return [];

		return [
			{
				packageName: loader.packageName,
				distDir: path.join(loader.directory, DIST_FOLDER),
				nodeNames: new Set(Object.keys(loader.known.nodes)),
				credentialNames: new Set(Object.keys(loader.known.credentials)),
			},
		];
	});
}
