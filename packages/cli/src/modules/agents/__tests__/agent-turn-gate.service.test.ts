import type { AgentsConfig } from '@n8n/config';

import type { AgentMainMemory } from '../queue/agent-main-memory.service';
import { AgentQueueMetrics, type AgentQueueMetricEvent } from '../queue/agent-queue-metrics';
import {
	type AgentTurnAdmission,
	type AgentTurnClaim,
	AgentTurnGate,
	requestTurnClass,
	TURN_PRIORITY,
} from '../queue/agent-turn-gate.service';

function claimOf(admission: AgentTurnAdmission): AgentTurnClaim {
	if (!admission.admitted) throw new Error(`Not admitted: ${admission.reason}`);
	return admission.claim;
}

function setup({
	mainMaxTurns = 20,
	memoryHigh = false,
	localTurns = 0,
}: {
	mainMaxTurns?: number;
	memoryHigh?: boolean;
	localTurns?: number;
} = {}) {
	const config = { mainMaxTurns } as AgentsConfig;
	const metrics = new AgentQueueMetrics();
	const running = { turns: localTurns };
	metrics.registerGauges({ localTurns: () => running.turns });
	const events: AgentQueueMetricEvent[] = [];
	metrics.onEvent((event) => events.push(event));
	const memory = { high: memoryHigh };
	const gate = new AgentTurnGate(config, metrics, {
		isHigh: () => memory.high,
	} as AgentMainMemory);
	/** An agent execution starts in the current async context, as `AgentExecutionService` reports it. */
	const executionStarts = () => {
		running.turns++;
		metrics.record({ type: 'turn-started', location: 'main' });
	};
	return { gate, events, running, memory, executionStarts };
}

const signal = () => new AbortController().signal;

