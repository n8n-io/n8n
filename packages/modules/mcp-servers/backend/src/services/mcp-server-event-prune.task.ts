import { clusterTarget, intervalFromSeconds, SystemTask } from '@n8n/decorators';
import type { SystemTaskSchedule } from '@n8n/decorators';

import { McpServerEventRepository } from '../database/repositories/mcp-server-event.repository';

@SystemTask()
export class McpServerEventPruneTask implements SystemTask {
	readonly name = 'mcp-server-event-prune';

	readonly schedule: SystemTaskSchedule = intervalFromSeconds(60);

	readonly target = clusterTarget({ scheduler: { retryOnFailure: true } });

	constructor(private readonly events: McpServerEventRepository) {}

	async run(signal: AbortSignal): Promise<void> {
		await this.events.prune(signal);
	}
}
