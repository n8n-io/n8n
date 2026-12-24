import { describe, expect, expectTypeOf, it } from 'vitest';

import type { ExecutionMode, StepSlots } from '../../execution';
import {
	MAX_LIFECYCLE_EVENTS_PER_BATCH,
	lifecycleEventBatchSchema,
	lifecycleEventSchema,
} from '../lifecycle-event.schema';
import type { LifecycleEvent } from '../lifecycle-event.types';

const at = '2026-08-24T10:00:00.000Z';

const executionEvent = { executionId: 'exec-1', workflowId: 'wf-1', at };
const stepEvent = {
	executionId: 'exec-1',
	stepId: 'step-1',
	nodeId: 'node-a',
	nodeName: 'Edit Fields',
	iteration: 0,
	at,
};

const every: LifecycleEvent[] = [
	{ type: 'execution:started', ...executionEvent, mode: 'production', hostMode: 'webhook' },
	{ type: 'execution:started', ...executionEvent, mode: 'manual', hostMode: 'manual' },
	{ type: 'execution:completed', ...executionEvent },
	{ type: 'execution:failed', ...executionEvent },
	{ type: 'execution:cancelled', ...executionEvent },
	{
		type: 'execution:waiting',
		...executionEvent,
		awaitsRequest: false,
		lastDeadline: '2026-08-25T10:00:00.000Z',
	},
	{ type: 'execution:waiting', ...executionEvent, awaitsRequest: true },
	{ type: 'step:started', ...stepEvent },
	{ type: 'step:completed', ...stepEvent, outputs: [[{ json: { x: 1 } }], null] },
	{ type: 'step:completed', ...stepEvent },
	{ type: 'step:failed', ...stepEvent, error: { name: 'Error', message: 'boom' } },
	{
		type: 'step:failed',
		...stepEvent,
		error: { name: 'NodeApiError', message: 'boom', stack: 'at x', details: { httpCode: '429' } },
	},
	{ type: 'step:waiting', ...stepEvent },
	{
		type: 'step:started',
		...stepEvent,
		spawnedBy: { stepId: 'step-0' },
		actionContext: { call: 'call-1' },
	},
	{ type: 'step:completed', ...stepEvent, journalRef: { attempt: 1, round: 0 } },
	{ type: 'step:waiting', ...stepEvent, journalRef: { attempt: 2, round: 1 } },
	{ type: 'step:round-recorded', ...stepEvent, round: 0 },
	{ type: 'step:round-recorded', ...stepEvent, round: 2, journalRef: { attempt: 1, round: 2 } },
	{
		type: 'step:failed',
		...stepEvent,
		error: { name: 'Error', message: 'boom' },
		journalRef: { attempt: 3 },
	},
];

describe('lifecycleEventSchema', () => {
	it('keeps the engine mode in step with ExecutionMode', () => {
		expectTypeOf<
			Extract<LifecycleEvent, { type: 'execution:started' }>['mode']
		>().toEqualTypeOf<ExecutionMode>();
	});

	it('carries the host execution mode separately', () => {
		expectTypeOf<
			Extract<LifecycleEvent, { type: 'execution:started' }>['hostMode']
		>().toEqualTypeOf<string>();
	});

	it('keeps the completed outputs in step with StepSlots', () => {
		expectTypeOf<Extract<LifecycleEvent, { type: 'step:completed' }>['outputs']>().toEqualTypeOf<
			StepSlots | undefined
		>();
	});

	it.each(every.map((event) => [event.type, event] as const))(
		'round trips a %s event',
		(_type, event) => {
			expect(lifecycleEventSchema.parse(event)).toEqual(event);
		},
	);

	it('rejects an event type the engine cannot emit yet', () => {
		expect(
			lifecycleEventSchema.safeParse({ type: 'execution:paused', ...executionEvent }).success,
		).toBe(false);
	});

	it.each([
		['without the request flag', {}],
		['with a deadline that is not ISO-8601', { awaitsRequest: false, lastDeadline: 'tomorrow' }],
	])('rejects an execution:waiting event %s', (_name, fields) => {
		expect(
			lifecycleEventSchema.safeParse({ type: 'execution:waiting', ...executionEvent, ...fields })
				.success,
		).toBe(false);
	});

	it('rejects a step event without an iteration', () => {
		const { iteration, ...withoutIteration } = stepEvent;

		expect(
			lifecycleEventSchema.safeParse({ type: 'step:started', ...withoutIteration }).success,
		).toBe(false);
	});

	it('rejects a negative iteration', () => {
		expect(
			lifecycleEventSchema.safeParse({ type: 'step:started', ...stepEvent, iteration: -1 }).success,
		).toBe(false);
	});

	it('rejects a timestamp that is not ISO-8601', () => {
		expect(
			lifecycleEventSchema.safeParse({ type: 'step:started', ...stepEvent, at: 'yesterday' })
				.success,
		).toBe(false);
	});

	it('treats the contents of an output slot as opaque', () => {
		// Not JSON, so a schema that walked the slot would refuse it.
		const outputs = [[{ json: { when: new Date(0), gap: undefined } }]];

		const parsed = lifecycleEventSchema.safeParse({
			type: 'step:completed',
			...stepEvent,
			outputs,
		});

		expect(parsed.success).toBe(true);
	});

	it.each([
		['an attempt of 0', { attempt: 0, round: 0 }],
		['a negative round', { attempt: 1, round: -1 }],
		['no round', { attempt: 1 }],
	])('rejects a journal pointer with %s', (_name, journalRef) => {
		expect(
			lifecycleEventSchema.safeParse({ type: 'step:completed', ...stepEvent, journalRef }).success,
		).toBe(false);
	});

	it('rejects a step:failed journal pointer with an attempt of 0', () => {
		expect(
			lifecycleEventSchema.safeParse({
				type: 'step:failed',
				...stepEvent,
				error: { name: 'Error', message: 'boom' },
				journalRef: { attempt: 0 },
			}).success,
		).toBe(false);
	});

	it('accepts a completed step without outputs', () => {
		expect(lifecycleEventSchema.safeParse({ type: 'step:completed', ...stepEvent }).success).toBe(
			true,
		);
	});
});

describe('lifecycleEventBatchSchema', () => {
	it('accepts a batch of every variant', () => {
		expect(lifecycleEventBatchSchema.parse({ events: every })).toEqual({ events: every });
	});

	it('rejects an empty batch', () => {
		expect(lifecycleEventBatchSchema.safeParse({ events: [] }).success).toBe(false);
	});

	it('rejects a batch over the cap', () => {
		const events = Array.from({ length: MAX_LIFECYCLE_EVENTS_PER_BATCH + 1 }, () => every[0]);

		expect(lifecycleEventBatchSchema.safeParse({ events }).success).toBe(false);
	});
});
