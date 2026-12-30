import type { PrometheusMetricsConfig } from '@n8n/config';
import promClient from 'prom-client';
import { mock } from 'vitest-mock-extended';

import { AgentQueueMetricsCollector } from '../agent-queue-metrics.collector';
import { AgentQueueMetrics } from '../queue/agent-queue-metrics';

describe('AgentQueueMetricsCollector', () => {
	let bridge: AgentQueueMetrics;

	beforeEach(() => {
		bridge = new AgentQueueMetrics();
		const config = mock<PrometheusMetricsConfig>({ prefix: 'n8n_' });
		new AgentQueueMetricsCollector(config, bridge).init({ app: mock(), promClient });
	});

	afterEach(() => {
		promClient.register.clear();
	});

	const valueOf = async (name: string, labels: Record<string, string> = {}) => {
		const metric = await promClient.register.getSingleMetric(name)?.get();
		return metric?.values.find((v) =>
			Object.entries(labels).every(([key, value]) => v.labels[key] === value),
		)?.value;
	};

	it('counts the events that the agents module records', async () => {
		bridge.record({ type: 'turn-started', location: 'worker' });
		bridge.record({ type: 'turn-started', location: 'worker' });
		bridge.record({ type: 'relay-dropped', channel: 'stream' });
		bridge.record({ type: 'turn-timed-out' });
		bridge.record({ type: 'turn-held', reason: 'main-at-limit' });
		bridge.record({ type: 'turn-held', reason: 'main-memory-high' });
		bridge.record({ type: 'stream-skipped', reason: 'main-memory-high' });
		bridge.record({ type: 'stream-skipped', reason: 'main-at-stream-limit' });
		bridge.record({ type: 'intake-rejected' });
		bridge.record({ type: 'turn-rejected', reason: 'queue-full' });

		expect(await valueOf('n8n_agent_turns_started_total', { location: 'worker' })).toBe(2);
		expect(await valueOf('n8n_agent_relays_dropped_total', { channel: 'stream' })).toBe(1);
		expect(await valueOf('n8n_agent_turns_timed_out_total')).toBe(1);
		for (const reason of ['main-at-limit', 'main-memory-high']) {
			expect(await valueOf('n8n_agent_turns_held_total', { reason })).toBe(1);
		}
		for (const reason of ['main-memory-high', 'main-at-stream-limit']) {
			expect(await valueOf('n8n_agent_streams_skipped_total', { reason })).toBe(1);
		}
		expect(await valueOf('n8n_agent_messages_rejected_total')).toBe(1);
		expect(await valueOf('n8n_agent_turns_rejected_total', { reason: 'queue-full' })).toBe(1);
	});

	it('reads the gauges at scrape time', async () => {
		bridge.registerGauges({
			localTurns: () => 3,
			backgroundRuns: () => 2,
		});

		expect(await valueOf('n8n_agent_active_turns')).toBe(3);
		expect(await valueOf('n8n_agent_active_background_runs')).toBe(2);
	});

	it.each([
		['fails', async () => await Promise.reject(new Error('down'))],
		['returns nothing', async () => await Promise.resolve(null)],
	])('drops the last queue depth when the queue read %s', async (_, failingRead) => {
		bridge.registerGauges({ queueCounts: async () => ({ waiting: 4, active: 1 }) });
		const first = (await promClient.register.metrics()).split('\n');
		expect(first).toContain('n8n_agent_turn_queue_jobs{state="waiting"} 4');
		expect(first).toContain('n8n_agent_turn_queue_jobs{state="active"} 1');

		bridge.registerGauges({ queueCounts: async () => ({ waiting: 0, active: 2 }) });
		const updated = (await promClient.register.metrics()).split('\n');
		expect(updated).toContain('n8n_agent_turn_queue_jobs{state="waiting"} 0');
		expect(updated).toContain('n8n_agent_turn_queue_jobs{state="active"} 2');

		bridge.registerGauges({ queueCounts: failingRead });

		const next = await promClient.register.metrics();
		expect(next).not.toContain('n8n_agent_turn_queue_jobs{');
		expect(next).toContain('n8n_agent_active_turns 0');
	});
});
