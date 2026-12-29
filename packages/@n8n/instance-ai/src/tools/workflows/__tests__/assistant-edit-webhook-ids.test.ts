import { createWorkflowToolRouter } from '../../__tests__/workflow-tools-test-utils';
import { parseWorkflowCodeToBuilder, type WorkflowJSON } from '@n8n/workflow-sdk';
import { NodeHelpers, type INodeTypeDescription } from 'n8n-workflow';

import { executeTool } from '../../../__tests__/tool-test-utils';
import type { InstanceAiContext } from '../../../types';
import { prepareWorkflowForSave } from '../prepare-workflow-for-save';

/**
 * An Assistant edit is a round trip: get-as-code gives the agent code, the sandbox
 * rebuilds it with `toJSON()`, and the save pipeline prepares the result. On save, n8n
 * gives a new `webhookId` to each node that has webhooks and no `webhookId`. A Slack
 * Trigger with a new `webhookId` has a new URL that Slack does not know, so each saved
 * `webhookId` must survive the round trip.
 */
const SAVED_WORKFLOW: WorkflowJSON = {
	id: 'wf-1',
	name: 'Slack Bot',
	nodes: [
		{
			id: 'saved-slack-trigger',
			name: 'Slack Trigger',
			type: 'n8n-nodes-base.slackTrigger',
			typeVersion: 1,
			position: [0, 0],
			parameters: { trigger: ['app_mention'] },
			webhookId: 'slack-trigger-webhook',
		},
		{
			id: 'saved-slack-reply',
			name: 'Reply in Slack',
			type: 'n8n-nodes-base.slack',
			typeVersion: 2.3,
			position: [220, 0],
			parameters: { text: 'Hello' },
			webhookId: 'slack-reply-webhook',
		},
		{
			id: 'saved-webhook',
			name: 'Webhook',
			type: 'n8n-nodes-base.webhook',
			typeVersion: 2,
			position: [0, 200],
			parameters: { path: 'incoming' },
			webhookId: 'webhook-webhook',
		},
	],
	connections: {
		'Slack Trigger': { main: [[{ node: 'Reply in Slack', type: 'main', index: 0 }]] },
	},
};

const SAVED_WEBHOOK_IDS = SAVED_WORKFLOW.nodes.map((node) => node.webhookId);

function createContext(): InstanceAiContext {
	return {
		userId: 'user-1',
		workflowService: {
			getAsWorkflowJSON: vi.fn().mockResolvedValue(structuredClone(SAVED_WORKFLOW)),
		},
		permissions: {},
	} as unknown as InstanceAiContext;
}

async function getAsCode(context: InstanceAiContext): Promise<string> {
	const tool = createWorkflowToolRouter(context);
	// A versionId keeps this a historical read, which skips the source-file binding refresh.
	const result = await executeTool<{ code: string; error?: string }>(
		tool,
		{ action: 'get-as-code', workflowId: 'wf-1', versionId: 'v1' },
		{} as never,
	);
	expect(result.error).toBeUndefined();
	return result.code;
}

/** Every node type in these tests declares webhooks, as the real Slack and Webhook nodes do. */
const DECLARES_WEBHOOKS = {
	webhooks: [{ name: 'default', httpMethod: 'POST', path: 'webhook' }],
} as Pick<INodeTypeDescription, 'webhooks'>;

/**
 * Rebuild the code the way the sandbox does, run the save preparation, then the step
 * the workflow service runs on save: a node with webhooks and no webhookId gets a new one.
 */
async function rebuildAndSave(context: InstanceAiContext, code: string): Promise<WorkflowJSON> {
	// The SDK parser rejects imports. The sandbox compiles real TypeScript, so they are fine there.
	const body = code.replace(/^import\s[^\n]*\n+/gm, '');
	const json = parseWorkflowCodeToBuilder(body).toJSON();
	await prepareWorkflowForSave(json, 'wf-1', context);
	for (const node of json.nodes) NodeHelpers.resolveNodeWebhookId(node, DECLARES_WEBHOOKS);
	return json;
}

function webhookIdOf(workflow: WorkflowJSON, name: string): string | undefined {
	return workflow.nodes.find((node) => node.name === name)?.webhookId;
}

