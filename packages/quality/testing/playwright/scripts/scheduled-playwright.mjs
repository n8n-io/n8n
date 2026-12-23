import { createRequire, registerHooks } from 'node:module';
import { relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { schedulerClient } from './devhub-scheduler.mjs';

const { run, specs } = JSON.parse(process.env.E2E_SCHEDULER);
const runner = process.env.E2E_RUNNER;
if (!runner || !run || !specs?.length) throw Error('Missing DevHub runner or plan');
const recording = Boolean(process.env.CURRENTS_RECORD_KEY);
if (recording) {
	if (!process.env.CURRENTS_PROJECT_ID || !process.env.CURRENTS_CI_BUILD_ID)
		throw Error(
			'Batch reporting requires CURRENTS_RECORD_KEY, CURRENTS_PROJECT_ID and CURRENTS_CI_BUILD_ID',
		);
	if (
		process.env.PW_TEST_REPORTER ||
		process.argv.some((arg) => arg.includes('@currents/playwright'))
	)
		throw Error('Do not combine batch reporting with another Currents reporter');
	process.env.CURRENTS_MACHINE_ID = runner;
	process.env.PW_TEST_REPORTER = fileURLToPath(new URL('./batch-currents.mjs', import.meta.url));
}

const require = createRequire(import.meta.url);
const playwright = createRequire(require.resolve('@playwright/test'));

// The dispatcher is private. Expose it only in this opt-in CLI, never in workers.
function loadDispatcher() {
	const version = playwright('playwright/package.json').version;
	if (version !== '1.66.0')
		throw new Error(
			'Unsupported Playwright ' +
				version +
				'. Run the dispatcher compatibility tests before updating.',
		);
	const runner = playwright.resolve('playwright/lib/runner');
	const url = pathToFileURL(runner).href;
	const hook = registerHooks({
		load(id, context, next) {
			const loaded = next(id, context);
			if (id !== url) return loaded;
			return {
				...loaded,
				source: loaded.source + '\nmodule.exports.SchedulerDispatcher = Dispatcher;',
			};
		},
	});
	try {
		const { SchedulerDispatcher } = playwright(runner);
		if (!SchedulerDispatcher) throw new Error('Playwright dispatcher already loaded');
		return SchedulerDispatcher;
	} finally {
		hook.deregister();
	}
}

const Dispatcher = loadDispatcher();
const dispatch = Dispatcher.prototype.run;
Dispatcher.prototype.run = async function (groups, env) {
	const dispatcher = this;
	const { config } = dispatcher._testRun;
	if (
		config.config.workers !== 1 ||
		config.retryStrategy !== 'immediate' ||
		new Set(groups.map((g) => g.projectId)).size !== 1
	) {
		throw new Error('Scheduling requires one project, --workers=1 and immediate retries');
	}
	const bySpec = Map.groupBy(groups, (g) =>
		relative(process.cwd(), g.requireFile).split(sep).join('/'),
	);
	const pools = {};
	for (const [spec, jobs] of bySpec) {
		if (jobs.some((g) => g.workerHash !== jobs[0].workerHash))
			throw new Error('Expected one worker pool per file: ' + spec);
		pools[spec] = jobs[0].workerHash;
	}
	const tests = (spec) => bySpec.get(spec).flatMap((group) => group.tests);
	const manifest = Object.fromEntries(
		[...bySpec.keys()].map((spec) => [
			spec,
			{ pool: pools[spec], ids: tests(spec).map((t) => t.id) },
		]),
	);
	const reporter = recording && config.config[Symbol.for('n8n.batchCurrents')];
	if (recording && !reporter) throw Error('Batch reporter did not start');

	const send = schedulerClient();
	let batch, timer, error, claimMs, lastWorker, lastPool;
	async function nextGroups() {
		clearInterval(timer);
		let completed;
		if (batch) {
			const worker = dispatcher._workerSlots[0].worker;
			const batchTests = batch.specs.flatMap(tests);
			const attempts = batchTests.flatMap((test) => test.results).filter((r) => r.workerIndex >= 0);
			const firstWorker = attempts[0]?.workerIndex;
			let transition = 'initial';
			if (firstWorker === undefined) transition = 'skipped';
			else if (lastWorker !== undefined) {
				if (firstWorker === lastWorker) transition = 'reused';
				else transition = lastPool === batch.pool ? 'restarted' : 'pool-change';
			}
			console.error(
				'DevHub: claim=%dms specs=%d worker=%s index=%s',
				claimMs,
				batch.specs.length,
				transition,
				firstWorker ?? '-',
			);
			if (attempts.length) {
				lastWorker = attempts.at(-1).workerIndex;
				lastPool = batch.pool;
			}
			// DevHub validates the IDs, but the runner exit code determines success.
			completed = {
				id: batch.id,
				results: batchTests
					.filter((t) => t.results.length && t.results.at(-1).status !== 'interrupted')
					.map((t) => ({ id: t.id, status: t.outcome() })),
				workerStopped: !worker || worker.didSendStop() || worker.hash() !== batch.pool,
			};
		}
		const started = performance.now();
		const reply = await send('next', {
			run,
			runner,
			manifest: batch ? undefined : manifest,
			completed,
		});
		claimMs = Math.round(performance.now() - started);
		batch = reply.batch;
		if (batch !== null) {
			if (
				batch.runner !== runner ||
				!batch.id ||
				!batch.specs.length ||
				batch.specs.some((spec) => !bySpec.has(spec) || pools[spec] !== batch.pool)
			)
				throw Error('Invalid DevHub assignment');
			const id = batch.id;
			let renewing = false;
			timer = setInterval(
				async () => {
					if (renewing) return;
					renewing = true;
					try {
						await send('renew', { run, runner, id });
					} catch (cause) {
						// A late renewal can race an acknowledgement. Only /next can advance ownership.
						if (batch?.id === id) console.warn('DevHub lease renewal failed:', cause.message);
					} finally {
						renewing = false;
					}
				},
				Math.floor(reply.leaseMs / 3),
			);
			timer.unref();
		}
		if (reporter) await reporter.nextBatch(batch ? batch.specs.flatMap(tests) : []);
		return batch ? batch.specs.flatMap((spec) => bySpec.get(spec)) : [];
	}
	// Keep healthy workers until the next claim. Playwright still stops them on
	// failure, worker-hash mismatch and phase teardown. Drain native retries first.
	dispatcher._isWorkerRedundant = () => false;
	const execute = dispatcher._runJobInWorker.bind(dispatcher);
	dispatcher._runJobInWorker = async (index, job) => {
		await execute(index, job);
		if (dispatcher._isStopped || dispatcher._queue.length) return;
		try {
			for (const group of await nextGroups()) {
				dispatcher._queue.push(group);
				dispatcher._updateCounterForWorkerHash(group.workerHash, 1);
			}
		} catch (cause) {
			error = cause;
		}
	};

	try {
		await dispatch.call(this, await nextGroups(), env);
		if (error) throw error;
	} finally {
		clearInterval(timer);
	}
};
// Playwright treats CLI paths as regular expressions. Do not let a selection match extra files.
process.argv.splice(2, 0, 'test', ...specs.map((spec) => '/' + RegExp.escape(spec) + '$'));
require('@playwright/test/cli');
