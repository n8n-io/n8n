/**
 * `test-run`: run a package set's tests, reusing turbo's cache first and
 * falling back to janitor scoping.
 *
 * 1. A turbo dry run of the full task finds the packages whose result is
 *    already cached (same inputs, dependencies, lockfile subset and env).
 * 2. Every other package gets janitor's decision: skip, scoped, or full.
 * 3. Cached and full packages run the full, cacheable task, so a hit replays
 *    and a miss stores a result for the next push. Scoped packages run the
 *    scoped task, which `vitest related` limits to the changed files.
 *
 * A package that has no scoped task runs the full task: it must never skip
 * tests that a scoped run would have run.
 *
 * Two rules keep a replay honest:
 * - The full task never runs with `--only`. With `--only`, turbo leaves the
 *   dependency tasks out of the hash, so a change in a dependency would replay
 *   a stale result.
 * - Only a job with a scoped task skips packages. A job without one ran every
 *   package before, and some tests read files outside every package.
 */
import { changedCoverageIncludes } from '@n8n/vitest-config/changed-file-coverage';
import { spawnSync } from 'node:child_process';

import type { ScopeResult } from './scope-analyzer.js';

export interface TestRunArgs {
	fullTask: string;
	scopedTask?: string;
	/** Turbo flags other than package filters, e.g. `--only`, `--continue`. */
	turboFlags: string[];
	/** Turbo package filters that choose the job's packages. */
	filters: string[];
	/**
	 * Arguments after `--`, forwarded to every task. Turbo hashes them into every
	 * task of the run, the dependency builds included, so CI does not use them.
	 */
	taskArgs: string[];
}

export function parseTestRunArgs(argv: string[]): TestRunArgs {
	const args: TestRunArgs = { fullTask: '', turboFlags: [], filters: [], taskArgs: [] };
	const separator = argv.indexOf('--');
	const own = separator === -1 ? argv : argv.slice(0, separator);
	if (separator !== -1) args.taskArgs = argv.slice(separator + 1);
	for (const arg of own) {
		if (arg.startsWith('--full-task=')) args.fullTask = arg.slice('--full-task='.length);
		else if (arg.startsWith('--scoped-task=')) args.scopedTask = arg.slice('--scoped-task='.length);
		else if (arg.startsWith('--filter=')) args.filters.push(arg);
		// janitor's own flags, read by the CLI, not turbo
		else if (arg.startsWith('--base=') || arg.startsWith('--changed-files=')) continue;
		else args.turboFlags.push(arg);
	}
	if (!args.fullTask) throw new Error('test-run needs --full-task=<turbo task>');
	return args;
}

/** One task of `turbo run --dry=json`. */
export interface DryRunTask {
	task: string;
	package: string;
	directory: string;
	command: string;
	cache: { status: string };
}

export function parseDryRun(output: string): DryRunTask[] {
	const parsed = JSON.parse(output) as { tasks?: DryRunTask[] } | null;
	if (!Array.isArray(parsed?.tasks)) throw new Error('Missing Turbo task list');
	for (const entry of parsed.tasks) {
		if (
			!entry ||
			![entry.task, entry.package, entry.command].every(
				(value) => typeof value === 'string' && value.length > 0,
			) ||
			typeof entry.directory !== 'string' ||
			(!entry.directory && entry.package !== '//') ||
			!['HIT', 'MISS'].includes(entry.cache?.status)
		) {
			throw new Error('Invalid Turbo task');
		}
	}
	return parsed.tasks;
}

export type PackageDecision = 'cached' | 'full' | 'scoped' | 'skip';

export interface PlannedPackage {
	name: string;
	decision: PackageDecision;
	reason: string;
}

/** Packages that define `task`, with their dry-run entry. */
export function tasksFor(task: string, dryRun: DryRunTask[]): DryRunTask[] {
	return dryRun.filter((t) => t.task === task && t.command !== '<NONEXISTENT>');
}

