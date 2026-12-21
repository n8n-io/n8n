import { isRecord } from '@n8n/utils/is-record';
import { expect, test } from '@playwright/test';
import { nanoid } from 'nanoid';

import {
	executionLogPattern,
	getPodLogs,
	getPodsBySelector,
	waitForPodLogsContaining,
	withHelmProfile,
} from './helm-probe';

test(
	'Dedicated webhook processor pod serves production webhooks while main rejects them',
	{
		tag: '@cell:HLM-04',
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	async () => {
		await withHelmProfile('webhook-processor', async ({ info, probe }) => {
			const mainPods = await getPodsBySelector(
				info.kubeConfigPath,
				'app.kubernetes.io/name=n8n,app.kubernetes.io/component=main',
			);
			const webhookPods = await getPodsBySelector(
				info.kubeConfigPath,
				'app.kubernetes.io/name=n8n,app.kubernetes.io/component=webhook-processor',
			);
			const workerPods = await getPodsBySelector(
				info.kubeConfigPath,
				'app.kubernetes.io/name=n8n,app.kubernetes.io/component=worker',
			);

			expect(mainPods, 'Expected one n8n-main pod').toHaveLength(1);
			expect(webhookPods, 'Expected one n8n-webhook-processor pod').toHaveLength(1);
			expect(workerPods, 'Expected one n8n-worker pod').toHaveLength(1);
			expect(info.webhookUrl, 'Expected exposed webhook processor URL').toBeTruthy();

			const webhookUrl = info.webhookUrl ?? '';
			const { workflowId, webhookPath } = await probe.createEchoWebhookWorkflow('POST');
			const token = nanoid(10);

			await test.step('Verify webhook processor serves production webhook', async () => {
				const webhookResponse = await probe.triggerWebhookAt(webhookUrl, webhookPath, {
					method: 'POST',
					query: { token },
				});
				expect(
					webhookResponse.ok,
					`Expected webhook processor to serve webhook, got ${webhookResponse.status}: ${webhookResponse.text}`,
				).toBe(true);
				expect(
					isRecord(webhookResponse.body) ? webhookResponse.body.echo : undefined,
					'Expected webhook processor response body to echo token',
				).toBe(`helm:${token}`);
			});

			await test.step('Verify main pod does not serve production webhooks', async () => {
				const mainResponse = await probe.triggerWebhookAt(info.baseUrl, webhookPath, {
					method: 'POST',
					query: { token },
					retryNotFound: false,
				});
				expect(
					mainResponse.status,
					`Expected main pod to return 404 for production webhook, got ${mainResponse.status}: ${mainResponse.text}`,
				).toBe(404);
			});

			await test.step('Verify pod logs confirm webhook-processor and worker handled execution', async () => {
				const [execution] = await probe.readExecutions(workflowId, 1);
				const { executionId } = execution;
				const expectedWebhookLog = `Received webhook "POST" for path "${webhookPath}"`;
				const expectedEnqueuedLog = executionLogPattern('Enqueued execution', executionId);

				await waitForPodLogsContaining(
					info.kubeConfigPath,
					webhookPods[0],
					[expectedWebhookLog, expectedEnqueuedLog],
					{ container: 'n8n-webhook-processor' },
				);

				await waitForPodLogsContaining(
					info.kubeConfigPath,
					workerPods[0],
					[
						executionLogPattern('Worker started execution', executionId),
						executionLogPattern('Worker finished execution', executionId),
					],
					{ container: 'n8n-worker' },
				);

				const mainLogs = await getPodLogs(info.kubeConfigPath, mainPods[0], 'n8n-main');
				expect(
					mainLogs,
					`Expected main pod not to log receiving production webhook "${webhookPath}"`,
				).not.toContain(expectedWebhookLog);
				expect(mainLogs, `Expected main pod not to enqueue execution ${executionId}`).not.toMatch(
					expectedEnqueuedLog,
				);
			});
		});
	},
);
