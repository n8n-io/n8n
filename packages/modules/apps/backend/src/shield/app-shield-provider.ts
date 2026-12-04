import type { AppShieldFinding } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

import type { AppFiles } from '../storage/app-version-stores';

/** One package from the lockfile of an app version. */
export type LockedDependency = {
	name: string;
	version: string;
	/** Only the build uses the package. */
	dev: boolean;
	/** `package.json` lists the package. Other packages are installed because a dependency needs them. */
	direct: boolean;
	/** The path of the entry in `package-lock.json`, for example `node_modules/lodash`. */
	lockPath: string;
};

/**
 * What a provider gets for one app version: the source files and the locked dependencies.
 * Bindings, credentials and data stay out, because providers can be outside services.
 */
export type AppShieldScanInput = {
	appId: string;
	versionId: string;
	files: AppFiles;
	dependencies: LockedDependency[];
};

/** What a security check returns for one app version. */
export type AppShieldScanResult = {
	findings: AppShieldFinding[];
	/** The tools that checked the version. A passing check has no findings to name them. */
	tools?: string[];
};

/** A security check that n8n runs before it publishes an app version. */
export abstract class AppShieldProvider {
	/** The name an admin uses in `N8N_APPS_SHIELD_PROVIDERS`. */
	abstract readonly name: string;

	/**
	 * Returns the findings for one app version. Throw when the check cannot finish:
	 * n8n then blocks the publish. Stop work when `signal` aborts.
	 */
	abstract scan(input: AppShieldScanInput, signal: AbortSignal): Promise<AppShieldScanResult>;
}

const NODE_MODULES = 'node_modules/';

/**
 * Reads the packages of a lockfile v3. The build already rejects other lockfiles,
 * so an invalid file gives no dependencies here.
 */
export function parseLockedDependencies(files: AppFiles): LockedDependency[] {
	let lockfile: unknown;
	try {
		lockfile = JSON.parse(files.get('package-lock.json')?.toString('utf8') ?? 'null');
	} catch {
		return [];
	}
	if (!isRecord(lockfile) || !isRecord(lockfile.packages)) return [];

	const root = lockfile.packages[''];
	const directNames = new Set(
		isRecord(root)
			? [root.dependencies, root.devDependencies].flatMap((deps) =>
					isRecord(deps) ? Object.keys(deps) : [],
				)
			: [],
	);

	const dependencies: LockedDependency[] = [];
	for (const [lockPath, entry] of Object.entries(lockfile.packages)) {
		const index = lockPath.lastIndexOf(NODE_MODULES);
		if (index === -1 || !isRecord(entry) || typeof entry.version !== 'string') continue;
		if (entry.link === true) continue;
		// The name follows the last `node_modules/`, so scoped and nested packages both work.
		const name = lockPath.slice(index + NODE_MODULES.length);
		dependencies.push({
			name,
			version: entry.version,
			dev: entry.dev === true,
			// npm also hoists packages that a dependency needs, so check the root entry, not the path.
			direct: index === 0 && directNames.has(name),
			lockPath,
		});
	}
	return dependencies;
}
