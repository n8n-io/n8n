import { isRecord } from '@n8n/utils/is-record';
import { expect, test } from '@playwright/test';
import { nanoid } from 'nanoid';

import {
	deletePodAndWaitForReplacement,
	executionLogPattern,
	getPodsBySelector,
	getReadyPodDetails,
	readRedisBullJobCounter,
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
	'Kubernetes replaces a deleted worker pod and completes queued workflows after recovery',
	{
		tag: '@cell:HLV-06',
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	async () => {
		await withHelmProfile('minimal', async ({ info, probe }) => {
			let mainPod!: HelmPodSummary;
			let workerBefore!: HelmPodSummary;
			let initialWorkerUids!: Set<string>;
			let workflowId = '';
			let webhookPath = '';
			let executionBeforeId = '';

			await test.step('Verify initial queue topology and pre-recovery worker execution', async () => {
				const mainPods = await getReadyPodDetails(info.kubeConfigPath, MAIN_POD_SELECTOR);
				const workerPods = await getReadyPodDetails(info.kubeConfigPath, WORKER_POD_SELECTOR);
				const webhookPods = await getPodsBySelector(info.kubeConfigPath, WEBHOOK_POD_SELECTOR);

				expect(mainPods, 'Expected one ready n8n-main pod in minimal queue profile').toHaveLength(
					1,
				);
				expect(
					workerPods,
					'Expected one ready n8n-worker pod in minimal queue profile',
				).toHaveLength(1);
				expect(
					webhookPods,
					'Expected no webhook-processor pods in minimal queue profile',
				).toHaveLength(0);

				mainPod = mainPods[0];
				workerBefore = workerPods[0];
				initialWorkerUids = new Set(workerPods.map((pod) => pod.uid));

				expect(workerBefore.name, 'Expected worker pod to be distinct from main pod').not.toBe(
					mainPod.name,
				);
				expect(
					workerBefore.containers['n8n-worker'],
					'Expected n8n-worker container image on worker pod',
				).toBeTruthy();

				const workflow = await probe.createEchoWebhookWorkflow();
				workflowId = workflow.workflowId;
				webhookPath = workflow.webhookPath;

				const tokenBefore = nanoid(10);
				const bullCountBefore = await readRedisBullJobCounter(info.kubeConfigPath);
				const responseBefore = await probe.triggerWebhookAt(info.baseUrl, webhookPath, {
					query: { token: tokenBefore },
				});
				expect(
					responseBefore.ok,
					`Expected pre-recovery webhook to succeed, got ${responseBefore.status}: ${responseBefore.text}`,
				).toBe(true);
				expect(
					isRecord(responseBefore.body) ? responseBefore.body.echo : undefined,
					'Expected pre-recovery webhook response to echo token',
				).toBe(`helm:${tokenBefore}`);

				const [executionBefore] = await probe.readExecutions(workflowId, 1);
				expect(executionBefore.finished, 'Expected pre-recovery execution to finish').toBe(true);
				expect(executionBefore.status, 'Expected pre-recovery execution to succeed').toBe(
					'success',
				);
				executionBeforeId = executionBefore.executionId;

				const bullCountAfter = await readRedisBullJobCounter(info.kubeConfigPath);
				expect(
					bullCountAfter,
					`Expected Redis Bull counter to advance above ${bullCountBefore} before pod deletion`,
				).toBeGreaterThan(bullCountBefore);

				await waitForPodLogsContaining(
					info.kubeConfigPath,
					workerBefore.name,
					[
						executionLogPattern('Worker started execution', executionBeforeId),
						executionLogPattern('Worker finished execution', executionBeforeId),
					],
					{ container: 'n8n-worker' },
				);
			});

			let replacement!: HelmPodReplacementResult;

			await test.step('Delete worker pod and wait for Kubernetes replacement readiness', async () => {
				replacement = await deletePodAndWaitForReplacement(info.kubeConfigPath, {
					selector: WORKER_POD_SELECTOR,
					pod: workerBefore,
					initialPodUids: initialWorkerUids,
				});
				recordPodReplacementMetrics('worker', replacement);

				expect(
					replacement.replacementPod.uid,
					'Expected Kubernetes to create a replacement worker pod with a new UID',
				).not.toBe(workerBefore.uid);
				expect(
					replacement.replacementPod.name,
					'Expected Kubernetes Deployment to create a replacement worker pod with a new name',
				).not.toBe(workerBefore.name);
				expect(
					replacement.replacementPod.containers,
					'Expected replacement worker pod to preserve container images',
				).toEqual(workerBefore.containers);
				expect(
					replacement.replacementCreatedMs,
					'Expected non-negative worker replacement creation duration',
				).toBeGreaterThanOrEqual(0);
				expect(
					replacement.podReadyMs,
					'Expected worker pod readiness duration to be >= creation duration',
				).toBeGreaterThanOrEqual(replacement.replacementCreatedMs);
				expect(
					replacement.readinessDurationMs,
					'Expected total worker recovery duration to be >= pod readiness duration',
				).toBeGreaterThanOrEqual(replacement.podReadyMs);

				const workerPodsAfter = await getReadyPodDetails(info.kubeConfigPath, WORKER_POD_SELECTOR);
				expect(workerPodsAfter, 'Expected exactly one ready worker pod after recovery').toEqual([
					replacement.replacementPod,
				]);
				const allWorkerPodsAfter = await getPodsBySelector(
					info.kubeConfigPath,
					WORKER_POD_SELECTOR,
				);
				expect(
					allWorkerPodsAfter,
					'Expected deleted worker pod to be removed after recovery',
				).toEqual([replacement.replacementPod.name]);
			});

			await test.step('Execute workflow after recovery and verify replacement worker handles it', async () => {
				const tokenAfter = nanoid(10);
				const bullCountBefore = await readRedisBullJobCounter(info.kubeConfigPath);

				const responseAfter = await probe.triggerWebhookAt(info.baseUrl, webhookPath, {
					query: { token: tokenAfter },
				});
				expect(
					responseAfter.ok,
					`Expected post-recovery webhook to succeed, got ${responseAfter.status}: ${responseAfter.text}`,
				).toBe(true);
				expect(
					isRecord(responseAfter.body) ? responseAfter.body.echo : undefined,
					'Expected post-recovery webhook response to echo token',
				).toBe(`helm:${tokenAfter}`);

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

				const bullCountAfter = await readRedisBullJobCounter(info.kubeConfigPath);
				expect(
					bullCountAfter,
					`Expected Redis Bull counter to advance above ${bullCountBefore} after recovery`,
				).toBeGreaterThan(bullCountBefore);

				const executionAfterId = executionAfter!.executionId;
				const escapedExecutionId = executionAfterId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
				const enqueuedWithJobPattern = new RegExp(
					`Enqueued execution ${escapedExecutionId} \\(job (\\d+)\\)`,
				);

				const mainLogs = await waitForPodLogsContaining(
					info.kubeConfigPath,
					mainPod.name,
					[enqueuedWithJobPattern],
					{ container: 'n8n-main' },
				);

				const jobId = enqueuedWithJobPattern.exec(mainLogs)?.[1];
				expect(
					jobId,
					`Expected main pod ${mainPod.name} to log a Bull job ID for post-recovery execution ${executionAfterId}`,
				).toBeTruthy();

				const numericJobId = Number.parseInt(jobId ?? '', 10);
				expect(
					numericJobId,
					`Expected post-recovery Bull job ID ${numericJobId} to exceed pre-trigger counter ${bullCountBefore}`,
				).toBeGreaterThan(bullCountBefore);
				expect(
					numericJobId,
					`Expected post-recovery Bull job ID ${numericJobId} not to exceed post-trigger counter ${bullCountAfter}`,
				).toBeLessThanOrEqual(bullCountAfter);

				expect(
					mainLogs,
					`Expected main pod ${mainPod.name} not to run execution ${executionAfterId} as a worker`,
				).not.toMatch(executionLogPattern('Worker started execution', executionAfterId));
				expect(
					mainLogs,
					`Expected main pod ${mainPod.name} not to finish execution ${executionAfterId} as a worker`,
				).not.toMatch(executionLogPattern('Worker finished execution', executionAfterId));

				await waitForPodLogsContaining(
					info.kubeConfigPath,
					replacement.replacementPod.name,
					[
						executionLogPattern('Worker started execution', executionAfterId, String(numericJobId)),
						executionLogPattern(
							'Worker finished execution',
							executionAfterId,
							String(numericJobId),
						),
					],
					{ container: 'n8n-worker' },
				);
			});
		});
	},
);
