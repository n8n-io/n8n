import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { run, specs } = JSON.parse(process.env.E2E_SCHEDULER);
const runner = process.env.E2E_RUNNER;
if (!runner || !run || !specs?.length) throw Error('Missing DevHub runner or plan');
const recording = Boolean(process.env.CURRENTS_RECORD_KEY);
if (recording) {
	if (!process.env.CURRENTS_PROJECT_ID || !process.env.CURRENTS_CI_BUILD_ID)
		throw Error(
			'Scheduled reporting requires CURRENTS_RECORD_KEY, CURRENTS_PROJECT_ID and CURRENTS_CI_BUILD_ID',
		);
	if (
		process.env.PW_TEST_REPORTER ||
		process.argv.some((arg) => arg.includes('@currents/playwright'))
	)
		throw Error('Do not combine scheduled reporting with another Currents reporter');
	process.env.CURRENTS_MACHINE_ID = runner;
}

process.env.PW_TEST_REPORTER = fileURLToPath(new URL('./shard-provider.mjs', import.meta.url));
const require = createRequire(import.meta.url);
// Playwright treats CLI paths as regular expressions. Do not let a selection match extra files.
process.argv.splice(2, 0, 'test', ...specs.map((spec) => '/' + RegExp.escape(spec) + '$'));
require('@playwright/test/cli');
