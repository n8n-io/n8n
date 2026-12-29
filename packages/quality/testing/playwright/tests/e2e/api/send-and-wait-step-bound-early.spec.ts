import type { SlackBlock } from 'n8n-containers/services/gym';
import { nanoid } from 'nanoid';

import { test, expect } from '../../../fixtures/base';
import {
	approvedAfterResume,
	buttonPaths,
	request,
	WORKFLOW_FILE,
} from '../../../helpers/send-and-wait-step-bound';

// Only MockServer exposes the outgoing request before it confirms delivery.
test.use({ capability: 'proxy' });
test.describe(
	'Send and wait resume links',
	{ annotation: [{ type: 'owner', description: 'Core Execution' }] },
	() => {
		test('should hold a link that arrives before Slack confirms the message, then resume @engine:v2-only', async ({
			api,
			services,
		}) => {
			// Passes only while DEFAULT_RESUME_HOLD in @n8n/engine (about 1 s) outlasts this delay.
			const { proxy } = services;
			await proxy.clearAllExpectations();
			await proxy.createExpectation({
				httpRequest: { method: 'POST', path: '/api/chat.postMessage' },
				httpResponse: {
					statusCode: 200,
					headers: { 'Content-Type': ['application/json'] },
					body: JSON.stringify({ ok: true, channel: 'C12345678', ts: '1234567890.123456' }),
					delay: { timeUnit: 'MILLISECONDS', value: 600 },
				},
			});
			const credential = await api.credentials.createCredential({
				name: `Slack ${nanoid()}`,
				type: 'slackApi',
				data: { accessToken: 'xoxb-fake-token-for-testing' },
			});
			try {
				const { workflowId } = await api.workflows.importWorkflowFromFile(WORKFLOW_FILE, {
					transform: (workflow) => {
						const slack = workflow.nodes?.find((node) => node.name === 'Slack');
						slack!.credentials = { slackApi: { id: credential.id, name: credential.name } };
						return workflow;
					},
				});
				const { executionId } = await api.workflows.runManually(workflowId, 'Manual');
				let blocks: SlackBlock[] = [];
				await expect
					.poll(
						async () => {
							const [message] = await proxy.getReceivedRequests('/api/chat.postMessage');
							blocks = (message?.body as { blocks?: SlackBlock[] } | undefined)?.blocks ?? [];
							return blocks.some((b) => b.elements?.some((e) => e.url));
						},
						{ intervals: [50] },
					)
					.toBe(true);
				const { approvePath } = buttonPaths(blocks);
				expect((await api.workflows.getExecution(executionId)).status).toBe('running');

				expect(await request(api, approvePath)).toBe(200);
				expect(await approvedAfterResume(api, executionId)).toBe(true);
			} finally {
				await api.credentials.deleteCredential(credential.id);
			}
		});
	},
);
