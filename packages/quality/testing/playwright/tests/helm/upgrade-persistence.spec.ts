import { isRecord } from '@n8n/utils/is-record';
import { expect, test } from '@playwright/test';
import { DEFAULT_UPGRADE_FROM_IMAGE, deriveRunnersImage, upgradeHelmRelease } from 'n8n-containers';
import { TEST_CONTAINER_IMAGES } from 'n8n-containers/test-containers';
import { nanoid } from 'nanoid';

import {
	extractBinaryDataId,
	getHelmReleaseRevision,
	getPvcUid,
	getReadyPodDetails,
	withHelmProfile,
	type HelmBinaryRoundTripWorkflow,
	type HelmPodSummary,
} from './helm-probe';

const MAIN_POD_SELECTOR = 'app.kubernetes.io/name=n8n,app.kubernetes.io/component=main';
const STANDALONE_PVC_NAME = 'n8n';

test(
	'Workflows, credentials, and binary data persist across a Helm image upgrade',
	{
		tag: '@cell:HLV-05',
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	async () => {
		// Self-managed local runs combine extended K3s startup (420s) + Helm upgrade (300s) + assertions.
		test.setTimeout(900_000);
		await withHelmProfile('upgrade', async ({ info, probe, version: versionBefore }) => {
			const initialImage = info.n8nImage ?? DEFAULT_UPGRADE_FROM_IMAGE;
			const targetImage = info.upgradeTargetImage ?? TEST_CONTAINER_IMAGES.n8n;
			const initialImages = deriveRunnersImage(initialImage);
			const targetImages = deriveRunnersImage(targetImage);
			const expectedInitialImage = `${initialImages.repository}:${initialImages.tag}`;
			const expectedTargetImage = `${targetImages.repository}:${targetImages.tag}`;

			expect(
				expectedTargetImage,
				'Expected upgrade target image to differ from initial image',
			).not.toBe(expectedInitialImage);

			test
				.info()
				.annotations.push(
					{ type: 'initial-image', description: expectedInitialImage },
					{ type: 'target-image', description: expectedTargetImage },
					{ type: 'version-before', description: versionBefore },
				);

			let podBefore!: HelmPodSummary;
			let pvcUidBefore = '';
			let revisionBefore = 0;

			await test.step('Verify pre-upgrade pod, image, and PVC state', async () => {
				const readyMainPods = await getReadyPodDetails(info.kubeConfigPath, MAIN_POD_SELECTOR);
				expect(readyMainPods, 'Expected one ready n8n-main pod before upgrade').toHaveLength(1);
				podBefore = readyMainPods[0];

				expect(
					podBefore.containers['n8n-main'],
					'Expected initial n8n-main container to run previous released image',
				).toBe(expectedInitialImage);
				expect(
					podBefore.containers['task-runner'],
					'Expected initial task-runner sidecar to match previous released image',
				).toBe(initialImages.runnersImage);

				pvcUidBefore = await getPvcUid(info.kubeConfigPath, STANDALONE_PVC_NAME);
				expect(pvcUidBefore, 'Expected standalone PVC UID before upgrade').toBeTruthy();

				revisionBefore = await getHelmReleaseRevision(info.kubeConfigPath);
				expect(
					revisionBefore,
					'Expected initial Helm release revision >= 1',
				).toBeGreaterThanOrEqual(1);
			});

			const credentialToken = nanoid(10);
			const credentialHeaderName = `X-Helm-Upgrade-${credentialToken}`;
			const credentialSecretValue = `helm-upgrade-secret-${nanoid(12)}`;

			let credential!: { id: string; name: string };
			let webhookWorkflowId = '';
			let webhookPath = '';
			let seededWebhookWorkflowName = '';
			let preWebhookExecutionId = '';
			let binary!: HelmBinaryRoundTripWorkflow;
			let seededBinaryWorkflowName = '';
			let binaryExecutionId = '';
			let writtenBinaryId = '';

			await test.step('Seed workflow, credential, and binary data on previous release', async () => {
				credential = await probe.createCredential({
					name: `Helm Upgrade Header Auth (${credentialToken})`,
					type: 'httpHeaderAuth',
					data: {
						name: credentialHeaderName,
						value: credentialSecretValue,
					},
				});
				const seededCredential = await probe.readCredentialWithData(credential.id);
				expect(
					seededCredential.data.name,
					'Expected seeded credential to decrypt before upgrade',
				).toBe(credentialHeaderName);

				const webhookWorkflow = await probe.createEchoWebhookWorkflow({
					headerAuthCredential: credential,
				});
				webhookWorkflowId = webhookWorkflow.workflowId;
				webhookPath = webhookWorkflow.webhookPath;

				const workflowBefore = await probe.readWorkflow(webhookWorkflowId);
				seededWebhookWorkflowName = workflowBefore.name;
				expect(workflowBefore.active, 'Expected seeded webhook workflow to be active').toBe(true);

				const preToken = nanoid(10);
				const preWebhookResponse = await probe.triggerWebhookAt(info.baseUrl, webhookPath, {
					headers: { [credentialHeaderName]: credentialSecretValue },
					query: { token: preToken },
				});
				expect(
					preWebhookResponse.ok,
					`Expected seeded webhook to succeed before upgrade, got ${preWebhookResponse.status}: ${preWebhookResponse.text}`,
				).toBe(true);
				expect(
					isRecord(preWebhookResponse.body) ? preWebhookResponse.body.echo : undefined,
					'Expected seeded webhook to echo pre-upgrade token',
				).toBe(`helm:${preToken}`);

				const [preExecution] = await probe.readExecutions(webhookWorkflowId, 1);
				expect(preExecution.finished, 'Expected pre-upgrade webhook execution to finish').toBe(
					true,
				);
				expect(preExecution.status, 'Expected pre-upgrade webhook execution to succeed').toBe(
					'success',
				);
				preWebhookExecutionId = preExecution.executionId;

				binary = await probe.createBinaryRoundTripWorkflow();
				const binaryWorkflowBefore = await probe.readWorkflow(binary.workflowId);
				seededBinaryWorkflowName = binaryWorkflowBefore.name;
				expect(binaryWorkflowBefore.active, 'Expected seeded binary workflow to be active').toBe(
					true,
				);

				const binaryResponse = await probe.triggerWebhookAt(info.baseUrl, binary.webhookPath, {
					method: 'POST',
					headers: { 'content-type': 'application/octet-stream' },
					data: Buffer.from(binary.payload),
				});
				expect(
					binaryResponse.ok,
					`Expected seeded binary webhook to succeed before upgrade, got ${binaryResponse.status}: ${binaryResponse.text}`,
				).toBe(true);
				expect(
					isRecord(binaryResponse.body) ? binaryResponse.body.extracted : undefined,
					'Expected seeded binary workflow to round-trip before upgrade',
				).toBe(binary.expectedExtracted);

				const [binaryExecution] = await probe.readExecutions(binary.workflowId, 1);
				expect(binaryExecution.finished, 'Expected pre-upgrade binary execution to finish').toBe(
					true,
				);
				expect(binaryExecution.status, 'Expected pre-upgrade binary execution to succeed').toBe(
					'success',
				);
				binaryExecutionId = binaryExecution.executionId;
				writtenBinaryId = extractBinaryDataId(
					binaryExecution.runData,
					'Convert to File',
					'written',
				);
				expect(
					writtenBinaryId,
					`Expected binary data to use filesystem persistence on PVC, got "${writtenBinaryId}"`,
				).toMatch(/^filesystem(?:-v2)?:/);

				const downloadedBefore = await probe.downloadBinaryData(writtenBinaryId);
				expect(
					downloadedBefore,
					'Expected stored binary data to be readable via API before upgrade',
				).toBe(binary.expectedExtracted);
			});

			await test.step('Upgrade Helm release to candidate image and wait for readiness', async () => {
				await upgradeHelmRelease({
					kubeConfigPath: info.kubeConfigPath,
					baseUrl: info.baseUrl,
					targetImage,
					helmChartRepo: info.helmChartRepo,
					helmChartRef: info.helmChartRef,
				});

				const revisionAfter = await getHelmReleaseRevision(info.kubeConfigPath);
				expect(
					revisionAfter,
					`Expected Helm release revision to increment from ${revisionBefore}`,
				).toBe(revisionBefore + 1);

				const pvcUidAfter = await getPvcUid(info.kubeConfigPath, STANDALONE_PVC_NAME);
				expect(pvcUidAfter, 'Expected standalone PVC to retain its UID across upgrade').toBe(
					pvcUidBefore,
				);

				const readyMainPodsAfter = await getReadyPodDetails(info.kubeConfigPath, MAIN_POD_SELECTOR);
				expect(readyMainPodsAfter, 'Expected one ready n8n-main pod after upgrade').toHaveLength(1);
				const podAfter = readyMainPodsAfter[0];
				expect(podAfter.uid, 'Expected helm upgrade to roll out a new n8n-main pod').not.toBe(
					podBefore.uid,
				);
				expect(
					podAfter.containers['n8n-main'],
					'Expected upgraded n8n-main container to run candidate image',
				).toBe(expectedTargetImage);
				expect(
					podAfter.containers['task-runner'],
					'Expected upgraded task-runner sidecar to match candidate image',
				).toBe(targetImages.runnersImage);
			});

			await test.step('Verify seeded workflow, credential, execution, and binary data persist after upgrade', async () => {
				const { version: versionAfter } = await probe.signIn({ expectExistingOwner: true });
				test.info().annotations.push({ type: 'version-after', description: versionAfter });

				const workflowAfter = await probe.readWorkflow(webhookWorkflowId);
				expect(
					workflowAfter,
					'Expected seeded webhook workflow to remain readable and active after upgrade',
				).toEqual({
					id: webhookWorkflowId,
					name: seededWebhookWorkflowName,
					active: true,
				});

				const binaryWorkflowAfter = await probe.readWorkflow(binary.workflowId);
				expect(
					binaryWorkflowAfter,
					'Expected seeded binary workflow to remain readable and active after upgrade',
				).toEqual({
					id: binary.workflowId,
					name: seededBinaryWorkflowName,
					active: true,
				});

				const credentialAfter = await probe.readCredentialWithData(credential.id);
				expect(credentialAfter.id, 'Expected seeded credential id to match after upgrade').toBe(
					credential.id,
				);
				expect(credentialAfter.name, 'Expected seeded credential name to match after upgrade').toBe(
					credential.name,
				);
				expect(credentialAfter.type, 'Expected seeded credential type to match after upgrade').toBe(
					'httpHeaderAuth',
				);
				expect(
					credentialAfter.data.name,
					'Expected seeded credential to remain readable and decrypt after upgrade',
				).toBe(credentialHeaderName);

				const webhookExecutionAfter = await probe.readExecutionById(preWebhookExecutionId);
				expect(webhookExecutionAfter.executionId).toBe(preWebhookExecutionId);
				expect(webhookExecutionAfter.workflowId).toBe(webhookWorkflowId);
				expect(webhookExecutionAfter.finished).toBe(true);
				expect(webhookExecutionAfter.status).toBe('success');

				const binaryExecutionAfter = await probe.readExecutionById(binaryExecutionId);
				expect(binaryExecutionAfter.executionId).toBe(binaryExecutionId);
				expect(binaryExecutionAfter.workflowId).toBe(binary.workflowId);
				expect(binaryExecutionAfter.finished).toBe(true);
				expect(binaryExecutionAfter.status).toBe('success');

				const downloadedAfter = await probe.downloadBinaryData(writtenBinaryId);
				expect(
					downloadedAfter,
					'Expected stored binary data on PVC to remain readable after upgrade',
				).toBe(binary.expectedExtracted);
			});

			await test.step('Verify seeded workflows and credential execute cleanly after upgrade', async () => {
				const postToken = nanoid(10);
				const postWebhookResponse = await probe.triggerWebhookAt(info.baseUrl, webhookPath, {
					headers: { [credentialHeaderName]: credentialSecretValue },
					query: { token: postToken },
				});
				expect(
					postWebhookResponse.ok,
					`Expected seeded webhook with persisted credential to succeed after upgrade, got ${postWebhookResponse.status}: ${postWebhookResponse.text}`,
				).toBe(true);
				expect(
					isRecord(postWebhookResponse.body) ? postWebhookResponse.body.echo : undefined,
					'Expected seeded webhook to echo post-upgrade token',
				).toBe(`helm:${postToken}`);

				const unauthenticatedResponse = await probe.triggerWebhookAt(info.baseUrl, webhookPath, {
					query: { token: postToken },
					retryNotFound: false,
				});
				expect(
					unauthenticatedResponse.status,
					`Expected seeded headerAuth credential to reject unauthenticated webhook call after upgrade, got ${unauthenticatedResponse.status}: ${unauthenticatedResponse.text}`,
				).toBe(403);

				const executionsAfter = await probe.readExecutions(webhookWorkflowId, 2);
				expect(executionsAfter).toHaveLength(2);
				expect(
					executionsAfter.some((entry) => entry.executionId !== preWebhookExecutionId),
					'Expected a new post-upgrade execution for the seeded webhook workflow',
				).toBe(true);

				const postBinaryPayload = `helm-post-upgrade-binary-${nanoid(10)}`;
				const postBinaryResponse = await probe.triggerWebhookAt(info.baseUrl, binary.webhookPath, {
					method: 'POST',
					headers: { 'content-type': 'application/octet-stream' },
					data: Buffer.from(postBinaryPayload),
				});
				expect(
					postBinaryResponse.ok,
					`Expected seeded binary workflow to execute cleanly after upgrade, got ${postBinaryResponse.status}: ${postBinaryResponse.text}`,
				).toBe(true);
				expect(
					isRecord(postBinaryResponse.body) ? postBinaryResponse.body.extracted : undefined,
					'Expected seeded binary workflow to round-trip new binary data after upgrade',
				).toBe(`${postBinaryPayload}:written`);
			});
		});
	},
);
