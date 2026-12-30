/**
 * Compares the design-system screenshots of a PR with its base, for the
 * `Visual tests` job.
 *
 * 1. It uses the stored `master` baseline that the job downloaded into
 *    REFERENCE_DIR. With no usable baseline, it renders the base commit in a
 *    Git worktree, with the base's own dependencies, into REFERENCE_DIR.
 * 2. It renders the head against REFERENCE_DIR.
 * 3. It sorts each screenshot into changed, new or error, and copies the
 *    images of each one to DIFF_ARTIFACT_DIR. RESULT_FILE there describes each
 *    one for `comment-visual.mjs`.
 *
 * The base render never fails the job: a screenshot that the base cannot
 * render has no reference, so it shows as new. Only the head causes errors.
 *
 * Env: BASE_REF, REFERENCE_DIR, DIFF_ARTIFACT_DIR and RUNNER_TEMP. With a stored
 * baseline, also BASELINE_RUN_ID and BASELINE_DOWNLOAD, the download step's outcome.
 * Outputs: `changed`, `new` and `errors`, as counts.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { appendStepSummary, ensureEnvVar, sh, writeGithubOutput } from '../github-helpers.mjs';

const STORYBOOK_DIR = 'packages/frontend/@n8n/storybook';
/** `vitest.visual.config.ts` writes actual, diff and new images here. */
const DIFF_DIR = `${STORYBOOK_DIR}/.vitest/visual`;
/** A change to these files can change every result, so the summary warns about it. */
export const TOOLING_FILES = [
	`${STORYBOOK_DIR}/vitest.visual.config.ts`,
	`${STORYBOOK_DIR}/.storybook/visual-setup.ts`,
	`${STORYBOOK_DIR}/package.json`,
];
/** The base render's JSON report, beside its references. `test-visual-baseline.yml` stores it too. */
export const BASE_REPORT = 'base-report.json';
export const ARTIFACT_NAME = 'visual-test-diffs';
/** The result in the artifact, which `comment-visual.mjs` reads. */
export const RESULT_FILE = 'visual-result.json';

const MISMATCH = 'Screenshot does not match the stored reference';
/** Vitest prints this, and leaves unhandled errors out of its JSON report. */
const UNHANDLED_ERRORS = /Vitest caught \d+ unhandled errors?/;
/** Enough log to hold the banner when a chunk boundary splits it. */
const LOG_TAIL_LENGTH = 512;
const MISSING = 'No existing reference screenshot found';
/** `<name>-<kind>-<browser>-<platform>.png`, the names Vitest gives in the diff directory. */
const DIFF_FILE = /^(.+)-(actual|diff|reference)(-[^-]+-[^-]+\.png)$/;
// With no reference, Vitest writes the new screenshot as `-reference-` in the
// diff directory, so that file is the head image of a new screenshot.
const DIFF_KIND_FIELD = { actual: 'actual', diff: 'diff', reference: 'head' };
/** Vitest's two reasons for a mismatch. With another size, it writes no diff image. */
const PIXEL_DIFFERENCE = /\d+ pixels \(ratio [\d.]+\)/;
const SIZE_DIFFERENCE = /image dimensions to be (\d+×\d+)px, but received (\d+×\d+)px/;

/**
 * @typedef {{ dir: string, name: string, referenceName: string, actual?: string, diff?: string, head?: string }} Shot
 *   `dir` is `<story dir>/<story file>`. The image fields are paths in the diff directory.
 * @typedef {{ status: string, fullName: string, failureMessages: string[], meta?: { storyId?: string } }} AssertionResult
 * @typedef {{ numFailedTests: number, testResults: Array<{ name: string, status: string, message?: string,
 *             assertionResults: AssertionResult[] }> }} VitestReport
 * @typedef {{ changed: Shot[], new: Shot[], errors: string[] }} Classification
 * @typedef {{ file: string, name: string, story: string, state: string, theme: string, difference: string }} ShotDescription
 *   `file` is the story file and `name` the screenshot, so `<file>/<name>` is its folder in the artifact.
 *   `state` is empty for a story at rest. `difference` is empty for a new screenshot.
 * @typedef {{ changed: ShotDescription[], new: ShotDescription[], errors: string[], baseReportFound: boolean,
 *             toolingChanges: string[] }} VisualResult
 */

/** @param {string} message */
const firstLine = (message) => message.trim().split('\n')[0];

/** @param {string} message */
const isScreenshotFailure = (message) => message.includes(MISMATCH) || message.includes(MISSING);

