import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { retrySpecs } from './devhub-scheduler.mjs';

const plan = JSON.parse(process.env.E2E_SCHEDULER);
const runner = process.env.E2E_RUNNER;
if (!runner || !plan.run || !plan.specs?.length) throw Error('Missing DevHub runner or plan');
const retry = plan.attempt !== process.env.GITHUB_RUN_ATTEMPT;
const specs = retry ? retrySpecs(plan, Number(runner.split('-')[1])) : plan.specs;
if (retry) console.log('Re-running %d specs without the previous DevHub queue', specs.length);
if (!specs.length) process.exit(0);
if (process.env.CURRENTS_RECORD_KEY) {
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
const exactPaths = specs.map((spec) => '/' + RegExp.escape(spec) + '$');
process.argv.splice(2, 0, 'test', ...exactPaths);
require('@playwright/test/cli');
