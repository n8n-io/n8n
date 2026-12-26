/**
 * Runs the visual tests with the browser in the pinned Playwright container.
 *
 * Usage: pnpm --filter @n8n/storybook test:visual [vitest arguments], for example `-u`.
 *
 * Vitest and Vite run on this computer. Chromium runs in the container, so each
 * screenshot comes from the same Linux browser and fonts on every computer and
 * in CI. A local `-u` then writes the same reference images that CI compares.
 */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Bump with the `playwright` catalog version, then run `test:visual -u`. */
const PLAYWRIGHT_IMAGE =
	'mcr.microsoft.com/playwright:v1.66.0-noble@sha256:34fd38488e4367bb217f88795119f8f07eb2822ee8684d7f24d3430945319bbe';
const CONTAINER_LABEL = 'n8n.visual-tests=1';
/** Finds this run's container, also one that `docker run` made while a signal stopped it. */
const RUN_LABEL = `n8n.visual-tests.run=${randomUUID()}`;
const SERVER_PORT = 3000;
/** `vitest.visual.config.ts` reads the browser server address from this variable. */
const WS_ENDPOINT_ENV = 'N8N_VISUAL_TESTS_WS_ENDPOINT';
const SERVER_START_TIMEOUT_MS = 180_000;
/**
 * Makes Vitest collect garbage in Chromium after each test file. Without this,
 * the page keeps shared memory from each file until it reaches Chromium's 32 GiB
 * limit. Then the page loses its connection and Vitest stops with "Browser
 * connection was closed". See https://github.com/vitest-dev/vitest/issues/12024.
 *
 * Remove this when the full suite passes without it on a newer Vitest version.
 */
const CHROMIUM_GC_ENV = {
	// Vitest collects only when the free disk space is below this value, so set
	// a value that is larger than any disk.
	VITEST_CHROMIUM_GC_DISK_THRESHOLD_GB: '1000000',
	// Without this, Vitest collects only on Linux hosts.
	VITEST_CHROMIUM_GC_FORCE: '1',
};

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let currentChild: ChildProcess | undefined;

class VisualTestsError extends Error {}

function fail(message: string): never {
	throw new VisualTestsError(message);
}

// Resolve core from Playwright itself: pnpm need not expose it to Storybook.
const playwrightManifest = createRequire(import.meta.url).resolve('playwright/package.json');
const coreManifest = createRequire(playwrightManifest).resolve('playwright-core/package.json');

function checkImageVersion(manifestPath: string) {
	const packageName = path.basename(path.dirname(manifestPath));
	const manifest: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'));
	if (
		typeof manifest !== 'object' ||
		manifest === null ||
		!('version' in manifest) ||
		typeof manifest.version !== 'string'
	) {
		fail(`Cannot read the version of the installed \`${packageName}\` package.`);
	}

	const imageVersion = /:v(\d+\.\d+\.\d+)-/.exec(PLAYWRIGHT_IMAGE)?.[1];
	if (imageVersion !== manifest.version) {
		fail(
			`The Playwright image is ${imageVersion ?? 'unknown'}, but the installed \`${packageName}\` package is ${manifest.version}. ` +
				'Set PLAYWRIGHT_IMAGE in scripts/run-visual-tests.ts to the same version, then run `test:visual -u`.',
		);
	}
}

function checkDocker() {
	if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
		fail('The visual tests need a running Docker engine. Start Docker, then run them again.');
	}
}

/** Runs a command to its end and gives its output. Signals reach it through `currentChild`. */
async function run(command: string, args: string[]) {
	return await new Promise<{ code: number | null; stdout: string; stderr: string }>(
		(resolve, reject) => {
			const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
			currentChild = child;
			let stdout = '';
			let stderr = '';
			child.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
			child.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
			child.on('error', reject);
			child.on('close', (code) => {
				currentChild = undefined;
				resolve({ code, stdout, stderr });
			});
		},
	);
}

