#!/usr/bin/env node
/**
 * This script is used to build the n8n application for production.
 * It will:
 * 1. Clean the previous build output
 * 2. Run pnpm install and build
 * 3. Create a pruned production deployment in 'compiled'
 */

import { $, echo, fs, chalk } from 'zx';
import { parseAllDocuments } from 'yaml';
import { useGitBashPaths } from './zx-git-bash-paths.mjs';
import {
	rewriteTaskRunnerImporter,
	linuxBindingTargets,
	stripProductionFiles,
	verifyProductionFiles,
} from './production-closure.mjs';
import { createRequire } from 'node:module';
import path from 'path';
import { fileURLToPath } from 'node:url';
import os from 'os';

// Check if running in a CI environment
const isCI = process.env.CI === 'true';

// Check if test controller should be excluded (CI + flag not set)
const excludeTestController =
	process.env.CI === 'true' && process.env.INCLUDE_TEST_CONTROLLER !== 'true';

// Disable verbose output and force color only if not in CI
$.verbose = !isCI;
process.env.FORCE_COLOR = isCI ? '0' : '1';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const isInScriptsDir = path.basename(scriptDir) === 'scripts';
const rootDir = isInScriptsDir ? path.join(scriptDir, '..') : scriptDir;

useGitBashPaths();

// #region ===== Configuration =====
const config = {
	compiledAppDir: path.join(rootDir, 'compiled'),
	compiledTaskRunnerDir: path.join(rootDir, 'dist', 'task-runner-javascript'),
	cliDir: path.join(rootDir, 'packages', 'cli'),
	rootDir,
};

// #endregion ===== Configuration =====

// #region ===== Helper Functions =====
const timers = new Map();

function startTimer(name) {
	timers.set(name, Date.now());
}

function getElapsedTime(name) {
	const start = timers.get(name);
	if (!start) return 0;
	return Math.floor((Date.now() - start) / 1000);
}

function formatDuration(seconds) {
	const hours = Math.floor(seconds / 3600);
	const minutes = Math.floor((seconds % 3600) / 60);
	const secs = seconds % 60;

	if (hours > 0) return `${hours}h ${minutes}m ${secs}s`;
	if (minutes > 0) return `${minutes}m ${secs}s`;
	return `${secs}s`;
}

function printHeader(title) {
	echo('');
	echo(chalk.blue.bold(`===== ${title} =====`));
}

function printDivider() {
	echo(chalk.gray('-----------------------------------------------'));
}

// A failed command can print more than a CI log holds. Keep the end of the
// output, where the failure is.
const MAX_FAILURE_OUTPUT_CHARS = 4000;

function truncateFailureOutput(text) {
	if (text.length <= MAX_FAILURE_OUTPUT_CHARS) return text;
	return `(truncated)\n${text.slice(-MAX_FAILURE_OUTPUT_CHARS)}`;
}

// Report what locates a failed command: captured stderr, the error message and
// the exit code. Print no error object and no environment variables.
function formatBuildFailure(error) {
	if (error === null || typeof error !== 'object') return String(error);

	const stderr = typeof error.stderr === 'string' ? error.stderr.trim() : '';
	let message = typeof error.message === 'string' ? error.message.trim() : '';
	// zx repeats the stderr at the start of its message and ends the message with
	// the exit code and signal, which are printed as separate lines below.
	if (stderr && message.startsWith(stderr)) message = message.slice(stderr.length).trim();
	message = message.replace(/(?:\n\s*(?:exit code|signal):[^\n]*)+$/, '').trim();

	const lines = [];
	if (stderr) lines.push(`stderr:\n${truncateFailureOutput(stderr)}`);
	if (message) lines.push(`message:\n${truncateFailureOutput(message)}`);
	if (typeof error.code === 'string') lines.push(`code: ${error.code}`);
	if (error.signal) lines.push(`signal: ${error.signal}`);
	if (error.exitCode != null) lines.push(`exit code: ${error.exitCode}`);
	return lines.join('\n');
}

// #endregion ===== Helper Functions =====

// #region ===== Main Build Process =====
printHeader('n8n Build & Production Preparation');
echo(`INFO: Output Directory: ${config.compiledAppDir}`);
printDivider();

startTimer('total_build');

// 0. Clean Previous Build Output
echo(chalk.yellow(`INFO: Cleaning previous output directory: ${config.compiledAppDir}...`));
await Promise.all([fs.remove(config.compiledAppDir), fs.remove(config.compiledTaskRunnerDir)]);
printDivider();