const withoutWebhookIds = (code: string) => code.replace(/\s*webhookId: '[^']*',?/g, '');

describe('Assistant edit keeps webhook IDs', () => {
	it('should keep the webhookId of every node when the code is rebuilt unchanged', async () => {
		const context = createContext();

		const saved = await rebuildAndSave(context, await getAsCode(context));

		expect(webhookIdOf(saved, 'Slack Trigger')).toBe('slack-trigger-webhook');
		expect(webhookIdOf(saved, 'Reply in Slack')).toBe('slack-reply-webhook');
		expect(webhookIdOf(saved, 'Webhook')).toBe('webhook-webhook');
	});

	it('should restore a webhookId the code dropped, matched by type and name', async () => {
		const context = createContext();
		const code = withoutWebhookIds(await getAsCode(context));
		expect(code).not.toContain('slack-trigger-webhook');

		const saved = await rebuildAndSave(context, code);

		expect(webhookIdOf(saved, 'Slack Trigger')).toBe('slack-trigger-webhook');
		expect(webhookIdOf(saved, 'Reply in Slack')).toBe('slack-reply-webhook');
		// The SDK creates a new ID for a Webhook node at toJSON(). The saved one must still win.
		expect(webhookIdOf(saved, 'Webhook')).toBe('webhook-webhook');
	});

	it('should restore the webhookId of a renamed node through its node ID', async () => {
		const context = createContext();
		const code = withoutWebhookIds(await getAsCode(context)).replace(
			/'Slack Trigger'/g,
			"'Slack Mentions'",
		);

		const saved = await rebuildAndSave(context, code);

		expect(webhookIdOf(saved, 'Slack Mentions')).toBe('slack-trigger-webhook');
	});

	it('should not give a saved webhookId to a newly added node that takes an old name', async () => {
		const context = createContext();
		// Rename the saved trigger, then add a new trigger under the old name.
		const renamed = withoutWebhookIds(await getAsCode(context)).replace(
			/'Slack Trigger'/g,
			"'Slack Mentions'",
		);
		const declaration =
			"const added = trigger({ type: 'n8n-nodes-base.slackTrigger', version: 1, config: { name: 'Slack Trigger', parameters: { trigger: ['message'] } } });\n\n";
		const code = `${renamed.replace('const wf = workflow(', `${declaration}const wf = workflow(`).trimEnd()}\n  .add(added)\n`;

		const saved = await rebuildAndSave(context, code);

		expect(webhookIdOf(saved, 'Slack Mentions')).toBe('slack-trigger-webhook');
		// The new trigger gets a webhookId of its own on save, not a saved one.
		const addedWebhookId = webhookIdOf(saved, 'Slack Trigger');
		expect(addedWebhookId).toEqual(expect.any(String));
		expect(SAVED_WEBHOOK_IDS).not.toContain(addedWebhookId);
	});

	it('should give a copied node its own webhookId, not the one of the node it copies', async () => {
		const context = createContext();
		// The agent copies two saved declarations, with their webhookId lines, under new names.
		const declarations =
			"const replyCopy = node({ type: 'n8n-nodes-base.slack', version: 2.3, config: { name: 'Second Reply', parameters: { text: 'Hi' }, webhookId: 'slack-reply-webhook' } });\n" +
			"const webhookCopy = trigger({ type: 'n8n-nodes-base.webhook', version: 2, config: { name: 'Webhook Copy', parameters: { path: 'other' }, webhookId: 'webhook-webhook' } });\n\n";
		const original = await getAsCode(context);
		const code = `${original.replace('const wf = workflow(', `${declarations}const wf = workflow(`).trimEnd()}\n  .add(replyCopy)\n  .add(webhookCopy)\n`;

		const saved = await rebuildAndSave(context, code);

		expect(webhookIdOf(saved, 'Reply in Slack')).toBe('slack-reply-webhook');
		expect(webhookIdOf(saved, 'Webhook')).toBe('webhook-webhook');
		for (const copy of ['Second Reply', 'Webhook Copy']) {
			expect(webhookIdOf(saved, copy)).toEqual(expect.any(String));
			expect(SAVED_WEBHOOK_IDS).not.toContain(webhookIdOf(saved, copy));
		}
	});
});
