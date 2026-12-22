import { isRecord } from '@n8n/utils/is-record';
import { expect, test } from '@playwright/test';

import {
	createHelmS3Client,
	extractBinaryDataId,
	getPodsBySelector,
	withHelmProfile,
} from './helm-probe';

test(
	'S3 profile shares binary files across webhook processor, worker, and main pods via LocalStack S3',
	{
		tag: '@cell:HLM-07',
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	async () => {
		await withHelmProfile('s3', async ({ info, probe }) => {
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
			const localstackPods = await getPodsBySelector(info.kubeConfigPath, 'app=localstack');

			expect(mainPods, 'Expected two n8n-main pods in S3 profile').toHaveLength(2);
			expect(workerPods, 'Expected one n8n-worker pod in S3 profile').toHaveLength(1);
			expect(webhookPods, 'Expected one n8n-webhook-processor pod in S3 profile').toHaveLength(1);
			expect(localstackPods, 'Expected one LocalStack pod inside K3s').toHaveLength(1);
			expect(info.webhookUrl, 'Expected exposed webhook processor URL').toBeTruthy();
			expect(info.s3, 'Expected LocalStack S3 endpoint and bucket info').toBeDefined();

			const webhookUrl = info.webhookUrl ?? '';
			const s3Info = info.s3!;
			const { workflowId, webhookPath, payload, expectedExtracted } =
				await probe.createBinaryRoundTripWorkflow();

			await test.step('Upload binary via webhook processor and round-trip on worker', async () => {
				const response = await probe.triggerWebhookAt(webhookUrl, webhookPath, {
					method: 'POST',
					headers: { 'content-type': 'application/octet-stream' },
					data: Buffer.from(payload),
				});
				expect(
					response.ok,
					`Expected binary webhook to succeed, got ${response.status}: ${response.text}`,
				).toBe(true);
				expect(
					isRecord(response.body) ? response.body.extracted : undefined,
					'Expected worker pod to read uploaded binary from S3, transform, write, and read back',
				).toBe(expectedExtracted);
			});

			await test.step('Read worker-written binary through main pod and verify objects in LocalStack S3', async () => {
				const [execution] = await probe.readExecutions(workflowId, 1);
				const { executionId, runData } = execution;

				const binaryDataId = extractBinaryDataId(runData, 'Convert to File', 'written');
				expect(
					binaryDataId.startsWith('s3:'),
					`Expected binary data ID to use s3 mode, got "${binaryDataId}"`,
				).toBe(true);

				const downloadedFromMain = await probe.downloadBinaryData(binaryDataId);
				expect(
					downloadedFromMain,
					'Expected main pod to read the same worker-written binary file from S3',
				).toBe(expectedExtracted);

				const workflowPrefix = `workflows/${workflowId}/executions/`;
				const executionPrefix = `${workflowPrefix}${executionId}/binary_data/`;
				const s3Client = createHelmS3Client(s3Info);
				try {
					const objects = await s3Client.listObjects(s3Info.bucket, workflowPrefix);
					expect(
						objects.length,
						`Expected binary objects under "${workflowPrefix}" in LocalStack S3 bucket "${s3Info.bucket}"`,
					).toBeGreaterThan(0);

					expect(
						objects.some((object) => object.key.startsWith(executionPrefix)),
						`Expected S3 objects under "${executionPrefix}", got: ${objects.map((object) => object.key).join(', ')}`,
					).toBe(true);

					const storedPayloads = await Promise.all(
						objects.map(async (object) => await s3Client.getObjectText(s3Info.bucket, object.key)),
					);
					expect(
						storedPayloads,
						`Expected uploaded binary payload "${payload}" in LocalStack S3 bucket "${s3Info.bucket}"`,
					).toContain(payload);
					expect(
						storedPayloads,
						`Expected worker-written binary payload "${expectedExtracted}" in LocalStack S3 bucket "${s3Info.bucket}"`,
					).toContain(expectedExtracted);
				} finally {
					s3Client.destroy();
				}
			});
		});
	},
);