/** Check scoped task availability once, only if a package needs it. */
export function planTestRun(
	fullTasks: DryRunTask[],
	decide: (task: DryRunTask) => ScopeResult,
	getScopedPackages?: () => ReadonlySet<string>,
): PlannedPackage[] {
	let scopedPackages: ReadonlySet<string> | undefined;
	return fullTasks.map((task) => {
		if (task.cache.status === 'HIT') {
			return { name: task.package, decision: 'cached', reason: 'turbo cache hit' };
		}
		const scope = decide(task);
		if (scope.kind === 'skip' && !getScopedPackages) {
			return { name: task.package, decision: 'full', reason: 'Job has no scoped task' };
		}
		if (scope.kind === 'skip')
			return { name: task.package, decision: 'skip', reason: scope.reason };
		if (scope.kind === 'full')
			return { name: task.package, decision: 'full', reason: scope.reason };
		scopedPackages ??= getScopedPackages?.();
		if (!scopedPackages?.has(task.package)) {
			return { name: task.package, decision: 'full', reason: 'No scoped task' };
		}
		return {
			name: task.package,
			decision: 'scoped',
			reason: `${scope.files.length} changed file(s)`,
		};
	});
}

export function formatPlan(plan: PlannedPackage[]): string {
	const width = Math.max(0, ...plan.map((p) => p.name.length));
	return plan
		.map((p) => `[janitor:test-run] ${p.name.padEnd(width)}  ${p.decision.padEnd(6)}  ${p.reason}`)
		.join('\n');
}

interface TestCommands {
	dryRun(task: string, flags: string[], filters: string[], taskArgs: string[]): DryRunTask[];
	run(task: string, flags: string[], filters: string[], taskArgs: string[]): number;
}

export interface TestRunDeps extends TestCommands {
	coverage?: {
		fallback: TestCommands;
		withoutCoverage: TestCommands;
		forPackage(task: DryRunTask): TestCommands | undefined;
	};
	decide(task: DryRunTask): ScopeResult;
	log(message: string): void;
}

const isSummarize = (flag: string) => flag === '--summarize' || flag.startsWith('--summarize=');

/** A filter that names one package, not a glob, path or exclusion. */
const isPackageName = (filter: string) => /^--filter=[^!.*][^*]*$/.test(filter);

function applyCoveragePlan(
	fullTasks: DryRunTask[],
	coverage: NonNullable<TestRunDeps['coverage']>,
	args: TestRunArgs,
	flags: string[],
): Map<string, TestCommands> {
	const reports = new Map<string, TestCommands>();
	for (const entry of fullTasks) {
		const commands = coverage.forPackage(entry);
		if (!commands) {
			// Replay a full master result on a hit. On a miss, there is no source to measure.
			if (entry.cache.status !== 'HIT') reports.set(entry.package, coverage.withoutCoverage);
			continue;
		}
		const filters = [`--filter=${entry.package}`];
		const tasks = commands.dryRun(args.fullTask, flags, filters, args.taskArgs);
		const covered = tasksFor(args.fullTask, tasks).find((task) => task.package === entry.package);
		if (!covered) throw new Error(`Missing coverage plan for ${entry.package}`);
		entry.cache = covered.cache;
		reports.set(entry.package, commands);
	}
	return reports;
}

