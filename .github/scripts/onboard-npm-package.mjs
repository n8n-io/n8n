import { execFile, spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { getMonorepoProjects } from './pnpm-utils.mjs';
import { isPackagePublishedOnNpm } from './publish-existing-npm-packages.mjs';

const execFileAsync = promisify(execFile);

const BOOTSTRAP_VERSION = '0.0.0-tp';
const BOOTSTRAP_TAG = 'tp-setup';
const TRUST_REPO = 'n8n-io/n8n';
const TRUST_WORKFLOW_FILE = 'release-publish.yml';
const TRUST_ENVIRONMENT = 'npm';

/**
 * Resolve and validate a workspace package from a relative or absolute path.
 *
 * @param {string} packagePathArg
 * @param {import('./pnpm-utils.mjs').PnpmPackage[]} projects
 * @param {string} [cwd]
 * @returns {import('./pnpm-utils.mjs').PnpmPackage}
 */
export function resolveOnboardPackage(packagePathArg, projects, cwd = process.cwd()) {
	if (!packagePathArg) {
		throw new Error(
			'Usage: node .github/scripts/onboard-npm-package.mjs <package-path> [--dry-run]',
		);
	}
	const resolvedTarget = path.resolve(cwd, packagePathArg);
	const pkg = projects.find((entry) => path.resolve(entry.path) === resolvedTarget);
	if (!pkg) {
		throw new Error(`No workspace package found at '${packagePathArg}'`);
	}
	if (pkg.private || pkg.name === 'n8n-monorepo') {
		throw new Error(`Package '${pkg.name}' is private and cannot be published to npm`);
	}
	return pkg;
}

/**
 * Build the npm trust command arguments for configuring GitHub Actions OIDC trusted publishing.
 *
 * @param {string} packageName
 * @returns {string[]}
 */
export function buildNpmTrustArgs(packageName) {
	return [
		'trust',
		'github',
		packageName,
		'--repo',
		TRUST_REPO,
		'--file',
		TRUST_WORKFLOW_FILE,
		'--env',
		TRUST_ENVIRONMENT,
		'--allow-publish',
		'--yes',
	];
}

/**
 * Run a command inheriting stdio so interactive 2FA prompts work cleanly.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd?: string }} [options]
 */
async function runInteractive(command, args, options = {}) {
	const exitCode = await new Promise((resolve, reject) => {
		const child = spawn(command, args, { stdio: 'inherit', cwd: options.cwd });
		child.on('error', reject);
		child.on('close', (code, signal) => {
			if (signal) reject(new Error(`${command} terminated by signal ${signal}`));
			else resolve(code ?? 1);
		});
	});
	if (exitCode !== 0) {
		throw new Error(`${command} ${args.join(' ')} exited with code ${exitCode}`);
	}
}

/**
 * Check whether the expected GitHub Actions Trusted Publisher is already configured.
 *
 * @param {string} packageName
 * @returns {Promise<boolean>}
 */
async function isTrustedPublishingConfigured(packageName) {
	try {
		const { stdout } = await execFileAsync('npm', ['trust', 'list', packageName, '--json']);
		if (!stdout.trim()) return false;
		const parsed = JSON.parse(stdout);
		const configs = Array.isArray(parsed) ? parsed : [parsed];
		return configs.some(
			(config) =>
				config?.repository === TRUST_REPO &&
				config?.file === TRUST_WORKFLOW_FILE &&
				config?.environment === TRUST_ENVIRONMENT,
		);
	} catch {
		return false;
	}
}

async function main() {
	const rawArgs = process.argv.slice(2);
	const dryRun = rawArgs.includes('--dry-run');
	const skipVerify = rawArgs.includes('--skip-verify');
	const refIndex = rawArgs.indexOf('--ref');
	const verifyRefValueIndex = refIndex !== -1 ? refIndex + 1 : -1;
	const verifyRef =
		verifyRefValueIndex !== -1 && rawArgs[verifyRefValueIndex]
			? rawArgs[verifyRefValueIndex]
			: 'master';
	const packagePathArg = rawArgs.find(
		(arg, index) => !arg.startsWith('--') && index !== verifyRefValueIndex,
	);

	const projects = await getMonorepoProjects();
	const pkg = resolveOnboardPackage(packagePathArg ?? '', projects);
	const relativePkgPath = path.relative(process.cwd(), pkg.path).split(path.sep).join('/');
	const exists = await isPackagePublishedOnNpm(pkg.name);

	const pnpmHomeBin = process.env.PNPM_HOME ? path.join(process.env.PNPM_HOME, 'pnpm') : null;
	const pnpmBin = pnpmHomeBin && existsSync(pnpmHomeBin) ? pnpmHomeBin : 'pnpm';
	const trustArgs = buildNpmTrustArgs(pkg.name);
	const dispatchArgs = [
		'workflow',
		'run',
		TRUST_WORKFLOW_FILE,
		'--repo',
		TRUST_REPO,
		'--ref',
		verifyRef,
		'-f',
		`verify-package-path=${relativePkgPath}`,
	];

	if (dryRun) {
		console.log(`[dry-run] Package: ${pkg.name} (${relativePkgPath})`);
		console.log(
			exists
				? `[dry-run] Already exists on npm — would skip ${BOOTSTRAP_VERSION} bootstrap publish`
				: `[dry-run] Would publish ${pkg.name}@${BOOTSTRAP_VERSION} under tag '${BOOTSTRAP_TAG}'`,
		);
		console.log(`[dry-run] Would run: npm ${trustArgs.join(' ')}`);
		if (!skipVerify) {
			console.log(`[dry-run] Would run: gh ${dispatchArgs.join(' ')}`);
		}
		return;
	}

	if (!exists) {
		console.log(`Bootstrapping ${pkg.name}@${BOOTSTRAP_VERSION} on npm (tag: ${BOOTSTRAP_TAG})...`);
		const manifestPath = path.join(pkg.path, 'package.json');
		const originalManifest = await readFile(manifestPath, 'utf8');
		let restored = false;
		const restoreSync = () => {
			if (restored) return;
			restored = true;
			writeFileSync(manifestPath, originalManifest);
		};
		const onSignal = (signal) => {
			restoreSync();
			process.exit(signal === 'SIGINT' ? 130 : 143);
		};
		process.on('SIGINT', onSignal);
		process.on('SIGTERM', onSignal);
		try {
			const parsed = JSON.parse(originalManifest);
			parsed.version = BOOTSTRAP_VERSION;
			await writeFile(manifestPath, `${JSON.stringify(parsed, null, 2)}\n`);
			await runInteractive(
				pnpmBin,
				[
					'publish',
					'--access',
					'public',
					'--tag',
					BOOTSTRAP_TAG,
					'--no-git-checks',
					'--ignore-scripts',
				],
				{ cwd: pkg.path },
			);
		} finally {
			process.off('SIGINT', onSignal);
			process.off('SIGTERM', onSignal);
			restoreSync();
		}
	} else {
		console.log(`${pkg.name} already exists on npm; skipping bootstrap publish.`);
	}

	if (await isTrustedPublishingConfigured(pkg.name)) {
		console.log(`npm Trusted Publishing is already configured for ${pkg.name}; skipping setup.`);
	} else {
		console.log(`Configuring npm Trusted Publishing for ${pkg.name}...`);
		await runInteractive('npm', trustArgs);
	}

	if (!skipVerify) {
		console.log(`Dispatching OIDC verification in ${TRUST_WORKFLOW_FILE} (ref: ${verifyRef})...`);
		await runInteractive('gh', dispatchArgs);
	}
	console.log(
		`Done. ${pkg.name} is onboarded for ${TRUST_REPO}/${TRUST_WORKFLOW_FILE} (env: ${TRUST_ENVIRONMENT}).`,
	);
}

if (import.meta.url === `file://${process.argv[1]}`) {
	main().catch((err) => {
		console.error(err);
		process.exit(1);
	});
}
