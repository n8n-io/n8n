import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { getMonorepoProjects } from './pnpm-utils.mjs';

const NPM_REGISTRY = 'https://registry.npmjs.org';
const DEFAULT_CONCURRENCY = 8;
const DEFAULT_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = 1000;
const RUNTIME_DEPENDENCY_SECTIONS = ['dependencies', 'peerDependencies', 'optionalDependencies'];

/**
 * Check whether a package already exists on the npm registry.
 * Retries transient 429/5xx/network errors and fails closed on unexpected responses.
 *
 * @param {string} name
 * @param {{ fetchImpl?: typeof fetch, retries?: number, retryDelayMs?: number }} [options]
 * @returns {Promise<boolean>}
 */
export async function isPackagePublishedOnNpm(
	name,
	{ fetchImpl = fetch, retries = DEFAULT_RETRIES, retryDelayMs = DEFAULT_RETRY_DELAY_MS } = {},
) {
	const url = `${NPM_REGISTRY}/${encodeURIComponent(name)}`;

	for (let attempt = 0; ; attempt++) {
		try {
			const res = await fetchImpl(url, { method: 'HEAD' });
			if (res.status === 200) return true;
			if (res.status === 404) return false;

			const retryable = res.status === 429 || res.status >= 500;
			if (retryable && attempt < retries) {
				await delay(retryDelayMs * (attempt + 1));
				continue;
			}
			throw new Error(`Unexpected npm registry HTTP ${res.status} for ${name}`);
		} catch (error) {
			if (error instanceof Error && error.message.startsWith('Unexpected npm registry HTTP ')) {
				throw error;
			}
			if (attempt < retries) {
				await delay(retryDelayMs * (attempt + 1));
				continue;
			}
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(`Failed to check npm registry for ${name}: ${message}`, { cause: error });
		}
	}
}

/**
 * Partition non-private workspace packages into those already published on npm
 * and those not yet published.
 *
 * @param {import('./pnpm-utils.mjs').PnpmPackage[]} packages
 * @param {{ checkPublished?: (name: string) => Promise<boolean>, concurrency?: number }} [options]
 * @returns {Promise<{ published: import('./pnpm-utils.mjs').PnpmPackage[], unpublished: import('./pnpm-utils.mjs').PnpmPackage[] }>}
 */
export async function partitionPublishedPackages(
	packages,
	{ checkPublished = isPackagePublishedOnNpm, concurrency = DEFAULT_CONCURRENCY } = {},
) {
	const candidates = packages.filter((pkg) => !pkg.private && Boolean(pkg.name));
	const results = new Array(candidates.length);
	let nextIndex = 0;

	async function worker() {
		while (nextIndex < candidates.length) {
			const index = nextIndex++;
			const pkg = candidates[index];
			results[index] = { pkg, exists: await checkPublished(pkg.name) };
		}
	}

	const workerCount = Math.min(Math.max(1, concurrency), candidates.length);
	await Promise.all(Array.from({ length: workerCount }, () => worker()));

	const published = [];
	const unpublished = [];
	for (const { pkg, exists } of results) {
		if (exists) published.push(pkg);
		else unpublished.push(pkg);
	}
	return { published, unpublished };
}

/**
 * Find runtime workspace dependencies of published packages that are not published on npm.
 * Publishing a package that points to a skipped or private workspace package would upload
 * an uninstallable manifest.
 *
 * @param {import('./pnpm-utils.mjs').PnpmPackage[]} publishedPackages
 * @param {import('./pnpm-utils.mjs').PnpmPackage[]} allPackages
 * @param {{ readManifest?: (pkgPath: string) => Promise<Record<string, unknown>> }} [options]
 * @returns {Promise<Array<{ dependent: string, dependency: string, section: string, reason: 'private' | 'unpublished' }>>}
 */
