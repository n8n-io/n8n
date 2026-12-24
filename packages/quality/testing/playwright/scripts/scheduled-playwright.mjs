import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { schedulerClient } from './devhub-scheduler.mjs';

async function fallbackAssignment({ attempt, specs, shardCount }, runner) {
	const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GH_TOKEN } = process.env;
	const url = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/attempts/${attempt}/jobs?per_page=100`;
	const response = await fetch(url, {
		headers: { authorization: 'Bearer ' + GH_TOKEN },
		signal: AbortSignal.timeout(5000),
	});
	if (!response.ok) throw Error('Cannot check previous E2E jobs: HTTP ' + response.status);
	const { jobs } = await response.json();
	const shards = jobs.filter((job) => job.name.startsWith('E2E / Shard '));
	const retrying =
		shards.length === shardCount
			? shards
					.filter((job) => job.conclusion !== 'success')
					.map((job) => job.name)
					.sort()
			: [];
	const index = retrying.indexOf('E2E / Shard ' + runner.slice('shard-'.length));
	if (index !== -1) specs = specs.filter((_, i) => i % retrying.length === index);
	else if (jobs.some((job) => job.name === 'E2E' && job.conclusion === 'skipped'))
		specs = specs.filter((_, i) => runner === 'shard-' + ((i % shardCount) + 1));
	const complete = jobs.some(
		(job) => job.name === 'E2E / Check scheduled specs' && job.conclusion === 'success',
	);
	return { specs, complete };
}

async function retrySpecs(plan, runner) {
	const { specs, complete } = await schedulerClient()('retry', {
		run: plan.run,
		attempt: Number(plan.attempt),
		runner,
	}).catch((error) => {
		console.warn('::warning::Could not restore E2E assignments. ' + error.message);
		return fallbackAssignment(plan, runner);
	});
	if (!Array.isArray(specs) || specs.some((spec) => !plan.specs.includes(spec)))
		throw Error('Invalid DevHub retry assignment');
	if (complete !== true || !specs.length) return specs;
	const cli = fileURLToPath(new URL('../../janitor/dist/cli.js', import.meta.url));
	const filtered = execFileSync(process.execPath, [cli, 'filter-shard'], {
		input: specs.join('\n'),
		encoding: 'utf8',
	})
		.trim()
		.split(/\s+/);
	const failed = specs.filter((spec) => filtered.includes(spec));
	return failed.length ? failed : specs;
}

const plan = JSON.parse(process.env.E2E_SCHEDULER);
const runner = process.env.E2E_RUNNER;
if (!runner || !plan.run || !plan.specs?.length) throw Error('Missing DevHub runner or plan');
const replay = plan.attempt !== process.env.GITHUB_RUN_ATTEMPT;
const specs = replay ? await retrySpecs(plan, runner) : plan.specs;
if (replay) {
	console.log('Retrying %d specs without the old queue', specs.length);
	delete process.env.GH_TOKEN;
	if (!specs.length) process.exit(0);
}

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

if (!replay)
	process.env.PW_TEST_REPORTER = fileURLToPath(new URL('./shard-provider.mjs', import.meta.url));
const require = createRequire(import.meta.url);
const exactPaths = specs.map((spec) => '/' + RegExp.escape(spec) + '$');
process.argv.splice(2, 0, 'test', ...exactPaths);
require('@playwright/test/cli');
