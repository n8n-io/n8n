import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// Run the installed dispatcher and SDK without a browser, containers, or external requests.
function probe(mode) {
	const dir = mkdtempSync(join(tmpdir(), 'devhub-worker-'));
	try {
		const specs = ['a.spec.js', 'b.spec.js', 'c.spec.js'];
		const module = createRequire(import.meta.url).resolve('@playwright/test');
		for (const name of [...specs, 'unselected.spec.js'])
			writeFileSync(
				join(dir, name),
				`const {test}=require(${JSON.stringify(module)}); test('${name}',async({},info)=>{
 require('node:fs').appendFileSync('currents.jsonl', JSON.stringify({file:'${name}',pid:process.pid})+'\\n');
 if ('${name}'==='c.spec.js'){ await info.attach('example',{body:Buffer.from('attempt-'+info.retry),contentType:'text/plain'});if(!info.retry)throw Error('retry me');}
});`,
			);
		writeFileSync(join(dir, 'currents.jsonl'), '');
		const result = spawnSync(
			process.execPath,
			[
				join(import.meta.dirname, 'scheduled-playwright.mjs'),
				'--workers=1',
				'--reporter=line',
				'--retries=1',
			],
			{
				cwd: dir,
				encoding: 'utf8',
				timeout: 25000,
				env: {
					...process.env,
					N8N_USER_FOLDER: dir,
					PW_TEST_REPORTER: '',
					E2E_SCHEDULER: JSON.stringify({ run: 'test-run', specs }),
					E2E_RUNNER: 'runner-2',
					ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.invalid/token',
					ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'offline',
					CURRENTS_RECORD_KEY: mode === 'report' ? 'offline' : '',
					CURRENTS_PROJECT_ID: 'demopw',
					CURRENTS_CI_BUILD_ID: 'offline',
					CURRENTS_API_URL: 'http://127.0.0.1:1',
					CURRENTS_REST_API_URL: 'http://127.0.0.1:1',
					NODE_OPTIONS:
						'--require="' + join(import.meta.dirname, 'fixtures/scheduler-offline.cjs') + '"',
					MODE: mode,
				},
			},
		);
		const output = result.stdout + result.stderr;
		const events = () =>
			readFileSync(join(dir, 'currents.jsonl'), 'utf8')
				.trim()
				.split('\n')
				.filter(Boolean)
				.map(JSON.parse);
		return { status: result.status, output, events: events() };
	} finally {
		rmSync(dir, { force: true, recursive: true });
	}
}

it('keeps a compatible worker across claims and reports only the two owned files', () => {
	const { status, events, output } = probe('report');
	expect(status, output).toBe(0);
	const logs = events.filter((e) => e.pid);
	expect(logs.map((e) => e.file)).toEqual(['b.spec.js', 'c.spec.js', 'c.spec.js']);
	expect(logs[0].pid).toBe(logs[1].pid);
	expect(output).toMatch(/DevHub: claim=\d+ms specs=1 worker=initial/);
	expect(output).toMatch(/DevHub: claim=\d+ms specs=1 worker=reused/);
	expect(events.filter((e) => e.spec).map((e) => [e.machine, e.spec.split('/').pop()])).toEqual([
		['runner-2', 'b.spec.js'],
		['runner-2', 'c.spec.js'],
	]);
	expect(
		events
			.filter((e) => e.final)
			.map((e) => e.final)
			.sort(),
	).toEqual([['failed', 'passed'], ['passed']]);
	expect(events.filter((e) => e.attachment).map((e) => e.attachment)).toEqual([
		'attempt-0',
		'attempt-1',
	]);
}, 30000);

it('fails rather than running unclaimed tests when the broker loses the run', () => {
	const { status, events, output } = probe('lost');
	expect(status, output).toBe(1);
	expect(output).toContain('DevHub scheduler next: HTTP 400 (Unknown run)');
	expect(events.filter((e) => e.pid).map((e) => e.file)).toEqual(['b.spec.js']);
}, 20000);
