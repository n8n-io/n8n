import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

import { OWNERS_FILE, parseOwnersFile, teamHandleToSlug } from './owners.mjs';

/**
 * Generates the Sentry ownership data for the backend from OWNERS:
 *
 *   - a TypeScript lookup that `ErrorReporter` uses to set the `team` tag on
 *     each backend event (no OWNERS read at runtime)
 *   - the Sentry Ownership Rules text for the `instance-backend` project
 *
 * Usage:
 *   node sentry-ownership.mjs           print the Sentry Ownership Rules text
 *   node sentry-ownership.mjs --write   write both generated files
 *   node sentry-ownership.mjs --check   fail when a generated file is out of date
 */

const REPO_ROOT = join(import.meta.dirname, '..', '..', '..');

export const GENERATED_LOOKUP_FILE = join(
	REPO_ROOT,
	'packages/core/src/errors/ownership/team-ownership.generated.ts',
);
export const OWNERSHIP_RULES_FILE = join(REPO_ROOT, '.github/sentry/ownership-rules.txt');

/** The cli package. In the docker image, its frames are `app:///<dir>/...`. */
const CLI_PACKAGE_NAME = 'n8n';

/** Top-level cli directories that can show in production stack frames. */
export const CLI_FRAME_ROOTS = ['src', 'dist', 'bin'];

/**
 * OWNERS team slug -> Sentry team slug, for teams that have a different
 * slug in Sentry.
 */
export const SENTRY_TEAM_ALIASES = {
	'ai-assistant': 'instance-ai',
	'ai-agents': 'agent',
	// Temporary: no Sentry team exists for design-engineering yet.
	'design-engineering': 'frontend',
};

/**
 * Sentry teams in the `n8nio` organization that OWNERS teams map to.
 * Sentry refuses to save Ownership Rules that refer to a team that does not
 * exist, so rules for other teams are written as comments.
 */
export const SENTRY_TEAM_SLUGS = new Set([
	'agent',
	'ai',
	'ai-trust',
	'api-and-oem',
	'community-engineering',
	'core-application',
	'core-execution',
	'frontend',
	'growth',
	'iam',
	'instance-ai',
	'ligo',
	'nodes',
	'qa-dx',
	'relay',
]);

const SKIPPED_DIRS = new Set([
	'node_modules',
	'dist',
	'test',
	'tests',
	'__tests__',
	'fixtures',
	'templates',
]);

/** Test tooling only. It does not run in the backend process. */
const SKIPPED_ROOTS = new Set(['packages/quality']);

// A published npm package name. Template manifests such as `{{name}}` do not match.
const PACKAGE_NAME = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/;

/**
 * @typedef WorkspacePackage
 * @property { string } name npm package name, e.g. `n8n-core`
 * @property { string } dir directory relative to the repository root, e.g. `packages/core`
 * */

/**
 * @typedef SentryOwnershipRule
 * @property { string } pattern OWNERS pattern, relative to the repository root
 * @property { string } team Sentry team slug, or the OWNERS team slug when there is no alias
 * */

/**
 * Convert an OWNERS team handle (`@n8n-io/ai-assistant`) into the slug used
 * for the `team` tag and in Sentry (`instance-ai`).
 *
 * @param { string } team
 * @returns { string }
 * */
export function toSentryTeam(team) {
	const slug = teamHandleToSlug(team);
	return SENTRY_TEAM_ALIASES[slug] ?? slug;
}

/**
 * A package that does not run in the backend process.
 *
 * @param { string } dir
 * @returns { boolean }
 * */
function isFrontendDir(dir) {
	return dir.split('/').includes('frontend');
}

/**
 * Find the backend workspace packages under `packages/`.
 *
 * @param { string } [root] repository root
 * @returns { WorkspacePackage[] }
 * */
