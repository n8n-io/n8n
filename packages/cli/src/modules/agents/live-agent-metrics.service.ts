import { toGaugeValue } from '@n8n/backend-common';
import { CachedMetricQueryFactory } from '@n8n/backend-services';
import { PrometheusMetricsConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import type {
	PrometheusMetricsCollector,
	PrometheusMetricsCollectorOptions,
} from '@n8n/decorators';
import { Service } from '@n8n/di';

import { AgentRepository } from './repositories/agent.repository';

/** Reports the live agent count, cached for `activeWorkflowCountInterval`. */
@Service()
export class PrometheusLiveAgentMetricsService implements PrometheusMetricsCollector {
	constructor(
		private readonly config: PrometheusMetricsConfig,
		private readonly cachedQueries: CachedMetricQueryFactory,
		private readonly agentRepository: AgentRepository,
	) {}

	get enabled(): boolean {
		return true;
	}

	init({ promClient }: PrometheusMetricsCollectorOptions): void {
		const query = this.cachedQueries.create({
			cacheKey: 'metrics:live-agent-count:v1',
			ttlMs: this.config.activeWorkflowCountInterval * Time.seconds.toMilliseconds,
			query: async () => await this.agentRepository.countLive(),
		});

		new promClient.Gauge({
			name: `${this.config.prefix}live_agent_count`,
			help: 'Total number of published agents with an enabled task or a connected channel.',
			async collect() {
				const liveAgentCount = await query.get();
				this.set(toGaugeValue(liveAgentCount, (count) => count));
			},
		});
	}
}