/**
 * @param {VitestReport | null} report
 * @param {number} exitCode
 */
function reportErrors(report, exitCode) {
	if (!report) return ['The head render wrote no report. Read the job log.'];
	const errors = [];
	for (const file of report.testResults) {
		if (file.status === 'failed' && file.message)
			errors.push(`${file.name}: ${firstLine(file.message)}`);
		for (const test of file.assertionResults) {
			if (test.status !== 'failed') continue;
			const other = test.failureMessages.filter((message) => !isScreenshotFailure(message));
			if (other.length > 0 || test.failureMessages.length === 0) {
				errors.push(`${test.fullName}: ${firstLine(other[0] ?? 'failed with no message')}`);
			}
		}
	}
	if (errors.length === 0 && exitCode !== 0 && report.numFailedTests === 0) {
		errors.push(`The head render exited with ${exitCode}, but no test failed. Read the job log.`);
	}
	return errors;
}

/**
 * Sorts the head render's results. Images come from the diff directory, and
 * errors are failures that are not a changed or a missing screenshot.
 *
 * @param {{ headReport: VitestReport | null, headExitCode: number, headUnhandledErrors?: boolean,
 *           diffFiles: string[] }} input
 *   `headUnhandledErrors` is true when the head log reports unhandled errors, which the JSON report omits.
 *   `diffFiles` are paths relative to the diff directory.
 * @returns {Classification}
 */
export function classify({ headReport, headExitCode, headUnhandledErrors = false, diffFiles }) {
	/** @type {Map<string, Shot>} */
	const shots = new Map();
	for (const file of diffFiles) {
		const match = DIFF_FILE.exec(path.basename(file));
		if (!match) continue;
		const [, name, kind, suffix] = match;
		const dir = path.dirname(file);
		const key = path.join(dir, name);
		const shot = shots.get(key) ?? { dir, name, referenceName: `${name}${suffix}` };
		shot[DIFF_KIND_FIELD[/** @type {keyof typeof DIFF_KIND_FIELD} */ (kind)]] = file;
		shots.set(key, shot);
	}
	const sorted = [...shots.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([, shot]) => shot);
	const changed = sorted.filter((shot) => shot.actual);
	const added = sorted.filter((shot) => !shot.actual && shot.head);
	const errors = reportErrors(headReport, headExitCode);
	if (headUnhandledErrors) {
		errors.push('The head render had unhandled errors. Read the job log.');
	}

	// Each screenshot is a soft assertion, so each changed or new one gives one
	// failure message and one image. Fewer images means the names or the folder
	// changed, and a change could pass unseen.
	const screenshotFailures = (headReport?.testResults ?? [])
		.flatMap((file) => file.assertionResults)
		.flatMap((test) => test.failureMessages)
		.filter(isScreenshotFailure).length;
	const images = changed.length + added.length;
	if (screenshotFailures > images) {
		errors.push(
			`${screenshotFailures} screenshots failed, but ${DIFF_DIR} has ${images} images for them. Check that vitest.visual.config.ts still writes its diffs there with the expected names.`,
		);
	}
	return { changed, new: added, errors };
}

/** @param {string} message */
function differenceOf(message) {
	const size = SIZE_DIFFERENCE.exec(message);
	if (size) return `size ${size[1]} px → ${size[2]} px`;
	return PIXEL_DIFFERENCE.exec(message)?.[0] ?? '';
}

/**
 * Describes each changed and new screenshot in words that a reviewer knows.
 * A failure message names the image it wrote, which links the image to its story.
 *
 * @param {{ result: Classification, headReport: VitestReport | null, baseReportFound: boolean,
 *           toolingChanges: string[] }} input
 * @returns {VisualResult}
 */
export function describeResult({ result, headReport, baseReportFound, toolingChanges }) {
	/** @type {Map<string, { test: AssertionResult, message: string }>} */
	const failures = new Map();
	for (const test of (headReport?.testResults ?? []).flatMap((file) => file.assertionResults)) {
		for (const message of test.failureMessages.map(stripVTControlCharacters)) {
			for (const line of message.split('\n')) {
				const [, image] = line.split(`${DIFF_DIR}/`);
				if (image) failures.set(image.trim(), { test, message });
			}
		}
	}
	/** @param {Shot} shot @returns {ShotDescription} */
	const describe = ({ dir, name, actual, head }) => {
		const failure = failures.get(/** @type {string} */ (actual ?? head));
		// The name is `<story id>[-<state>]-<theme>`, and Vitest writes `--` as `-`.
		const [, untilTheme, theme] = /^(.+)-(light|dark)$/.exec(name) ?? [null, name, ''];
		const storyId = failure?.test.meta?.storyId?.replace(/-+/g, '-');
		return {
			file: dir,
			name,
			story: failure?.test.fullName ?? name,
			state:
				storyId && untilTheme.startsWith(`${storyId}-`) ? untilTheme.slice(storyId.length + 1) : '',
			theme,
			difference: failure ? differenceOf(failure.message) : '',
		};
	};
	return {
		changed: result.changed.map(describe),
		new: result.new.map(describe),
		errors: result.errors,
		baseReportFound,
		toolingChanges,
	};
}

