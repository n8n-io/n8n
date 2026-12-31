/**
 * Setup for a Node suite that runs with `sharedWorkers`. A worker runs many test files
 * and keeps the built packages loaded, because loading them is most of the cost of a
 * test file.
 *
 * Each file gets new source modules, an empty DI container, the original environment
 * variables, no `nock` interceptors and no running intervals. A file that leaves other
 * state behind fails, so a leak never shows up as a failure of an unrelated file.
 *
 * A file in the `isolated` project has its own worker and needs none of this.
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterAll, inject, vi } from 'vitest';

declare module 'vitest' {
	interface ProvidedContext {
		sharedWorker?: boolean;
	}
}

type AnyFunction = (...args: never[]) => unknown;
type Nock = {
	cleanAll(): void;
	enableNetConnect(): void;
	restore(): void;
	emitter: NodeJS.EventEmitter;
};
type Workflow = { Expression: { expressionEngine?: string } };
type Core = { DataDeduplicationService: { instance?: unknown } };

const { cache } = createRequire(join(process.cwd(), 'noop.js'));

/** Finds a package only when a test file loaded it, so that no suite loads more than it needs. */
const loaded = <T>(file: string) =>
	Object.entries(cache).flatMap(([path, entry]) =>
		path.replaceAll('\\', '/').endsWith(file) && entry ? [entry.exports as T] : [],
	);

const PROCESS_EVENTS = ['uncaughtException', 'unhandledRejection', 'SIGTERM', 'SIGINT'];

/** The state that a test file must leave as it was. The key is the text for the error. */
function readState() {
	const state = new Map<string, unknown>([['process.argv', process.argv.join(' ')]]);
	const addFunctions = (name: string, target: object, keys: string[]) => {
		for (const key of keys) {
			const value: unknown = Reflect.get(target, key);
			if (typeof value === 'function') state.set(`${name}.${key}`, value);
		}
	};
	addFunctions('process', process, ['exit', 'kill', 'on', 'once']);
	addFunctions('console', console, ['log', 'warn', 'error', 'info', 'debug']);
	addFunctions('globalThis', globalThis, ['fetch', 'Date', 'setTimeout']);
	for (const event of PROCESS_EVENTS) {
		state.set(`the '${event}' listeners of process`, process.listenerCount(event));
	}
	// Each lookup has a default, because a file can be the first to load the package.
	const [workflow] = loaded<Workflow>('/workflow/dist/cjs/expression.js');
	state.set('the expression engine', workflow?.Expression.expressionEngine ?? 'legacy');
	const [core] = loaded<Core>('/core/dist/data-deduplication-service.js');
	state.set('DataDeduplicationService', core?.DataDeduplicationService.instance);
	return state;
}

function trackIntervals() {
	const intervals = new Set<NodeJS.Timeout>();
	const { setInterval: startInterval } = globalThis;
	const trackedSetInterval = (...args: Parameters<typeof setInterval>) => {
		const interval = startInterval(...args);
		intervals.add(interval);
		return interval;
	};
	globalThis.setInterval = Object.assign(trackedSetInterval as AnyFunction, startInterval) as never;
	return intervals;
}

const createBaseline = () => ({
	env: process.env,
	values: { ...process.env },
	argv: [...process.argv],
	intervals: trackIntervals(),
});

const worker = globalThis as typeof globalThis & {
	n8nTestBaseline?: ReturnType<typeof createBaseline>;
};

function restore({ env, values, intervals }: ReturnType<typeof createBaseline>) {
	vi.resetModules();

	vi.unstubAllEnvs();
	// A test file can replace the whole object, but `vi.stubEnv` keeps the first one.
	process.env = env;
	for (const key of Object.keys(env)) if (!(key in values)) delete env[key];
	Object.assign(env, values);

	// Many services start an interval and stop it only at shutdown.
	for (const interval of intervals) clearInterval(interval);
	intervals.clear();

	for (const nock of loaded<Nock>('/node_modules/nock/index.js')) {
		nock.cleanAll();
		nock.enableNetConnect();
		nock.emitter.removeAllListeners('no match');
		nock.restore();
	}

	for (const { Container } of loaded<{ Container: { reset(): void } }>('/di/dist/di.js')) {
		Container.reset();
	}
}

/** Compares with the start of the same file, so that only the file with the leak fails. */
function assertNoLeaks(before: Map<string, unknown>) {
	const now = readState();
	const leaks = [...before]
		.filter(([name, value]) => now.get(name) !== value)
		.map(([name]) => name);

	if (leaks.length) {
		throw new Error(
			`This test file changed state that other test files share: ${leaks.join(', ')}. Put it back in \`afterAll\` (\`vi.spyOn\` and \`vi.stubGlobal\` make this easy), or add the file to \`isolated\` in the Vitest config of the package.`,
		);
	}
}

if (inject('sharedWorker')) {
	// A file that fails to load runs no hooks, so restore the state at the start too.
	if (worker.n8nTestBaseline) {
		restore(worker.n8nTestBaseline);
		process.argv = [...worker.n8nTestBaseline.argv];
	}
	const baseline = (worker.n8nTestBaseline ??= createBaseline());
	const before = readState();

	// `vitest related` runs this file again only after a module reset, so restore at the end too.
	// Setup hooks run last, after the hooks of the test file.
	afterAll(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		restore(baseline);
		assertNoLeaks(before);
	});
}