// 1. Local Application Pre-build
echo(chalk.yellow('INFO: Starting local application pre-build...'));
startTimer('package_build');

try {
	// setup-nodejs already installed this checkout with the frozen lockfile.
	if (process.env.N8N_BUILD_DEPS_INSTALLED !== 'true') {
		const installFlags = ['--frozen-lockfile', ...(isCI ? ['--trust-lockfile'] : [])];
		const installProcess = $`cd ${config.rootDir} && pnpm install ${installFlags}`;
		installProcess.pipe(process.stdout);
		await installProcess;
	}

	// Include the closure verifier and its runtime dependencies on a clean checkout.
	const buildProcess = $`cd ${config.rootDir} && pnpm turbo run build --filter=n8n --filter=@n8n/task-runner --filter=@n8n/code-health --summarize`;
	buildProcess.pipe(process.stdout);
	await buildProcess;

	echo(chalk.green('✅ pnpm install and build completed'));
} catch {
	console.error(chalk.red('\n🛑 BUILD PROCESS FAILED!'));
	console.error(chalk.red('An error occurred during the build process:'));
	console.error(chalk.dim(formatBuildFailure(error)));
	const exitCode = error?.exitCode;
	process.exit(Number.isInteger(exitCode) && exitCode >= 1 && exitCode <= 255 ? exitCode : 1);
}

const packageBuildTime = getElapsedTime('package_build');
echo(chalk.green(`✅ Package build completed in ${formatDuration(packageBuildTime)}`));
printDivider();

// 2. Deploy the application and the JavaScript task runner.
async function deploy() {
	echo(
		chalk.yellow(`INFO: Creating pruned production deployment in '${config.compiledAppDir}'...`),
	);
	startTimer('package_deploy');

	await fs.ensureDir(config.compiledAppDir);

	// The release SBOM is built by cdxgen inventorying the top-level node_modules of this
	// deployed closure. Since #32569 dropped shamefully-hoist, only direct deps surface at
	// top level, so cdxgen would miss the transitive tree (the manifest would be incomplete).
	// Re-enable hoisting for the licenses build only — shipped images keep the non-hoisted
	// layout, since regular builds leave N8N_GENERATE_LICENSES unset.
	// `PNPM_CONFIG_*` and not `npm_config_*`: pnpm no longer reads npm-style env config,
	// so an `npm_config_` name here is silently ignored and the SBOM comes out incomplete.
	const generateLicenses = process.env.N8N_GENERATE_LICENSES === 'true';
	if (generateLicenses) {
		process.env.PNPM_CONFIG_SHAMEFULLY_HOIST = 'true';
	}

	// Both closures use pnpm's dedicated-lockfile deploy instead of `--legacy`. The legacy
	// path re-resolves the whole workspace against the registry on every build (~900MB of
	// metadata on a cold CI cache); the dedicated lockfile is derived from pnpm-lock.yaml
	// and only copies. `inject-workspace-packages` is scoped to this command because setting
	// it in pnpm-workspace.yaml changes how the workspace itself links (#32318).
	// The closure is lockfile-derived, so a workspace package only stays out of the image by
	// declaring build-time deps as devDependencies — editing manifests at build time does
	// nothing here.
	// pnpm 12's clone path leaves its intermediate links tree in macOS deploy outputs.
	// Linux already falls back to copying, so make deploy output consistent across platforms.
	const deployFlags = [
		'--prod',
		'--config.inject-workspace-packages=true',
		'--config.package-import-method=copy',
		// pnpm shortens store folder names to 60 characters on Windows and 120 elsewhere. The
		// Dockerfile copies packages by their full folder names, so use the same length everywhere.
		'--config.virtual-store-dir-max-length=120',
	];

	// The dedicated-lockfile deploy leaves pnpm's own files in the closure, which the
	// legacy deploy did not write. They are not needed to run the closure, they point at
	// patch files that only exist in this checkout, and a `pnpm-lock.yaml` would make
	// cdxgen (`-t pnpm`, SBOM step below) parse the lockfile instead of inventorying
	// node_modules as it does today.
	const pnpmDeployFiles = [
		'pnpm-workspace.yaml',
		'pnpm-lock.yaml',
		'node_modules/.pnpm-workspace-state-v1.json',
	];
	const removePnpmDeployFiles = async (dir) => {
		for (const file of pnpmDeployFiles) await fs.remove(path.join(dir, file));
	};
	const verifyNoPnpmIntermediateLinks = async (dir) => {
		const linksDir = path.join(dir, 'node_modules/.pnpm/@');
		if (await fs.pathExists(linksDir)) {
			throw new Error(`pnpm left its intermediate links tree in ${linksDir}`);
		}
	};

	async function deployPackage(name, dir) {
		await $`cd ${config.rootDir} && NODE_ENV=production DOCKER_BUILD=true pnpm --filter=${name} ${deployFlags} deploy --no-optional ${dir}`;
		await verifyNoPnpmIntermediateLinks(dir);
		await removePnpmDeployFiles(dir);
	}

	// Only the CLI manifest changes. Restore it even if pnpm fails.
	const cliPackagePath = path.join(config.cliDir, 'package.json');
	const original = excludeTestController ? await fs.readFile(cliPackagePath, 'utf8') : undefined;
	try {
		if (original !== undefined) {
			const packageJson = JSON.parse(original);
			packageJson.files.push('!dist/**/e2e.*');
			await fs.writeJson(cliPackagePath, packageJson, { spaces: 2 });
		}
		await deployPackage('n8n', config.compiledAppDir);
	} finally {
		if (original !== undefined) await fs.writeFile(cliPackagePath, original);
	}
	// pnpm writes these keys in arbitrary order. Keep the Docker layer stable.
	const deployedManifest = path.join(config.compiledAppDir, 'package.json');
	const manifest = await fs.readJson(deployedManifest);
	manifest.dependencies = Object.fromEntries(
		Object.entries(manifest.dependencies).sort(([a], [b]) => a.localeCompare(b, 'en')),
	);
	await fs.writeJson(deployedManifest, manifest, { spaces: 2 });

	const [closureBytes] = await Promise.all([
		prepareApplication(),
		deployPackage('@n8n/task-runner', config.compiledTaskRunnerDir).then(prepareRunner),
	]);
	await verifyClosures();
	const packageDeployTime = getElapsedTime('package_deploy');
	await generateSbom(generateLicenses);
	return { closureBytes, packageDeployTime };
}

