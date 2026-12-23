import type { RunRecord } from './invariants';
import {
	breaksAnyOf,
	checkWorkload,
	everyExecutionFinished,
	everySuccessHasItsEffect,
	noAcceptedRequestLost,
	noCrashWithoutKill,
	noRepeatedEffects,
	queueDrained,
} from './invariants';

const request = (requestId: string, status = 200, executionId?: string) => ({
	requestId,
	status,
	accepted: status === 200,
	sentAt: 0,
	ms: 1,
	executionId,
});

const healthy: RunRecord = {
	requests: [request('a', 200, '1'), request('b', 200, '2'), request('c', 0)],
	executions: { 1: 'success', 2: 'success' },
	effects: [
		{ requestId: 'a', executionId: '1' },
		{ requestId: 'b', executionId: '2' },
	],
	bull: { wait: [], active: [] },
};

describe('workload invariants', () => {
	it('find nothing wrong with a healthy run', () => {
		expect(checkWorkload(healthy, [])).toEqual([]);
	});

	it('flag an execution left running', () => {
		expect(
			everyExecutionFinished({ ...healthy, executions: { 1: 'success', 2: 'running' } }),
		).toEqual([{ invariant: 'every execution finished', detail: { 2: 'running' } }]);
	});

	it('flag an accepted request with no effect and no execution', () => {
		const lost = { ...healthy, effects: [healthy.effects[0]], executions: { 1: 'success' } };
		expect(noAcceptedRequestLost(lost)).toEqual([
			{ invariant: 'no accepted request lost', detail: { missing: ['b'] } },
		]);
	});

	it('accept a missing effect that a failed execution of the same request accounts for', () => {
		const failed = {
			...healthy,
			effects: [healthy.effects[0]],
			executions: { 1: 'success', 2: 'crashed' },
		};
		expect(noAcceptedRequestLost(failed)).toEqual([]);
	});

	it('flag a missing effect when only another request has a failed execution', () => {
		const masked = {
			...healthy,
			requests: [request('a', 200, '1'), request('b', 200, '2'), request('c', 0, '3')],
			effects: [healthy.effects[0]],
			executions: { 1: 'success', 3: 'error' },
		};
		expect(noAcceptedRequestLost(masked)).toEqual([
			{ invariant: 'no accepted request lost', detail: { missing: ['b'] } },
		]);
	});

	it('ignore a request that n8n answered while starting up', () => {
		const startingUp = {
			...healthy,
			requests: [...healthy.requests, { ...request('d'), accepted: false }],
		};
		expect(checkWorkload(startingUp, [])).toEqual([]);
	});

	it('flag a missing effect when the execution of the request succeeded', () => {
		expect(noAcceptedRequestLost({ ...healthy, effects: [healthy.effects[0]] })).toEqual([
			{ invariant: 'no accepted request lost', detail: { missing: ['b'] } },
		]);
	});

	it('flag requests whose effects another execution wrote', () => {
		const swapped = {
			...healthy,
			effects: [
				{ requestId: 'a', executionId: '2' },
				{ requestId: 'b', executionId: '1' },
			],
		};
		expect(noAcceptedRequestLost(swapped)).toEqual([
			{ invariant: 'no accepted request lost', detail: { missing: ['a', 'b'] } },
		]);
	});

	it('flag a request or execution that wrote its effect twice', () => {
		const twice = {
			...healthy,
			effects: [...healthy.effects, { requestId: 'a', executionId: '3' }],
		};
		expect(noRepeatedEffects(twice)).toEqual([
			{ invariant: 'no repeated effects', detail: { requests: ['a'], executions: [] } },
		]);
		const sameExecution = {
			...healthy,
			effects: [...healthy.effects, { requestId: 'x', executionId: '1' }],
		};
		expect(noRepeatedEffects(sameExecution)[0]?.detail).toEqual({
			requests: [],
			executions: ['1'],
		});
	});

	it('flag a successful execution without its effect', () => {
		expect(everySuccessHasItsEffect({ ...healthy, effects: [healthy.effects[1]] })).toEqual([
			{ invariant: 'every success has its effect', detail: ['1'] },
		]);
	});

	it('flag jobs left in the queue', () => {
		expect(queueDrained({ ...healthy, bull: { wait: ['9'], active: [] } })).toEqual([
			{ invariant: 'queue drained', detail: { wait: ['9'], active: [] } },
		]);
	});

	it('flag a crashed execution when no kill fault ran', () => {
		const crashed = { ...healthy, executions: { 1: 'success', 2: 'crashed' } };
		expect(noCrashWithoutKill(crashed, [{ kind: 'stop', target: 'worker-1' }])).toEqual([
			{ invariant: 'no crash without a kill', detail: ['2'] },
		]);
	});

	it('accept a crashed execution after a kill fault', () => {
		const crashed = { ...healthy, executions: { 1: 'success', 2: 'crashed' } };
		expect(noCrashWithoutKill(crashed, [{ kind: 'kill', target: 'worker-1' }])).toEqual([]);
	});
});

describe('breaksAnyOf', () => {
	const violated = new Set(['queue drained']);

	it('is true when a violation breaks one of the invariants', () => {
		expect(breaksAnyOf(violated, [{ invariant: 'queue drained', detail: {} }])).toBe(true);
	});

	it('is false when the violations break only other invariants', () => {
		expect(breaksAnyOf(violated, [{ invariant: 'no repeated effects', detail: {} }])).toBe(false);
	});
});
