import { instanceTarget, intervalFromSeconds, SystemTask } from '@n8n/decorators';
import type { SystemTaskSchedule } from '@n8n/decorators';

import { McpServerRequestMetricsService } from './mcp-server-request-metrics.service';

const ONE_HOUR_SECONDS = 60 * 60;

/**
 * Flushes the hourly summary of custom MCP server runtime requests and OAuth steps buffered in
 * this main process. Registered only when diagnostics are enabled.
 */
@SystemTask()
export class McpServerRequestsSummaryTask implements SystemTask {
	readonly name = 'mcp-server-requests-summary';

	readonly schedule: SystemTaskSchedule = intervalFromSeconds(ONE_HOUR_SECONDS);

	/** Metrics are buffered in memory per main process, so each main flushes its own buffer. */
	readonly target = instanceTarget(['main']);

	constructor(private readonly metrics: McpServerRequestMetricsService) {}

	async run(): Promise<void> {
		this.metrics.flush();
	}
}