async function addSdkBundle() {
	// Pack from the checkout before the deployment strips TypeScript declarations.
	const instanceAiRequire = createRequire(
		path.join(config.rootDir, 'packages/@n8n/instance-ai/package.json'),
	);
	const { packSnapshotWorkspacePackages } = instanceAiRequire(
		'./dist/workspace/pack-workspace-sdk',
	);
	const { buildWorkspaceSdkBundleFiles, WORKSPACE_SDK_BUNDLE_DIR } = instanceAiRequire(
		'./dist/workspace/workspace-sdk-bundle',
	);
	const sdkPackages = await packSnapshotWorkspacePackages(console);
	const deployedInstanceAiDir = await fs.realpath(
		path.join(config.compiledAppDir, 'node_modules/@n8n/instance-ai'),
	);
	await fs.ensureDir(path.join(deployedInstanceAiDir, WORKSPACE_SDK_BUNDLE_DIR));
	for (const [filename, content] of buildWorkspaceSdkBundleFiles(sdkPackages)) {
		await fs.writeFile(path.join(deployedInstanceAiDir, filename), content);
	}
}

async function prepareNativePackages() {
	const virtualStoreDir = path.join(config.compiledAppDir, 'node_modules/.pnpm');
	const packages = await fs.readdir(virtualStoreDir);
	function packageDir(name) {
		const entries = packages.filter((entry) => entry.startsWith(`${name.replace('/', '+')}@`));
		if (entries.length !== 1) {
			throw new Error(`Expected one ${name} in the closure, found ${entries.length}`);
		}
		return path.join(virtualStoreDir, entries[0], 'node_modules', name);
	}

	// Save pnpm's locked librdkafka source before the strip. Only the Debian
	// builder needs it. Both runtime images exclude this directory.
	await fs.rename(
		path.join(packageDir('@confluentinc/kafka-javascript'), 'deps'),
		path.join(config.compiledAppDir, 'kafka-deps'),
	);

	// `--no-optional` drops the napi-rs bindings. npm rejects regular dependencies
	// for a different host. Add both Linux architectures and C libraries here so
	// the wrappers and the release SBOM can find them in top-level node_modules.
	echo(chalk.yellow('INFO: Adding Linux bindings for @napi-rs/canvas and @napi-rs/image...'));
	// pnpm-lock.yaml holds two documents: pnpm's own install, then the workspace.
	const lockfilePackages = Object.assign(
		{},
		...parseAllDocuments(
			await fs.readFile(path.join(config.rootDir, 'pnpm-lock.yaml'), 'utf8'),
		).map((doc) => doc.toJS()?.packages),
	);

	async function addLinuxBindings(name) {
		const { optionalDependencies } = await fs.readJson(path.join(packageDir(name), 'package.json'));
		const bindings = linuxBindingTargets.map((target) => {
			const binding = `${name}-linux-${target}`;
			const version = optionalDependencies[binding];
			if (!version) throw new Error(`${name} does not list ${binding}`);
			const spec = `${binding}@${version}`;
			const expected = lockfilePackages[spec]?.resolution?.integrity;
			if (!expected) throw new Error(`pnpm-lock.yaml has no integrity for ${spec}`);
			return { binding, spec, expected };
		});

		// Run npm only once per wrapper. Check every tarball before extraction.
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'n8n-napi-bindings-'));
		try {
			const specs = bindings.map(({ spec }) => spec);
			const { stdout } =
				await $`npm pack ${specs} --ignore-scripts --pack-destination ${dir} --json`;
			const tarballs = Object.values(JSON.parse(stdout));
			for (const { binding, spec, expected } of bindings) {
				const tarball = tarballs.find(({ id }) => id === spec);
				if (tarball?.integrity !== expected) {
					throw new Error(`${spec} does not match the pnpm-lock.yaml integrity`);
				}
				const bindingDir = path.join(config.compiledAppDir, 'node_modules', binding);
				await fs.ensureDir(bindingDir);
				await $`tar -xzf ${path.join(dir, tarball.filename)} -C ${bindingDir} --strip-components=1`;
			}
		} finally {
			await fs.remove(dir);
		}
	} finally {
		await fs.remove(bindingTarballDir).catch(() => {});
	}
	await Promise.all([addLinuxBindings('@napi-rs/canvas'), addLinuxBindings('@napi-rs/image')]);
	echo(chalk.green('✅ Linux bindings added'));
}

