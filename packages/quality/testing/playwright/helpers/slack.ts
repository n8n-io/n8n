import type { SlackHelper } from 'n8n-containers/services/gym';
import type { IWorkflowBase } from 'n8n-workflow';
import { nanoid } from 'nanoid';

import type { ApiHelpers } from '../services/api-helper';

export async function setupSlack(api: ApiHelpers, slack: SlackHelper) {
	// The Send and Wait workflows target this channel by ID.
	const channelId = 'C12345678';

	await slack.createChannel(channelId, 'test-channel');
	const { id, name } = await api.credentials.createCredential({
		name: `Slack ${nanoid()}`,
		type: 'slackApi',
		data: { accessToken: slack.token },
	});

	return {
		async [Symbol.asyncDispose]() {
			await api.credentials.deleteCredential(id);
		},
		deliveredBlocks: async () => await slack.deliveredBlocks(channelId),
		withCredential(workflow: Partial<IWorkflowBase>) {
			for (const node of workflow.nodes ?? []) {
				if (node.type === 'n8n-nodes-base.slack' || node.type === 'n8n-nodes-base.slackHitlTool') {
					node.credentials = { ...node.credentials, slackApi: { id, name } };
				}
			}
			return workflow;
		},
	};
}
