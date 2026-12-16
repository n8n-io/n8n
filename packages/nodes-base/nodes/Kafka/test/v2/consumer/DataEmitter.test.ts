import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { sleep } from '@n8n/utils/sleep';
import type { INode, INodeExecutionData, IRun, Logger } from 'n8n-workflow';
import { ExecutionStatusList, isTerminalExecutionStatus, NodeOperationError } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import {
	createDataEmitter,
	type DataEmitterContext,
	type DataEmitterOptions,
} from '../../../v2/consumer/DataEmitter';
import {
	buildDeduplicationKey,
	type DeduplicationScope,
	type KafkaMessageCoordinates,
} from '../../../v2/consumer/DeduplicationKey';

vi.mock('@n8n/utils/sleep', () => ({ sleep: vi.fn(async () => {}) }));

const ITEMS: INodeExecutionData[] = [{ json: { message: 'hello' } }];

const mockedSleep = vi.mocked(sleep);

const SCOPE: DeduplicationScope = { workflowId: 'wf1', nodeId: 'node-1', groupId: 'orders-group' };

const COORDINATES: KafkaMessageCoordinates = {
	topic: 'orders',
	partition: 3,
	offset: '42',
	timestamp: '1700000000000',
};

const KEY = buildDeduplicationKey(SCOPE, COORDINATES);

const TERMINAL_STATUSES = ExecutionStatusList.filter(isTerminalExecutionStatus);

const run = (status: string) => mock<IRun>({ status: status as IRun['status'] });

let ctx: DataEmitterContext;
let emitSpy: ReturnType<typeof vi.fn>;
let logger: Logger;

beforeEach(() => {
	mockedSleep.mockClear();
	emitSpy = vi.fn();
	logger = mock<Logger>();
	ctx = {
		emit: emitSpy as unknown as DataEmitterContext['emit'],
		logger,
		getNode: () => mock<INode>({ name: 'Kafka Trigger' }),
		helpers: { createDeferredPromise },
	};
});

const build = (options: DataEmitterOptions, signal = new AbortController().signal) =>
	createDataEmitter(ctx, options, signal);

/** Runs the emitter and settles the execution it started with the given status. */
const emitAndFinish = async (options: DataEmitterOptions, status: string) => {
	const emitter = build(options);
	const pending = emitter(ITEMS);
	await vi.waitFor(() => expect(emitSpy).toHaveBeenCalled());
	const deferred = emitSpy.mock.calls[0][2] as { resolve: (value: IRun) => void };
	deferred.resolve(run(status));
	return await pending;
};

const emitAndFinishWithoutRun = async (
	options: DataEmitterOptions,
	coordinates?: KafkaMessageCoordinates,
) => {
	const emitter = build(options);
	const pending = emitter(ITEMS, coordinates);
	await vi.waitFor(() => expect(emitSpy).toHaveBeenCalled());
	const deferred = emitSpy.mock.calls[0][2] as { resolve: (value: undefined) => void };
	deferred.resolve(undefined);
	return await pending;
};

