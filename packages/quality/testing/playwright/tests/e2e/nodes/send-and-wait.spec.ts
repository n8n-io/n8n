import type { SlackBlock, SlackTenant } from 'n8n-containers/services/gym';
import type { IWorkflowBase } from 'n8n-workflow';

import { test as base, expect } from '../../../fixtures/base';
import { PublicFormPage } from '../../../pages/PublicFormPage';
import type { ApiHelpers } from '../../../services/api-helper';
import type { CredentialResponse } from '../../../services/credential-api-helper';

type SendAndWaitFixtures = {
	slackCredential: CredentialResponse;
	slack: SlackTenant;
};

const test = base.extend<SendAndWaitFixtures>({
	slack: async ({ services }, use) => {
		await services.gym.withSlackTenant('C12345678', use);
	},
	slackCredential: async ({ n8n, slack }, use) => {
		const credential = await n8n.api.credentials.createCredential({
			name: `Slack Test ${crypto.randomUUID().slice(0, 8)}`,
			type: 'slackApi',
			data: { accessToken: slack.token },
		});
		try {
			await use(credential);
		} finally {
			await n8n.api.credentials.deleteCredential(credential.id);
		}
	},
});

const NOT_A_BOT_USER_AGENT =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0.0.0';

function extractApprovalUrls(blocks: SlackBlock[]): { approveUrl?: string; rejectUrl?: string } {
	const buttons = blocks
		.filter((b) => b.type === 'actions' && b.elements)
		.flatMap((b) => b.elements?.filter((el) => el.type === 'button' && el.url) ?? []);

	return {
		approveUrl: buttons.find((btn) => btn.url?.includes('approved=true'))?.url,
		rejectUrl: buttons.find((btn) => btn.url?.includes('approved=false'))?.url,
	};
}

function extractFormUrl(blocks: SlackBlock[]): string | undefined {
	const buttons = blocks
		.filter((b) => b.type === 'actions' && b.elements)
		.flatMap((b) => b.elements?.filter((el) => el.type === 'button' && el.url) ?? []);

	// For custom forms, there's a single button with the form URL (contains signature)
	return buttons.find((btn) => btn.url?.includes('signature='))?.url;
}

async function clickApprovalLink(api: ApiHelpers, url: string) {
	const response = await api.webhooks.trigger(url, {
		headers: { 'User-Agent': NOT_A_BOT_USER_AGENT },
	});
	expect(response.ok()).toBe(true);
}

function withSlackCredential(credential: CredentialResponse) {
	return (workflow: Partial<IWorkflowBase>) => {
		workflow.nodes?.forEach((node) => {
			if (node.type === 'n8n-nodes-base.slack') {
				node.credentials = { slackApi: { id: credential.id, name: credential.name } };
			}
		});
		return workflow;
	};
}

test.use({ capability: 'gym' });