/** @param {string} storyFile */
export const componentOf = (storyFile) => path.basename(storyFile).replace(/\.stories\.\w+$/, '');

/**
 * The warnings that a reviewer needs before an approval, as Markdown lines.
 *
 * @param {{ baseReportFound: boolean, toolingChanges: string[] }} input
 */
export function renderWarnings({ baseReportFound, toolingChanges }) {
	const lines = [];
	if (toolingChanges.length > 0) {
		lines.push(
			'> [!WARNING]',
			`> This PR changes the visual test tooling: ${toolingChanges.map((file) => `\`${file}\``).join(', ')}. Review these changes before you approve.`,
			'',
		);
	}
	if (!baseReportFound) {
		lines.push(
			'> [!WARNING]',
			'> Base render failed: rerun before you approve. Every screenshot shows as new.',
			'',
		);
	}
	return lines;
}

/**
 * @param {{ result: Classification, baseline: { runId: string, url: string } | null, baseRef: string,
 *           baseReportFound: boolean, toolingChanges: string[] }} input
 *   `baseline` is the stored `master` baseline that the job used, or null when it rendered the base.
 */
export function renderSummary({ result, baseline, baseRef, baseReportFound, toolingChanges }) {
	const lines = ['## Visual tests', ''];
	lines.push(
		baseline
			? `Baseline: \`master\` run [${baseline.runId}](${baseline.url}).`
			: `Baseline: rendered in this run from \`${baseRef}\`.`,
		'',
	);
	lines.push(
		...renderWarnings({ baseReportFound, toolingChanges }),
		'| Changed | New | Errors |',
		'| --- | --- | --- |',
		`| ${result.changed.length} | ${result.new.length} | ${result.errors.length} |`,
		'',
	);
	/** @param {string} title @param {string[]} items */
	const section = (title, items) => {
		if (items.length > 0) lines.push(`### ${title}`, '', ...items.map((item) => `- ${item}`), '');
	};
	/** @param {Shot} shot */
	const shotName = (shot) => `\`${path.join(shot.dir, shot.name)}\``;
	section('Changed', result.changed.map(shotName));
	section('New', result.new.map(shotName));
	section(
		'Errors',
		result.errors.map((error) => `\`${error}\``),
	);
	if (result.changed.length + result.new.length > 0) {
		lines.push(
			`Download the \`${ARTIFACT_NAME}\` artifact of this run. Each screenshot has a folder with \`base.png\`, \`head.png\` and \`diff.png\`. A new screenshot has only \`head.png\`.`,
		);
	}
	if (result.errors.length > 0) {
		lines.push('Errors fail the job. The `visual:approved` label does not approve them.');
	}
	return lines.join('\n');
}

/**
 * Copies the images of each changed and new screenshot to
 * `<artifactDir>/<story dir>/<story file>/<name>/`.
 *
 * @param {{ result: Classification, diffDir: string, referenceDir: string, artifactDir: string }} input
 */
export function buildDiffArtifact({ result, diffDir, referenceDir, artifactDir }) {
	/** @param {Shot} shot @param {Record<string, string | undefined>} images */
	const copy = (shot, images) => {
		const out = path.join(artifactDir, shot.dir, shot.name);
		mkdirSync(out, { recursive: true });
		for (const [target, source] of Object.entries(images)) {
			if (source) copyFileSync(source, path.join(out, target));
		}
	};
	for (const shot of result.changed) {
		copy(shot, {
			'base.png': path.join(referenceDir, shot.dir, shot.referenceName),
			'head.png': path.join(diffDir, /** @type {string} */ (shot.actual)),
			'diff.png': shot.diff && path.join(diffDir, shot.diff),
		});
	}
	for (const shot of result.new) {
		copy(shot, { 'head.png': path.join(diffDir, /** @type {string} */ (shot.head)) });
	}
}

