import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it, mock } from 'node:test';

import { main } from './render-visual-baseline.mjs';

const ENV_KEYS = ['PATH', 'REFERENCE_DIR', 'GITHUB_OUTPUT'];

/**
 * Runs `main` with a fake `pnpm` that writes `report` as the JSON report and
 * exits with `exitCode`. Returns the step outputs and the log lines.
 *
 * @param {object} report
 * @param {number} exitCode
 */
async function render(report, exitCode) {
	const root = mkdtempSync(path.join(tmpdir(), 'visual-baseline-'));
	const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
	const log = mock.method(console, 'log', () => {});
	try {
		writeFileSync(
			path.join(root, 'pnpm'),
			[
				'#!/usr/bin/env node',
				"if (process.argv.includes('install')) process.exit(0);",
				"const file = process.argv.find((arg) => arg.startsWith('--outputFile.json=')).split('=')[1];",
				`require('node:fs').writeFileSync(file, ${JSON.stringify(JSON.stringify(report))});`,
				`process.exit(${exitCode});`,
			].join('\n'),
			{ mode: 0o755 },
		);
		const outputFile = path.join(root, 'output');
		writeFileSync(outputFile, '');
		process.env.PATH = `${root}${path.delimiter}${saved.PATH}`;
		process.env.REFERENCE_DIR = path.join(root, 'baseline');
		process.env.GITHUB_OUTPUT = outputFile;
		await main();
		return {
			output: readFileSync(outputFile, 'utf8'),
			lines: log.mock.calls.map((call) => String(call.arguments[0])),
		};
	} finally {
		log.mock.restore();
		for (const [key, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		rmSync(root, { recursive: true, force: true });
	}
}

const testFile = (status, testStatus) => ({
	name: 'components/N8nButton/Button.stories.ts',
	status,
	assertionResults: [{ status: testStatus, fullName: 'Core/Button Default', failureMessages: [] }],
});

describe('render-visual-baseline main', () => {
	it('marks a render in which every story rendered as complete', async () => {
		const { output, lines } = await render(
			{ numFailedTests: 0, testResults: [testFile('passed', 'passed')] },
			0,
		);
		assert.match(output, /complete=true/);
		assert.equal(
			lines.some((line) => line.startsWith('::warning::')),
			false,
		);
	});

	it('warns and marks the baseline incomplete when a story did not render', async () => {
		const { output, lines } = await render(
			{ numFailedTests: 1, testResults: [testFile('failed', 'failed')] },
			1,
		);
		assert.match(output, /complete=false/);
		assert.ok(lines.some((line) => /^::warning::Some stories did not render/.test(line)));
	});

	it('marks the baseline incomplete when the render fails after a clean report', async () => {
		const { output } = await render(
			{ numFailedTests: 0, testResults: [testFile('passed', 'passed')] },
			1,
		);
		assert.match(output, /complete=false/);
	});
});
