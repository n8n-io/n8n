import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { getMonorepoProjects } from './pnpm-utils.mjs';

const NPM_REGISTRY = 'https://registry.npmjs.org';
const DEFAULT_CONCURRENCY = 8;
const DEFAULT_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = 1000;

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
	const extraArgs = process.argv.slice(2);
	const projects = await getMonorepoProjects();
	const { published, unpublished } = await partitionPublishedPackages(projects);

	for (const pkg of unpublished) {
		console.log(`Skipping unpublished npm package: ${pkg.name}`);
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