async function prepareApplication() {
	await Promise.all([addSdkBundle(), prepareNativePackages()]);
	// Size is diagnostic only. A failed traversal during verification still fails the build.
	const measureKb = async (dir) =>
		Number((await $`du -sk ${dir} | cut -f1`.nothrow()).stdout.trim()) || 0;

	const closureKbBefore = await measureKb(config.compiledAppDir);

	echo(chalk.yellow('INFO: Stripping production files and verifying runtime assets...'));
	stripProductionFiles(config.compiledAppDir);
	const sizeAfter = measureKb(config.compiledAppDir);
	const closureFiles = verifyProductionFiles(config.compiledAppDir);
	echo(chalk.green('✅ Runtime assets intact'));

	// Reported, not enforced. A hard budget fails CI on ordinary dependency growth,
	// which costs more than the regression it catches.
	const closureBytes = (await sizeAfter) * 1024;
	if (closureKbBefore > 0 && closureBytes > 0) {
		echo(
			chalk.green(
				`✅ Closure ${((closureKbBefore * 1024) / 1e6).toFixed(0)}MB -> ${(closureBytes / 1e6).toFixed(0)}MB ` +
					`(stripped ${((closureKbBefore * 1024 - closureBytes) / 1e6).toFixed(0)}MB), ${closureFiles} files`,
			),
		);
	} else {
		echo(chalk.yellow('INFO: Closure size unavailable (du could not read the tree)'));
	}
	return closureBytes;
}

