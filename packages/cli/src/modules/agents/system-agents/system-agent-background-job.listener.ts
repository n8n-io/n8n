import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { Service } from '@n8n/di';

import { AgentBackgroundJobRepository } from '../repositories/agent-background-job.repository';
import { userIdFromSystemChatMemoryResourceId } from '../utils/agent-memory-scope';
import { SystemAgentRegistry } from './system-agent-registry';

/** Tells the system agent that started a background job that the job ended. */
@Service()
export class SystemAgentBackgroundJobListener {
	constructor(
		private readonly eventService: EventService,
		private readonly jobRepository: AgentBackgroundJobRepository,
		private readonly systemAgents: SystemAgentRegistry,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('agents');
	}

	init(): void {
		this.eventService.on('agent-background-job-ended', ({ jobId }) => {
			void this.onJobEnded(jobId);
		});
	}

	/** Nobody awaits an event handler, so this catches all its errors. */
	private async onJobEnded(jobId: string): Promise<void> {
		try {
			const job = await this.jobRepository.findById(jobId, {});
			if (!job) return;
			const provider = this.systemAgents.get(job.parentAgentId);
			if (!provider?.onBackgroundJobEnded) return;
			const userId = userIdFromSystemChatMemoryResourceId(job.parentResourceId);
			if (!userId) return;
			provider.onBackgroundJobEnded({ userId, threadId: job.parentThreadId }, job);
		} catch (error) {
			this.logger.warn('Failed to report the end of a background job', { jobId, error });
		}
	}
}
