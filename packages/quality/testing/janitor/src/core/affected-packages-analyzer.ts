/**
 * Given a list of changed files, returns the workspace packages affected —
 * the package containing each file, plus everything transitively downstream.
 * Pure-Node (no git); designed to be invoked once per CI run and passed to
 * test jobs as filter args.
 */

import { globSync } from 'glob';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse as parseYaml } from 'yaml';

import { matchesGlobalTrigger } from './global-triggers.js';
import { LOCKFILE } from './read-lockfile-impact.js';
import { findWorkspaceRoot, toPosix } from './path-utils.js';

function parseJsonFile<T>(path: string): T {
	try {
		return JSON.parse(readFileSync(path, 'utf-8')) as T;
	} catch (cause) {
		throw new Error(`Failed to parse ${path}: ${(cause as Error).message}`);
	}
}

/**
 * Strip line and block comments from JSONC, skipping anything inside string
 * literals. turbo.json is JSONC (turborepo allows comments); a plain
 * `JSON.parse` throws on it. Trailing commas are not stripped — turbo.json
 * doesn't use them.
 */
export function stripJsonComments(text: string): string {
	let out = '';
	let inString = false;
	let quote = '';
	let inLineComment = false;
	let inBlockComment = false;

	for (let i = 0; i < text.length; i++) {
		const char = text[i];
		const next = text[i + 1];

		if (inLineComment) {
			if (char === '\n') {
				inLineComment = false;
				out += char;
			}
			continue;
		}
		if (inBlockComment) {
			if (char === '*' && next === '/') {
				inBlockComment = false;
				i++;
			}
			continue;
		}
		if (inString) {
			out += char;
			if (char === '\\') {
				out += next ?? '';
				i++;
			} else if (char === quote) {
				inString = false;
			}
			continue;
		}
		if (char === '"' || char === "'") {
			inString = true;
			quote = char;
			out += char;
			continue;
		}
		if (char === '/' && next === '/') {
			inLineComment = true;
			i++;
			continue;
		}
		if (char === '/' && next === '*') {
			inBlockComment = true;
			i++;
			continue;
		}
		out += char;
	}
	return out;
}

export function parseJsoncFile<T>(path: string): T {
	try {
		return JSON.parse(stripJsonComments(readFileSync(path, 'utf-8'))) as T;
	} catch (cause) {
		throw new Error(`Failed to parse ${path}: ${(cause as Error).message}`);
	}
}

export { findWorkspaceRoot } from './path-utils.js';

interface WorkspacePackage {
	name: string;
	dir: string;
	workspaceDeps: string[];
	runtimeDeps: string[];
}

/** Optional `janitor` block in a workspace package.json. */
interface JanitorPackageConfig {
	/** Workspace deps whose changes never affect this package's tests, e.g. a served asset bundle. */
	ignoreDepsForScoping?: unknown;
}

export interface AnalyzeOptions {
	rootDir?: string;
	/** Repo-root-relative, forward slashes. `null` = no signal → all packages. */
	changedFiles: string[] | null;
	/** Packages whose resolved dependencies changed in pnpm-lock.yaml. With it, a
	 *  lockfile change affects only these packages; without it, every package. */
	lockfileImpactedPackages?: string[] | null;
}

function loadWorkspacePackages(rootDir: string): WorkspacePackage[] {
	const wsFile = join(rootDir, 'pnpm-workspace.yaml');
	if (!existsSync(wsFile)) throw new Error(`pnpm-workspace.yaml not found at ${wsFile}`);
	const patterns =
		(parseYaml(readFileSync(wsFile, 'utf-8')) as { packages?: string[] } | null)?.packages ?? [];

	const dirs = new Set<string>();
	for (const pattern of patterns) {
		for (const pkgJson of globSync(`${pattern}/package.json`, {
			cwd: rootDir,
			ignore: '**/node_modules/**',
		})) {
			dirs.add(toPosix(pkgJson.replace(/\/package\.json$/, '')));
		}
	}

	const known = new Set<string>();
	const pkgs: Array<{ dir: string; pkg: Record<string, unknown> }> = [];
	for (const dir of dirs) {
		const pkg = parseJsonFile<Record<string, unknown>>(join(rootDir, dir, 'package.json'));
		if (typeof pkg.name !== 'string') continue;
		known.add(pkg.name);
		pkgs.push({ dir, pkg });
	}

	return pkgs.map(({ dir, pkg }) => ({
		name: pkg.name as string,
		dir,
		workspaceDeps: collectWorkspaceDeps(pkg, known),
		runtimeDeps: Object.keys(pkg.dependencies ?? {}),
	}));
}

