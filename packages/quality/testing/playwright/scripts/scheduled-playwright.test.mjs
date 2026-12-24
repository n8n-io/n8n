import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

function probe(mode, { attempt = 1, shard = 2, retry } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'devhub-worker-'));
	try {
		const specs = ['a.spec.js', 'b.spec.js', 'c.spec.js'];
		const module = createRequire(import.meta.url).resolve('@playwright/test');
		for (const name of [...specs, 'unselected.spec.js'])
			writeFileSync(
				join(dir, name),
				`const {test}=require(${JSON.stringify(module)}); test('${name}',async({},info)=>{
 console.log('stdout-${name}');
 require('node:fs').appendFileSync('currents.jsonl', JSON.stringify({file:'${name}',pid:process.pid})+'\\n');
 if ('${name}'==='c.spec.js'){ await info.attach('example',{body:Buffer.from('attempt-'+info.retry),contentType:'text/plain'});if(!info.retry)throw Error('retry me');}
});`,
			);
		writeFileSync(join(dir, 'currents.jsonl'), '');
		for (const [id, receipt] of Object.entries(retry ?? {}))
			writeFileSync(join(dir, '1-runner-' + id + '.json'), JSON.stringify(receipt));
		const result = spawnSync(
			process.execPath,
			[
				join(import.meta.dirname, 'scheduled-playwright.mjs'),
				'--workers=1',
				'--reporter=line,json',
				mode === 'failed' ? '--retries=0' : '--retries=1',
			],
			{
				cwd: dir,
				encoding: 'utf8',
				timeout: 25000,
				env: {
					...process.env,
					N8N_USER_FOLDER: dir,
					PW_TEST_REPORTER: '',
					PLAYWRIGHT_JSON_OUTPUT_NAME: join(dir, 'results.json'),
					E2E_SCHEDULER: JSON.stringify({ run: 'test-run', specs, attempt: '1', shardCount: 2 }),
					E2E_RUNNER: 'runner-' + shard,
					GITHUB_RUN_ATTEMPT: String(attempt),
					E2E_RECEIPTS: dir,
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
		const receipt = join(dir, attempt + '-runner-' + shard + '.json');
		return {
			receipt: existsSync(receipt) ? JSON.parse(readFileSync(receipt, 'utf8')) : undefined,
			status: result.status,
			output,
			events: events(),
			report: JSON.parse(readFileSync(join(dir, 'results.json'), 'utf8')),
		};
	} finally {
		rmSync(dir, { force: true, recursive: true });
	}
}

it('keeps a compatible worker across claims and reports only the two owned files', () => {
	const { status, events, output, report, receipt } = probe('report');
	expect(receipt).toEqual({ specs: ['b.spec.js', 'c.spec.js'], failed: [] });
	expect(status, output).toBe(0);
	expect(report.suites.map((s) => s.file)).toEqual(['b.spec.js', 'c.spec.js']);
	expect(events.find((e) => e.pool)?.pool).toBe('a.spec.js');
	const attempts = report.suites.flatMap((suite) => suite.specs[0].tests[0].results);
	const elapsed =
		Date.parse(attempts[2].startTime) + attempts[2].duration - Date.parse(attempts[0].startTime);
	const [, testMs, gapMs, warmMs, switchMs] = output.match(
		/DevHub: attempts=3 testMs=([0-9]+) gapMs=([0-9]+) claimMs=[0-9]+ warmGapMs=([0-9]+) workerChangeGapMs=([0-9]+)/,
	);
	expect(Number(testMs) + Number(gapMs)).toBe(elapsed);
	expect(Number(warmMs)).toBe(
		Date.parse(attempts[1].startTime) - Date.parse(attempts[0].startTime) - attempts[0].duration,
	);
	expect(Number(warmMs) + Number(switchMs)).toBe(Number(gapMs));
	expect(
		events
			.filter((e) => e.stdout)
			.map((e) => e.stdout)
			.sort(),
	).toEqual(['stdout-b.spec.js', 'stdout-c.spec.js']);
	const logs = events.filter((e) => e.pid);
	expect(logs.map((e) => e.file)).toEqual(['b.spec.js', 'c.spec.js', 'c.spec.js']);
	expect(logs[0].pid).toBe(logs[1].pid);
	expect(output).toMatch(/DevHub: claim=\d+ms specs=1 worker=initial/);
	expect(output).toMatch(/DevHub: claim=\d+ms specs=1 worker=reused/);
	expect(events.filter((e) => e.spec).map((e) => [e.machine, e.spec.split('/').pop()])).toEqual([
		['runner-2', 'b.spec.js'],
		['runner-2', 'c.spec.js'],
	]);
	const records = events.filter((e) => e.record);
	expect(records).toHaveLength(2);
	expect(new Set(records.map((e) => e.record)).size).toBe(2);
	const lastByRecord = new Map(events.filter((e) => e.recordId).map((e) => [e.recordId, e.final]));
	expect([...lastByRecord.values()].sort()).toEqual([['failed', 'passed'], ['passed']]);
	expect(events.filter((e) => e.attachment).map((e) => e.attachment)).toEqual([
		'attempt-0',
		'attempt-1',
	]);
}, 30000);

it('fails rather than running unclaimed tests when the broker loses the run', () => {
	const { status, events, output, receipt } = probe('lost');
	expect(receipt).toBeUndefined();
	expect(status, output).toBe(1);
	expect(output).toContain('DevHub scheduler next: HTTP 400 (Unknown run)');
	expect(events.filter((e) => e.pid).map((e) => e.file)).toEqual(['b.spec.js']);
}, 20000);

it('runs the whole selection once when the image build prevented any claims', () => {
	const results = [2, 1].map((shard) => probe('lost', { attempt: 2, shard }));
	for (const { status, output } of results) expect(status, output).toBe(0);
	expect(results.flatMap(({ report }) => report.suites.map((s) => s.file)).sort()).toEqual([
		'a.spec.js',
		'b.spec.js',
		'c.spec.js',
	]);
}, 30000);

it('retries the files that failed on this worker, not its static slice', () => {
	const { status, report, output, receipt } = probe('lost', {
		attempt: 2,
		retry: { 2: { specs: ['b.spec.js', 'c.spec.js'], failed: ['c.spec.js'] } },
	});
	expect(receipt).toEqual({ specs: ['c.spec.js'], failed: [] });
	expect(status, output).toBe(0);
	expect(report.suites.map((s) => s.file)).toEqual(['c.spec.js']);
}, 30000);

it('recovers work without a receipt when another runner finished successfully', () => {
	const { status, report, output } = probe('lost', {
		attempt: 3,
		shard: 1,
		retry: { 2: { specs: ['a.spec.js', 'b.spec.js'], failed: [] } },
	});
	expect(status, output).toBe(0);
	expect(report.suites.map((s) => s.file)).toEqual(['c.spec.js']);
}, 30000);

it('records terminal failures only after the runner drains its queue', () => {
	const { status, receipt } = probe('failed');
	expect(status).toBe(1);
	expect(receipt).toEqual({ specs: ['b.spec.js', 'c.spec.js'], failed: ['c.spec.js'] });
}, 30000);
