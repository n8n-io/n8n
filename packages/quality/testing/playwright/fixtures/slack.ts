import type { SlackHelper } from 'n8n-containers/services/gym';
import type { IWorkflowBase } from 'n8n-workflow';
import { nanoid } from 'nanoid';

import { test as base } from './gym';

export { expect } from './gym';

export interface SlackFixture extends SlackHelper {
	channelId: string;
	getMessages: (channelId?: string) => ReturnType<SlackHelper['getMessages']>;
	deliveredBlocks: () => ReturnType<SlackHelper['deliveredBlocks']>;
	withCredential: (workflow: Partial<IWorkflowBase>) => Partial<IWorkflowBase>;
}

export const test = base.extend<{ slack: SlackFixture }>({
	slack: async ({ gym, api }, use) => {
		// The Send and Wait workflows target this channel by ID.
		const channelId = 'C12345678';
		const { slack } = gym;
		await slack.createChannel(channelId, 'test-channel');
		const { id, name } = await api.credentials.createCredential({
			name: `Slack ${nanoid()}`,
			type: 'slackApi',
			data: { accessToken: slack.token },
		});
		try {
			await use({
				...slack,
				channelId,
				getMessages: async (id = channelId) => await slack.getMessages(id),
				deliveredBlocks: async () => await slack.deliveredBlocks(channelId),
				withCredential(workflow) {
					for (const node of workflow.nodes ?? []) {
						if (
							node.type === 'n8n-nodes-base.slack' ||
							node.type === 'n8n-nodes-base.slackHitlTool'
						) {
							node.credentials = { ...node.credentials, slackApi: { id, name } };
						}
					}
					return workflow;
				},
			});
		} finally {
			await api.credentials.deleteCredential(id);
		}
	},
});
