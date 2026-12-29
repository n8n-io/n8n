import { Logger } from '@n8n/backend-common';
import { UrlService } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import { ProjectRepository } from '@n8n/db';
import { Service } from '@n8n/di';

import { UserManagementMailer } from '@/user-management/email';

import type { ToolGuardrailApprovalContext } from './guardrail-approval';
import { ToolGuardrailApprovalService } from './guardrail-approval';
import { AgentRepository } from './repositories/agent.repository';

export interface MonthlyBudgetAlertNotice {
	agentId: string;
	alertThresholdPercent: number;
	/** Custom review destination for the alert. Replaces the Cloud email when set. */
	alertConfigurationId?: string;
	/** Routing identity for the review; required when `alertConfigurationId` is set. */
	approvalContext?: ToolGuardrailApprovalContext;
	/** Monthly budget, for the review payload. Required when `alertConfigurationId` is set. */
	monthlyBudgetUsd?: number;
	/** Month spend at the crossing, for the review payload. */
	monthSpendUsd?: number;
}

/**
 * Delivers the monthly budget threshold alert. When a custom review is
 * configured, routes the alert to that review workflow only. Otherwise, Cloud
 * sends an email to the project creator. The guardrail calls this once for that
 * crossing. A later request in the same month does not cross the line again.
 * A delivery error does not stop the run.
 */
@Service()
export class AgentBudgetAlertService {
	constructor(
		private readonly globalConfig: GlobalConfig,
		private readonly agentRepository: AgentRepository,
		private readonly projectRepository: ProjectRepository,
		private readonly mailer: UserManagementMailer,
		private readonly urlService: UrlService,
		private readonly reviewService: ToolGuardrailApprovalService,
		private readonly logger: Logger,
	) {}

	notifyMonthlyThreshold(notice: MonthlyBudgetAlertNotice): void {
		void this.deliverMonthlyThreshold(notice).catch((error: unknown) => {
			this.logger.error('Failed to deliver the agent budget alert', {
				agentId: notice.agentId,
				error: error instanceof Error ? error.message : String(error),
			});
		});
	}

	private async deliverMonthlyThreshold(notice: MonthlyBudgetAlertNotice): Promise<void> {
		const { alertConfigurationId, approvalContext, monthlyBudgetUsd } = notice;
		const wantsEmail =
			alertConfigurationId === undefined &&
			this.globalConfig.deployment.type === 'cloud' &&
			this.mailer.isEmailSetUp;
		const review =
			alertConfigurationId !== undefined &&
			approvalContext !== undefined &&
			monthlyBudgetUsd !== undefined
				? { alertConfigurationId, approvalContext, monthlyBudgetUsd }
				: undefined;
		if (!wantsEmail && !review) return;

		const agent = await this.agentRepository.findBudgetAlertTarget(notice.agentId);
		if (!agent) {
			this.logger.debug('Skipped the agent budget alert because the agent is gone', {
				agentId: notice.agentId,
			});
			return;
		}

		if (review) {
			// The approval service logs a failed route, including the reason.
			await this.reviewService.routeBudgetAlert(
				review.approvalContext,
				review.alertConfigurationId,
				{
					agentId: notice.agentId,
					agentName: agent.name,
					monthlyBudgetUsd: review.monthlyBudgetUsd,
					monthSpendUsd: notice.monthSpendUsd ?? 0,
					alertThresholdPercent: notice.alertThresholdPercent,
				},
			);
		}

		if (wantsEmail) {
			await this.sendMonthlyThresholdEmail(notice, agent.name, agent.projectId);
		}
	}

	private async sendMonthlyThresholdEmail(
		notice: MonthlyBudgetAlertNotice,
		agentName: string,
		projectId: string,
	): Promise<void> {
		const owner = await this.projectRepository.findCreatorContact(projectId);
		if (!owner) {
			this.logger.warn('Skipped the agent budget alert email because the project has no owner', {
				agentId: notice.agentId,
				projectId,
			});
			return;
		}

		const baseUrl = this.urlService.getInstanceBaseUrl();
		const result = await this.mailer.agentBudgetAlert({
			email: owner.email,
			firstName: owner.firstName,
			agentName,
			agentUrl: `${baseUrl}/projects/${projectId}/agents/${notice.agentId}`,
			alertThresholdPercent: notice.alertThresholdPercent,
		});

		if (result.emailSent) {
			this.logger.info('Sent the agent budget alert email', {
				agentId: notice.agentId,
				projectId,
			});
		}
	}
}