export function findWorkspacePackages(root = REPO_ROOT) {
	/** @type { WorkspacePackage[] } */
	const packages = [];

	/** @param { string } absDir */
	const walk = (absDir) => {
		const manifestPath = join(absDir, 'package.json');
		if (existsSync(manifestPath)) {
			const { name } = JSON.parse(readFileSync(manifestPath, 'utf8'));
			if (typeof name === 'string' && PACKAGE_NAME.test(name)) {
				packages.push({ name, dir: relative(root, absDir) });
			}
		}
		for (const entry of readdirSync(absDir, { withFileTypes: true })) {
			if (!entry.isDirectory() || entry.name.startsWith('.') || SKIPPED_DIRS.has(entry.name))
				continue;
			const childDir = join(absDir, entry.name);
			const childRelDir = relative(root, childDir);
			if (isFrontendDir(childRelDir) || SKIPPED_ROOTS.has(childRelDir)) continue;
			walk(childDir);
		}
	};

	walk(join(root, 'packages'));

	const seen = new Map();
	for (const pkg of packages) {
		if (seen.has(pkg.name)) {
			throw new Error(`package "${pkg.name}" is in both ${seen.get(pkg.name)} and ${pkg.dir}`);
		}
		seen.set(pkg.name, pkg.dir);
	}

	return packages.sort((a, b) => a.dir.localeCompare(b.dir));
}

/**
 * Find the package that contains `pattern`. When packages are nested, the
 * deepest one wins.
 *
 * @param { string } pattern
 * @param { WorkspacePackage[] } packages
 * @returns { WorkspacePackage | undefined }
 * */
function findContainingPackage(pattern, packages) {
	let match;
	for (const pkg of packages) {
		if (pattern.startsWith(`${pkg.dir}/`) && (!match || pkg.dir.length > match.dir.length)) {
			match = pkg;
		}
	}
	return match;
}

/**
 * Packages that are below a directory pattern such as `packages/modules/`.
 *
 * @param { string } pattern
 * @param { WorkspacePackage[] } packages
 * @returns { WorkspacePackage[] }
 * */
function findPackagesBelow(pattern, packages) {
	if (!pattern.endsWith('/')) return [];
	return packages.filter((pkg) => `${pkg.dir}/`.startsWith(pattern) && `${pkg.dir}/` !== pattern);
}

/**
 * Keep the OWNERS rules that can apply to backend stack frames, and only the
 * packages that these rules cover. The catch-all `*` is dropped on purpose,
 * so that events without an owner stay `unowned`.
 *
 * @param { import('./owners.mjs').OwnersEntry[] } entries
 * @param { WorkspacePackage[] } allPackages
 * @returns {{ packages: WorkspacePackage[], rules: SentryOwnershipRule[] }}
 * */
export function buildBackendOwnership(entries, allPackages) {
	/** @type { Map<string, WorkspacePackage> } */
	const covered = new Map();
	/** @type { SentryOwnershipRule[] } */
	const rules = [];

	for (const { pattern, team } of entries) {
		if (pattern === '*') continue;
		const containing = findContainingPackage(pattern, allPackages);
		const below = findPackagesBelow(pattern, allPackages);
		if (!containing && below.length === 0) continue;

		if (containing) covered.set(containing.dir, containing);
		for (const pkg of below) covered.set(pkg.dir, pkg);
		rules.push({ pattern, team: toSentryTeam(team) });
	}

	const packages = [...covered.values()].sort((a, b) => a.dir.localeCompare(b.dir));
	return { packages, rules };
}

/**
 * Convert a repository pattern into the `app:///` frame paths that the
 * docker image produces (see `normalizeFrameFilename` in n8n-core).
 *
 * @param { string } pattern
 * @param { WorkspacePackage[] } packages
 * @returns { string[] }
 * */
export function toFramePaths(pattern, packages) {
	const isDir = pattern.endsWith('/');
	const suffix = isDir ? '*' : '';

	const containing = findContainingPackage(pattern, packages);
	if (containing) {
		const rest = pattern.slice(containing.dir.length + 1);
		if (containing.name !== CLI_PACKAGE_NAME) {
			return [`app:///${containing.name}/${rest}${suffix}`];
		}
		if (rest === '') return CLI_FRAME_ROOTS.map((root) => `app:///${root}/*`);
		const [firstSegment] = rest.split('/');
		if (!CLI_FRAME_ROOTS.includes(firstSegment) || rest === firstSegment) return [];
		return [`app:///${rest}${suffix}`];
	}

	return findPackagesBelow(pattern, packages).flatMap((pkg) =>
		toFramePaths(`${pkg.dir}/`, packages),
	);
}

/**
 * @param { string } team
 * @returns { boolean }
 * */
function isKnownSentryTeam(team) {
	return SENTRY_TEAM_SLUGS.has(team);
}

/**
 * Render the Sentry Ownership Rules text.
 *
 * `path` rules come first and `tags.team` rules come last. Sentry uses the
 * last rule that matches, so the `team` tag wins over `path` rules when an
 * event has it.
 *
 * @param {{ packages: WorkspacePackage[], rules: SentryOwnershipRule[] }} ownership
 * @returns { string }
 * */