test.describe(
	'Send and Wait workflow interactions',
	{ annotation: [{ type: 'owner', description: 'NODES' }] },
	() => {
		test('should complete approval flow when clicking approve URL', async ({
			n8n,
			slack,
			slackCredential,
		}) => {
			const { workflowId } = await n8n.api.workflows.importWorkflowFromFile(
				'send-and-wait-approval.json',
				{ transform: withSlackCredential(slackCredential) },
			);
			await n8n.navigate.toWorkflow(workflowId);

			await n8n.canvas.clickExecuteWorkflowButton('Manual Trigger');

			await n8n.api.workflows.waitForWorkflowStatus(workflowId, 'waiting', 10000);

			const { approveUrl } = extractApprovalUrls(await slack.deliveredBlocks());
			expect(approveUrl).toContain('signature=');

			await clickApprovalLink(n8n.api, approveUrl!);

			await expect(n8n.canvas.getNodeSuccessStatusIndicator('Capture Result')).toBeVisible();
		});

		test('should complete rejection flow when clicking reject URL', async ({
			n8n,
			slack,
			slackCredential,
		}) => {
			const { workflowId } = await n8n.api.workflows.importWorkflowFromFile(
				'send-and-wait-approval.json',
				{ transform: withSlackCredential(slackCredential) },
			);
			await n8n.navigate.toWorkflow(workflowId);

			await n8n.canvas.clickExecuteWorkflowButton('Manual Trigger');

			await n8n.api.workflows.waitForWorkflowStatus(workflowId, 'waiting', 10000);

			const { rejectUrl } = extractApprovalUrls(await slack.deliveredBlocks());
			expect(rejectUrl).toContain('signature=');

			await clickApprovalLink(n8n.api, rejectUrl!);

			await expect(n8n.canvas.getNodeSuccessStatusIndicator('Capture Result')).toBeVisible();
		});

		test('should reject requests with invalid signatures', async ({
			n8n,
			slack,
			slackCredential,
		}) => {
			const { workflowId } = await n8n.api.workflows.importWorkflowFromFile(
				'send-and-wait-approval.json',
				{ transform: withSlackCredential(slackCredential) },
			);
			await n8n.navigate.toWorkflow(workflowId);

			await n8n.canvas.clickExecuteWorkflowButton('Manual Trigger');

			const execution = await n8n.api.workflows.waitForWorkflowStatus(workflowId, 'waiting', 10000);

			await slack.deliveredBlocks();

			const unsignedResponse = await n8n.api.webhooks.trigger(
				`/webhook-waiting/${execution.id}/slack-send-wait`,
			);
			expect(unsignedResponse.status()).toBe(401);

			const tamperedResponse = await n8n.api.webhooks.trigger(
				`/webhook-waiting/${execution.id}/slack-send-wait?approved=true&signature=tampered`,
			);
			expect(tamperedResponse.status()).toBe(401);
		});

		test('should complete form submission flow', async ({ n8n, slack, slackCredential }) => {
			const { workflowId } = await n8n.api.workflows.importWorkflowFromFile(
				'send-and-wait-form.json',
				{ transform: withSlackCredential(slackCredential) },
			);
			await n8n.navigate.toWorkflow(workflowId);

			await n8n.canvas.clickExecuteWorkflowButton();

			await n8n.api.workflows.waitForWorkflowStatus(workflowId, 'waiting', 10000);

			const formUrl = extractFormUrl(await slack.deliveredBlocks());
			expect(formUrl).toContain('signature=');

			const formPage = await PublicFormPage.fromNewTab(n8n.page.context(), formUrl!);

			await formPage.expectText('Test Form', { timeout: 10000 });
			await formPage.expectText('Please provide your information');

			await formPage.fillField('Name', 'John Doe');
			await formPage.fillField('Email', 'john@example.com');
			await formPage.fillField('Comments', 'This is a test comment');

			await formPage.submit('Submit Form');

			await formPage.expectText('Got it, thanks', { timeout: 10000 });

			await formPage.close();

			await expect(n8n.canvas.getNodeSuccessStatusIndicator('Capture Result')).toBeVisible();

			await n8n.canvas.openNode('Capture Result');
			await expect(n8n.ndv.outputPanel.getTbodyCell(0, 0)).toHaveText('John Doe');
			await expect(n8n.ndv.outputPanel.getTbodyCell(0, 1)).toHaveText('john@example.com');
			await expect(n8n.ndv.outputPanel.getTbodyCell(0, 2)).toHaveText('This is a test comment');
		});

		test('should complete approval flow in production mode (activated workflow)', async ({
			n8n,
			slack,
			slackCredential,
		}) => {
			const { workflowId, webhookPath } = await n8n.api.workflows.importWorkflowFromFile(
				'send-and-wait-approval.json',
				{ transform: withSlackCredential(slackCredential) },
			);

			await n8n.navigate.toWorkflow(workflowId);
			await n8n.canvas.publishWorkflow();

			const triggerResponse = await n8n.api.webhooks.trigger(`/webhook/${webhookPath}`);
			expect(triggerResponse.ok()).toBe(true);

			await n8n.api.workflows.waitForWorkflowStatus(workflowId, 'waiting', 10000);

			const { approveUrl } = extractApprovalUrls(await slack.deliveredBlocks());
			expect(approveUrl).toContain('signature=');

			await clickApprovalLink(n8n.api, approveUrl!);

			const execution = await n8n.api.workflows.waitForWorkflowStatus(workflowId, 'success', 10000);
			expect(execution.status).toBe('success');
		});
	},
);
