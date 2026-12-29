import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
	buildDiffArtifact,
	cachedBrowserPath,
	classify,
	describeResult,
	isCompleteRender,
	readReport,
	renderSummary,
	runVisualTests,
	storedBaselineProblem,
} from './compare-visual.mjs';

const BUTTON = 'components/N8nButton/Button.stories.ts';
const MISMATCH =
	'Error: Screenshot does not match the stored reference.\n12 pixels (ratio 0.01) are different.';
const MISSING = 'Error: No existing reference screenshot found.';

const report = (...tests) => ({
	numFailedTests: tests.filter((test) => test.status === 'failed').length,
	testResults: [
		{ name: `/repo/design-system/src/${BUTTON}`, status: 'failed', assertionResults: tests },
	],
});
const failed = (fullName, ...failureMessages) => ({ status: 'failed', fullName, failureMessages });
const summaryOf = (result, overrides = {}) =>
	renderSummary({
		result,
		baseline: null,
		baseRef: 'abc1234',
		baseReportFound: true,
		toolingChanges: [],
		...overrides,
	});

describe('classify', () => {
	it('sorts a mismatch as changed', () => {
		const result = classify({
			headReport: report(failed('Core/Button Default', MISMATCH)),
			headExitCode: 1,
			diffFiles: [
				`${BUTTON}/core-button-default-light-actual-chromium-linux.png`,
				`${BUTTON}/core-button-default-light-diff-chromium-linux.png`,
			],
		});
		assert.deepEqual(result.changed, [
			{
				dir: BUTTON,
				name: 'core-button-default-light',
				referenceName: 'core-button-default-light-chromium-linux.png',
				actual: `${BUTTON}/core-button-default-light-actual-chromium-linux.png`,
				diff: `${BUTTON}/core-button-default-light-diff-chromium-linux.png`,
			},
		]);
		assert.deepEqual(result.new, []);
		assert.deepEqual(result.errors, []);
	});

	it('sorts an unstable screenshot as an error', () => {
		const result = classify({
			headReport: report(
				failed(
					'Core/Button Default',
					'Error: Could not capture a stable screenshot within 5000ms.',
				),
			),
			headExitCode: 1,
			diffFiles: [],
		});
		assert.deepEqual(result.changed, []);
		assert.deepEqual(result.errors, [
			'Core/Button Default: Error: Could not capture a stable screenshot within 5000ms.',
		]);
	});

	it('sorts a screenshot that the base could not render as new', () => {
		const result = classify({
			headReport: report(failed('Core/Button Loading', MISSING)),
			headExitCode: 1,
			diffFiles: [`${BUTTON}/core-button-loading-dark-reference-chromium-linux.png`],
		});
		assert.deepEqual(
			result.new.map((shot) => shot.head),
			[`${BUTTON}/core-button-loading-dark-reference-chromium-linux.png`],
		);
		assert.deepEqual(result.changed, []);
		assert.deepEqual(result.errors, []);
	});

	it('keeps an error beside changed screenshots of the same test', () => {
		const result = classify({
			headReport: report(failed('Core/Button Default', MISMATCH, 'Error: locator not found')),
			headExitCode: 1,
			diffFiles: [`${BUTTON}/core-button-default-light-actual-chromium-linux.png`],
		});
		assert.equal(result.changed.length, 1);
		assert.deepEqual(result.errors, ['Core/Button Default: Error: locator not found']);
	});

	it('gives an error when the head render wrote no report', () => {
		const result = classify({ headReport: null, headExitCode: 1, diffFiles: [] });
		assert.match(result.errors[0], /wrote no report/);
	});

	it('gives an error when the head render failed with no failed test', () => {
		const result = classify({ headReport: report(), headExitCode: 1, diffFiles: [] });
		assert.match(result.errors[0], /exited with 1, but no test failed/);
	});

	it('gives an error for a stories file that fails to load', () => {
		const headReport = report();
		headReport.testResults[0].message = 'SyntaxError: Unexpected token';
		const result = classify({ headReport, headExitCode: 1, diffFiles: [] });
		assert.match(result.errors[0], /Button\.stories\.ts: SyntaxError: Unexpected token/);
	});

	it('gives an error when screenshots failed but no image was written', () => {
		const result = classify({
			headReport: report(failed('a', MISMATCH), failed('b', MISMATCH), failed('c', MISSING)),
			headExitCode: 1,
			diffFiles: [],
		});
		assert.deepEqual(result.changed, []);
		assert.deepEqual(result.new, []);
		assert.match(result.errors[0], /3 screenshots failed, but .* has 0 images/);
	});

	it('gives an error when the images have other names', () => {
		const result = classify({
			headReport: report(failed('a', MISMATCH)),
			headExitCode: 1,
			diffFiles: [`${BUTTON}/core-button-default-light.png`],
		});
		assert.match(result.errors[0], /1 screenshots failed, but .* has 0 images/);
	});

	it('gives an error when there are fewer images than screenshot failures', () => {
		const result = classify({
			headReport: report(failed('a', MISMATCH), failed('b', MISMATCH)),
			headExitCode: 1,
			diffFiles: [`${BUTTON}/a-light-actual-chromium-linux.png`],
		});
		assert.equal(result.changed.length, 1);
		assert.match(result.errors[0], /2 screenshots failed, but .* has 1 images/);
	});

	it('gives an error for unhandled errors beside changed screenshots', () => {
		const result = classify({
			headReport: report(failed('a', MISMATCH)),
			headExitCode: 1,
			headUnhandledErrors: true,
			diffFiles: [`${BUTTON}/a-light-actual-chromium-linux.png`],
		});
		assert.equal(result.changed.length, 1);
		assert.match(result.errors[0], /unhandled errors/);
	});

	it('passes a clean run', () => {
		const result = classify({ headReport: report(), headExitCode: 0, diffFiles: [] });
		assert.deepEqual(result, { changed: [], new: [], errors: [] });
	});
});