export function renderOwnershipRules({ packages, rules }) {
	const lines = [
		'# Sentry Ownership Rules for the instance-backend project.',
		'# Generated from OWNERS by .github/scripts/owners/sentry-ownership.mjs. Do not edit.',
		'# Sentry uses the last rule that matches.',
		'#',
		'# Commented-out rules refer to a team that does not exist in Sentry.',
		'',
		'# Stack frame paths. These also apply to events from releases without the team tag.',
	];

	for (const { pattern, team } of rules) {
		const prefix = isKnownSentryTeam(team) ? '' : '# ';
		for (const framePath of toFramePaths(pattern, packages)) {
			lines.push(`${prefix}path:${framePath} #${team}`);
		}
	}

	lines.push('', '# Team tag that the backend sets on each event. Keep these rules last.');
	const teams = [...new Set(rules.map((rule) => rule.team))].sort();
	for (const team of teams) {
		const prefix = isKnownSentryTeam(team) ? '' : '# ';
		lines.push(`${prefix}tags.team:${team} #${team}`);
	}

	return `${lines.join('\n')}\n`;
}

/**
 * @param { string } value
 * @returns { string }
 * */
function quote(value) {
	return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
}

/**
 * @param { string } key
 * @returns { string }
 * */
function propertyKey(key) {
	return /^[A-Za-z_$][\w$]*$/.test(key) ? key : quote(key);
}

/**
 * Render the TypeScript lookup that `ErrorReporter` uses at runtime.
 *
 * @param {{ packages: WorkspacePackage[], rules: SentryOwnershipRule[] }} ownership
 * @returns { string }
 * */
export function renderLookup({ packages, rules }) {
	const packageLines = packages.map((pkg) => `\t${propertyKey(pkg.name)}: ${quote(pkg.dir)},`);
	const ruleLines = rules.map((rule) => `\t[${quote(rule.pattern)}, ${quote(rule.team)}],`);

	return [
		'// Generated from OWNERS by .github/scripts/owners/sentry-ownership.mjs. Do not edit.',
		'// To update, run: node .github/scripts/owners/sentry-ownership.mjs --write',
		'',
		'/** Backend workspace package name -> package directory in the repository. */',
		'export const PACKAGE_DIRS: Readonly<Record<string, string>> = {',
		...packageLines,
		'};',
		'',
		'/** Top-level cli directories that can show in production stack frames. */',
		`export const CLI_FRAME_ROOTS: readonly string[] = [${CLI_FRAME_ROOTS.map(quote).join(', ')}];`,
		'',
		'/**',
		' * OWNERS rules for backend packages, in OWNERS order: the last match wins.',
		' * The team is the Sentry team slug. The OWNERS catch-all is not included.',
		' */',
		'export const OWNERSHIP_RULES: ReadonlyArray<readonly [pattern: string, team: string]> = [',
		...ruleLines,
		'];',
		'',
	].join('\n');
}

/**
 * @param { string } [ownersFile]
 * @param { string } [root]
 * */
export function generate(ownersFile = OWNERS_FILE, root = REPO_ROOT) {
	const ownership = buildBackendOwnership(parseOwnersFile(ownersFile), findWorkspacePackages(root));
	return {
		lookup: renderLookup(ownership),
		rules: renderOwnershipRules(ownership),
	};
}

/**
 * @param { string } path
 * @returns { string | undefined }
 * */
function readIfExists(path) {
	return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const mode = process.argv[2];
	const { lookup, rules } = generate();
	const outputs = [
		[GENERATED_LOOKUP_FILE, lookup],
		[OWNERSHIP_RULES_FILE, rules],
	];

	if (mode === '--write') {
		for (const [path, content] of outputs) writeFileSync(path, content);
		console.log('Wrote the Sentry ownership files.');
	} else if (mode === '--check') {
		const stale = outputs.filter(([path, content]) => readIfExists(path) !== content);
		if (stale.length > 0) {
			for (const [path] of stale) console.error(`Out of date: ${relative(REPO_ROOT, path)}`);
			console.error('Run: node .github/scripts/owners/sentry-ownership.mjs --write');
			process.exit(1);
		}
		console.log('The Sentry ownership files are up to date.');
	} else if (mode === undefined) {
		process.stdout.write(rules);
	} else {
		console.error('Usage: node sentry-ownership.mjs [--write | --check]');
		process.exit(1);
	}
}
