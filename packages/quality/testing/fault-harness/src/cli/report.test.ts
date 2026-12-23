import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readReport } from './report';

const run = (status: string, record?: object, error?: string) => ({
	status: status === 'passed' ? 'expected' : 'unexpected',
	results: [
		{
			status,
			errors: error ? [{ message: error }] : [],
			attachments: record
				? [{ name: 'scenario', body: Buffer.from(JSON.stringify(record)).toString('base64') }]
				: [{ name: 'error-context', path: '/out/error-context.md' }],
		},
	],
});

const report = (tests: object[], errors: object[] = []) => ({
	suites: [{ specs: [], suites: [{ specs: [{ tests }] }] }],
	errors,
	stats: {
		expected: tests.filter((test) => 'status' in test && test.status === 'expected').length,
	},
});

describe('readReport', () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'fault-harness-report-'));
	});

	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	const read = (content: unknown) => {
		const file = join(dir, 'report.json');
		writeFileSync(file, JSON.stringify(content));
		return readReport(file);
	};

	it.each([
		[
			'the failed checks and the error of the test',
			run('failed', {
				failedChecks: ['exit code: 1 is 0', 'status: "error" is "success"'],
				error: 'x',
			}),
			'exit code: 1 is 0; status: "error" is "success"; x',
		],
		[
			'the error of the test and of the stop',
			run('failed', { failedChecks: [], error: 'boom\nmore', stopError: 'still up' }),
			'boom; still up',
		],
		[
			'the Playwright error without colours when there is no record',
			run('failed', undefined, '\u001b[31mError: no stack\u001b[39m\n  at x'),
			'Error: no stack',
		],
		[
			'the Playwright error when the record is not valid',
			run('failed', { error: null }, 'Error: failed check: a'),
			'Error: failed check: a',
		],
		['the status when there is no error', run('skipped'), 'skipped'],
	])('gives %s', (_label, failing, reason) => {
		expect(read(report([run('passed'), failing]))).toEqual({
			passed: 1,
			failures: [`run 2 (repeat1): ${reason}`],
		});
	});

	it('gives an error outside a run', () => {
		expect(read(report([], [{ message: 'Error: No tests found.\nMake sure' }]))).toEqual({
			passed: 0,
			failures: ['Error: No tests found.'],
		});
	});

	it('counts no pass when the report is missing', () => {
		expect(readReport(join(dir, 'none.json'))).toEqual({
			passed: 0,
			failures: ['no readable Playwright report'],
		});
	});
});