/**
 * The base and head can use different Playwright versions. Check each install separately.
 * @param {string} cwd
 * @param {string} [cache]
 */
export function cachedBrowserPath(cwd, cache = '/opt/playwright-browsers') {
	const marker = path.join(cache, '.playwright-version');
	const manifest = path.join(cwd, STORYBOOK_DIR, 'node_modules/playwright/package.json');
	if (!existsSync(marker) || !existsSync(manifest)) return;
	const { version } = JSON.parse(readFileSync(manifest, 'utf8'));
	if (readFileSync(marker, 'utf8').trim() === version) return cache;
}

/**
 * Runs `test:visual` in a checkout. Returns its exit code, and whether its log
 * reports unhandled errors.
 *
 * @param {string} cwd
 * @param {string} referenceDir
 * @param {string} reportFile
 * @param {string[]} [extraArgs]
 */
export async function runVisualTests(cwd, referenceDir, reportFile, extraArgs = []) {
	const env = {
		...process.env,
		CI: 'true',
		N8N_VISUAL_REFERENCE_DIR: referenceDir,
		PLAYWRIGHT_BROWSERS_PATH: cachedBrowserPath(cwd),
	};
	if (!env.PLAYWRIGHT_BROWSERS_PATH) {
		// Do not change the runner's shared browser cache during a Playwright upgrade.
		env.PLAYWRIGHT_BROWSERS_PATH = path.join(cwd, STORYBOOK_DIR, 'node_modules/.playwright');
		const install = spawnSync(
			'pnpm',
			['--filter', '@n8n/storybook', 'exec', 'playwright', 'install', '--only-shell', 'chromium'],
			{ cwd, env, stdio: 'inherit' },
		);
		if (install.error) throw install.error;
		if (install.status !== 0) return { code: install.status ?? 1, unhandledErrors: false };
	}
	const child = spawn(
		'pnpm',
		[
			'--filter',
			'@n8n/storybook',
			'test:visual',
			'--reporter=default',
			'--reporter=json',
			`--outputFile.json=${reportFile}`,
			...extraArgs,
		],
		{
			cwd,
			stdio: ['ignore', 'pipe', 'pipe'],
			env,
		},
	);
	// Stream the log as it comes, so a render that hangs until the timeout still
	// leaves it in the job log, and look for the unhandled-errors banner in it.
	let unhandledErrors = false;
	let tail = '';
	/** @param {NodeJS.WriteStream} out */
	const forward = (out) => (/** @type {Buffer} */ chunk) => {
		out.write(chunk);
		tail = `${tail}${chunk.toString()}`;
		if (UNHANDLED_ERRORS.test(tail)) unhandledErrors = true;
		tail = tail.slice(-LOG_TAIL_LENGTH);
	};
	child.stdout.on('data', forward(process.stdout));
	child.stderr.on('data', forward(process.stderr));
	const code = await new Promise((resolve, reject) => {
		child.on('error', reject);
		child.on('close', (status) => resolve(status ?? 1));
	});
	return { code, unhandledErrors };
}

/**
 * Renders the base commit with its own tooling and dependencies.
 *
 * @param {string} baseRef
 * @param {string} referenceDir
 * @param {string} tempDir
 */
async function renderBase(baseRef, referenceDir, tempDir) {
	const worktree = path.join(tempDir, 'visual-base');
	sh('git', ['worktree', 'add', '--detach', worktree, baseRef]);
	mkdirSync(referenceDir, { recursive: true });
	// `setup-nodejs` trusts the lockfile too: SafeChain checks the packages it installs.
	const install = spawnSync('pnpm', ['install', '--frozen-lockfile', '--trust-lockfile'], {
		cwd: worktree,
		stdio: 'inherit',
	});
	if (install.error) throw install.error;
	if (install.status !== 0) {
		console.log(
			`::warning::The base install exited with ${install.status}. Every screenshot shows as new.`,
		);
		return;
	}
	// `-u` goes last, because it reads the next word as its value.
	const { code } = await runVisualTests(
		worktree,
		referenceDir,
		path.join(referenceDir, BASE_REPORT),
		['-u'],
	);
	console.log(`The base render exited with ${code}. That does not fail this job.`);
}

/** @param {string} file */
/**
 * Reads a Vitest JSON report. A missing or cut-short report counts as no report.
 *
 * @param {string} file
 * @returns {VitestReport | null}
 */
