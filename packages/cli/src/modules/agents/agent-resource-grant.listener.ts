import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';

import { AgentResourceGrantService } from './agent-resource-grant.service';

/**
 * Agents saved before grants existed have none. The leader gives them their
 * grants at start, so turning on the run-time checks does not break them.
 */
@Service()
export class AgentResourceGrantListener {
	constructor(
		private readonly logger: Logger,
		private readonly eventService: EventService,
		private readonly instanceSettings: InstanceSettings,
		private readonly grants: AgentResourceGrantService,
	) {
		this.logger = this.logger.scoped('agents');
	}

	init(): void {
		this.eventService.on('server-started', async () => {
			if (!this.instanceSettings.isLeader) return;
			try {
				const filled = await this.grants.backfillMissingGrants();
				if (filled > 0) this.logger.info('Gave resource grants to existing agents', { filled });
			} catch (error) {
				this.logger.error('Failed to backfill agent resource grants', { error });
			}
		});
	}
}
