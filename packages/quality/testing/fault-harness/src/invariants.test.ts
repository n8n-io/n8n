import type { EngineRunRecord, LeadershipEvent, RunRecord } from './invariants';
import {
	breaksAnyOf,
	checkEngineWorkload,
	checkWorkload,
	everyAcceptedRequestHasOneExecution,
	everyEngineExecutionFinished,
	everyExecutionFinished,
	everySuccessHasItsEffect,
	leaderOverlaps,
	noAcceptedRequestLost,
	noCrashWithoutKill,
	noRepeatedEffects,
	noRunningExecutionWithoutLiveStep,
	oneLeaderAtATime,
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

describe('engine workload invariants', () => {
	const execution = (id: string, requestId: string, status = 'completed', liveSteps = 0) => ({
		id,
		requestId,
		status,
		liveSteps,
	});
	const engineHealthy: EngineRunRecord = {
		requests: [request('a', 200, 'e1'), request('b', 200), request('c', 0)],
		executions: [execution('e1', 'a'), execution('e2', 'b')],
		effects: [
			{ requestId: 'a', executionId: 'e1' },
			{ requestId: 'b', executionId: 'e2' },
		],
	};

	it('find nothing wrong with a healthy run', () => {
		expect(checkEngineWorkload(engineHealthy)).toEqual([]);
	});

	it('flag an accepted request with no execution, two executions, or another execution than it was told', () => {
		const record = {
			...engineHealthy,
			requests: [request('a', 200, 'e9'), request('b', 200), request('d', 200)],
			executions: [...engineHealthy.executions, execution('e3', 'b')],
		};
		expect(everyAcceptedRequestHasOneExecution(record)).toEqual([
			{
				invariant: 'every accepted request has one execution',
				detail: [
					{ requestId: 'a', answered: 'e9', found: ['e1'] },
					{ requestId: 'b', answered: undefined, found: ['e2', 'e3'] },
					{ requestId: 'd', answered: undefined, found: [] },
				],
			},
		]);
	});

	it('accept a rejected request with or without an execution', () => {
		const record = {
			...engineHealthy,
			executions: [...engineHealthy.executions, execution('e3', 'c')],
		};
		expect(everyAcceptedRequestHasOneExecution(record)).toEqual([]);
	});

	it('ignore a request that n8n answered while starting up', () => {
		const record = {
			...engineHealthy,
			requests: [...engineHealthy.requests, { ...request('d'), accepted: false }],
		};
		expect(checkEngineWorkload(record)).toEqual([]);
	});

	it('flag executions that are not final', () => {
		const record = {
			...engineHealthy,
			executions: [execution('e1', 'a', 'running', 1), execution('e2', 'b', 'queued')],
		};
		expect(everyEngineExecutionFinished(record)).toEqual([
			{ invariant: 'every execution finished', detail: { e1: 'running', e2: 'queued' } },
		]);
	});

	it('flag a running execution only when no step is left to move it on', () => {
		const record = {
			...engineHealthy,
			executions: [
				execution('e1', 'a', 'running', 1),
				execution('e2', 'b', 'running', 0),
				execution('e3', 'c', 'queued', 0),
			],
		};
		expect(noRunningExecutionWithoutLiveStep(record)).toEqual([
			{ invariant: 'no running execution without a live step', detail: ['e2'] },
		]);
	});

	it('flag an effect written twice', () => {
		const record = {
			...engineHealthy,
			effects: [...engineHealthy.effects, { requestId: 'a', executionId: 'e1' }],
		};
		expect(checkEngineWorkload(record).map((v) => v.invariant)).toEqual(['no repeated effects']);
	});
});

describe('leadership invariants', () => {
	const handover: LeadershipEvent[] = [
		{ instance: 'a', at: 0, role: 'leader' },
		{ instance: 'b', at: 100, role: 'leader' },
		{ instance: 'a', at: 130, role: 'follower' },
	];

	it('find the period in which two instances led', () => {
		expect(leaderOverlaps(handover)).toEqual([{ instances: ['a', 'b'], from: 100, to: 130 }]);
	});

	it('find no overlap in a clean handover, in any event order', () => {
		const clean: LeadershipEvent[] = [
			{ instance: 'b', at: 120, role: 'leader' },
			{ instance: 'a', at: 0, role: 'leader' },
			{ instance: 'a', at: 100, role: 'follower' },
		];
		expect(leaderOverlaps(clean)).toEqual([]);
	});

	it('treat a leader that never stepped down as leading until the end', () => {
		const stuck: LeadershipEvent[] = [
			{ instance: 'a', at: 0, role: 'leader' },
			{ instance: 'b', at: 50, role: 'leader' },
		];
		expect(leaderOverlaps(stuck, 80)).toEqual([{ instances: ['a', 'b'], from: 50, to: 80 }]);
	});

	it('allow an overlap within the tolerance', () => {
		expect(oneLeaderAtATime(handover, 30)).toEqual([]);
		expect(oneLeaderAtATime(handover, 29)[0]?.invariant).toBe('one leader at a time');
	});
});