/**
 * Read `janitor.ignoreDepsForScoping`. A malformed list or a name that is not a
 * declared workspace dep would silently keep the edge and re-widen CI, so it
 * throws instead of falling back.
 */
function readIgnoredDeps(pkg: Record<string, unknown>, workspaceDeps: Set<string>): Set<string> {
	const config = pkg.janitor as JanitorPackageConfig | undefined;
	const list = config?.ignoreDepsForScoping;
	if (list === undefined) return new Set();

	const where = `janitor.ignoreDepsForScoping in package "${String(pkg.name)}"`;
	if (!Array.isArray(list) || !list.every((name): name is string => typeof name === 'string')) {
		throw new Error(`${where} must be an array of package names`);
	}
	const unknown = list.filter((name) => !workspaceDeps.has(name));
	if (unknown.length > 0) {
		throw new Error(`${where} names non-workspace-dependencies: ${unknown.join(', ')}`);
	}
	return new Set(list);
}

function collectWorkspaceDeps(pkg: Record<string, unknown>, known: Set<string>): string[] {
	const deps = new Set<string>();
	for (const field of ['dependencies', 'devDependencies'] as const) {
		const block = pkg[field];
		if (!block || typeof block !== 'object') continue;
		for (const name of Object.keys(block)) {
			if (known.has(name)) deps.add(name);
		}
	}
	for (const name of readIgnoredDeps(pkg, deps)) deps.delete(name);
	return [...deps];
}

interface TurboBinding {
	packageName: string;
	pathPrefix: string;
}

function loadTurboExtraInputs(rootDir: string, packages: WorkspacePackage[]): TurboBinding[] {
	const turboFile = join(rootDir, 'turbo.json');
	if (!existsSync(turboFile)) return [];
	const parsed = parseJsoncFile<{ tasks?: Record<string, { inputs?: string[] }> }>(turboFile);

	const bindings: TurboBinding[] = [];
	for (const [taskId, task] of Object.entries(parsed.tasks ?? {})) {
		const hashIdx = taskId.indexOf('#');
		if (hashIdx === -1) continue;
		const packageName = taskId.slice(0, hashIdx);
		const ownerPkg = packages.find((p) => p.name === packageName);
		if (!ownerPkg) continue;
		for (const input of task.inputs ?? []) {
			if (!input.startsWith('../')) continue;
			const repoRelative = toPosix(relative(rootDir, join(rootDir, ownerPkg.dir, input)));
			// Strip glob suffixes to get a directory prefix we can prefix-match
			// changed files against. The two branches cover:
			//   `/?**/...`  — recursive globs (e.g. `../cli/src/**/*.yml`)
			//   `/*foo`     — single-segment globs (e.g. `../cli/src/*.ts`)
			// After stripping, e.g. `packages/cli/src/public-api/v1/**/*.yml`
			// becomes `packages/cli/src/public-api/v1`.
			const pathPrefix = repoRelative.replace(/\/?\*\*.*$|\/\*[^/]*$/g, '');
			bindings.push({ packageName, pathPrefix });
		}
	}
	return bindings;
}

