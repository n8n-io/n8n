import { isRecord } from '@n8n/utils/is-record';
import { expect, test } from '@playwright/test';
import { nanoid } from 'nanoid';

import {
	deletePodAndWaitForReplacement,
	executionLogPattern,
	getPodLogs,
	getPodsBySelector,
	getReadyPodDetails,
	recordPodReplacementMetrics,
	waitForPodLogsContaining,
	withHelmProfile,
	type HelmPodReplacementResult,
	type HelmPodSummary,
} from './helm-probe';

const MAIN_POD_SELECTOR = 'app.kubernetes.io/name=n8n,app.kubernetes.io/component=main';
const WORKER_POD_SELECTOR = 'app.kubernetes.io/name=n8n,app.kubernetes.io/component=worker';
const WEBHOOK_POD_SELECTOR =
	'app.kubernetes.io/name=n8n,app.kubernetes.io/component=webhook-processor';

test(
	'Kubernetes replaces a deleted webhook-processor pod and serves production webhooks after recovery',
	{
		tag: '@cell:HLV-06',
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	async () => {
		await withHelmProfile('webhook-processor', async ({ info, probe }) => {
			let mainPod!: HelmPodSummary;
			let workerPod!: HelmPodSummary;
			let webhookBefore!: HelmPodSummary;
			let initialWebhookUids!: Set<string>;
			let webhookUrl = '';
			let workflowId = '';
			let webhookPath = '';
			let executionBeforeId = '';

			await test.step('Verify initial topology and pre-recovery production webhook', async () => {
				const mainPods = await getReadyPodDetails(info.kubeConfigPath, MAIN_POD_SELECTOR);
				const webhookPods = await getReadyPodDetails(info.kubeConfigPath, WEBHOOK_POD_SELECTOR);
				const workerPods = await getReadyPodDetails(info.kubeConfigPath, WORKER_POD_SELECTOR);

				expect(mainPods, 'Expected one ready n8n-main pod').toHaveLength(1);
				expect(webhookPods, 'Expected one ready n8n-webhook-processor pod').toHaveLength(1);
				expect(workerPods, 'Expected one ready n8n-worker pod').toHaveLength(1);
				expect(info.webhookUrl, 'Expected exposed webhook processor URL').toBeTruthy();

				mainPod = mainPods[0];
				webhookBefore = webhookPods[0];
				workerPod = workerPods[0];
				initialWebhookUids = new Set(webhookPods.map((pod) => pod.uid));
				webhookUrl = info.webhookUrl!;

				expect(
					webhookBefore.containers['n8n-webhook-processor'],
					'Expected n8n-webhook-processor container image on webhook pod',
				).toBeTruthy();

				const workflow = await probe.createEchoWebhookWorkflow('POST');
				workflowId = workflow.workflowId;
				webhookPath = workflow.webhookPath;

				const tokenBefore = nanoid(10);
				const responseBefore = await probe.triggerWebhookAt(webhookUrl, webhookPath, {
					method: 'POST',
					query: { token: tokenBefore },
				});
				expect(
					responseBefore.ok,
					`Expected pre-recovery production webhook to succeed, got ${responseBefore.status}: ${responseBefore.text}`,
				).toBe(true);
				expect(
					isRecord(responseBefore.body) ? responseBefore.body.echo : undefined,
					'Expected pre-recovery webhook response to echo token',
				).toBe(`helm:${tokenBefore}`);

				const [executionBefore] = await probe.readExecutions(workflowId, 1);
				expect(executionBefore.finished, 'Expected pre-recovery webhook execution to finish').toBe(
					true,
				);
				expect(executionBefore.status, 'Expected pre-recovery webhook execution to succeed').toBe(
					'success',
				);
				executionBeforeId = executionBefore.executionId;

				await waitForPodLogsContaining(
					info.kubeConfigPath,
					webhookBefore.name,
					[
						`Received webhook "POST" for path "${webhookPath}"`,
						executionLogPattern('Enqueued execution', executionBeforeId),
					],
					{ container: 'n8n-webhook-processor' },
				);
			});

			let replacement!: HelmPodReplacementResult;

			await test.step('Delete webhook-processor pod and wait for Kubernetes replacement readiness', async () => {
				replacement = await deletePodAndWaitForReplacement(info.kubeConfigPath, {
					selector: WEBHOOK_POD_SELECTOR,
					pod: webhookBefore,
					initialPodUids: initialWebhookUids,
					readinessUrl: webhookUrl,
				});
				recordPodReplacementMetrics('webhook-processor', replacement);

				expect(
					replacement.replacementPod.uid,
					'Expected Kubernetes to create a replacement webhook-processor pod with a new UID',
				).not.toBe(webhookBefore.uid);
				expect(
					replacement.replacementPod.name,
					'Expected Kubernetes Deployment to create a replacement webhook-processor pod with a new name',
				).not.toBe(webhookBefore.name);
				expect(
					replacement.replacementPod.containers,
					'Expected replacement webhook-processor pod to preserve container images',
				).toEqual(webhookBefore.containers);
				expect(
					replacement.replacementCreatedMs,
					'Expected non-negative webhook-processor replacement creation duration',
				).toBeGreaterThanOrEqual(0);
				expect(
					replacement.podReadyMs,
					'Expected webhook-processor pod readiness duration to be >= creation duration',
				).toBeGreaterThanOrEqual(replacement.replacementCreatedMs);
				expect(
					replacement.readinessDurationMs,
					'Expected total webhook-processor recovery duration to be >= pod readiness duration',
				).toBeGreaterThanOrEqual(replacement.podReadyMs);

				const webhookPodsAfter = await getReadyPodDetails(
					info.kubeConfigPath,
					WEBHOOK_POD_SELECTOR,
				);
				expect(
					webhookPodsAfter,
					'Expected exactly one ready webhook-processor pod after recovery',
				).toEqual([replacement.replacementPod]);
				const allWebhookPodsAfter = await getPodsBySelector(
					info.kubeConfigPath,
					WEBHOOK_POD_SELECTOR,
				);
				expect(
					allWebhookPodsAfter,
					'Expected deleted webhook-processor pod to be removed after recovery',
				).toEqual([replacement.replacementPod.name]);
			});

			await test.step('Trigger production webhook after recovery and verify replacement pod serves it', async () => {
				const tokenAfter = nanoid(10);
				const responseAfter = await probe.triggerWebhookAt(webhookUrl, webhookPath, {
					method: 'POST',
					query: { token: tokenAfter },
				});
				expect(
					responseAfter.ok,
					`Expected replacement webhook-processor pod to serve production webhook, got ${responseAfter.status}: ${responseAfter.text}`,
				).toBe(true);
				expect(
					isRecord(responseAfter.body) ? responseAfter.body.echo : undefined,
					'Expected replacement webhook-processor response body to echo token',
				).toBe(`helm:${tokenAfter}`);

				const mainResponse = await probe.triggerWebhookAt(info.baseUrl, webhookPath, {
					method: 'POST',
					query: { token: tokenAfter },
					retryNotFound: false,
				});
				expect(
					mainResponse.status,
					`Expected main pod to continue returning 404 for production webhook after recovery, got ${mainResponse.status}: ${mainResponse.text}`,
				).toBe(404);

				const executions = await probe.readExecutions(workflowId, 2);
				const executionAfter = executions.find((entry) => entry.executionId !== executionBeforeId);
				expect(
					executionAfter,
					'Expected a new post-recovery execution distinct from the pre-recovery execution',
				).toBeDefined();
				expect(executionAfter!.finished, 'Expected post-recovery execution to finish').toBe(true);
				expect(executionAfter!.status, 'Expected post-recovery execution to succeed').toBe(
					'success',
				);

				const executionAfterId = executionAfter!.executionId;
				const expectedWebhookLog = `Received webhook "POST" for path "${webhookPath}"`;
				const expectedEnqueuedLog = executionLogPattern('Enqueued execution', executionAfterId);

				await waitForPodLogsContaining(
					info.kubeConfigPath,
					replacement.replacementPod.name,
					[expectedWebhookLog, expectedEnqueuedLog],
					{ container: 'n8n-webhook-processor' },
				);

				await waitForPodLogsContaining(
					info.kubeConfigPath,
					workerPod.name,
					[
						executionLogPattern('Worker started execution', executionAfterId),
						executionLogPattern('Worker finished execution', executionAfterId),
					],
					{ container: 'n8n-worker' },
				);

				const mainLogs = await getPodLogs(info.kubeConfigPath, mainPod.name, 'n8n-main');
				expect(
					mainLogs,
					`Expected main pod not to log receiving production webhook "${webhookPath}"`,
				).not.toContain(expectedWebhookLog);
				expect(
					mainLogs,
					`Expected main pod not to enqueue post-recovery execution ${executionAfterId}`,
				).not.toMatch(expectedEnqueuedLog);
			});
		});
	},
);
