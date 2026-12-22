import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { logs, type Container } from './process';
import { anything, below, excludes, includes, is, isNot, Scenario, variant } from './scenario';

vi.mock('./process', () => ({ logs: vi.fn() }));

const noTimeout = { timeout: 0, setTimeout: () => {} };

describe('Scenario', () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'fault-harness-scenario-'));
	});

	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it('fails the run on a failed check, after it stops the stack and attaches the record', async () => {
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

		await expect(
			s.run({ ...noTimeout, attach }, async () => {
				s.verify({ always: [['exit code', 1, is(0)]] });
				await Promise.resolve();
			}),
		).rejects.toThrow('failed checks: exit code: 1 is 0');
		expect(events[0]).toBe('stop');
		expect(events.slice(1).map((body) => JSON.parse(body) as unknown)).toMatchObject([
			{ scenario: 'demo', failedChecks: ['exit code: 1 is 0'] },
		]);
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

	it('keeps the failures of an earlier verify when a later one passes', async () => {
		const s = new Scenario(
			'demo',
			{ n8nContainers: () => [], stop: async () => await Promise.resolve() },
			dir,
		);

		await expect(
			s.run({ ...noTimeout, attach: async () => await Promise.resolve() }, async () => {
				s.verify({ always: [['first', 1, is(0)]] });
				expect(s.verify({ always: [['second', 0, is(0)]] })).toEqual([]);
				await Promise.resolve();
			}),
		).rejects.toThrow('failed checks: first: 1 is 0');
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

		it('writes the logs before it stops the stack when the body outlasts the test timeout', async () => {
			vi.mocked(logs).mockResolvedValue('stuck');
			let savedAtStop = false;
			const stop = async () => {
				savedAtStop = existsSync(join(dir, 'logs', 'worker-1.log'));
				await Promise.resolve();
			};
			const setTimeout = vi.fn();
			const s = new Scenario('demo', { n8nContainers, stop }, dir);

			await expect(
				s.run(
					{ timeout: 20, setTimeout, attach: async () => await Promise.resolve() },
					async () => await new Promise(() => {}),
				),
			).rejects.toThrow('scenario body did not finish in 20ms');
			expect(savedAtStop).toBe(true);
			expect(setTimeout.mock.calls[0][0]).toBeGreaterThan(40);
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
			[is(1), isNot('a'), below(3), includes(2), excludes(2), anything].map((e) => e.describe),
		).toEqual(['is 1', 'is not "a"', 'is below 3', 'includes 2', 'excludes 2', 'is anything']);
	});
});