/** Packages that own a changed file, directly or through a turbo extra input. */
function changedPackages(rootDir: string, packages: WorkspacePackage[], changedFiles: string[]) {
	const owners = new Set<string>();
	for (const file of changedFiles) {
		const owner = packages.find((p) => file === p.dir || file.startsWith(`${p.dir}/`));
		if (owner) owners.add(owner.name);
	}

	const extraInputConsumers = new Set<string>();
	for (const { packageName, pathPrefix } of loadTurboExtraInputs(rootDir, packages)) {
		if (changedFiles.some((f) => f === pathPrefix || f.startsWith(`${pathPrefix}/`))) {
			extraInputConsumers.add(packageName);
		}
	}
	const dependents = mapDependents(packages);
	const mcpApps = packages.find((pkg) => pkg.name === '@n8n/mcp-apps');
	if (
		mcpApps &&
		!owners.has(mcpApps.name) &&
		!extraInputConsumers.has(mcpApps.name) &&
		!mcpApps.runtimeDeps.includes('@n8n/design-system') &&
		!changedFiles.some((file) => file === LOCKFILE || file.endsWith('/package.json'))
	) {
		const reached = withDependents([...owners, ...extraInputConsumers], dependents);
		const inputs = mcpApps.workspaceDeps.filter((dep) => reached.has(dep));
		if (inputs.length === 1 && inputs[0] === '@n8n/design-system') {
			const consumers = dependents.get(mcpApps.name) ?? [];
			dependents.set(
				mcpApps.name,
				consumers.filter((name) => name !== 'n8n'),
			);
		}
	}
	return { owners, extraInputConsumers, dependents };
}

function mapDependents(packages: WorkspacePackage[]): Map<string, string[]> {
	const dependents = new Map<string, string[]>();
	for (const pkg of packages) {
		for (const dep of pkg.workspaceDeps) {
			const list = dependents.get(dep) ?? [];
			list.push(pkg.name);
			dependents.set(dep, list);
		}
	}
	return dependents;
}

/** The seeds plus everything transitively downstream of them. */
function withDependents(seeds: Iterable<string>, dependents: Map<string, string[]>): Set<string> {
	const reached = new Set<string>();
	const queue = [...seeds];
	while (queue.length > 0) {
		const name = queue.shift()!;
		if (reached.has(name)) continue;
		reached.add(name);
		queue.push(...(dependents.get(name) ?? []));
	}
	return reached;
}

export function affectedPackages(options: AnalyzeOptions): string[] {
	const rootDir = options.rootDir ?? findWorkspaceRoot(process.cwd());
	const packages = loadWorkspacePackages(rootDir);
	const allNames = packages.map((p) => p.name).sort();

	// No signal (local dev, missing env) → safest default: everything.
	if (options.changedFiles === null) return allNames;

	const lockfileImpact = options.lockfileImpactedPackages;
	const globalTrigger = options.changedFiles.some(
		(file) => matchesGlobalTrigger(file) && !(file === LOCKFILE && lockfileImpact),
	);
	if (globalTrigger) return allNames;

	const { owners, extraInputConsumers, dependents } = changedPackages(
		rootDir,
		packages,
		options.changedFiles,
	);
	const affected = withDependents([...owners, ...extraInputConsumers], dependents);
	// The lockfile impact already follows workspace links, so its packages need
	// no dependents walk: a devDependency change does not reach a dependent.
	if (lockfileImpact && options.changedFiles.includes(LOCKFILE)) {
		for (const name of lockfileImpact) if (allNames.includes(name)) affected.add(name);
	}
	return [...affected].sort();
}

/**
 * Packages that a changed file outside the package affects: through a
 * workspace dependency or a turbo extra input. `vitest related` only follows
 * the package's own files, so it cannot see these changes.
 */
export function dependencyAffectedPackages(options: {
	rootDir?: string;
	changedFiles: string[];
}): string[] {
	const rootDir = options.rootDir ?? findWorkspaceRoot(process.cwd());
	const packages = loadWorkspacePackages(rootDir);
	const { owners, extraInputConsumers, dependents } = changedPackages(
		rootDir,
		packages,
		options.changedFiles,
	);
	const seeds = [...owners].flatMap((name) => dependents.get(name) ?? []);
	return [...withDependents([...seeds, ...extraInputConsumers], dependents)].sort();
}
