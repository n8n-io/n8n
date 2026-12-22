import type { EngineRunRecord, LeadershipEvent, LeaseEvent, RunRecord } from './invariants';
import {
	checkEngineWorkload,
	checkWorkload,
	everyAcceptedRequestHasOneExecution,
	everyEngineExecutionFinished,
	everyExecutionFinished,
	everySuccessHasItsEffect,
	leaderOverlaps,
	leaseOverlaps,
	leaseTerms,
	lostBeforeTakeover,
	noAcceptedRequestLost,
	noRepeatedEffects,
	noRunningExecutionWithoutLiveStep,
	oneHolderPerKey,
	oneLeaderAtATime,
	storedTokensMatch,
	takeoverMs,
	tokensOnlyGrow,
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
		expect(checkWorkload(healthy)).toEqual([]);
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
		expect(checkWorkload(startingUp)).toEqual([]);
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

describe('lease invariants', () => {
	const at = (
		instance: string,
		time: number,
		event: LeaseEvent['event'],
		token: number,
		key = 'a',
	): LeaseEvent => ({
		instance,
		at: time,
		key,
		token,
		event,
		...(event === 'lost' ? { reason: 'lost' } : {}),
	});

	const cleanTakeover: LeaseEvent[] = [
		at('main', 0, 'gained', 1),
		at('main', 250, 'beat', 1),
		at('main', 500, 'beat', 1),
		at('main-2', 9000, 'gained', 2),
		at('main-2', 9250, 'beat', 2),
		at('main', 6000, 'lost', 1),
	];

	it('build one term per holder from the gain to the last action, in any event order', () => {
		expect(leaseTerms(cleanTakeover)).toEqual([
			{
				instance: 'main',
				key: 'a',
				token: 1,
				from: 0,
				lastActive: 500,
				lostAt: 6000,
				reason: 'lost',
			},
			{ instance: 'main-2', key: 'a', token: 2, from: 9000, lastActive: 9250 },
		]);
	});

	it('find no overlap when the old holder stopped acting before the takeover', () => {
		expect(leaseOverlaps(cleanTakeover)).toEqual([]);
		expect(oneHolderPerKey(cleanTakeover)).toEqual([]);
	});

	it('find the period in which a thawed holder acted after another main took the key', () => {
		const thawed = [...cleanTakeover, at('main', 9600, 'beat', 1), at('main', 9700, 'lost', 1)];
		expect(leaseOverlaps(thawed)).toEqual([
			{ key: 'a', holders: ['main#1', 'main-2#2'], from: 9000, to: 9250 },
		]);
		expect(oneHolderPerKey(thawed, 250)).toEqual([]);
		expect(oneHolderPerKey(thawed, 249)[0]?.invariant).toBe('one holder per key');
	});

	it('compare terms of the same key only', () => {
		const twoKeys = [
			at('main', 0, 'gained', 1, 'a'),
			at('main', 500, 'beat', 1, 'a'),
			at('main-2', 100, 'gained', 2, 'b'),
			at('main-2', 400, 'beat', 2, 'b'),
		];
		expect(leaseOverlaps(twoKeys)).toEqual([]);
	});

	it('require a higher token for each new holder of a key', () => {
		expect(tokensOnlyGrow(cleanTakeover)).toEqual([]);
		const reused = [at('main', 0, 'gained', 3), at('main-2', 9000, 'gained', 3)];
		expect(tokensOnlyGrow(reused)).toEqual([
			{
				invariant: 'tokens only grow',
				detail: [{ key: 'a', before: 'main#3', after: 'main-2#3' }],
			},
		]);
	});

	it('require the stored token to be the highest token a holder used', () => {
		expect(storedTokensMatch(cleanTakeover, { a: 2 })).toEqual([]);
		expect(storedTokensMatch(cleanTakeover, { a: 1 })).toEqual([
			{ invariant: 'stored tokens match', detail: [{ key: 'a', seen: 2, stored: 1 }] },
		]);
	});

	it('require the old holder to let go before another main gains the key', () => {
		expect(lostBeforeTakeover(cleanTakeover, 'main')).toEqual([]);
		const late = [
			at('main', 0, 'gained', 1),
			at('main-2', 9000, 'gained', 2),
			at('main', 9500, 'lost', 1),
		];
		expect(lostBeforeTakeover(late, 'main')).toEqual([
			{
				invariant: 'lost before takeover',
				detail: [{ key: 'a', lostAt: 9500, takenAt: 9000, by: 'main-2#2' }],
			},
		]);
		const killed = [at('main', 0, 'gained', 1), at('main-2', 9000, 'gained', 2)];
		expect(lostBeforeTakeover(killed, 'main')[0]?.detail).toEqual([
			{ key: 'a', lostAt: null, takenAt: 9000, by: 'main-2#2' },
		]);
	});

	it('measure the takeover until the slowest key of the old holder has a new holder', () => {
		const events = [
			at('main', 0, 'gained', 1, 'a'),
			at('main', 0, 'gained', 2, 'b'),
			at('main-2', 0, 'gained', 3, 'c'),
			at('main-2', 8000, 'gained', 4, 'a'),
			at('main-3', 9500, 'gained', 5, 'b'),
		];
		expect(takeoverMs(events, 'main', 1000)).toBe(8500);
		expect(takeoverMs(events.slice(0, 4), 'main', 1000)).toBeUndefined();
		expect(takeoverMs(events, 'main-3', 1000)).toBeUndefined();
	});
});