async function prepareRunner() {
	// The runners image and images derived from it extend this closure with `pnpm add`
	// (docker/images/runners/Dockerfile, docs "Adding extra dependencies"). That flow
	// was built on the shape the legacy deploy produced, so give the closure that shape:
	// - package.json keeps the source specifiers (`workspace:*`, `catalog:`), not the
	//   `file:` and peer-suffixed specifiers the dedicated-lockfile deploy resolves them
	//   to, which pnpm cannot resolve again outside the workspace.
	// - The virtual store's lockfile records the closure under the project's workspace
	//   path, with an empty root importer, as the legacy deploy did. `pnpm add` prunes
	//   packages no importer needs. It only rewrites the root importer, so the closure
	//   stays reachable through the other one; keyed under `.` instead, the workspace
	//   packages (not on the registry) would fall out of the wanted importer and pnpm
	//   would delete the runner.
	// - The workspace settings and dedicated lockfile point at patch files that only
	//   exist in this checkout.
	echo(chalk.yellow('INFO: Making the task runner closure extendable with pnpm add...'));
	const runnerProjectDir = 'packages/@n8n/task-runner';
	const runnerManifestPath = path.join(config.compiledTaskRunnerDir, 'package.json');
	const sourceManifest = await fs.readJson(
		path.join(config.rootDir, runnerProjectDir, 'package.json'),
	);
	const runnerManifest = await fs.readJson(runnerManifestPath);
	for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
		if (sourceManifest[field]) runnerManifest[field] = sourceManifest[field];
		else delete runnerManifest[field];
	}
	await fs.writeJson(runnerManifestPath, runnerManifest, { spaces: 2 });

	const virtualStoreLockfilePath = path.join(
		config.compiledTaskRunnerDir,
		'node_modules/.pnpm/lock.yaml',
	);
	const virtualStoreLockfile = await fs.readFile(virtualStoreLockfilePath, 'utf8');
	await fs.writeFile(
		virtualStoreLockfilePath,
		rewriteTaskRunnerImporter(virtualStoreLockfile, runnerProjectDir, virtualStoreLockfilePath),
	);
	echo(chalk.green('✅ Task runner closure is extendable'));
}

async function verifyClosures() {
	// Check the production closure for single-instance dependency duplication. A curated
	// library resolving to more than one physical copy silently breaks instanceof /
	// singletons at runtime. Report-first: a duplicate is surfaced loudly but does NOT fail
	// the build — matching the continue-on-error npm-install CI jobs, so a transitive
	// third-party re-split can't hard-break every nightly/release with no config escape.
	// Promote to a hard gate once it has proven stable across releases.
	// Both closures this build produces are checked. The task runner is deployed independently and
	// ships as its own image, and `@n8n/task-runner` is a host package — it carries the curated libs as
	// real dependencies rather than peers, so it is if anything the likelier place for a second copy.
	const verifySingleInstance = async (label, dir) => {
		echo(chalk.yellow(`INFO: Verifying single-instance dependency integrity in ${label}...`));
		// `--dir` rather than `--filter`: a filter that matches nothing exits 0, so a renamed or moved
		// package would report a passing check having run no verifier at all.
		const verifyProcess =
			$`cd ${config.rootDir} && pnpm --dir packages/quality/policy/code-health exec tsx src/cli.ts verify-closure ${dir}`.nothrow();
		verifyProcess.pipe(process.stdout);
		const { exitCode } = await verifyProcess;
		// 0 and 3 are the only codes the verifier itself produces; everything else (tsx failing to load,
		// a missing package or closure, a crash) means the closure was never checked.
		if (exitCode === 0) {
			echo(chalk.green(`✅ Single-instance dependency check passed for ${label}`));
		} else if (exitCode === 3) {
			echo(
				chalk.red(
					`⚠️  Single-instance dependency duplication reported in ${label} (see above) — not failing the build (report-first).`,
				),
			);
		} else {
			echo(
				chalk.red(
					`⚠️  Single-instance verifier failed to run for ${label} (exit ${exitCode}); that closure was NOT checked. This is a tooling error, not a duplication report.`,
				),
			);
		}
	};

	await Promise.all([
		verifySingleInstance('the production closure', config.compiledAppDir),
		verifySingleInstance('the JavaScript task runner closure', config.compiledTaskRunnerDir),
	]);
}

async function generateSbom(generateLicenses) {
	// Generate SBOM + render THIRD_PARTY_LICENSES.md from the deployed runtime closure.
	// Single source of truth: the SBOM. Both the runtime endpoint (packages/cli/) and the
	// release asset (compiled/) get the same SBOM-derived attribution file.
	// Tooling (cdxgen + renderer) is installed in .github/scripts/, alongside other CI
	// scripts, so we don't carry a second isolated install.
	//
	// Default: skip. cdxgen + license rendering adds ~minutes to every build:deploy and
	// is only needed for release and nightly SBOM validation. Those workflows opt in
	// with N8N_GENERATE_LICENSES=true; regular CI Docker prepare runs skip it.
	if (generateLicenses) {
		echo(chalk.yellow('INFO: Generating SBOM and rendering THIRD_PARTY_LICENSES.md...'));
		try {
			const toolingDir = path.join(config.rootDir, '.github', 'scripts');
			// pnpm resolves a relative --lockfile-dir against --dir, so pass an absolute path.
			await $`cd ${config.rootDir} && pnpm install --frozen-lockfile --dir .github/scripts --lockfile-dir ${toolingDir} --ignore-workspace`;
			const generateProcess = $`cd ${toolingDir} && pnpm generate-licenses`;
			generateProcess.pipe(process.stdout);
			await generateProcess;
			echo(chalk.green('✅ SBOM generated and THIRD_PARTY_LICENSES.md rendered'));
		} catch (error) {
			echo(chalk.red(`ERROR: SBOM/license generation failed: ${error.message}`));
			// In CI, fail loudly. A stale or missing THIRD_PARTY_LICENSES.md must never ship —
			// the release workflow uploads it unconditionally and would otherwise publish
			// an incomplete attribution file.
			if (process.env.CI === 'true') {
				throw error;
			}
			echo(chalk.yellow('⚠️  Warning: continuing local build (CI=true would have failed)'));
		}
	} else {
		echo(
			chalk.gray(
				'INFO: Skipping SBOM/license generation (set N8N_GENERATE_LICENSES=true to enable)',
			),
		);
	}
}

