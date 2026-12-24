import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { logs, type Container } from './process';
import {
	anything,
	atMost,
	below,
	excludes,
	includes,
	is,
	isNot,
	Scenario,
	variant,
} from './scenario';

vi.mock('./process', () => ({ logs: vi.fn() }));

describe('Scenario', () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'fault-harness-scenario-'));
	});

	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it('stops the stack, attaches the record and returns the failed checks of every verify', async () => {
		const events: string[] = [];
		const stop = async () => {
			events.push('stop');
			await Promise.resolve();
		};
		const attach = async (_name: string, { body }: { body: string }) => {
			events.push(body);
			await Promise.resolve();
		};
		const s = new Scenario('demo', { n8nContainers: () => [], stop }, dir);
		s.verify({ always: [['exit code', 1, is(0)]] });
		s.verify({ always: [['status', 0, is(0)]] });

		const failures = await s.finish({ attach, error: { message: 'boom' } });

		expect(failures).toEqual(['failed check: exit code: 1 is 0']);
		expect(events[0]).toBe('stop');
		expect(events.slice(1).map((body) => JSON.parse(body) as unknown)).toMatchObject([
			{ scenario: 'demo', failedChecks: ['exit code: 1 is 0'], error: 'boom' },
		]);
	});

	it('leaves out what a timed out body records while the stack stops', async () => {
		const attach = vi.fn();
		const stop = async () => {
			s.verify({ always: [['exit code', 137, is(0)]] });
			await Promise.resolve();
		};
		const s = new Scenario('demo', { n8nContainers: () => [], stop }, dir);

		expect(await s.finish({ attach })).toEqual([]);
		expect(JSON.parse(attach.mock.calls[0][1].body)).not.toHaveProperty('failedChecks');
	});

	it('returns and records a stack that does not stop', async () => {
		const attach = vi.fn();
		const stop = async () => await Promise.reject(new Error('still up'));
		const s = new Scenario('demo', { n8nContainers: () => [], stop }, dir);

		expect(await s.finish({ attach })).toEqual(['the stack did not stop: still up']);
		expect(JSON.parse(attach.mock.calls[0][1].body)).toMatchObject({ stopError: 'still up' });
	});

	it('runs the always checks and the checks of its own variant only', () => {
		vi.stubEnv('FAULT_HARNESS_VARIANT', 'before');
		const s = new Scenario(
			'demo',
			{ n8nContainers: () => [], stop: async () => await Promise.resolve() },
			dir,
		);
		vi.unstubAllEnvs();

		const failed = s.verify({
			always: [['shared', 1, is(2)]],
			before: [['own', 1, is(3)]],
			after: [['other', 1, is(4)]],
		});

		expect(failed).toEqual(['shared: 1 is 2', 'own: 1 is 3']);
		expect(s.result.failedChecks).toEqual(failed);
	});

	describe('container logs', () => {
		const container = (name: string) => ({
			name,
			role: 'main' as const,
			container: {} as Container,
		});
		const n8nContainers = () => [container('main'), container('worker-1')];

		it('names each log it cannot read and still writes the others', async () => {
			vi.mocked(logs).mockRejectedValueOnce(new Error('exited with 1')).mockResolvedValueOnce('ok');
			const s = new Scenario('demo', { n8nContainers, stop: async () => {} }, dir);

			await expect(s.collectLogs()).rejects.toThrow('logs not saved: main: exited with 1');
			expect(readFileSync(join(dir, 'logs', 'worker-1.log'), 'utf8')).toBe('ok');
		});

		it('writes the logs before it stops the stack', async () => {
			vi.mocked(logs).mockResolvedValue('ok');
			let savedAtStop = false;
			const stop = async () => {
				savedAtStop = existsSync(join(dir, 'logs', 'worker-1.log'));
				await Promise.resolve();
			};

			await new Scenario('demo', { n8nContainers, stop }, dir).finish({ attach: vi.fn() });

			expect(savedAtStop).toBe(true);
		});
	});
});

describe('variant', () => {
	afterEach(() => vi.unstubAllEnvs());

	it.each([
		['before', 'before'],
		['after', 'after'],
		['', 'after'],
		['other', 'after'],
	])('reads %j as %s', (value, expected) => {
		vi.stubEnv('FAULT_HARNESS_VARIANT', value);
		expect(variant()).toBe(expected);
	});
});

describe('matchers', () => {
	it.each([
		['is', is({ a: [1] }), { a: [1] }, { a: [2] }],
		['isNot', isNot(0), 1, 0],
		['below', below(5), 4, 5],
		['below with a non-number', below(5), 4, '4'],
		['atMost', atMost(5), 5, 6],
		['atMost with a non-number', atMost(5), 5, '5'],
		['includes in an array', includes({ a: 1 }), [{ a: 1 }], [{ a: 2 }]],
		['includes in a string', includes('ab'), 'xaby', 'xy'],
		['includes with a value that is not an array or string', includes('ab'), 'ab', 12],
		['excludes', excludes('ab'), 'xy', 'xaby'],
		['excludes with a missing value', excludes('ab'), ['x'], undefined],
	])('%s', (_label, expectation, pass, fail) => {
		expect(expectation.test(pass)).toBe(true);
		expect(expectation.test(fail)).toBe(false);
	});

	it('anything accepts any value', () => {
		expect([undefined, null, 0, 'x'].every((value) => anything.test(value))).toBe(true);
	});

	it('describes each expectation', () => {
		expect(
			[is(1), isNot('a'), below(3), atMost(3), includes(2), excludes(2), anything].map(
				(e) => e.describe,
			),
		).toEqual([
			'is 1',
			'is not "a"',
			'is below 3',
			'is at most 3',
			'includes 2',
			'excludes 2',
			'is anything',
		]);
	});
});
