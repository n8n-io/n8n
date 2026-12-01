import { generateWorkflowCode } from './index';
import { parseWorkflowCodeToBuilder } from './parse-workflow-code';
import type { WorkflowJSON } from '../types/base';

/**
 * The n8n Assistant edits a workflow as generated code and rebuilds it with `toJSON()`.
 * A node that has `webhooks` and no `webhookId` gets a new random ID on save, so the
 * round trip must keep each saved `webhookId`. Otherwise the external service still
 * calls the old URL and the trigger stops without an error.
 */
describe('webhookId round trip', () => {
	const savedWorkflow: WorkflowJSON = {
		id: 'wf-1',
		name: 'Slack Bot',
		nodes: [
			{
				id: 'node-slack-trigger',
				name: 'Slack Trigger',
				type: 'n8n-nodes-base.slackTrigger',
				typeVersion: 1,
				position: [0, 0],
				parameters: { trigger: ['app_mention'] },
				webhookId: 'saved-slack-trigger-webhook',
			},
			{
				id: 'node-slack-reply',
				name: 'Reply in Slack',
				type: 'n8n-nodes-base.slack',
				typeVersion: 2.3,
				position: [220, 0],
				parameters: { text: 'Hello' },
				webhookId: 'saved-slack-reply-webhook',
			},
			{
				id: 'node-webhook',
				name: 'Webhook',
				type: 'n8n-nodes-base.webhook',
				typeVersion: 2,
				position: [0, 200],
				parameters: { path: 'incoming' },
				webhookId: 'saved-webhook-webhook',
			},
		],
		connections: {
			'Slack Trigger': { main: [[{ node: 'Reply in Slack', type: 'main', index: 0 }]] },
		},
	};

	function roundTrip(workflow: WorkflowJSON): WorkflowJSON {
		const code = generateWorkflowCode({ workflow, includeNodeIds: true });
		return parseWorkflowCodeToBuilder(code).toJSON();
	}

	function webhookIdsByName(workflow: WorkflowJSON): Record<string, string | undefined> {
		return Object.fromEntries(workflow.nodes.map((node) => [node.name, node.webhookId]));
	}

	it('should keep the webhookId of every node that had one', () => {
		expect(webhookIdsByName(roundTrip(savedWorkflow))).toEqual({
			'Slack Trigger': 'saved-slack-trigger-webhook',
			'Reply in Slack': 'saved-slack-reply-webhook',
			Webhook: 'saved-webhook-webhook',
		});
	});

	it('should not add a webhookId to a node outside the webhook node types', () => {
		const withoutIds: WorkflowJSON = {
			...savedWorkflow,
			nodes: savedWorkflow.nodes.map(({ webhookId: _webhookId, ...node }) => node),
		};

		const ids = webhookIdsByName(roundTrip(withoutIds));

		expect(ids['Slack Trigger']).toBeUndefined();
		expect(ids['Reply in Slack']).toBeUndefined();
		expect(ids.Webhook).toEqual(expect.any(String));
	});
});