describe('AgentTurnGate', () => {
	afterEach(() => vi.useRealTimers());

	describe('waitForRoom', () => {
		it('admits a turn at once when this process has room', async () => {
			const { gate } = setup();
			expect(await gate.waitForRoom('chat')).toMatchObject({ admitted: true });
			expect(gate.turnsHere()).toBe(1);
		});

		it('admits a nested turn even at the limit, so a parent cannot deadlock', async () => {
			const { gate } = setup({ mainMaxTurns: 1, localTurns: 1 });
			expect(await gate.waitForRoom('nested')).toMatchObject({ admitted: true });
		});

		it('lets a waiting turn in when a running turn ends', async () => {
			vi.useFakeTimers();
			const { gate, running } = setup({ mainMaxTurns: 1, localTurns: 1 });
			const waiting = gate.waitForRoom('chat');
			running.turns = 0;
			await vi.advanceTimersByTimeAsync(AgentTurnGate.RECHECK_MS);
			expect(await waiting).toMatchObject({ admitted: true });
		});

		it('starts waiting turns in priority order', async () => {
			vi.useFakeTimers();
			const { gate, running } = setup({ mainMaxTurns: 1, localTurns: 1 });
			const order: string[] = [];
			const claims: AgentTurnClaim[] = [];
			const wait = async (turnClass: 'background' | 'chat' | 'resume') =>
				await gate.waitForRoom(turnClass).then((admission) => {
					order.push(turnClass);
					claims.push(claimOf(admission));
				});
			const all = [wait('background'), wait('chat'), wait('resume')];

			running.turns = 0;
			await vi.advanceTimersByTimeAsync(AgentTurnGate.RECHECK_MS);
			expect(order).toEqual(['resume']);

			claims[0].release();
			await vi.advanceTimersByTimeAsync(AgentTurnGate.RECHECK_MS);
			expect(order).toEqual(['resume', 'chat']);

			claims[1].release();
			await vi.advanceTimersByTimeAsync(AgentTurnGate.RECHECK_MS);
			await Promise.all(all);
			expect(order).toEqual(['resume', 'chat', 'background']);
		});

		it('rejects a turn that waits longer than the wait limit', async () => {
			vi.useFakeTimers();
			const { gate, events } = setup({ mainMaxTurns: 1, localTurns: 1 });
			const waiting = gate.waitForRoom('chat');
			await vi.advanceTimersByTimeAsync(AgentTurnGate.MAX_WAIT_MS + AgentTurnGate.RECHECK_MS);
			expect(await waiting).toMatchObject({ admitted: false, reason: 'wait-too-long' });
			expect(events).toContainEqual({ type: 'turn-rejected', reason: 'wait-too-long' });
		});

		it('tells low memory apart from a busy main when it rejects', async () => {
			vi.useFakeTimers();
			const { gate } = setup({ localTurns: 1, memoryHigh: true });
			const waiting = gate.waitForRoom('chat');
			await vi.advanceTimersByTimeAsync(AgentTurnGate.MAX_WAIT_MS + AgentTurnGate.RECHECK_MS);
			expect(await waiting).toMatchObject({ admitted: false, reason: 'main-memory-high' });
		});

		it('rejects a new turn at once when too many turns wait', async () => {
			vi.useFakeTimers();
			const { gate, events } = setup({ mainMaxTurns: 1, localTurns: 1 });
			for (let i = 0; i < AgentTurnGate.MAX_WAITING; i++) void gate.waitForRoom('chat');
			const rejected = await gate.waitForRoom('chat');
			expect(rejected).toMatchObject({ admitted: false, reason: 'queue-full' });
			expect(events).toContainEqual({ type: 'turn-rejected', reason: 'queue-full' });
		});

		it('waits with no limit for work that must not be lost', async () => {
			vi.useFakeTimers();
			const { gate, running } = setup({ mainMaxTurns: 1, localTurns: 1 });
			for (let i = 0; i < AgentTurnGate.MAX_WAITING; i++) void gate.waitForRoom('chat');
			const resume = gate.waitForRoom('resume', { untilRoom: true });
			await vi.advanceTimersByTimeAsync(AgentTurnGate.MAX_WAIT_MS + 10_000);
			running.turns = 0;
			await vi.advanceTimersByTimeAsync(AgentTurnGate.RECHECK_MS);
			expect(await resume).toMatchObject({ admitted: true });
		});

		it('drops a waiting turn when its caller leaves', async () => {
			const { gate, events } = setup({ mainMaxTurns: 1, localTurns: 1 });
			const controller = new AbortController();
			const waiting = gate.waitForRoom('chat', { abortSignal: controller.signal });
			controller.abort();
			expect(await waiting).toMatchObject({ admitted: false, reason: 'left' });
			expect(gate.waiting()).toBe(0);
			expect(events.filter((event) => event.type === 'turn-rejected')).toEqual([]);
		});
	});

	describe('claims', () => {
		it('counts a turn once when its execution starts in its claim', async () => {
			const { gate, executionStarts } = setup({ mainMaxTurns: 2 });
			const claim = claimOf(await gate.waitForRoom('channel'));
			expect(gate.turnsHere()).toBe(1);
			await claim.run(async () => {
				executionStarts();
				expect(gate.turnsHere()).toBe(1);
			});
			expect(gate.turnsHere()).toBe(1);
		});

		it('keeps counting a claim when an execution without a claim starts', async () => {
			const { gate, executionStarts } = setup({ mainMaxTurns: 3 });
			// Turn A is admitted, and its execution has not started yet.
			const waiting = gate.claimQueued(Date.now());
			expect(waiting).toBeDefined();
			// A resume that took no claim starts.
			executionStarts();
			expect(gate.turnsHere()).toBe(2);

			// A parent turn starts, then a sub-agent starts in the scope of the parent.
			const parent = claimOf(await gate.waitForRoom('chat'));
			await parent.run(async () => {
				executionStarts();
				executionStarts();
			});
			// Three executions run, and turn A still counts as taken.
			expect(gate.turnsHere()).toBe(4);
			expect(gate.claimQueued(Date.now())).toBeUndefined();
		});

		it('counts a turn that starts no execution until it ends, also after the claim start time', async () => {
			vi.useFakeTimers();
			const { gate } = setup({ mainMaxTurns: 1 });
			const claim = claimOf(await gate.waitForRoom('background'));
			let release!: () => void;
			const turn = claim.run(async () => await new Promise<void>((resolve) => (release = resolve)));

			await vi.advanceTimersByTimeAsync(AgentTurnGate.CLAIM_START_MS * 2);
			expect(gate.turnsHere()).toBe(1);
			expect(gate.claimQueued(Date.now())).toBeUndefined();

			release();
			await turn;
			expect(gate.turnsHere()).toBe(0);
		});

		it('keeps the claim of a turn when an execution starts outside of claims inside it', async () => {
			const { gate, executionStarts } = setup();
			const claim = claimOf(await gate.waitForRoom('background'));
			await claim.run(async () => {
				// For example, the queue consumer drains a message that this turn enqueued.
				await gate.outsideClaims(async () => executionStarts());
				expect(gate.turnsHere()).toBe(2);
			});
		});

		it('frees the place of a turn that fails before its execution starts', async () => {
			const { gate } = setup({ mainMaxTurns: 1 });
			const claim = claimOf(await gate.waitForRoom('background'));
			await expect(claim.run(async () => await Promise.reject(new Error('boom')))).rejects.toThrow(
				'boom',
			);
			expect(gate.turnsHere()).toBe(0);
		});
	});

	describe('claimQueued', () => {
		it('counts turns that have not started yet toward the turn limit', () => {
			vi.useFakeTimers();
			const { gate } = setup({ mainMaxTurns: 2 });
			const queuedAt = Date.now();
			expect([1, 2, 3].map(() => gate.claimQueued(queuedAt) !== undefined)).toEqual([
				true,
				true,
				false,
			]);
			// A claim that nobody runs or releases stops counting.
			vi.advanceTimersByTime(AgentTurnGate.CLAIM_START_MS);
			expect(gate.claimQueued(queuedAt)).toBeDefined();
		});

		it('frees the place when the claim is released', () => {
			const { gate } = setup({ mainMaxTurns: 1 });
			const queuedAt = Date.now();
			const claim = gate.claimQueued(queuedAt);
			expect(gate.claimQueued(queuedAt)).toBeUndefined();
			claim?.release();
			claim?.release();
			expect(gate.turnsHere()).toBe(0);
			expect(gate.claimQueued(queuedAt)).toBeDefined();
		});

		it('lets a held message go before a newer message when room frees up', () => {
			vi.useFakeTimers();
			const { gate } = setup({ mainMaxTurns: 1 });
			const older = Date.now() - 2_000;
			const newer = Date.now() - 1_000;
			const first = gate.claimQueued(Date.now());
			expect(gate.claimQueued(older)).toBeUndefined();
			expect(gate.hasHeldTurns).toBe(true);

			first?.release();
			expect(gate.claimQueued(newer)).toBeUndefined();
			const second = gate.claimQueued(older);
			expect(second).toBeDefined();

			// A held message that nobody checks again, for example a cancelled one, loses its place.
			second?.release();
			vi.advanceTimersByTime(AgentTurnGate.HELD_TTL_MS);
			expect(gate.hasHeldTurns).toBe(false);
			expect(gate.claimQueued(Date.now())).toBeDefined();
		});

		it('holds a message while memory is high, but always runs one turn', () => {
			const busy = setup({ memoryHigh: true, localTurns: 1 });
			expect(busy.gate.claimQueued(Date.now())).toBeUndefined();
			expect(busy.events).toEqual([{ type: 'turn-held', reason: 'main-memory-high' }]);

			const idle = setup({ memoryHigh: true });
			expect(idle.gate.claimQueued(Date.now())).toBeDefined();
			expect(idle.gate.claimQueued(Date.now())).toBeUndefined();
		});

		it('lets chats with an open request go before queued messages', () => {
			const { gate } = setup({ mainMaxTurns: 1, localTurns: 1 });
			void gate.waitForRoom('chat');
			expect(gate.claimQueued(Date.now())).toBeUndefined();
		});

		it('does not hold queued messages behind background turns that wait', () => {
			const { gate, running } = setup({ mainMaxTurns: 1, localTurns: 1 });
			void gate.waitForRoom('background');
			running.turns = 0;
			expect(gate.claimQueued(Date.now())).toBeDefined();
		});
	});

	describe('openStream', () => {
		it('opens no live stream while memory is high', () => {
			expect(setup().gate.openStream()).toBeDefined();
			const { gate, events } = setup({ memoryHigh: true });
			expect(gate.openStream()).toBeUndefined();
			expect(events).toEqual([{ type: 'stream-skipped', reason: 'main-memory-high' }]);
		});

		it('opens no more live streams than the limit, and frees a place when one closes', () => {
			const { gate, events } = setup();
			const first = gate.openStream();
			for (let i = 1; i < AgentTurnGate.MAX_STREAMS; i++) expect(gate.openStream()).toBeDefined();
			expect(gate.openStream()).toBeUndefined();
			expect(events).toEqual([{ type: 'stream-skipped', reason: 'main-at-stream-limit' }]);

			first?.();
			first?.();
			expect(gate.openStream()).toBeDefined();
			expect(gate.openStream()).toBeUndefined();
		});
	});

	describe('enterIntake', () => {
		it('has as many places as the turn limit', async () => {
			vi.useFakeTimers();
			const { gate } = setup({ mainMaxTurns: 2 });
			expect(await gate.enterIntake(signal())).toBeDefined();
			expect(await gate.enterIntake(signal())).toBeDefined();
			const third = gate.enterIntake(signal());
			vi.advanceTimersByTime(AgentTurnGate.INTAKE_WAIT_MS);
			expect(await third).toBeUndefined();
		});

		it('lets a waiting message in, in order, when a place is freed', async () => {
			const { gate } = setup({ mainMaxTurns: 1 });
			const leave = await gate.enterIntake(signal());
			const order: string[] = [];
			const second = gate.enterIntake(signal()).then((r) => {
				order.push('second');
				return r;
			});
			const third = gate.enterIntake(signal()).then((r) => {
				order.push('third');
				return r;
			});

			leave?.();
			leave?.();
			const leaveSecond = await second;
			expect(leaveSecond).toBeDefined();
			expect(order).toEqual(['second']);

			leaveSecond?.();
			expect(await third).toBeDefined();
			expect(order).toEqual(['second', 'third']);
		});

		it('rejects a message that waits too long', async () => {
			vi.useFakeTimers();
			const { gate, events } = setup({ mainMaxTurns: 1 });
			const leave = await gate.enterIntake(signal());
			const waiting = gate.enterIntake(signal());
			vi.advanceTimersByTime(AgentTurnGate.INTAKE_WAIT_MS);
			expect(await waiting).toBeUndefined();
			expect(events).toEqual([{ type: 'intake-rejected' }]);

			leave?.();
			expect(await gate.enterIntake(signal())).toBeDefined();
		});

		it('drops a waiting message when its request is aborted', async () => {
			const { gate, events } = setup({ mainMaxTurns: 1 });
			const leave = await gate.enterIntake(signal());
			const controller = new AbortController();
			const waiting = gate.enterIntake(controller.signal);
			controller.abort();
			expect(await waiting).toBeUndefined();
			expect(events).toEqual([]);

			leave?.();
			expect(await gate.enterIntake(signal())).toBeDefined();
			expect(await gate.enterIntake(controller.signal)).toBeUndefined();
		});
	});

	describe('retryAfterSeconds', () => {
		it('grows with the share of the waiting limit in use, within bounds', () => {
			const { gate } = setup();
			for (let i = 0; i < 20; i++) {
				const empty = gate.retryAfterSeconds(0);
				const full = gate.retryAfterSeconds(AgentTurnGate.MAX_WAITING);
				expect(empty).toBeGreaterThanOrEqual(AgentTurnGate.MIN_RETRY_AFTER_SECONDS);
				expect(empty).toBeLessThanOrEqual(6);
				expect(full).toBeGreaterThanOrEqual(96);
				expect(full).toBeLessThanOrEqual(AgentTurnGate.MAX_RETRY_AFTER_SECONDS);
			}
		});
	});

	it('orders request kinds by urgency', () => {
		expect(TURN_PRIORITY[requestTurnClass('chat-resume')]).toBeLessThan(
			TURN_PRIORITY[requestTurnClass('app-chat')],
		);
		expect(TURN_PRIORITY[requestTurnClass('app-chat')]).toBeLessThan(
			TURN_PRIORITY[requestTurnClass('webhook-respond')],
		);
		expect(TURN_PRIORITY[requestTurnClass('webhook-respond')]).toBeLessThan(
			TURN_PRIORITY[requestTurnClass('task-run')],
		);
	});
});