describe('createDataEmitter', () => {
	describe('immediately', () => {
		it('emits without waiting for the execution', async () => {
			const result = await build({ resolveOffsetMode: 'immediately' })(ITEMS);

			expect(result).toStrictEqual({ mayAdvance: true });
			expect(emitSpy).toHaveBeenCalledWith([ITEMS]);
			// No deferred promise: nothing is waiting on the run.
			expect(emitSpy.mock.calls[0]).toHaveLength(1);
		});

		it('refuses to start an execution once closing', async () => {
			const controller = new AbortController();
			controller.abort();

			const result = await build({ resolveOffsetMode: 'immediately' }, controller.signal)(ITEMS);

			expect(result).toStrictEqual({ mayAdvance: false });
			expect(emitSpy).not.toHaveBeenCalled();
		});
	});

	describe('onCompletion', () => {
		it.each(['success', 'error', 'crashed'])('allows the offset after a %s run', async (status) => {
			expect(await emitAndFinish({ resolveOffsetMode: 'onCompletion' }, status)).toStrictEqual({
				mayAdvance: true,
			});
		});

		it.each([
			['without a deduplication scope', undefined],
			['with a deduplication scope and coordinates', SCOPE],
		])('allows the offset after a run without data %s', async (_label, deduplication) => {
			const result = await emitAndFinishWithoutRun(
				{ resolveOffsetMode: 'onCompletion', deduplication },
				deduplication ? COORDINATES : undefined,
			);

			expect(result).toStrictEqual({ mayAdvance: true });
			expect(logger.error).not.toHaveBeenCalled();
		});
	});

	describe('onSuccess', () => {
		it('allows the offset only after a successful run', async () => {
			expect(await emitAndFinish({ resolveOffsetMode: 'onSuccess' }, 'success')).toStrictEqual({
				mayAdvance: true,
			});
		});

		it.each(['error', 'crashed', 'canceled'])('refuses after a %s run', async (status) => {
			expect(await emitAndFinish({ resolveOffsetMode: 'onSuccess' }, status)).toStrictEqual({
				mayAdvance: false,
			});
		});

		it('refuses after a run without data', async () => {
			expect(await emitAndFinishWithoutRun({ resolveOffsetMode: 'onSuccess' })).toStrictEqual({
				mayAdvance: false,
			});
		});
	});

	describe('onStatus', () => {
		const options: DataEmitterOptions = {
			resolveOffsetMode: 'onStatus',
			allowedStatuses: ['success', 'canceled'],
		};

		it.each(['success', 'canceled'])(
			'allows the offset after an allowed %s run',
			async (status) => {
				expect(await emitAndFinish(options, status)).toStrictEqual({ mayAdvance: true });
			},
		);

		it('refuses after a status outside the list', async () => {
			expect(await emitAndFinish(options, 'error')).toStrictEqual({ mayAdvance: false });
		});

		it.each([undefined, []])('fails fast when the status list is %s', (allowedStatuses) => {
			expect(() => build({ resolveOffsetMode: 'onStatus', allowedStatuses })).toThrow(
				NodeOperationError,
			);
		});
	});

	describe('waiting', () => {
		it('gives up when the execution outlives the workflow timeout', async () => {
			vi.useFakeTimers();
			try {
				const emitter = build({ resolveOffsetMode: 'onCompletion', executionTimeoutSeconds: 10 });
				const pending = emitter(ITEMS);

				await vi.advanceTimersByTimeAsync(10_000);

				expect(await pending).toStrictEqual({ mayAdvance: false });
				expect(logger.error).toHaveBeenCalledWith(
					expect.stringContaining('longer than the configured workflow timeout of 10 seconds'),
					expect.anything(),
				);
			} finally {
				vi.useRealTimers();
			}
		});

		it.each([-1, 0])(
			'never times out when the workflow timeout is %s, meaning unbounded',
			async (executionTimeoutSeconds) => {
				vi.useFakeTimers();
				try {
					const emitter = build({ resolveOffsetMode: 'onCompletion', executionTimeoutSeconds });
					const pending = emitter(ITEMS);
					await vi.waitFor(() => expect(emitSpy).toHaveBeenCalled());

					// A negative delay handed to setTimeout would fire on the next tick.
					await vi.advanceTimersByTimeAsync(60_000);
					let settled = false;
					void pending.then(() => (settled = true));
					await vi.advanceTimersByTimeAsync(0);
					expect(settled).toBe(false);

					const deferred = emitSpy.mock.calls[0][2] as { resolve: (value: IRun) => void };
					deferred.resolve(run('success'));
					expect(await pending).toStrictEqual({ mayAdvance: true });
				} finally {
					vi.useRealTimers();
				}
			},
		);

		it('never times out when the deadline is too large for a timer', async () => {
			vi.useFakeTimers();
			try {
				// 25 days in seconds, past setTimeout's 32-bit limit once in ms. Handing
				// that over would fire after 1ms and fail every single hand-off.
				const emitter = build({
					resolveOffsetMode: 'onCompletion',
					executionTimeoutSeconds: 2_160_000,
				});
				const pending = emitter(ITEMS);
				await vi.waitFor(() => expect(emitSpy).toHaveBeenCalled());

				let settled = false;
				void pending.then(() => (settled = true));
				await vi.advanceTimersByTimeAsync(60_000);
				expect(settled).toBe(false);

				const deferred = emitSpy.mock.calls[0][2] as { resolve: (value: IRun) => void };
				deferred.resolve(run('success'));
				expect(await pending).toStrictEqual({ mayAdvance: true });
			} finally {
				vi.useRealTimers();
			}
		});

		it('logs a close-cancelled execution as debug, not error', async () => {
			const controller = new AbortController();
			const emitter = build({ resolveOffsetMode: 'onCompletion' }, controller.signal);

			const pending = emitter(ITEMS);
			await vi.waitFor(() => expect(emitSpy).toHaveBeenCalled());
			controller.abort();
			await pending;

			expect(logger.error).not.toHaveBeenCalled();
			expect(logger.debug).toHaveBeenCalled();
		});

		it('stops waiting when the trigger closes', async () => {
			const controller = new AbortController();
			const emitter = build({ resolveOffsetMode: 'onCompletion' }, controller.signal);

			const pending = emitter(ITEMS);
			await vi.waitFor(() => expect(emitSpy).toHaveBeenCalled());
			controller.abort();

			expect(await pending).toStrictEqual({ mayAdvance: false });
		});
	});

	describe('retry delay', () => {
		it('paces a failed hand-off by the configured delay', async () => {
			await emitAndFinish({ resolveOffsetMode: 'onSuccess', errorRetryDelay: 10_000 }, 'error');

			expect(mockedSleep).toHaveBeenCalledWith(10_000, expect.any(AbortSignal));
		});

		it('waits not at all when the delay is zero', async () => {
			await emitAndFinish({ resolveOffsetMode: 'onSuccess', errorRetryDelay: 0 }, 'error');

			expect(mockedSleep).toHaveBeenCalledWith(0, expect.any(AbortSignal));
		});

		// setTimeout turns each of these into no wait at all, so without a guard the
		// pacing quietly disappears and the failed chunk is re-read as fast as the
		// broker allows.
		it.each([undefined, NaN, -1, Infinity, 2_147_483_648])(
			'falls back to the default delay when the delay is %s',
			async (errorRetryDelay) => {
				await emitAndFinish({ resolveOffsetMode: 'onSuccess', errorRetryDelay }, 'error');

				expect(mockedSleep).toHaveBeenCalledWith(5000, expect.any(AbortSignal));
			},
		);

		it('warns that an unusable delay was replaced', async () => {
			await emitAndFinish({ resolveOffsetMode: 'onSuccess', errorRetryDelay: NaN }, 'error');

			expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Retry Delay on Error'));
		});
	});

	describe('deduplication', () => {
		const deduplicating = (options: Partial<DataEmitterOptions> = {}): DataEmitterOptions => ({
			resolveOffsetMode: 'onSuccess',
			deduplication: SCOPE,
			errorRetryDelay: 10_000,
			...options,
		});

		const emitWithKey = async (options: DataEmitterOptions, signal?: AbortSignal) => {
			const pending = build(options, signal)(ITEMS, COORDINATES);
			await vi.waitFor(() => expect(emitSpy).toHaveBeenCalled());
			const deferred = emitSpy.mock.calls[0][2] as { resolve: (value: unknown) => void };
			return { pending, deferred };
		};

		it.each([
			['without a scope', { resolveOffsetMode: 'onSuccess' }, COORDINATES, 3],
			['without a scope on immediately', { resolveOffsetMode: 'immediately' }, COORDINATES, 1],
			['with a scope but no coordinates', deduplicating(), undefined, 3],
			[
				'with a scope but no coordinates on immediately',
				deduplicating({ resolveOffsetMode: 'immediately' }),
				undefined,
				1,
			],
		] satisfies Array<[string, DataEmitterOptions, KafkaMessageCoordinates | undefined, number]>)(
			'emits without a deduplication argument %s',
			async (_label, options, coordinates, argumentCount) => {
				const pending = build(options)(ITEMS, coordinates);
				if (argumentCount === 3) {
					await vi.waitFor(() => expect(emitSpy).toHaveBeenCalled());
					(emitSpy.mock.calls[0][2] as { resolve: (value: IRun) => void }).resolve(run('success'));
				}
				await pending;

				expect(emitSpy.mock.calls[0]).toHaveLength(argumentCount);
			},
		);

		it('emits the key, default window and success status on onSuccess', async () => {
			const { pending, deferred } = await emitWithKey(deduplicating());
			deferred.resolve(run('success'));
			await pending;

			expect(emitSpy).toHaveBeenCalledWith([ITEMS], undefined, expect.anything(), {
				key: KEY,
				windowSeconds: 3600,
				acceptedStatuses: ['success'],
			});
		});

		it.each([
			[
				'the selected statuses on onStatus',
				{ resolveOffsetMode: 'onStatus', allowedStatuses: ['success', 'canceled'] },
				['success', 'canceled'],
			],
			[
				'the selected statuses that are execution statuses on onStatus',
				{ resolveOffsetMode: 'onStatus', allowedStatuses: ['success', 'bogus', 'canceled', ''] },
				['success', 'canceled'],
			],
			[
				'every terminal status on onCompletion',
				{ resolveOffsetMode: 'onCompletion' },
				TERMINAL_STATUSES,
			],
		] satisfies Array<[string, Partial<DataEmitterOptions>, string[]]>)(
			'accepts %s',
			async (_label, options, acceptedStatuses) => {
				const { pending, deferred } = await emitWithKey(deduplicating(options));
				deferred.resolve(run('success'));
				await pending;

				expect(emitSpy.mock.calls[0][3]).toMatchObject({ acceptedStatuses });
			},
		);

		it('holds back after an error run on onSuccess', async () => {
			const { pending, deferred } = await emitWithKey(deduplicating());
			deferred.resolve(run('error'));

			expect(await pending).toStrictEqual({ mayAdvance: false });
		});

		it('holds back and logs at debug when the run fails after the trigger closes', async () => {
			const controller = new AbortController();
			const { pending } = await emitWithKey(deduplicating(), controller.signal);
			controller.abort();
			(emitSpy.mock.calls[0][2] as { reject: (error: Error) => void }).reject(
				new Error('Execution cancelled'),
			);

			expect(await pending).toStrictEqual({ mayAdvance: false });
			expect(logger.debug).toHaveBeenCalled();
			expect(logger.error).not.toHaveBeenCalled();
		});

		describe('window', () => {
			it.each([
				[120, 120],
				[90.5, 91],
				[undefined, 3600],
				[0, 3600],
				[-1, 3600],
				[NaN, 3600],
				[Infinity, 3600],
				[2_160_000, 3600],
			])('is derived from a workflow timeout of %s as %s seconds', async (timeout, expected) => {
				const { pending, deferred } = await emitWithKey(
					deduplicating({ executionTimeoutSeconds: timeout }),
				);
				deferred.resolve(run('success'));
				await pending;

				expect(emitSpy.mock.calls[0][3]).toMatchObject({ windowSeconds: expected });
			});
		});

		describe('immediately', () => {
			it('emits with the deduplication argument and advances', async () => {
				const result = await build(deduplicating({ resolveOffsetMode: 'immediately' }))(
					ITEMS,
					COORDINATES,
				);

				expect(result).toStrictEqual({ mayAdvance: true });
				expect(emitSpy).toHaveBeenCalledWith([ITEMS], undefined, undefined, {
					key: KEY,
					windowSeconds: 3600,
					acceptedStatuses: TERMINAL_STATUSES,
				});
			});
		});

		describe('a duplicate of a succeeded run', () => {
			it('advances without pausing or logging an error', async () => {
				const { pending, deferred } = await emitWithKey(deduplicating());
				deferred.resolve({ kind: 'duplicate', outcome: 'succeeded' });

				expect(await pending).toStrictEqual({ mayAdvance: true });
				expect(mockedSleep).not.toHaveBeenCalled();
				expect(logger.error).not.toHaveBeenCalled();
			});
		});

		describe('a duplicate of a run in progress', () => {
			it('holds back after the retry delay and logs at debug only', async () => {
				const controller = new AbortController();
				const { pending, deferred } = await emitWithKey(deduplicating(), controller.signal);
				deferred.resolve({ kind: 'duplicate', outcome: 'in-progress' });

				expect(await pending).toStrictEqual({ mayAdvance: false, heldBackInProgress: true });
				expect(mockedSleep).toHaveBeenCalledWith(10_000, controller.signal);
				expect(logger.debug).toHaveBeenCalled();
				expect(logger.error).not.toHaveBeenCalled();
				expect(logger.warn).not.toHaveBeenCalled();
			});

			it('holds back when the trigger closes during the pause', async () => {
				const controller = new AbortController();
				mockedSleep.mockImplementationOnce(async () => {
					controller.abort();
				});
				const { pending, deferred } = await emitWithKey(deduplicating(), controller.signal);
				deferred.resolve({ kind: 'duplicate', outcome: 'in-progress' });

				expect(await pending).toStrictEqual({ mayAdvance: false, heldBackInProgress: true });
				expect(mockedSleep).toHaveBeenCalledWith(10_000, controller.signal);
			});
		});
	});
});
