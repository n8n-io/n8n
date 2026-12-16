/**
 * Host-side helper for injecting workspace packages into a remote Daytona /
 * n8n-sandbox sandbox during local development.
 *
 * Local sandbox linking is opt-in via `N8N_INSTANCE_AI_SANDBOX_LINK_SDK=1`.
 * Release snapshots use the same packer for their full workspace dependency
 * closure. Runtime-created images use the registry-pinned `PACKAGE_JSON`.
 *
 * Why this exists: remote sandboxes have no line-of-sight to the dev's
 * monorepo. When a dev rebuilds the SDK or `n8n-workflow` locally, the
 * sandbox still runs whatever versions are on npm. This packs the workspace
 * packages into tarballs on the host so the sandbox can `npm install` them
 * post-creation and override the registry copies.
 *
 * `@n8n/workflow-sdk` is linked together with the workspace packages it needs
 * from master: packing only the SDK leaves npm's copies of the others in
 * place, which breaks when master is ahead of the registry under the same
 * version (e.g. `UserError` moving from `n8n-workflow` to `@n8n/errors`).
 * Other workspace dependencies keep their npm copies, to keep the link small.
 *
 * We use `pnpm pack` (not `npm pack`) because the workspace `package.json`
 * uses pnpm protocols (`workspace:*`, `catalog:`) that npm can't resolve;
 * pnpm rewrites those to concrete semver during packing.
 */

