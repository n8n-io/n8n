/**
 * Setup for a Node suite that runs with `sharedWorkers`. A worker runs many test files
 * and keeps the built packages loaded, because loading them is most of the cost of a
 * test file. This setup gives each file new source modules, and removes the state that
 * the last file left behind.
 *
 * State inside an npm package can still leak. Give a file its own process if it changes
 * or needs such state.
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterAll, vi } from 'vitest';

const { cache } = createRequire(join(process.cwd(), 'noop.js'));

const worker = globalThis as typeof globalThis & {
	n8nTestBaseline?: { env: NodeJS.ProcessEnv; values: NodeJS.ProcessEnv; argv: string[] };
	n8nTestIntervals?: Set<NodeJS.Timeout>;
};

if (!worker.n8nTestIntervals) {
	const intervals = new Set<NodeJS.Timeout>();
	const { setInterval: startInterval } = globalThis;
	const trackedSetInterval = (...args: Parameters<typeof setInterval>) => {
		const interval = startInterval(...args);
		intervals.add(interval);
		return interval;
	};
	globalThis.setInterval = Object.assign(trackedSetInterval, startInterval);
	worker.n8nTestIntervals = intervals;
}

/** Finds a package only when a test file loaded it, so that no suite loads more than it needs. */
const loaded = <T>(file: string) =>
	Object.entries(cache).flatMap(([path, entry]) =>
		path.replaceAll('\\', '/').endsWith(file) && entry ? [entry.exports as T] : [],
	);

type Nock = {
	cleanAll(): void;
	enableNetConnect(): void;
	restore(): void;
	emitter: NodeJS.EventEmitter;
};
type Workflow = {
	Expression: {
		disposeExpressionEngine(): Promise<void>;
		setExpressionEngine(engine: 'legacy'): void;
	};
};

if (worker.n8nTestBaseline) {
	const { env, values, argv } = worker.n8nTestBaseline;

	vi.resetModules();
	vi.useRealTimers();

	vi.unstubAllEnvs();
	// A test file can replace the whole object, but `vi.stubEnv` keeps the first one.
	process.env = env;
	for (const key of Object.keys(env)) if (!(key in values)) delete env[key];
	Object.assign(env, values);
	process.argv = [...argv];

	for (const nock of loaded<Nock>('/node_modules/nock/index.js')) {
		nock.cleanAll();
		nock.enableNetConnect();
		nock.emitter.removeAllListeners('no match');
		nock.restore();
	}

	for (const { DataDeduplicationService } of loaded<{ DataDeduplicationService: object }>(
		'/core/dist/data-deduplication-service.js',
	)) {
		Reflect.set(DataDeduplicationService, 'instance', undefined);
	}

	for (const { Container } of loaded<{ Container: { reset(): void } }>('/di/dist/di.js')) {
		Container.reset();
	}
} else {
	worker.n8nTestBaseline = {
		env: process.env,
		values: { ...process.env },
		argv: [...process.argv],
	};
}

// A handler that a test file leaves on the process could hide an error of a later file.
const PROCESS_EVENTS = ['uncaughtException', 'unhandledRejection', 'SIGTERM', 'SIGINT'];
const handlers = new Map(PROCESS_EVENTS.map((event) => [event, process.rawListeners(event)]));

afterAll(async () => {
	for (const [event, before] of handlers) {
		for (const handler of process.rawListeners(event)) {
			if (!before.includes(handler)) process.off(event, handler as () => void);
		}
	}

	// An interval that a test file does not stop would run during the next files.
	for (const interval of worker.n8nTestIntervals ?? []) clearInterval(interval);
	worker.n8nTestIntervals?.clear();

	for (const { Expression } of loaded<Workflow>('/workflow/dist/cjs/expression.js')) {
		await Expression.disposeExpressionEngine();
		Expression.setExpressionEngine('legacy');
	}

	// `vitest related` runs a setup file again only when its module was reset before the next file.
	vi.resetModules();
});
