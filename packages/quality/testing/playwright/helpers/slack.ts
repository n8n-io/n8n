import type { SlackHelper } from 'n8n-containers/services/gym';
import type { IWorkflowBase } from 'n8n-workflow';
import { customAlphabet, nanoid } from 'nanoid';

import type { ApiHelpers } from '../services/api-helper';

const channelSuffix = customAlphabet('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', 10);

export async function setupSlack(api: ApiHelpers, slack: SlackHelper) {
	const channelId = 'C' + channelSuffix();
	const after = await slack.createChannel(channelId, 'test-' + channelId.toLowerCase());
	const { id, name } = await api.credentials.createCredential({
		name: `Slack ${nanoid()}`,
		type: 'slackApi',
		data: { accessToken: slack.token },
	});

	return {
		deliveredBlocks: async () => await slack.deliveredBlocks(channelId, after),
		withCredential(workflow: Partial<IWorkflowBase>) {
			for (const node of workflow.nodes ?? []) {
				if (node.type === 'n8n-nodes-base.slack' || node.type === 'n8n-nodes-base.slackHitlTool') {
					node.parameters.channelId = { __rl: true, mode: 'id', value: channelId };
					node.credentials = { ...node.credentials, slackApi: { id, name } };
				}
			}
			return workflow;
		},
	};
}
