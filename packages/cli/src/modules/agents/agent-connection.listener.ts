import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';

import { AgentConnectionService } from './agent-connection.service';

/**
 * Agents saved before connections existed have none. The leader gives them
 * their connections at start, so turning on the run-time checks does not
 * break them.
 */
@Service()
export class AgentConnectionListener {
	constructor(
		private readonly logger: Logger,
		private readonly eventService: EventService,
		private readonly instanceSettings: InstanceSettings,
		private readonly connections: AgentConnectionService,
	) {
		this.logger = this.logger.scoped('agents');
	}

	init(): void {
		this.eventService.on('server-started', async () => {
			if (!this.instanceSettings.isLeader) return;
			try {
				const filled = await this.connections.backfillMissingConnections();
				if (filled > 0) this.logger.info('Gave connections to existing agents', { filled });
			} catch (error) {
				this.logger.error('Failed to backfill agent connections', { error });
			}
		});
	}
}
