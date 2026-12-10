import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { ErrorReporter } from 'n8n-core';

import { SecurityRuleRecheckService } from './security-rule-recheck.service';

/**
 * Keeps the affected-workflow counts of the Security Center current between startups: each time
 * a workflow is created, saved, published, unpublished, archived, or pulled from source control,
 * the rules check it again. Mirrors the migration report's `MigrationFindingSyncListener`.
 */
@Service()
export class SecurityRuleRecheckListener {
	constructor(
		private readonly eventService: EventService,
		private readonly recheckService: SecurityRuleRecheckService,
		private readonly logger: Logger,
		private readonly errorReporter: ErrorReporter,
	) {}

	init(): void {
		this.eventService.on('workflow-created', async ({ workflow }) => {
			await this.recheck(workflow.id);
		});
		this.eventService.on('workflow-saved', async ({ workflow }) => {
			await this.recheck(workflow.id);
		});
		this.eventService.on('workflow-activated', async ({ workflowId }) => {
			await this.recheck(workflowId);
		});
		this.eventService.on('workflow-deactivated', async ({ workflowId }) => {
			await this.recheck(workflowId);
		});
		// The Security Center fix and crash recovery unpublish without a workflow-deactivated event.
		this.eventService.on('workflow-deactivated-by-system', async ({ workflowId }) => {
			await this.recheck(workflowId);
		});
		// Archiving unpublishes the workflow without a workflow-deactivated event.
		this.eventService.on('workflow-archived', async ({ workflowId }) => {
			await this.recheck(workflowId);
		});
		this.eventService.on('workflow-imported', async ({ workflowId }) => {
			await this.recheck(workflowId);
		});
	}

	// An event handler must never reject into the save path.
	private async recheck(workflowId: string): Promise<void> {
		try {
			await this.recheckService.recheckWorkflow(workflowId);
		} catch (error) {
			this.logger.warn('Re-checking a workflow against the security rules failed', { workflowId });
			this.errorReporter.error(error, { extra: { workflowId } });
		}
	}
}