import { execFile } from 'node:child_process';
import { readFile, mkdtemp, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { getErrorMessage } from '@n8n/utils/errors/get-error-message';

import type { Logger } from '../logger';

const hostRequire = createRequire(__filename);
const execFileAsync = promisify(execFile);

const ENV_FLAG = 'N8N_INSTANCE_AI_SANDBOX_LINK_SDK';

/** The package whose workspace dependencies are linked into the sandbox with it. */
export const SANDBOX_LINK_ROOT_PACKAGE = '@n8n/workflow-sdk';

/**
 * Workspace packages installed into the sandbox when workspace linking is
 * enabled. Add a package here when the SDK breaks against its npm copy.
 */
export const SANDBOX_LINKED_WORKSPACE_PACKAGES: ReadonlySet<string> = new Set([
	'@n8n/utils',
	'@n8n/errors',
	'n8n-workflow',
	'@n8n/workflow-engine-check',
	SANDBOX_LINK_ROOT_PACKAGE,
]);

/** A workspace package found on the host. */
export interface HostWorkspacePackage {
	name: string;
	/** Absolute path of the package directory. */
	path: string;
}

export interface WorkspacePackageTarball {
	/** Raw tarball bytes, ready to upload to the sandbox. */
	tarball: Buffer;
	/** npm package name (e.g. `n8n-workflow`). */
	packageName: string;
	/** Version packed (post-rewrite). Useful for logs. */
	version: string;
	/** Basename of the packed archive (e.g. `n8n-workflow-sdk-0.11.2.tgz`). */
	filename: string;
	/** Absolute path of the packed package on the host. */
	packagePath: string;
}

type WorkspacePackagePacker = (
	logger: Logger,
	packageName: string,
	packagePath: string,
) => Promise<WorkspacePackageTarball | null>;

export function isLinkWorkspaceSdkEnabled(): boolean {
	const v = process.env[ENV_FLAG];
	return v === '1' || v === 'true';
}

const PACK_DESTINATION_ENV = 'N8N_PACK_DESTINATION';

/**
 * Runs `pnpm pack` into `destination`. On Windows, pnpm is a `.cmd` shim, which Node starts only
 * through `cmd.exe`. `cmd.exe` does not escape arguments and expands `%NAME%` even inside quotes,
 * so the command is a fixed string and the path comes from an environment variable, which
 * `cmd.exe` expands only once.
 */
async function runPnpmPack(packagePath: string, destination: string) {
	const options = { cwd: packagePath, maxBuffer: 16 * 1024 * 1024 };
	if (process.platform !== 'win32') {
		return await execFileAsync('pnpm', ['pack', '--pack-destination', destination], {
			...options,
			env: process.env,
		});
	}

	return await execFileAsync(`pnpm pack --pack-destination "%${PACK_DESTINATION_ENV}%"`, [], {
		...options,
		env: { ...process.env, [PACK_DESTINATION_ENV]: destination },
		shell: true,
	});
}

/**
 * Pack a host-resolved workspace package into a tarball using `pnpm pack`.
 */
export async function packWorkspacePackage(
	logger: Logger,
	packageName: string,
	packagePath: string | null = resolvePackagePath(packageName),
): Promise<WorkspacePackageTarball | null> {
	if (!packagePath) {
		logger.warn(`${packageName} could not be resolved on the host — skipping package pack`);
		return null;
	}

	// Sanity check: dist/ must exist, otherwise the tarball would ship stale
	// or empty bytes. Fail loudly so the dev knows they need to `pnpm build`.
	const distPath = path.join(packagePath, 'dist');
	try {
		await stat(distPath);
	} catch {
		logger.warn(
			`${packageName}/dist is missing — run \`pnpm build\` in ${packagePath} first. Skipping package pack.`,
		);
		return null;
	}

	const tmpDir = await mkdtemp(path.join(tmpdir(), 'n8n-workspace-pack-'));
	try {
		const { stdout } = await runPnpmPack(packagePath, tmpDir);

		const filename = parsePackFilename(stdout);
		if (!filename) {
			throw new Error(`pnpm pack produced no tarball — stdout:\n${stdout}`);
		}
		const tarballPath = path.join(tmpDir, filename);
		const tarball = await readFile(tarballPath);
		const version = parseVersionFromFilename(filename);

		logger.info('Packed workspace package for sandbox link', {
			package: packageName,
			version,
			bytes: tarball.byteLength,
			packagePath,
		});

		return { tarball, packageName, version, filename, packagePath };
	} finally {
		await rm(tmpDir, { recursive: true, force: true });
	}
}

/**
 * Pack workspace packages linked into the sandbox when the feature flag is on.
 *
 * Returns `null` when linking is disabled. Throws when linking is enabled but
 * any required package could not be packed.
 */
export async function packSandboxLinkedWorkspacePackages(
	logger: Logger,
): Promise<WorkspacePackageTarball[] | null> {
	if (!isLinkWorkspaceSdkEnabled()) return null;

	const rootPath = resolvePackagePath(SANDBOX_LINK_ROOT_PACKAGE);
	if (!rootPath) {
		throw new Error(
			`${ENV_FLAG} is enabled, but ${SANDBOX_LINK_ROOT_PACKAGE} could not be resolved on the host. Unset ${ENV_FLAG}.`,
		);
	}

	let linkedPackages: HostWorkspacePackage[];
	try {
		linkedPackages = await findLinkedWorkspacePackages(SANDBOX_LINK_ROOT_PACKAGE, rootPath);
	} catch (error) {
		throw new Error(`${ENV_FLAG} is enabled, but ${getErrorMessage(error)}`, { cause: error });
	}

	const packed: WorkspacePackageTarball[] = [];
	for (const pkg of linkedPackages) {
		const tarball = await packWorkspacePackage(logger, pkg.name, pkg.path);
		if (!tarball) {
			throw new Error(
				`${ENV_FLAG} is enabled, but ${pkg.name} could not be packed. Run \`pnpm build\` in ${pkg.path}, or unset ${ENV_FLAG}.`,
			);
		}
		packed.push(tarball);
	}

	return packed;
}

/** Pack the SDK and its complete runtime workspace dependency closure. */
export async function packSnapshotWorkspacePackages(
	logger: Logger,
): Promise<WorkspacePackageTarball[]> {
	const rootPath = resolvePackagePath(SANDBOX_LINK_ROOT_PACKAGE);
	if (!rootPath) {
		throw new Error(`${SANDBOX_LINK_ROOT_PACKAGE} could not be resolved on the host`);
	}

	const packages = await findLinkedWorkspacePackages(SANDBOX_LINK_ROOT_PACKAGE, rootPath, null);
	return await packWorkspacePackageList(logger, packages);
}

export async function packWorkspacePackageList(
	logger: Logger,
	packages: readonly HostWorkspacePackage[],
	packPackage: WorkspacePackagePacker = packWorkspacePackage,
): Promise<WorkspacePackageTarball[]> {
	const packed: WorkspacePackageTarball[] = [];
	for (const pkg of packages) {
		const tarball = await packPackage(logger, pkg.name, pkg.path);
		if (!tarball) {
			throw new Error(
				`${pkg.name} could not be packed. Build the workflow SDK dependency graph first.`,
			);
		}
		packed.push(tarball);
	}

	return packed;
}

/**
 * The root package and the packages in `linked` that it depends on at runtime,
 * directly or through other linked packages. Each dependency resolves from the
 * package that depends on it, because pnpm links only direct dependencies into
 * a package's `node_modules`. Dependencies come before their dependents.
 */
export async function findLinkedWorkspacePackages(
	rootName: string,
	rootPath: string,
	linked: ReadonlySet<string> | null = SANDBOX_LINKED_WORKSPACE_PACKAGES,
): Promise<HostWorkspacePackage[]> {
	const found: HostWorkspacePackage[] = [];
	const visited = new Set<string>();

	async function visit(name: string, packagePath: string): Promise<void> {
		if (visited.has(name)) return;
		visited.add(name);

		const manifest: unknown = JSON.parse(
			await readFile(path.join(packagePath, 'package.json'), 'utf8'),
		);
		const dependencies =
			typeof manifest === 'object' && manifest !== null && 'dependencies' in manifest
				? manifest.dependencies
				: undefined;
		if (typeof dependencies === 'object' && dependencies !== null) {
			const packageRequire = createRequire(path.join(packagePath, 'package.json'));
			for (const [dependency, range] of Object.entries(dependencies)) {
				if (typeof range !== 'string' || !range.startsWith('workspace:')) continue;
				if (linked && !linked.has(dependency)) continue;
				const dependencyPath = resolvePackagePath(dependency, packageRequire);
				if (!dependencyPath) {
					throw new Error(
						`${dependency} (a dependency of ${name}) could not be resolved on the host. Run \`pnpm install\`.`,
					);
				}
				await visit(dependency, dependencyPath);
			}
		}

		found.push({ name, path: packagePath });
	}

	await visit(rootName, rootPath);
	return found;
}

function resolvePackagePath(
	name: string,
	fromRequire: NodeJS.Require = hostRequire,
): string | null {
	try {
		return path.dirname(fromRequire.resolve(`${name}/package.json`));
	} catch {
		// Packages that omit a `package.json` export still live under node_modules.
		for (const base of fromRequire.resolve.paths(name) ?? []) {
			const candidate = path.join(base, name, 'package.json');
			try {
				fromRequire(candidate);
				return path.dirname(candidate);
			} catch {
				// keep looking
			}
		}
		return null;
	}
}

/**
 * `pnpm pack` writes human-readable output; the tarball path is the last
 * `.tgz` filename it prints. Scrape it out in a forgiving way so minor
 * pnpm format changes don't break us.
 */
function parsePackFilename(stdout: string): string | null {
	const match = stdout.match(/([^\s/\\]+\.tgz)/g);
	return match ? match[match.length - 1] : null;
}

function parseVersionFromFilename(filename: string): string {
	const match = filename.match(/-(\d[^/]*)\.tgz$/);
	return match ? match[1] : 'unknown';
}
