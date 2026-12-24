import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { schedulerClient } from './devhub-scheduler.mjs';
import DeferredCurrents from './deferred-currents.mjs';

function specPath(test) {
	return relative(process.cwd(), test.location.file).split(sep).join('/');
}

function indexGroups(groups, workerKeys) {
	const bySpec = Map.groupBy(groups, ([test]) => specPath(test));
	const poolNames = new Map();
	const manifest = {};
	for (const spec of [...bySpec.keys()].sort()) {
		const ids = bySpec
			.get(spec)
			.flat()
			.map((test) => test.id);
		const key = workerKeys.get(ids[0]);
		if (!key || ids.some((id) => workerKeys.get(id) !== key))
			throw Error('Expected one worker pool per file: ' + spec);
		if (!poolNames.has(key)) poolNames.set(key, spec);
		manifest[spec] = { pool: poolNames.get(key), ids };
	}
	return { bySpec, poolNames, manifest };
}

function assignedGroups(batch, runner, { bySpec, manifest }) {
	if (
		batch.runner !== runner ||
		!batch.id ||
		!batch.specs?.length ||
		batch.specs.some((spec) => !bySpec.has(spec) || manifest[spec].pool !== batch.pool)
	)
		throw Error('Invalid DevHub assignment');
	return batch.specs.flatMap((spec) => bySpec.get(spec));
}

function attemptsFor(tests) {
	return tests
		.flatMap((test) => test.results)
		.filter((result) => result.workerIndex >= 0)
		.sort((a, b) => a.startTime - b.startTime);
}

function workerTransition(previous, firstWorker, pool) {
	if (firstWorker === undefined) return 'skipped';
	if (!previous) return 'initial';
	if (firstWorker === previous.index) return 'reused';
	return pool === previous.pool ? 'restarted' : 'pool-change';
}

function logTimings(attempts, claimMs) {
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
		claimMs,
		warmGapMs,
		workerChangeGapMs,
	);
}

export default class ShardProvider extends DeferredCurrents {
	claimMs = 0;

	async preprocess(params) {
		await super.preprocess(params);
		const { suite, testRun } = params;
		const { run, attempt } = JSON.parse(process.env.E2E_SCHEDULER);
		if (attempt !== process.env.GITHUB_RUN_ATTEMPT) {
			this.drained = true;
			return;
		}
		const runner = process.env.E2E_RUNNER;
		const workerKeys = new Map(suite.allTests().map((test) => [test.id, testRun.workerKey(test)]));
		const send = schedulerClient();
		let index, batch;
		testRun.setShardProvider(async (groups, signal, warmKey) => {
			clearInterval(this.timer);
			index ??= indexGroups(groups, workerKeys);
			const input = batch
				? { completed: this.complete(batch, index.poolNames.get(warmKey)) }
				: { manifest: index.manifest };
			const started = performance.now();
			const reply = await send('next', { run, runner, ...input });
			this.lastClaimMs = Math.round(performance.now() - started);
			this.claimMs += this.lastClaimMs;
			if (signal.aborted) return [];
			if (reply.batch === null) {
				this.drained = true;
				return [];
			}
			batch = reply.batch;
			const selected = assignedGroups(batch, runner, index);
			this.tests = selected.flat();
			this.renewLease(send, { run, runner, id: batch.id }, reply.leaseMs);
			return selected;
		});
	}

	complete({ id, specs, pool }, warmPool) {
		const attempts = attemptsFor(this.tests);
		const firstWorker = attempts[0]?.workerIndex;
		const transition = workerTransition(this.previousWorker, firstWorker, pool);
		console.error(
			'DevHub: claim=%dms specs=%d worker=%s index=%s',
			this.lastClaimMs,
			specs.length,
			transition,
			firstWorker ?? '-',
		);
		if (attempts.length) this.previousWorker = { index: attempts.at(-1).workerIndex, pool };
		const results = this.tests
			.filter((test) => test.results.length && test.results.at(-1).status !== 'interrupted')
			.map((test) => ({ id: test.id, status: test.outcome() }));
		return { id, results, workerStopped: warmPool !== pool };
	}

	renewLease(send, lease, leaseMs) {
		let renewing = false;
		const timer = setInterval(
			async () => {
				if (renewing) return;
				renewing = true;
				try {
					await send('renew', lease);
				} catch (error) {
					if (this.timer === timer) console.warn('DevHub lease renewal failed:', error.message);
				} finally {
					renewing = false;
				}
			},
			Math.floor(leaseMs / 3),
		);
		this.timer = timer.unref();
	}

	async onEnd(result) {
		clearInterval(this.timer);
		const tests = this.suite?.allTests() ?? [];
		logTimings(attemptsFor(tests), this.claimMs);
		const { E2E_RECEIPTS, GITHUB_RUN_ATTEMPT, E2E_RUNNER } = process.env;
		if (this.drained && E2E_RECEIPTS) {
			const files = Map.groupBy(tests, specPath);
			const specs = [...files.keys()];
			const failed = specs.filter((spec) => files.get(spec).some((test) => !test.ok()));
			mkdirSync(E2E_RECEIPTS, { recursive: true });
			writeFileSync(
				join(E2E_RECEIPTS, GITHUB_RUN_ATTEMPT + '-' + E2E_RUNNER + '.json'),
				JSON.stringify({ specs, failed }),
			);
		}
		return await super.onEnd(result);
	}
}
