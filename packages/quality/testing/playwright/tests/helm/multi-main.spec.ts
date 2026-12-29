import { isRecord } from '@n8n/utils/is-record';
import { expect, test } from '@playwright/test';
import { nanoid } from 'nanoid';

import {
	executionLogPattern,
	getPodsBySelector,
	waitForAnyPodLogContaining,
	waitForMainPodsToEnqueueExecutions,
	waitForPodLogsContaining,
	withHelmProfile,
} from './helm-probe';

test(
	'Multi-main elects one leader and serves webhooks on each main pod',
	{
		tag: '@cell:HLM-03',
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	async () => {
		await withHelmProfile('multi-main', async ({ info, probe }) => {
			const mainPodsFromK8s = await getPodsBySelector(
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

			expect(mainPodsFromK8s, 'Expected two n8n-main pods in multi-main profile').toHaveLength(2);
			expect(workerPods, 'Expected one n8n-worker pod in multi-main profile').toHaveLength(1);
			expect(
				webhookPods,
				'Expected no webhook-processor pods when main pods serve production webhooks',
			).toHaveLength(0);
			expect(
				info.mainPods,
				'Expected direct NodePort endpoints for both n8n-main pods',
			).toHaveLength(2);

			await test.step('Verify leader election across the two mains', async () => {
				const clusterInfo = await probe.waitForClusterInstances((cluster) => {
					const mains = cluster.instances.filter((entry) => entry.instanceType === 'main');
					const workers = cluster.instances.filter((entry) => entry.instanceType === 'worker');
					const leaders = mains.filter((entry) => entry.instanceRole === 'leader');
					const followers = mains.filter((entry) => entry.instanceRole === 'follower');
					return (
						mains.length === 2 &&
						workers.length === 1 &&
						leaders.length === 1 &&
						followers.length === 1
					);
				});

				const mains = clusterInfo.instances.filter((entry) => entry.instanceType === 'main');
				const leader = mains.find((entry) => entry.instanceRole === 'leader');
				const follower = mains.find((entry) => entry.instanceRole === 'follower');
				expect(leader?.hostId, 'Expected elected leader hostId in instance registry').toBeTruthy();
				expect(follower?.hostId, 'Expected follower hostId in instance registry').toBeTruthy();
				expect(leader?.hostId).not.toBe(follower?.hostId);

				const { matchingPods } = await waitForAnyPodLogContaining(
					info.kubeConfigPath,
					mainPodsFromK8s,
					`[Instance ID ${leader!.hostId}] Leader is now this instance`,
					{ container: 'n8n-main' },
				);
				expect(
					matchingPods,
					`Expected the elected leader pod (${leader!.hostId}) to log leadership takeover`,
				).toHaveLength(1);
			});

			await test.step('Verify each main pod serves production webhooks', async () => {
				const { workflowId, webhookPath } = await probe.createEchoWebhookWorkflow();
				const [firstMain, secondMain] = info.mainPods;
				const firstToken = nanoid(10);
				const secondToken = nanoid(10);

				const firstResponse = await probe.triggerWebhookAt(firstMain.url, webhookPath, {
					query: { token: firstToken },
				});
				expect(
					firstResponse.ok,
					`Expected main pod ${firstMain.name} to serve webhook, got ${firstResponse.status}: ${firstResponse.text}`,
				).toBe(true);
				expect(
					isRecord(firstResponse.body) ? firstResponse.body.echo : undefined,
					`Expected echo from ${firstMain.name}`,
				).toBe(`helm:${firstToken}`);

				const secondResponse = await probe.triggerWebhookAt(secondMain.url, webhookPath, {
					query: { token: secondToken },
				});
				expect(
					secondResponse.ok,
					`Expected main pod ${secondMain.name} to serve webhook, got ${secondResponse.status}: ${secondResponse.text}`,
				).toBe(true);
				expect(
					isRecord(secondResponse.body) ? secondResponse.body.echo : undefined,
					`Expected echo from ${secondMain.name}`,
				).toBe(`helm:${secondToken}`);

				const executions = await probe.readExecutions(workflowId, 2);
				expect(executions).toHaveLength(2);
				const executionIds = executions.map((entry) => entry.executionId);

				const enqueuedByPod = await waitForMainPodsToEnqueueExecutions(
					info.kubeConfigPath,
					[firstMain.name, secondMain.name],
					executionIds,
					{ container: 'n8n-main' },
				);
				expect(new Set(Object.values(enqueuedByPod)).size).toBe(2);

				await waitForPodLogsContaining(
					info.kubeConfigPath,
					workerPods[0],
					executionIds.flatMap((id) => [
						executionLogPattern('Worker started execution', id),
						executionLogPattern('Worker finished execution', id),
					]),
					{ container: 'n8n-worker' },
				);
			});
		});
	},
);