function removeContainers() {
	const ids = spawnSync('docker', ['ps', '--all', '--quiet', '--filter', `label=${RUN_LABEL}`], {
		encoding: 'utf8',
	})
		.stdout?.split('\n')
		.filter(Boolean);
	if (ids?.length) spawnSync('docker', ['rm', '--force', ...ids], { stdio: 'ignore' });
}

async function startBrowserServer(): Promise<string> {
	const started = await run('docker', [
		'run',
		'--detach',
		// No `--rm`: when the server fails to start, its logs must stay readable.
		// `removeContainers()` removes the container at the end of every run.
		'--init',
		// Playwright's advice for Chromium in Docker, against out-of-memory crashes.
		'--ipc=host',
		'--label',
		CONTAINER_LABEL,
		'--label',
		RUN_LABEL,
		'--publish',
		`127.0.0.1::${SERVER_PORT}`,
		// Only the server code comes from this checkout. The image supplies Chromium and fonts.
		'--mount',
		`type=bind,"src=${path.dirname(coreManifest).replaceAll('"', '""')}",dst=/playwright-core,readonly`,
		PLAYWRIGHT_IMAGE,
		'node',
		'/playwright-core/cli.js',
		'run-server',
		'--port',
		String(SERVER_PORT),
		'--host',
		'0.0.0.0',
	]);
	const containerId = started.stdout.trim();
	if (started.code !== 0 || !containerId) {
		fail(`Cannot start the Playwright container:\n${started.stderr}`);
	}

	const deadline = Date.now() + SERVER_START_TIMEOUT_MS;
	while (Date.now() < deadline) {
		const logs = await run('docker', ['logs', containerId]);
		const output = `${logs.stdout}${logs.stderr}`;
		const state = await run('docker', ['inspect', '--format', '{{.State.Status}}', containerId]);
		if (logs.code !== 0 || state.stdout.trim() !== 'running') {
			fail(`The Playwright container stopped before its server started:\n${output}`);
		}
		if (output.includes('Listening on')) {
			const port = await run('docker', ['port', containerId, String(SERVER_PORT)]);
			const hostPort = /:(\d+)\s*$/m.exec(port.stdout)?.[1];
			if (!hostPort) fail('Cannot read the published port of the Playwright container.');
			return `ws://127.0.0.1:${hostPort}/`;
		}
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	fail(`The Playwright server did not start in ${SERVER_START_TIMEOUT_MS / 1000} s.`);
}

async function runVitest(wsEndpoint: string, args: string[]): Promise<number> {
	return await new Promise((resolve, reject) => {
		const child = spawn(
			process.execPath,
			[
				path.join(packageDir, 'node_modules/vitest/vitest.mjs'),
				'run',
				'--config',
				'vitest.visual.config.ts',
				...args,
			],
			{
				cwd: packageDir,
				stdio: 'inherit',
				env: { ...process.env, ...CHROMIUM_GC_ENV, [WS_ENDPOINT_ENV]: wsEndpoint },
			},
		);
		currentChild = child;
		child.on('error', reject);
		child.on('close', (code) => {
			currentChild = undefined;
			resolve(code ?? 1);
		});
	});
}

/** Stops the running command, waits until it exits, then removes the container. */
function stop(signal: NodeJS.Signals, exitCode: number) {
	const child = currentChild;
	const exit = () => {
		removeContainers();
		process.exit(exitCode);
	};
	if (child?.exitCode !== null || child.signalCode !== null) {
		exit();
		return;
	}
	child.once('close', exit);
	child.kill(signal);
	setTimeout(() => child.kill('SIGKILL'), 5_000).unref();
}

process.on('SIGINT', () => stop('SIGINT', 130));
process.on('SIGTERM', () => stop('SIGTERM', 143));

const args = process.argv.slice(2);
// pnpm passes a leading `--` through to the script.
if (args[0] === '--') args.shift();

try {
	checkImageVersion(playwrightManifest);
	checkImageVersion(coreManifest);
	checkDocker();
	const wsEndpoint = await startBrowserServer();
	process.exitCode = await runVitest(wsEndpoint, args);
} catch (error) {
	if (!(error instanceof VisualTestsError)) throw error;
	console.error(error.message);
	process.exitCode = 1;
} finally {
	removeContainers();
}
