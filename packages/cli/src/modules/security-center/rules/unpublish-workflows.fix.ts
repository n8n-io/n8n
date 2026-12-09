import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';

import { WorkflowService } from '@/workflows/workflow.service';

import type { ScannedWorkflowInfo } from '../security-rule-scanner';
import type { ISecurityRuleFix, SecurityRuleFixOutcome } from '../security-rule.types';

/**
 * The fix of the node rules: it unpublishes the published workflows that use the node. The
 * Security Center then resolves the item, and soft exclude disables the node.
 */
@Service()
export class UnpublishWorkflowsFix implements ISecurityRuleFix {
	readonly description =
		'Fix unpublishes every published workflow that uses the node, then disables the node on this instance. Drafts keep the node, and it shows as unknown when you open them. Running executions of these workflows can fail.';

	readonly unpublishesWorkflows = true;

	constructor(
		private readonly logger: Logger,
		private readonly workflowService: WorkflowService,
	) {}

	async apply(affected: ScannedWorkflowInfo[]): Promise<SecurityRuleFixOutcome> {
		const fixedWorkflowIds: string[] = [];
		const failedWorkflowIds: string[] = [];

		for (const workflow of affected) {
			if (workflow.activeVersionId === null) continue;
			try {
				await this.workflowService.deactivateWorkflowAsSystem(workflow.id, 'security-center');
				fixedWorkflowIds.push(workflow.id);
			} catch (error) {
				this.logger.error('Security Center fix failed to unpublish a workflow', {
					workflowId: workflow.id,
					error,
				});
				failedWorkflowIds.push(workflow.id);
			}
		}

		return { fixedWorkflowIds, failedWorkflowIds };
	}
}
