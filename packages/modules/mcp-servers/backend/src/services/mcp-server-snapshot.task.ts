import { EventService, TelemetryProxy } from '@n8n/backend-services';
import { clusterTarget, intervalFromSeconds, SystemTask } from '@n8n/decorators';
import type { SystemTaskSchedule } from '@n8n/decorators';

import { McpServerSnapshotService } from './mcp-server-snapshot.service';

const ONE_DAY_SECONDS = 24 * 60 * 60;
const ONE_HOUR_SECONDS = 60 * 60;

/**
 * Sends the daily "Custom MCP servers snapshot" telemetry event once per instance.
 * Follows the same cluster delivery rules as `telemetry-pulse`. Registered only when diagnostics
 * are enabled.
 */
@SystemTask()
export class McpServerSnapshotTask implements SystemTask {
	readonly name = 'mcp-server-snapshot';

	readonly schedule: SystemTaskSchedule = intervalFromSeconds(ONE_DAY_SECONDS);

	readonly target = clusterTarget({
		scheduler: {
			/** A repeat sends the same instance totals twice. */
			retryOnFailure: false,
			/** A late snapshot still describes the instance accurately. */
			missedAfterSeconds: ONE_HOUR_SECONDS,
			/** An outage past the grace still sends one catch-up snapshot. */
			catchUp: true,
		},
	});

	constructor(
		private readonly snapshotService: McpServerSnapshotService,
		private readonly telemetry: TelemetryProxy,
		private readonly events: EventService,
	) {}

	async run(signal: AbortSignal): Promise<void> {
		if (!this.telemetry.isEnabled()) return;

		const snapshot = await this.snapshotService.collect(signal);
		if (signal.aborted) return;

		this.events.emit('mcp-server-snapshot', snapshot);
	}
}
