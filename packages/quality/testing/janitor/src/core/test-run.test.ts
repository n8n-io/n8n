import { spawnSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';

import type { ScopeResult } from './scope-analyzer.js';
import {
	parseDryRun,
	parseTestRunArgs,
	runTestRun,
	testCommands,
	type DryRunTask,
	type TestRunDeps,
} from './test-run.js';

vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }));

const task = (
	name: string,
	taskName: string,
	status = 'MISS',
	command = 'vitest run',
): DryRunTask => ({
	task: taskName,
	package: name,
	directory: `packages/${name}`,
	command,
	cache: { status },
});

function deps(decisions: Record<string, ScopeResult>, dryRuns: Record<string, DryRunTask[]>) {
	const run = vi.fn<TestRunDeps['run']>().mockReturnValue(0);
	const dryRun = vi.fn<TestRunDeps['dryRun']>((t) => dryRuns[t] ?? []);
	return {
		run,
		dryRun,
		deps: { run, dryRun, decide: (t: DryRunTask) => decisions[t.package], log: () => {} },
	};
}

describe('test-run', () => {
	const args = parseTestRunArgs([
		'--full-task=test:unit',
		'--scoped-task=test:unit:changed',
		'--filter=!./packages/frontend/**',
		'--only',
		'--summarize',
		'--',
		'--shard=1/2',
	]);

	it.each([
		{ decision: 'cached', status: 'HIT', scope: undefined },
		{ decision: 'full', status: 'MISS', scope: { kind: 'full', reason: 'Config changed' } },
		{ decision: 'skip', status: 'MISS', scope: { kind: 'skip', reason: 'No changes' } },
	] as const)('plans only the full task for a $decision package', ({ status, scope }) => {
		const job = deps(scope ? { pkg: scope } : {}, {
			'test:unit': [task('pkg', 'test:unit', status)],
		});

		expect(runTestRun(args, job.deps)).toBe(0);
		expect(job.dryRun.mock.calls).toEqual([['test:unit', [], args.filters, args.taskArgs]]);
		if (scope?.kind === 'skip') {
			expect(job.run).not.toHaveBeenCalled();
		} else {
			expect(job.run.mock.calls).toEqual([
				['test:unit', ['--summarize'], ['--filter=pkg'], args.taskArgs],
			]);
		}
	});

	it('replays cached packages, runs full and scoped packages, and skips the rest', () => {
		const {
			run,
			dryRun,
			deps: d,
		} = deps(
			{
				miss: { kind: 'full', reason: 'Lockfile changed its dependencies' },
				scoped: { kind: 'scoped', files: ['packages/scoped/src/a.ts'] },
				noScopedTask: { kind: 'scoped', files: ['packages/noScopedTask/src/a.ts'] },
				skipped: { kind: 'skip', reason: 'No changed files in package' },
			},
			{
				'test:unit': [
					task('hit', 'test:unit', 'HIT'),
					task('miss', 'test:unit'),
					task('scoped', 'test:unit'),
					task('noScopedTask', 'test:unit'),
					task('skipped', 'test:unit'),
					task('noTests', 'test:unit', 'MISS', '<NONEXISTENT>'),
				],
				'test:unit:changed': [
					task('scoped', 'test:unit:changed'),
					task('skipped', 'test:unit:changed'),
				],
			},
		);

		expect(runTestRun(args, d)).toBe(0);

		// Dry runs keep the job's filters but drop --summarize. The full task never
		// gets --only: without dependency tasks, turbo's hash misses dependency changes.
		expect(dryRun.mock.calls).toEqual([
			['test:unit', [], args.filters, args.taskArgs],
			['test:unit:changed', ['--only'], args.filters, args.taskArgs],
		]);
		expect(run.mock.calls).toEqual([
			[
				'test:unit',
				['--summarize'],
				['--filter=hit', '--filter=miss', '--filter=noScopedTask'],
				['--shard=1/2'],
			],
			['test:unit:changed', ['--only', '--summarize'], ['--filter=scoped'], ['--shard=1/2']],
		]);
	});

	it('runs a package that janitor would skip when the job has no scoped task', () => {
		const { run, deps: d } = deps(
			{ skipped: { kind: 'skip', reason: 'No changed files in package' } },
			{ 'test:unit': [task('skipped', 'test:unit')] },
		);

		runTestRun(parseTestRunArgs(['--full-task=test:unit', '--filter=!n8n']), d);

		expect(run.mock.calls).toEqual([['test:unit', [], ['--filter=skipped'], []]]);
	});

	it('runs the scoped batch after a failed full batch and reports the failure', () => {
		const { run, deps: d } = deps(
			{
				miss: { kind: 'full', reason: 'Sink package changed' },
				scoped: { kind: 'scoped', files: ['packages/scoped/src/a.ts'] },
			},
			{
				'test:unit': [task('miss', 'test:unit'), task('scoped', 'test:unit')],
				'test:unit:changed': [task('scoped', 'test:unit:changed')],
			},
		);
		run.mockImplementation((t) => (t === 'test:unit' ? 1 : 0));

		expect(runTestRun(args, d)).toBe(1);
		expect(run).toHaveBeenCalledTimes(2);

		run.mockImplementation((t) => (t === 'test:unit' ? 0 : 1));
		expect(runTestRun(args, d)).toBe(1);
	});

	it('fails when no named package defines the full task', () => {
		const { run, deps: d } = deps({}, { 'test:unit': [] });

		expect(runTestRun(parseTestRunArgs(['--full-task=test:unit', '--filter=n8n']), d)).toBe(1);
		expect(run).not.toHaveBeenCalled();
	});

	it.each(['test:unit', 'test:unit:changed'])(
		'runs the full task with dependencies when the %s dry run fails',
		(failedTask) => {
			const job = deps({ pkg: { kind: 'scoped', files: ['packages/pkg/src/a.ts'] } }, {});
			job.dryRun.mockImplementation((taskName) => {
				if (taskName === failedTask) throw new Error('turbo failed');
				return [task('pkg', taskName)];
			});
			job.run.mockReturnValue(23);

			expect(runTestRun(args, job.deps)).toBe(23);
			expect(job.dryRun.mock.calls.at(-1)?.[0]).toBe(failedTask);
			expect(job.run.mock.calls).toEqual([
				['test:unit', ['--summarize'], args.filters, args.taskArgs],
			]);
		},
	);

	it.each(['invalid', '{}', '{"tasks":{}}', '{"tasks":[{}]}', '{"tasks":[null]}'])(
		'rejects a malformed dry run: %s',
		(output) => {
			expect(() => parseDryRun(output)).toThrow();
		},
	);

	it('accepts an empty task list for a glob with no matches', () => {
		const job = deps({}, { 'test:unit': parseDryRun('{"tasks":[]}') });
		expect(runTestRun(args, job.deps)).toBe(0);
		expect(job.run).not.toHaveBeenCalled();
	});

	it('runs the full task without --only when the dry run fails and there is no scoped task', () => {
		const { run, deps: d } = deps({}, {});
		d.dryRun.mockImplementation(() => {
			throw new Error('turbo failed');
		});

		runTestRun(parseTestRunArgs(['--full-task=test:unit', '--filter=n8n', '--only']), d);
		expect(run.mock.calls).toEqual([['test:unit', [], ['--filter=n8n'], []]]);
	});

	describe('coverage cache inputs', () => {
		const files = [
			'packages/scoped/src/file.ts',
			'packages/covered/src/file.ts',
			'packages/covered/README.md',
			'packages/covered/src/file.test.ts',
			'packages/covered/src/[id].ts',
			'packages/covered/src/file.ts',
			'packages/other/file.test.ts',
		];
		const env = {
			COVERAGE_ENABLED: 'true',
			COVERAGE_SCOPE: 'changed-files',
			CHANGED_FILES: files.join('\n'),
		};
		const commands = testCommands('/repo', args.fullTask, files, env);
		const spawn = vi.mocked(spawnSync);
		const plan = (...tasks: DryRunTask[]) =>
			({ status: 0, stdout: JSON.stringify({ tasks }) }) as never;

		it('replays a coverage hit without a scoped dry run after an initial miss', () => {
			const job = deps({}, { 'test:unit': [task('covered', args.fullTask)] });
			const report = deps({}, { 'test:unit': [task('covered', args.fullTask, 'HIT')] });
			const coverage = {
				fallback: job.deps,
				withoutCoverage: job.deps,
				forPackage: () => report.deps,
			};

			expect(runTestRun(args, { ...job.deps, coverage })).toBe(0);
			expect(job.dryRun.mock.calls).toEqual([['test:unit', [], args.filters, args.taskArgs]]);
			expect(job.run).not.toHaveBeenCalled();
			expect(report.run.mock.calls).toEqual([
				['test:unit', ['--summarize'], ['--filter=covered'], args.taskArgs],
			]);
		});

		it('reuses master hits but measures only changed sources on PR cache misses', () => {
			spawn
				.mockReset()
				.mockReturnValueOnce(
					plan(
						task('other', args.fullTask, 'HIT'),
						task('upstream', args.fullTask),
						task('covered', args.fullTask),
						task('scoped', args.fullTask, 'HIT'),
					),
				)
				.mockReturnValueOnce(plan(task('covered', args.fullTask, 'HIT')))
				.mockReturnValueOnce(plan(task('scoped', args.fullTask)))
				.mockReturnValueOnce(plan(task('scoped', 'test:unit:changed')))
				.mockReturnValueOnce({ status: 0 } as never)
				.mockReturnValueOnce({ status: 7 } as never)
				.mockReturnValueOnce({ status: 0 } as never)
				.mockReturnValueOnce({ status: 0 } as never);
			const decide: TestRunDeps['decide'] = ({ package: name }) =>
				name === 'scoped' ? { kind: 'scoped', files } : { kind: 'full', reason: 'Upstream change' };

			expect(runTestRun(args, { ...commands, decide, log: vi.fn() })).toBe(7);
			const coveredFiles = 'packages/covered/src/[id].ts\npackages/covered/src/file.ts';
			expect(
				spawn.mock.calls.map(([, argv, options]) => [
					argv?.filter((arg) => arg.startsWith('--filter=')),
					options?.env?.COVERAGE_ENABLED,
					options?.env?.COVERAGE_SCOPE,
					options?.env?.CHANGED_FILES,
				]),
			).toEqual([
				[args.filters, 'true', 'all', undefined],
				[['--filter=covered'], 'true', 'changed-files', coveredFiles],
				[['--filter=scoped'], 'true', 'changed-files', 'packages/scoped/src/file.ts'],
				[args.filters, 'true', 'changed-files', env.CHANGED_FILES],
				[['--filter=other'], 'true', 'all', undefined],
				[['--filter=upstream'], 'false', 'all', undefined],
				[['--filter=covered'], 'true', 'changed-files', coveredFiles],
				[['--filter=scoped'], 'true', 'changed-files', env.CHANGED_FILES],
			]);
		});

		it('uses the real coverage inputs for all packages if the second plan is incomplete', () => {
			spawn
				.mockReset()
				.mockReturnValueOnce(plan(task('covered', args.fullTask, 'HIT')))
				.mockReturnValueOnce(plan())
				.mockReturnValueOnce({ status: 11 } as never);
			expect(runTestRun(args, { ...commands, decide: vi.fn(), log: vi.fn() })).toBe(11);
			expect(spawn.mock.calls.at(-1)?.[1]).toContain(args.filters[0]);
			expect(spawn.mock.calls.at(-1)?.[2]?.env?.CHANGED_FILES).toBe(
				[...new Set(files)].sort().join('\n'),
			);
		});

		it.each([
			{ ...env, COVERAGE_SCOPE: 'all' },
			{ ...env, COVERAGE_ENABLED: 'false' },
			{ ...env, CHANGED_FILES: '' },
		])('omits the full task file list when it cannot affect coverage: %o', (options) => {
			spawn.mockReset().mockReturnValueOnce(plan());
			const job = testCommands(
				'/repo',
				args.fullTask,
				options.CHANGED_FILES ? files : null,
				options,
			);
			expect(job.coverage).toBeUndefined();
			job.dryRun(args.fullTask, [], [], []);
			expect(spawn.mock.calls[0][2]?.env?.CHANGED_FILES).toBeUndefined();
		});
	});
});