describe('cachedBrowserPath', () => {
	it('only reuses a browser that matches the checkout’s Playwright version', () => {
		const root = mkdtempSync(path.join(tmpdir(), 'visual-browser-'));
		try {
			const pkg = path.join(root, 'packages/frontend/@n8n/storybook/node_modules/playwright');
			mkdirSync(pkg, { recursive: true });
			writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ version: '1.66.0' }));
			assert.equal(cachedBrowserPath(root, root), undefined);
			writeFileSync(path.join(root, '.playwright-version'), '1.65.0');
			assert.equal(cachedBrowserPath(root, root), undefined);
			writeFileSync(path.join(root, '.playwright-version'), '1.66.0\n');
			assert.equal(cachedBrowserPath(root, root), root);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe('runVisualTests', () => {
	it('returns the exit code and finds the unhandled-errors banner across chunks', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'visual-run-'));
		const savedPath = process.env.PATH;
		try {
			// A fake pnpm that writes the coloured banner in two pieces, then fails.
			writeFileSync(
				path.join(root, 'pnpm'),
				[
					'#!/usr/bin/env node',
					"if (process.argv.includes('install')) process.exit(0);",
					"process.stdout.write('\\x1b[31mVitest caught 2 unhan');",
					"setTimeout(() => { process.stdout.write('dled errors during the test run.\\n'); process.exit(1); }, 50);",
				].join('\n'),
				{ mode: 0o755 },
			);
			process.env.PATH = `${root}${path.delimiter}${savedPath}`;
			assert.deepEqual(await runVisualTests(root, root, path.join(root, 'report.json')), {
				code: 1,
				unhandledErrors: true,
			});
		} finally {
			process.env.PATH = savedPath;
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe('readReport', () => {
	it('treats a missing or cut-short report as no report', () => {
		const root = mkdtempSync(path.join(tmpdir(), 'visual-report-'));
		try {
			const file = path.join(root, 'report.json');
			assert.equal(readReport(file), null);
			writeFileSync(file, '{"numFailedTests": 0, "testRes');
			assert.equal(readReport(file), null);
			writeFileSync(file, '{"numFailedTests": 0, "testResults": []}');
			assert.deepEqual(readReport(file), { numFailedTests: 0, testResults: [] });
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe('isCompleteRender', () => {
	const passed = (fullName) => ({ status: 'passed', fullName, failureMessages: [] });
	const fileReport = (status, ...tests) => ({
		numFailedTests: tests.filter((test) => test.status === 'failed').length,
		testResults: [{ name: BUTTON, status, assertionResults: tests }],
	});

	it('accepts a report in which every story rendered', () => {
		assert.equal(isCompleteRender(fileReport('passed', passed('Core/Button Default'))), true);
	});

	it('rejects no report, an empty report, a failed story and a failed file', () => {
		assert.equal(isCompleteRender(null), false);
		assert.equal(isCompleteRender({ numFailedTests: 0, testResults: [] }), false);
		assert.equal(isCompleteRender(report(failed('Core/Button Default', 'boom'))), false);
		assert.equal(isCompleteRender(fileReport('failed')), false);
	});

	it('rejects a report with another shape instead of throwing', () => {
		assert.equal(isCompleteRender({}), false);
		assert.equal(isCompleteRender({ numFailedTests: 0, testResults: [{ name: BUTTON }] }), false);
	});

	it('rejects a report with an empty entry instead of throwing', () => {
		assert.equal(isCompleteRender({ numFailedTests: 0, testResults: [null] }), false);
		assert.equal(
			isCompleteRender({
				numFailedTests: 0,
				testResults: [{ name: BUTTON, status: 'passed', assertionResults: [null] }],
			}),
			false,
		);
	});
});

describe('storedBaselineProblem', () => {
	const complete = {
		numFailedTests: 0,
		testResults: [{ name: BUTTON, status: 'passed', assertionResults: [] }],
	};

	it('uses a downloaded and complete baseline', () => {
		assert.equal(storedBaselineProblem({ downloaded: true, report: complete }), null);
	});

	it('names why a baseline cannot be used', () => {
		assert.equal(
			storedBaselineProblem({ downloaded: false, report: complete }),
			'the download failed',
		);
		assert.equal(
			storedBaselineProblem({ downloaded: true, report: null }),
			'it has no readable base-report.json',
		);
		assert.equal(
			storedBaselineProblem({
				downloaded: true,
				report: report(failed('Core/Button Default', 'x')),
			}),
			'some stories did not render on `master`',
		);
	});
});

describe('renderSummary', () => {
	const allNew = classify({
		headReport: report(failed('Core/Button Default', MISSING)),
		headExitCode: 1,
		diffFiles: [`${BUTTON}/core-button-default-light-reference-chromium-linux.png`],
	});

	it('says that the job rendered the base', () => {
		const summary = summaryOf({ changed: [], new: [], errors: [] });
		assert.match(summary, /Baseline: rendered in this run from `abc1234`/);
		assert.match(summary, /\| 0 \| 0 \| 0 \|/);
		assert.doesNotMatch(summary, /artifact/);
	});

	it('links the stored master baseline when the job used it', () => {
		const summary = summaryOf(
			{ changed: [], new: [], errors: [] },
			{ baseline: { runId: '42', url: 'https://github.com/n8n-io/n8n/actions/runs/42' } },
		);
		assert.match(
			summary,
			/Baseline: `master` run \[42\]\(https:\/\/github\.com\/n8n-io\/n8n\/actions\/runs\/42\)\./,
		);
		assert.doesNotMatch(summary, /rendered in this run/);
	});

	it('warns when there is no base report, so every screenshot is new', () => {
		const summary = summaryOf(allNew, { baseReportFound: false });
		assert.match(summary, /Base render failed: rerun before you approve/);
		assert.match(
			summary,
			/### New\n\n- `components\/N8nButton\/Button\.stories\.ts\/core-button-default-light`/,
		);
		assert.match(summary, /`visual-test-diffs` artifact/);
	});

	it('warns when the PR changes the visual test tooling', () => {
		const summary = summaryOf(allNew, {
			toolingChanges: ['packages/frontend/@n8n/storybook/vitest.visual.config.ts'],
		});
		assert.match(
			summary,
			/changes the visual test tooling: `packages\/frontend\/@n8n\/storybook\/vitest\.visual\.config\.ts`/,
		);
	});

	it('says that the label does not approve errors', () => {
		const summary = summaryOf({ changed: [], new: [], errors: ['Core/Button Default: boom'] });
		assert.match(summary, /### Errors\n\n- `Core\/Button Default: boom`/);
		assert.match(summary, /label does not approve them/);
	});
});

describe('describeResult', () => {
	const DIFFS = '/runner/n8n/packages/frontend/@n8n/storybook/.vitest/visual';
	const prefix = `${DIFFS}/${BUTTON}/core-button-type-to-variant`;
	/** The failure messages that Vitest 5.0.5 writes, with its colours. */
	const changedMessage = (name, difference) =>
		`Error: expect(element).toMatchScreenshot()\n\nScreenshot does not match the stored reference.\n${difference}\n\nReference screenshot:\n  \u001b[32m/tmp/visual-references/${BUTTON}/${name}-chromium-linux.png\u001b[39m\n\nActual screenshot:\n  \u001b[31m${DIFFS}/${BUTTON}/${name}-actual-chromium-linux.png\u001b[39m\n\n    at matchScreenshot`;
	const newMessage = `Error: expect(element).toMatchScreenshot()\n\n${MISSING}\n\nReference screenshot:\n  \u001b[32m${prefix}-dark-reference-chromium-linux.png\u001b[39m\n`;
	const story = (...failureMessages) => ({
		...failed('Type To Variant', ...failureMessages),
		meta: { storyId: 'core-button--type-to-variant' },
	});
	const describeShots = (test, ...names) => {
		const headReport = report(test);
		const result = classify({
			headReport,
			headExitCode: 1,
			diffFiles: names.map((name) => `${BUTTON}/${name}-chromium-linux.png`),
		});
		return describeResult({ result, headReport, baseReportFound: true, toolingChanges: [] });
	};

	it('names the story, the state, the theme and the difference of each screenshot', () => {
		const { changed, new: added } = describeShots(
			story(
				changedMessage(
					'core-button-type-to-variant-focus-light',
					'8031 pixels (ratio 0.03) differ.',
				),
				changedMessage(
					'core-button-type-to-variant-light',
					'Expected image dimensions to be 91×32px, but received 93×32px.',
				),
				newMessage,
			),
			'core-button-type-to-variant-focus-light-actual',
			'core-button-type-to-variant-light-actual',
			'core-button-type-to-variant-dark-reference',
		);
		const common = { file: BUTTON, story: 'Type To Variant' };
		assert.deepEqual(changed, [
			{
				...common,
				name: 'core-button-type-to-variant-focus-light',
				state: 'focus',
				theme: 'light',
				difference: '8031 pixels (ratio 0.03)',
			},
			{
				...common,
				name: 'core-button-type-to-variant-light',
				state: '',
				theme: 'light',
				difference: 'size 91×32 px → 93×32 px',
			},
		]);
		assert.deepEqual(added, [
			{
				...common,
				name: 'core-button-type-to-variant-dark',
				state: '',
				theme: 'dark',
				difference: '',
			},
		]);
	});

	it('falls back to the screenshot name when no message names the image', () => {
		const { changed } = describeShots(
			failed('Default', MISMATCH),
			'core-button-default-light-actual',
		);
		assert.deepEqual(changed, [
			{
				file: BUTTON,
				name: 'core-button-default-light',
				story: 'core-button-default-light',
				state: '',
				theme: 'light',
				difference: '',
			},
		]);
	});
});

describe('buildDiffArtifact', () => {
	it('copies base, head and diff of a change, and head of a new screenshot', () => {
		const root = mkdtempSync(path.join(tmpdir(), 'visual-artifact-'));
		try {
			const diffDir = path.join(root, 'diffs');
			const referenceDir = path.join(root, 'references');
			const artifactDir = path.join(root, 'artifact');
			const files = {
				[path.join(diffDir, BUTTON, 'a-light-actual-chromium-linux.png')]: 'head',
				[path.join(diffDir, BUTTON, 'a-light-diff-chromium-linux.png')]: 'diff',
				[path.join(diffDir, BUTTON, 'b-light-reference-chromium-linux.png')]: 'new',
				[path.join(referenceDir, BUTTON, 'a-light-chromium-linux.png')]: 'base',
			};
			for (const [file, content] of Object.entries(files)) {
				mkdirSync(path.dirname(file), { recursive: true });
				writeFileSync(file, content);
			}
			const result = classify({
				headReport: report(failed('a', MISMATCH), failed('b', MISSING)),
				headExitCode: 1,
				diffFiles: [
					`${BUTTON}/a-light-actual-chromium-linux.png`,
					`${BUTTON}/a-light-diff-chromium-linux.png`,
					`${BUTTON}/b-light-reference-chromium-linux.png`,
				],
			});

			buildDiffArtifact({ result, diffDir, referenceDir, artifactDir });

			assert.deepEqual(readdirSync(path.join(artifactDir, BUTTON, 'a-light')).sort(), [
				'base.png',
				'diff.png',
				'head.png',
			]);
			assert.deepEqual(readdirSync(path.join(artifactDir, BUTTON, 'b-light')), ['head.png']);
			assert.equal(existsSync(path.join(artifactDir, BUTTON, 'b-light', 'base.png')), false);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
