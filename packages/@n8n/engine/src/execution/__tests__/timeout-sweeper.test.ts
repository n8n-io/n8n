import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EngineLogger } from '../../logging';
import type { CancelExecutionResult, CancelExecutionService } from '../cancel-execution.service';
import type { ExecutionStore } from '../execution-store';
import { TimeoutSweeper } from '../timeout-sweeper';

const INTERVAL_MS = 60_000;

function makeLogger(): EngineLogger {
	return { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
}

/** The two reads the sweeper makes. `exec-1` is past its deadline until a cancel of it resolves. */
function makeExecutionStore() {
	let overdue = true;
	const store = {
		nextDeadline: vi.fn(async () => await Promise.resolve(overdue ? new Date(0) : null)),
		findExecutionsPastDeadline: vi.fn(async () => await Promise.resolve(overdue ? ['exec-1'] : [])),
	};
	return { store, markCancelled: () => (overdue = false) };
}

/** Cancels that each stay in flight until the test releases them. */
function makeHeldCancel(markCancelled: () => void) {
	const releases: Array<() => void> = [];
	let inFlight = 0;
	const cancel = vi.fn(async (): Promise<CancelExecutionResult> => {
		inFlight += 1;
		await new Promise<void>((resolve) => releases.push(resolve));
		inFlight -= 1;
		markCancelled();
		return { status: 'cancelled', finishedAt: new Date() };
	});
	return {
		cancelExecution: { cancel },
		releaseFirst: () => releases[0](),
		releaseAll: () => releases.forEach((release) => release()),
		inFlight: () => inFlight,
	};
}

function makeSweeper() {
	const { store, markCancelled } = makeExecutionStore();
	const { cancelExecution, ...held } = makeHeldCancel(markCancelled);
	const sweeper = new TimeoutSweeper(
		store as Pick<ExecutionStore, 'nextDeadline' | 'findExecutionsPastDeadline'> as ExecutionStore,
		cancelExecution as Pick<CancelExecutionService, 'cancel'>,
		makeLogger(),
		INTERVAL_MS,
	);
	return { sweeper, store, cancel: cancelExecution.cancel, ...held };
}

describe('TimeoutSweeper', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('starts no second sweep when a deadline is noted while a sweep runs', async () => {
		const { sweeper, store, cancel, releaseAll } = makeSweeper();
		sweeper.start();
		await vi.advanceTimersByTimeAsync(0);
		expect(cancel).toHaveBeenCalledTimes(1);

		// The cancel of exec-1 is still in flight, so the row is still overdue.
		sweeper.noteDeadline(new Date(0));
		await vi.advanceTimersByTimeAsync(0);

		expect(store.findExecutionsPastDeadline).toHaveBeenCalledTimes(1);
		expect(cancel).toHaveBeenCalledTimes(1);

		releaseAll();
		await sweeper.stop();
	});

	it('arms the next sweep once the sweep in flight settles', async () => {
		const { sweeper, store, releaseAll } = makeSweeper();
		sweeper.start();
		await vi.advanceTimersByTimeAsync(0);
		sweeper.noteDeadline(new Date(0));

		releaseAll();
		await vi.advanceTimersByTimeAsync(0);

		// The read after the sweep finds no deadline, so the timer waits the interval.
		expect(store.nextDeadline).toHaveBeenCalledTimes(3);
		expect(store.findExecutionsPastDeadline).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(INTERVAL_MS);
		expect(store.findExecutionsPastDeadline).toHaveBeenCalledTimes(2);

		await sweeper.stop();
	});

	it('returns from stop only when no cancel is in flight, also after a deadline is noted during a sweep', async () => {
		const { sweeper, releaseFirst, releaseAll, inFlight } = makeSweeper();
		sweeper.start();
		await vi.advanceTimersByTimeAsync(0);
		sweeper.noteDeadline(new Date(0));
		await vi.advanceTimersByTimeAsync(0);

		releaseFirst();
		await vi.advanceTimersByTimeAsync(0);
		await sweeper.stop();

		expect(inFlight()).toBe(0);
		releaseAll();
	});
});
