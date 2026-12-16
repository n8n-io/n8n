import {
	AGENT_EXECUTION_FAIL_CLOSED_DEADLINE_MS,
	AGENT_EXECUTION_HEARTBEAT_FAILURE_LIMIT_MS,
	AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS,
	AGENT_EXECUTION_HEARTBEAT_TIMEOUT_MS,
	AGENT_EXECUTION_LIVENESS_GRACE_MS,
	AGENT_EXECUTION_OWNER_GONE_GRACE_MS,
	AgentExecutionLiveness,
} from '../agent-execution-liveness';
import { testCluster } from './test-utils/cluster';

describe('agent execution liveness timings', () => {
	it('lets a turn without database access abort itself before any sweeper grace ends', () => {
		expect(AGENT_EXECUTION_HEARTBEAT_FAILURE_LIMIT_MS).toBe(60_000);
		expect(AGENT_EXECUTION_FAIL_CLOSED_DEADLINE_MS).toBe(
			AGENT_EXECUTION_HEARTBEAT_FAILURE_LIMIT_MS + AGENT_EXECUTION_HEARTBEAT_TIMEOUT_MS,
		);
		expect(AGENT_EXECUTION_FAIL_CLOSED_DEADLINE_MS).toBeLessThan(
			AGENT_EXECUTION_OWNER_GONE_GRACE_MS,
		);
		expect(AGENT_EXECUTION_FAIL_CLOSED_DEADLINE_MS).toBeLessThan(
			AGENT_EXECUTION_LIVENESS_GRACE_MS,
		);
	});

	it('answers or fails each heartbeat before the next one starts', () => {
		expect(AGENT_EXECUTION_HEARTBEAT_TIMEOUT_MS).toBeLessThan(
			AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS,
		);
	});

	it('tolerates one failed heartbeat before the turn aborts itself', () => {
		expect(AGENT_EXECUTION_HEARTBEAT_FAILURE_LIMIT_MS).toBeGreaterThan(
			AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS,
		);
	});

	it('settles a turn whose owner left the registry sooner than the liveness grace', () => {
		expect(AGENT_EXECUTION_OWNER_GONE_GRACE_MS).toBeLessThan(AGENT_EXECUTION_LIVENESS_GRACE_MS);
	});
});

describe('AgentExecutionLiveness', () => {
	const now = new Date('2026-01-01T00:10:00.000Z');

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(now);
	});

	afterEach(() => vi.useRealTimers());

	it('is a single process outside queue mode', () => {
		expect(new AgentExecutionLiveness(testCluster()).isSingleProcess()).toBe(true);
		expect(new AgentExecutionLiveness(testCluster({ queue: true })).isSingleProcess()).toBe(false);
	});

	it('uses the liveness grace and the shorter owner-gone grace in queue mode', () => {
		const liveness = new AgentExecutionLiveness(testCluster({ queue: true }));

		expect(liveness.abandonedBefore()).toEqual(
			new Date(now.getTime() - AGENT_EXECUTION_LIVENESS_GRACE_MS),
		);
		expect(liveness.ownerGoneAbandonedBefore()).toEqual(
			new Date(now.getTime() - AGENT_EXECUTION_OWNER_GONE_GRACE_MS),
		);
	});

	it('never makes the owner-gone cutoff stricter than the single-process restart cutoff', () => {
		vi.spyOn(process, 'uptime').mockReturnValue(10);
		const liveness = new AgentExecutionLiveness(testCluster());

		const processStart = new Date(now.getTime() - 10_000);
		expect(liveness.abandonedBefore()).toEqual(processStart);
		expect(liveness.ownerGoneAbandonedBefore()).toEqual(processStart);
	});
});
