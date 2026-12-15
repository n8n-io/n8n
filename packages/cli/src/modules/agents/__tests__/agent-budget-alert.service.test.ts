import type { Logger } from '@n8n/backend-common';
import type { UrlService } from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import type { ProjectRepository } from '@n8n/db';
import type { ToolGuardrailApprovalContext } from '@n8n/api-types';
import { mock } from 'vitest-mock-extended';

import type { UserManagementMailer } from '@/user-management/email';

import { AgentBudgetAlertService, type MonthlyBudgetAlertNotice } from '../agent-budget-alert.service';
import type { ToolGuardrailApprovalService } from '../guardrail-approval';
import type { AgentRepository } from '../repositories/agent.repository';

const baseNotice: MonthlyBudgetAlertNotice = { agentId: 'agent-1', alertThresholdPercent: 80 };

function reviewContext(): ToolGuardrailApprovalContext {
	return {
		agentId: 'agent-1',
		projectId: 'project-1',
		published: true,
		integrations: [],
		configurations: [],
	};
}

function makeService(deploymentType: string, isEmailSetUp = true) {
	const agentRepository = mock<AgentRepository>();
	const projectRepository = mock<ProjectRepository>();
	const mailer = mock<UserManagementMailer>({ isEmailSetUp });
	const urlService = mock<UrlService>();
	urlService.getInstanceBaseUrl.mockReturnValue('https://app.n8n.cloud');
	const reviewService = mock<ToolGuardrailApprovalService>();
	const logger = mock<Logger>();
	const service = new AgentBudgetAlertService(
		mock<GlobalConfig>({ deployment: { type: deploymentType } }),
		agentRepository,
		projectRepository,
		mailer,
		urlService,
		reviewService,
		logger,
	);
	return { service, agentRepository, projectRepository, mailer, reviewService, logger };
}