export async function findUnpublishedDependencies(
	publishedPackages,
	allPackages,
	{
		readManifest = async (pkgPath) =>
			JSON.parse(await readFile(path.join(pkgPath, 'package.json'), 'utf8')),
	} = {},
) {
	const allByName = new Map(allPackages.map((pkg) => [pkg.name, pkg]));
	const publishedNames = new Set(publishedPackages.map((pkg) => pkg.name));
	const violations = [];

	for (const pkg of publishedPackages) {
		const manifest = await readManifest(pkg.path);
		for (const section of RUNTIME_DEPENDENCY_SECTIONS) {
			const deps = manifest[section];
			if (!deps || typeof deps !== 'object') continue;
			for (const [depName, specifier] of Object.entries(deps)) {
				if (typeof specifier !== 'string') continue;
				const target = allByName.get(depName);
				if (!target || publishedNames.has(depName)) continue;
				violations.push({
					dependent: pkg.name,
					dependency: depName,
					section,
					reason: target.private ? 'private' : 'unpublished',
				});
			}
		}
	}

	return violations;
}

/**
 * Format dependency violations into an actionable error message.
 *
 * @param {Array<{ dependent: string, dependency: string, section: string, reason: 'private' | 'unpublished' }>} violations
 * @returns {string}
 */
export function formatUnpublishedDependencyError(violations) {
	const lines = violations.map(
		({ dependent, dependency, section, reason }) =>
			`  - ${dependent} (${section}) -> ${dependency} (${reason})`,
	);
	const hasPrivate = violations.some(({ reason }) => reason === 'private');
	const hasUnpublished = violations.some(({ reason }) => reason === 'unpublished');
	const guidance = [
		'Remove or bundle the dependency if it should remain internal.',
		...(hasUnpublished
			? [
					'For non-private unpublished packages, onboard with `node .github/scripts/onboard-npm-package.mjs <package-path>`.',
				]
			: []),
		...(hasPrivate
			? [
					'Private packages must have `"private"` removed before they can be onboarded with `onboard-npm-package.mjs`.',
				]
			: []),
	];
	return [
		'Published npm packages depend on workspace packages that are not published on npm:',
		...lines,
		...guidance,
	].join('\n');
}

/**
 * Build pnpm CLI arguments to recursively publish only the given packages.
 *
 * @param {import('./pnpm-utils.mjs').PnpmPackage[]} publishedPackages
 * @param {string[]} extraArgs
 * @returns {string[]}
 */
export function buildPnpmPublishArgs(publishedPackages, extraArgs) {
	if (publishedPackages.length === 0) {
		throw new Error('No already-published npm packages found in the workspace');
	}
	return [
		...publishedPackages.flatMap((pkg) => ['--filter', pkg.name]),
		'publish',
		'-r',
		...extraArgs,
	];
}

async function main() {
	const rawArgs = process.argv.slice(2);
	const checkOnly = rawArgs.includes('--check-only');
	const extraArgs = rawArgs.filter((arg) => arg !== '--check-only');

	const projects = await getMonorepoProjects();
	const { published, unpublished } = await partitionPublishedPackages(projects);

	for (const pkg of unpublished) {
		console.log(`Skipping unpublished npm package: ${pkg.name}`);
	}

	if (published.length === 0) {
		throw new Error('No already-published npm packages found in the workspace');
	}

	const violations = await findUnpublishedDependencies(published, projects);
	if (violations.length > 0) {
		throw new Error(formatUnpublishedDependencyError(violations));
	}

	if (checkOnly) {
		console.log(
			`Verified ${published.length} published npm package(s) have no unpublished workspace dependencies`,
		);
		return;
	}

	console.log(
		`Publishing ${published.length} existing npm package(s) (skipped ${unpublished.length} unpublished)`,
	);

	const pnpmHomeBin = process.env.PNPM_HOME ? path.join(process.env.PNPM_HOME, 'pnpm') : null;
	const pnpmBin = pnpmHomeBin && existsSync(pnpmHomeBin) ? pnpmHomeBin : 'pnpm';
	const args = buildPnpmPublishArgs(published, extraArgs);

	const exitCode = await new Promise((resolve, reject) => {
		const child = spawn(pnpmBin, args, { stdio: 'inherit' });
		child.on('error', reject);
		child.on('close', (code, signal) => {
			if (signal) reject(new Error(`pnpm publish terminated by signal ${signal}`));
			else resolve(code ?? 1);
		});
	});

	if (exitCode !== 0) {
		process.exit(exitCode);
	}
}

if (import.meta.url === `file://${process.argv[1]}`) {
	main().catch((err) => {
		console.error(err);
		process.exit(1);
	});
}
