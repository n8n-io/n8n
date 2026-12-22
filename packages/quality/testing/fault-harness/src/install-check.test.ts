import type { HarnessHookSpec } from './hooks/spec';
import type { HookContainer } from './install-check';
import { uninstalledHooks } from './install-check';

const line = (event: string, point: string) =>
	`[fault-harness] 2026-12-17T10:00:00.000Z pid=7 ${event} ${point} {}`;

const hook = (extra: Partial<HarnessHookSpec> = {}): HarnessHookSpec =>
	({
		point: 'claim',
		file: 'n8n/dist/scaling/job-processor.js',
		target: 'JobProcessor.prototype',
		method: 'processJob',
		...extra,
	}) as HarnessHookSpec;

const worker = (...lines: string[]): HookContainer => ({
	name: 'worker-1',
	role: 'worker',
	logs: lines.join('\n'),
});

const main = (...lines: string[]): HookContainer => ({
	name: 'main',
	role: 'main',
	logs: lines.join('\n'),
});

describe('uninstalledHooks', () => {
	test('returns nothing when every container of the hook roles logged installed', () => {
		expect(uninstalledHooks([hook()], [worker(line('installed', 'claim')), main()])).toEqual([]);
	});

	test('names each container of the default worker role that has no installed line', () => {
		expect(uninstalledHooks([hook()], [worker(), main(line('installed', 'claim'))])).toEqual([
			'claim@worker-1',
		]);
	});

	test('checks main containers for a hook with the main role', () => {
		expect(uninstalledHooks([hook({ roles: ['main'] })], [worker(), main()])).toEqual([
			'claim@main',
		]);
	});

	test('throws on a missing line', () => {
		expect(() => uninstalledHooks([hook()], [worker(line('missing', 'claim'))])).toThrow(
			'hook claim missing in worker-1',
		);
	});

	test('skips a lazy hook', () => {
		expect(uninstalledHooks([hook({ lazy: true })], [worker()])).toEqual([]);
	});

	test('accepts an optional hook with no installed line', () => {
		expect(uninstalledHooks([hook({ optional: true })], [worker()])).toEqual([]);
	});

	test('throws when no container has the hook roles', () => {
		expect(() => uninstalledHooks([hook({ roles: ['worker'] })], [main()])).toThrow(
			'hook claim has no container for roles worker',
		);
	});

	test('names an optional scoped hook that installed while its scope did not', () => {
		const scoped = hook({
			optional: true,
			scope: { file: 'n8n/dist/scaling/job-processer.js', target: '', method: 'run' },
		});
		expect(uninstalledHooks([scoped], [worker(line('installed', 'claim'))])).toEqual([
			'claim@worker-1',
		]);
	});

	test('accepts an optional hook when no container has its roles', () => {
		expect(uninstalledHooks([hook({ optional: true })], [main()])).toEqual([]);
	});

	test('names a scoped hook whose scope did not install', () => {
		const scoped = hook({
			scope: { file: 'n8n/dist/scaling/job-processer.js', target: '', method: 'run' },
		});
		expect(uninstalledHooks([scoped], [worker(line('installed', 'claim'))])).toEqual([
			'claim@worker-1',
		]);
		expect(
			uninstalledHooks(
				[scoped],
				[worker(line('installed', 'claim'), line('scope-installed', 'exports.run'))],
			),
		).toEqual([]);
	});
});
