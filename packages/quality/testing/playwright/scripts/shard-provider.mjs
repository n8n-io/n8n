import { relative, sep } from 'node:path';
import { schedulerClient } from './devhub-scheduler.mjs';
import DeferredCurrents from './batch-currents.mjs';

export default class ShardProvider extends DeferredCurrents {
	claimMs = 0;
	async preprocess(params) {
		await super.preprocess(params);
		const { suite, testRun } = params;
		const { run } = JSON.parse(process.env.E2E_SCHEDULER);
		const runner = process.env.E2E_RUNNER;
		const poolsById = new Map(suite.allTests().map((test) => [test.id, testRun.workerKey(test)]));
		const send = schedulerClient();
		let batch, claimMs, lastWorker, lastPool, bySpec, manifest;
		// Worker keys are local to discovery. Name each pool after its first selected file.
		const poolNames = new Map();
		const tests = (spec) => bySpec.get(spec).flat();
		testRun.setShardProvider(async (groups, signal, warmKey) => {
			clearInterval(this.timer);
			if (!bySpec) {
				bySpec = Map.groupBy(groups, (group) =>
					relative(process.cwd(), group[0].location.file).split(sep).join('/'),
				);
				manifest = Object.fromEntries(
					[...bySpec.keys()].sort().map((spec) => {
						const cases = tests(spec);
						const pool = poolsById.get(cases[0].id);
						if (!pool || cases.some((t) => poolsById.get(t.id) !== pool))
							throw Error('Expected one worker pool per file: ' + spec);
						if (!poolNames.has(pool)) poolNames.set(pool, spec);
						return [spec, { pool: poolNames.get(pool), ids: cases.map((t) => t.id) }];
					}),
				);
			}
			let completed;
			if (batch) {
				const batchTests = batch.specs.flatMap(tests);
				const attempts = batchTests
					.flatMap((test) => test.results)
					.filter((r) => r.workerIndex >= 0);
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
					workerStopped: poolNames.get(warmKey) !== batch.pool,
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
			if (signal.aborted) return [];
			this.claimMs += claimMs;
			batch = reply.batch;
			if (batch !== null) {
				if (
					batch.runner !== runner ||
					!batch.id ||
					!batch.specs.length ||
					batch.specs.some((spec) => !bySpec.has(spec) || manifest[spec].pool !== batch.pool)
				)
					throw Error('Invalid DevHub assignment');
				const id = batch.id;
				let renewing = false;
				this.timer = setInterval(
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
				this.timer.unref();
			}

			return batch ? batch.specs.flatMap((spec) => bySpec.get(spec)) : [];
		});
	}
	async onEnd(result) {
		clearInterval(this.timer);
		// One worker runs all attempts in order. Gaps include fixture and process lifecycle work.
		const attempts = (this.suite?.allTests() ?? [])
			.flatMap((test) => test.results)
			.filter((r) => r.workerIndex >= 0)
			.sort((a, b) => a.startTime - b.startTime);
		let testMs = 0;
		let warmGapMs = 0;
		let workerChangeGapMs = 0;
		let previous;
		for (const attempt of attempts) {
			if (previous) {
				const gap = Math.max(0, attempt.startTime - previous.startTime - previous.duration);
				if (previous.workerIndex === attempt.workerIndex) warmGapMs += gap;
				else workerChangeGapMs += gap;
			}
			testMs += attempt.duration;
			previous = attempt;
		}
		console.error(
			'DevHub: attempts=%d testMs=%d gapMs=%d claimMs=%d warmGapMs=%d workerChangeGapMs=%d',
			attempts.length,
			testMs,
			warmGapMs + workerChangeGapMs,
			this.claimMs,
			warmGapMs,
			workerChangeGapMs,
		);
		return await super.onEnd(result);
	}
}