const { closureBytes, packageDeployTime } = await deploy();

// Calculate output size
const compiledAppOutputSize = closureBytes
	? `${closureBytes / 1024}K`
	: (await $`du -sh ${config.compiledAppDir} | cut -f1`).stdout.trim();
const compiledTaskRunnerOutputSize = (
	await $`du -sh ${config.compiledTaskRunnerDir} | cut -f1`
).stdout.trim();

// Generate build manifests
const buildManifest = {
	buildTime: new Date().toISOString(),
	artifactSize: compiledAppOutputSize,
	buildDuration: {
		packageBuild: packageBuildTime,
		packageDeploy: packageDeployTime,
		total: getElapsedTime('total_build'),
	},
};

// Copy third-party licenses if they exist
const licensesSourcePath = path.join(config.cliDir, 'THIRD_PARTY_LICENSES.md');
if (await fs.pathExists(licensesSourcePath)) {
	await fs.copy(licensesSourcePath, path.join(config.compiledAppDir, 'THIRD_PARTY_LICENSES.md'));
}

await fs.writeJson(path.join(config.compiledAppDir, 'build-manifest.json'), buildManifest, {
	spaces: 2,
});

const taskRunnerbuildManifest = {
	buildTime: new Date().toISOString(),
	artifactSize: compiledTaskRunnerOutputSize,
	buildDuration: {
		packageBuild: packageBuildTime,
		packageDeploy: packageDeployTime,
		total: getElapsedTime('total_build'),
	},
};

await fs.writeJson(
	path.join(config.compiledTaskRunnerDir, 'build-manifest.json'),
	taskRunnerbuildManifest,
	{
		spaces: 2,
	},
);

echo(chalk.green(`✅ Package deployment completed in ${formatDuration(packageDeployTime)}`));
echo(`INFO: Size of ${config.compiledAppDir}: ${compiledAppOutputSize}`);
printDivider();

// Calculate total time
const totalBuildTime = getElapsedTime('total_build');

// #endregion ===== Main Build Process =====

// #region ===== Final Output =====
echo('');
echo(chalk.green.bold('================ BUILD SUMMARY ================'));
echo(chalk.green('✅ n8n built successfully!'));
echo('');
echo(chalk.blue('📦 Build Output:'));
echo(chalk.green('   n8n:'));
echo(`   Directory:      ${path.resolve(config.compiledAppDir)}`);
echo(`   Size:           ${compiledAppOutputSize}`);
echo('');
echo(chalk.green('   task-runner-javascript:'));
echo(`   Directory:      ${path.resolve(config.compiledTaskRunnerDir)}`);
echo(`   Size:           ${compiledTaskRunnerOutputSize}`);
echo('');
echo(chalk.blue('⏱️  Build Times:'));
echo(`   Package Build:  ${formatDuration(packageBuildTime)}`);
echo(`   Package Deploy: ${formatDuration(packageDeployTime)}`);
echo(chalk.gray('   -----------------------------'));
echo(chalk.bold(`   Total Time:     ${formatDuration(totalBuildTime)}`));
echo('');
echo(chalk.blue('📋 Build Manifests:'));
echo(`   ${path.resolve(config.compiledAppDir)}/build-manifest.json`);
echo(`   ${path.resolve(config.compiledTaskRunnerDir)}/build-manifest.json`);
echo(chalk.green.bold('=============================================='));

// #endregion ===== Final Output =====

// Exit with success
process.exit(0);