describe('AgentBudgetAlertService', () => {
	it('sends no email and routes no review when the deployment type is not cloud and no review is configured', async () => {
		const { service, agentRepository, mailer, reviewService } = makeService('default');

		service.notifyMonthlyThreshold(baseNotice);
		await Promise.resolve();

		expect(agentRepository.findBudgetAlertTarget).not.toHaveBeenCalled();
		expect(mailer.agentBudgetAlert).not.toHaveBeenCalled();
		expect(reviewService.routeBudgetAlert).not.toHaveBeenCalled();
	});

	it('sends one email to the project owner when the threshold is crossed on cloud', async () => {
		const { service, agentRepository, projectRepository, mailer, reviewService } = makeService('cloud');
		agentRepository.findBudgetAlertTarget.mockResolvedValue({
			name: 'Support Agent',
			projectId: 'project-1',
		});
		projectRepository.findCreatorContact.mockResolvedValue({
			email: 'owner@example.com',
			firstName: 'Ada',
		});
		mailer.agentBudgetAlert.mockResolvedValue({ emailSent: true });

		service.notifyMonthlyThreshold(baseNotice);

		await vi.waitFor(() => {
			expect(mailer.agentBudgetAlert).toHaveBeenCalledOnce();
		});
		expect(mailer.agentBudgetAlert).toHaveBeenCalledWith({
			email: 'owner@example.com',
			firstName: 'Ada',
			agentName: 'Support Agent',
			agentUrl: 'https://app.n8n.cloud/projects/project-1/agents/agent-1',
			alertThresholdPercent: 80,
		});
		expect(reviewService.routeBudgetAlert).not.toHaveBeenCalled();
	});

	it('sends no email when SMTP is not configured', async () => {
		const { service, agentRepository, mailer } = makeService('cloud', false);

		service.notifyMonthlyThreshold(baseNotice);
		await Promise.resolve();

		expect(agentRepository.findBudgetAlertTarget).not.toHaveBeenCalled();
		expect(mailer.agentBudgetAlert).not.toHaveBeenCalled();
	});

	it('sends no email when the agent or the project owner is missing', async () => {
		const missingAgent = makeService('cloud');
		missingAgent.agentRepository.findBudgetAlertTarget.mockResolvedValue(null);
		missingAgent.service.notifyMonthlyThreshold(baseNotice);
		await vi.waitFor(() => {
			expect(missingAgent.agentRepository.findBudgetAlertTarget).toHaveBeenCalledOnce();
		});
		expect(missingAgent.mailer.agentBudgetAlert).not.toHaveBeenCalled();

		const missingOwner = makeService('cloud');
		missingOwner.agentRepository.findBudgetAlertTarget.mockResolvedValue({
			name: 'Support Agent',
			projectId: 'project-1',
		});
		missingOwner.projectRepository.findCreatorContact.mockResolvedValue(null);
		missingOwner.service.notifyMonthlyThreshold(baseNotice);
		await vi.waitFor(() => {
			expect(missingOwner.projectRepository.findCreatorContact).toHaveBeenCalledOnce();
		});
		expect(missingOwner.mailer.agentBudgetAlert).not.toHaveBeenCalled();
	});

	it('does not throw when the mailer fails', async () => {
		const { service, agentRepository, projectRepository, mailer, logger } = makeService('cloud');
		agentRepository.findBudgetAlertTarget.mockResolvedValue({
			name: 'Support Agent',
			projectId: 'project-1',
		});
		projectRepository.findCreatorContact.mockResolvedValue({
			email: 'owner@example.com',
			firstName: null,
		});
		mailer.agentBudgetAlert.mockRejectedValue(new Error('smtp down'));

		expect(() => service.notifyMonthlyThreshold(baseNotice)).not.toThrow();
		await vi.waitFor(() => {
			expect(logger.error).toHaveBeenCalledWith(
				'Failed to deliver the agent budget alert',
				expect.objectContaining({ agentId: 'agent-1', error: 'smtp down' }),
			);
		});
	});

	it('routes a review request on any deployment type when a review is configured', async () => {
		const { service, agentRepository, mailer, reviewService } = makeService('default');
		agentRepository.findBudgetAlertTarget.mockResolvedValue({
			name: 'Support Agent',
			projectId: 'project-1',
		});
		reviewService.routeBudgetAlert.mockResolvedValue({ routed: true });

		service.notifyMonthlyThreshold({
			...baseNotice,
			alertConfigurationId: 'rev-1',
			approvalContext: reviewContext(),
			monthlyBudgetUsd: 20,
			monthSpendUsd: 16.5,
		});

		await vi.waitFor(() => {
			expect(reviewService.routeBudgetAlert).toHaveBeenCalledOnce();
		});
		expect(reviewService.routeBudgetAlert).toHaveBeenCalledWith(
			reviewContext(),
			'rev-1',
			expect.objectContaining({
				agentId: 'agent-1',
				agentName: 'Support Agent',
				monthlyBudgetUsd: 20,
				monthSpendUsd: 16.5,
				alertThresholdPercent: 80,
			}),
		);
		// Self-hosted with a review configured sends no email.
		expect(mailer.agentBudgetAlert).not.toHaveBeenCalled();
	});

	it('routes a review and sends an email on cloud when both are configured', async () => {
		const { service, agentRepository, projectRepository, mailer, reviewService } = makeService('cloud');
		agentRepository.findBudgetAlertTarget.mockResolvedValue({
			name: 'Support Agent',
			projectId: 'project-1',
		});
		projectRepository.findCreatorContact.mockResolvedValue({
			email: 'owner@example.com',
			firstName: 'Ada',
		});
		mailer.agentBudgetAlert.mockResolvedValue({ emailSent: true });
		reviewService.routeBudgetAlert.mockResolvedValue({ routed: true });

		service.notifyMonthlyThreshold({
			...baseNotice,
			alertConfigurationId: 'rev-1',
			approvalContext: reviewContext(),
			monthlyBudgetUsd: 20,
			monthSpendUsd: 17,
		});

		await vi.waitFor(() => {
			expect(reviewService.routeBudgetAlert).toHaveBeenCalledOnce();
			expect(mailer.agentBudgetAlert).toHaveBeenCalledOnce();
		});
	});

	it('still sends the email when the review request does not route', async () => {
		const { service, agentRepository, projectRepository, mailer, reviewService } =
			makeService('cloud');
		agentRepository.findBudgetAlertTarget.mockResolvedValue({
			name: 'Support Agent',
			projectId: 'project-1',
		});
		projectRepository.findCreatorContact.mockResolvedValue({
			email: 'owner@example.com',
			firstName: 'Ada',
		});
		mailer.agentBudgetAlert.mockResolvedValue({ emailSent: true });
		reviewService.routeBudgetAlert.mockResolvedValue({
			routed: false,
			reason: 'configuration_unavailable',
		});

		service.notifyMonthlyThreshold({
			...baseNotice,
			alertConfigurationId: 'rev-1',
			approvalContext: reviewContext(),
			monthlyBudgetUsd: 20,
		});

		await vi.waitFor(() => {
			expect(reviewService.routeBudgetAlert).toHaveBeenCalledOnce();
			expect(mailer.agentBudgetAlert).toHaveBeenCalledOnce();
		});
	});
});