export function runTestRun(args: TestRunArgs, deps: TestRunDeps): number {
	const fullFlags = args.turboFlags.filter((flag) => flag !== '--only');
	// A dry run writes no summary; keep `--summarize` for the real runs only.
	const dry = (flags: string[]) => flags.filter((flag) => !isSummarize(flag));
	const dryRun = (task: string, flags: string[]) =>
		tasksFor(task, deps.dryRun(task, dry(flags), args.filters, args.taskArgs));
	let plan: PlannedPackage[];
	let reports: Map<string, TestCommands>;
	try {
		const fullTasks = dryRun(args.fullTask, fullFlags);
		if (fullTasks.length === 0 && args.filters.length > 0 && args.filters.every(isPackageName)) {
			deps.log(
				`[janitor:test-run] no package in ${args.filters.join(' ')} defines ${args.fullTask}`,
			);
			return 1;
		}
		reports = deps.coverage
			? applyCoveragePlan(fullTasks, deps.coverage, args, dry(fullFlags))
			: new Map();
		const { scopedTask } = args;
		plan = planTestRun(
			fullTasks,
			deps.decide,
			scopedTask
				? () => new Set(dryRun(scopedTask, args.turboFlags).map((t) => t.package))
				: undefined,
		);
	} catch (error) {
		deps.log(`[janitor:test-run] could not plan (${(error as Error).message}), running full task`);
		const fallback = deps.coverage?.fallback ?? deps;
		return fallback.run(args.fullTask, fullFlags, args.filters, args.taskArgs);
	}
	deps.log(formatPlan(plan));

	const batches = new Map<TestCommands, string[]>();
	const scoped: string[] = [];
	for (const { name, decision } of plan) {
		if (decision === 'skip') continue;
		const filter = `--filter=${name}`;
		if (decision === 'scoped') {
			scoped.push(filter);
			continue;
		}
		const commands = reports.get(name) ?? deps;
		const batch = batches.get(commands);
		if (batch) batch.push(filter);
		else batches.set(commands, [filter]);
	}

	let fullExit = 0;
	for (const [commands, filters] of batches) {
		const exit = commands.run(args.fullTask, fullFlags, filters, args.taskArgs);
		fullExit ||= exit;
	}
	const scopedExit =
		scoped.length > 0 && args.scopedTask
			? deps.run(args.scopedTask, args.turboFlags, scoped, args.taskArgs)
			: 0;
	return fullExit || scopedExit;
}

function turboArgs(task: string, flags: string[], filters: string[], taskArgs: string[]) {
	return [
		'turbo',
		'run',
		task,
		...flags,
		...filters,
		...(taskArgs.length ? ['--', ...taskArgs] : []),
	];
}

export function testCommands(
	cwd: string,
	fullTask: string,
	changedFiles: string[] | null,
	env: NodeJS.ProcessEnv = process.env,
): Pick<TestRunDeps, 'dryRun' | 'run' | 'coverage'> {
	const commands = (files?: string, overrides?: NodeJS.ProcessEnv): TestCommands => {
		const fullEnv = { ...env, ...overrides, CHANGED_FILES: files };
		const taskEnv = (task: string) => (task === fullTask ? fullEnv : env);
		return { dryRun: spawnDryRun(cwd, taskEnv), run: spawnRun(cwd, taskEnv) };
	};
	if (env.COVERAGE_ENABLED !== 'true' || env.COVERAGE_SCOPE !== 'changed-files' || !changedFiles) {
		return commands();
	}
	const files = [...new Set(changedFiles)].sort();
	return {
		...commands(undefined, { COVERAGE_SCOPE: 'all' }),
		coverage: {
			withoutCoverage: commands(undefined, { COVERAGE_SCOPE: 'all', COVERAGE_ENABLED: 'false' }),
			fallback: commands(files.join('\n')),
			forPackage(entry) {
				const sources = files.filter(
					(file) => changedCoverageIncludes([file], entry.directory, cwd).length > 0,
				);
				return sources.length > 0 ? commands(sources.join('\n')) : undefined;
			},
		},
	};
}

type TaskEnv = (task: string) => NodeJS.ProcessEnv;

function spawnDryRun(cwd: string, taskEnv: TaskEnv): TestCommands['dryRun'] {
	return (task, flags, filters, taskArgs) => {
		const args = turboArgs(task, flags, filters, taskArgs);
		args.splice(3, 0, '--dry=json');
		const result = spawnSync('pnpm', ['exec', ...args], {
			cwd,
			env: taskEnv(task),
			encoding: 'utf-8',
			maxBuffer: 256 * 1024 * 1024,
			stdio: ['ignore', 'pipe', 'inherit'],
		});
		if (result.status !== 0) throw new Error(`turbo dry run failed for ${task}`);
		return parseDryRun(result.stdout);
	};
}

function spawnRun(cwd: string, taskEnv: TaskEnv): TestCommands['run'] {
	return (task, flags, filters, taskArgs) => {
		const result = spawnSync('pnpm', ['exec', ...turboArgs(task, flags, filters, taskArgs)], {
			cwd,
			env: taskEnv(task),
			stdio: 'inherit',
		});
		return result.status ?? 1;
	};
}