export function readReport(file) {
	if (!existsSync(file)) return null;
	try {
		return JSON.parse(readFileSync(file, 'utf8'));
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		console.log(`::warning::${file} is not valid JSON (${error.message}). It counts as no report.`);
		return null;
	}
}

/**
 * Says whether a render wrote every screenshot: its report has tests, and no
 * test or file failed. A baseline with gaps would show the missing screenshots
 * as new on every PR. A report of another shape counts as incomplete, because
 * a stored report comes from outside this job.
 *
 * @param {VitestReport | null} report
 */
export function isCompleteRender(report) {
	const files = report?.testResults;
	return (
		report?.numFailedTests === 0 &&
		Array.isArray(files) &&
		files.length > 0 &&
		files.every(
			(file) =>
				file?.status !== 'failed' &&
				Array.isArray(file?.assertionResults) &&
				file.assertionResults.every((test) => test && test.status !== 'failed'),
		)
	);
}

/**
 * Says why the job cannot use the stored baseline, or null when it can.
 *
 * @param {{ downloaded: boolean, report: VitestReport | null }} input
 */
export function storedBaselineProblem({ downloaded, report }) {
	if (!downloaded) return 'the download failed';
	if (!report) return `it has no readable ${BASE_REPORT}`;
	if (!isCompleteRender(report)) return 'some stories did not render on `master`';
	return null;
}

/**
 * Gives the stored baseline in REFERENCE_DIR, or null when the job cannot use
 * it. The baseline only saves time, so a problem gives a warning, and the job
 * renders the base into an empty REFERENCE_DIR.
 *
 * @param {string} runId
 * @param {string} referenceDir
 */
function useStoredBaseline(runId, referenceDir) {
	const downloaded = process.env.BASELINE_DOWNLOAD === 'success';
	const problem = storedBaselineProblem({
		downloaded,
		report: downloaded ? readReport(path.join(referenceDir, BASE_REPORT)) : null,
	});
	if (problem) {
		console.log(
			`::warning::The job does not use the stored baseline of run ${runId}: ${problem}. It renders the base.`,
		);
		rmSync(referenceDir, { recursive: true, force: true });
		return null;
	}
	const { GITHUB_SERVER_URL, GITHUB_REPOSITORY } = process.env;
	return { runId, url: `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${runId}` };
}

/** @param {string} dir */
function listFiles(dir) {
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)));
}

export async function main() {
	const baseRef = ensureEnvVar('BASE_REF');
	const referenceDir = ensureEnvVar('REFERENCE_DIR');
	const artifactDir = ensureEnvVar('DIFF_ARTIFACT_DIR');
	const tempDir = ensureEnvVar('RUNNER_TEMP');
	const baselineRunId = process.env.BASELINE_RUN_ID ?? '';

	const baseline = baselineRunId ? useStoredBaseline(baselineRunId, referenceDir) : null;
	if (!baseline) await renderBase(baseRef, referenceDir, tempDir);

	const headReportFile = path.join(tempDir, 'visual-head-report.json');
	rmSync(DIFF_DIR, { recursive: true, force: true });
	const head = await runVisualTests(process.cwd(), referenceDir, headReportFile);

	const headReport = readReport(headReportFile);
	const result = classify({
		headReport,
		headExitCode: head.code,
		headUnhandledErrors: head.unhandledErrors,
		diffFiles: listFiles(DIFF_DIR),
	});
	const toolingChanges = sh('git', ['diff', '--name-only', baseRef, 'HEAD', '--', ...TOOLING_FILES])
		.split('\n')
		.filter(Boolean);
	const baseReportFound = existsSync(path.join(referenceDir, BASE_REPORT));

	if (result.changed.length + result.new.length + result.errors.length > 0) {
		buildDiffArtifact({ result, diffDir: DIFF_DIR, referenceDir, artifactDir });
		mkdirSync(artifactDir, { recursive: true });
		if (existsSync(headReportFile))
			copyFileSync(headReportFile, path.join(artifactDir, 'head-report.json'));
		writeFileSync(
			path.join(artifactDir, RESULT_FILE),
			JSON.stringify(describeResult({ result, headReport, baseReportFound, toolingChanges })),
		);
	}

	appendStepSummary(
		renderSummary({
			result,
			baseline,
			baseRef,
			baseReportFound,
			toolingChanges,
		}),
	);
	writeGithubOutput({
		changed: String(result.changed.length),
		new: String(result.new.length),
		errors: String(result.errors.length),
	});
}

if (import.meta.url === `file://${process.argv[1]}`) {
	await main();
}
