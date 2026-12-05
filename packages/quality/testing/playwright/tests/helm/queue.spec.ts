import { isRecord } from '@n8n/utils/is-record';
import { expect, test } from '@playwright/test';
import { nanoid } from 'nanoid';

import {
	executionLogPattern,
	getPodsBySelector,
	readRedisBullJobCounter,
	waitForPodLogsContaining,
	withHelmProfile,
} from './helm-probe';

test(
	'Queue profile dispatches workflow execution through Redis onto the worker pod',
	{
		tag: '@cell:HLM-02',
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	async () => {
		await withHelmProfile('minimal', async ({ info, probe }) => {
			const mainPods = await getPodsBySelector(
				info.kubeConfigPath,
				'app.kubernetes.io/name=n8n,app.kubernetes.io/component=main',
			);
			const workerPods = await getPodsBySelector(
				info.kubeConfigPath,
				'app.kubernetes.io/name=n8n,app.kubernetes.io/component=worker',
			);
			const webhookPods = await getPodsBySelector(
				info.kubeConfigPath,
				'app.kubernetes.io/name=n8n,app.kubernetes.io/component=webhook-processor',
			);

			expect(mainPods, 'Expected one n8n-main pod in minimal queue profile').toHaveLength(1);
			expect(workerPods, 'Expected one n8n-worker pod in minimal queue profile').toHaveLength(1);
			expect(
				webhookPods,
				'Expected no webhook-processor pods in minimal queue profile',
			).toHaveLength(0);
			expect(workerPods[0], 'Expected worker pod to be distinct from main pod').not.toBe(
				mainPods[0],
			);

			const { workflowId, webhookPath } = await probe.createEchoWebhookWorkflow();
			const token = nanoid(10);
			const bullJobCountBefore = await readRedisBullJobCounter(info.kubeConfigPath);

			await test.step('Trigger webhook workflow on main', async () => {
				const response = await probe.triggerWebhookAt(info.baseUrl, webhookPath, {
					query: { token },
				});
				expect(
					response.ok,
					`Expected webhook request to succeed, got ${response.status}: ${response.text}`,
				).toBe(true);
				expect(
					isRecord(response.body) ? response.body.echo : undefined,
					'Expected webhook response to echo token',
				).toBe(`helm:${token}`);
			});

			await test.step('Verify Redis queue activity and worker pod execution logs', async () => {
				const [execution] = await probe.readExecutions(workflowId, 1);
				expect(execution.finished, 'Expected queue execution to finish').toBe(true);
				expect(execution.status, 'Expected queue execution to succeed').toBe('success');

				const bullJobCountAfter = await readRedisBullJobCounter(info.kubeConfigPath);
				expect(
					bullJobCountAfter,
					`Expected Redis Bull job counter to increase above ${bullJobCountBefore}`,
				).toBeGreaterThan(bullJobCountBefore);

				const { executionId } = execution;
				const escapedExecutionId = executionId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
				const enqueuedWithJobPattern = new RegExp(
					`Enqueued execution ${escapedExecutionId} \\(job (\\d+)\\)`,
				);

				const mainLogs = await waitForPodLogsContaining(
					info.kubeConfigPath,
					mainPods[0],
					[enqueuedWithJobPattern],
					{ container: 'n8n-main' },
				);

				const jobId = enqueuedWithJobPattern.exec(mainLogs)?.[1];
				expect(
					jobId,
					`Expected main pod ${mainPods[0]} to log a Bull job ID for execution ${executionId}`,
				).toBeTruthy();

				const numericJobId = Number.parseInt(jobId ?? '', 10);
				expect(
					numericJobId,
					`Expected enqueued Bull job ID ${numericJobId} to exceed pre-trigger counter ${bullJobCountBefore}`,
				).toBeGreaterThan(bullJobCountBefore);
				expect(
					numericJobId,
					`Expected enqueued Bull job ID ${numericJobId} not to exceed post-trigger counter ${bullJobCountAfter}`,
				).toBeLessThanOrEqual(bullJobCountAfter);

				expect(
					mainLogs,
					`Expected main pod ${mainPods[0]} not to run execution ${executionId} as a worker`,
				).not.toMatch(executionLogPattern('Worker started execution', executionId));
				expect(
					mainLogs,
					`Expected main pod ${mainPods[0]} not to finish execution ${executionId} as a worker`,
				).not.toMatch(executionLogPattern('Worker finished execution', executionId));

				await waitForPodLogsContaining(
					info.kubeConfigPath,
					workerPods[0],
					[
						executionLogPattern('Worker started execution', executionId, String(numericJobId)),
						executionLogPattern('Worker finished execution', executionId, String(numericJobId)),
					],
					{ container: 'n8n-worker' },
				);
			});
		});
	},
);
