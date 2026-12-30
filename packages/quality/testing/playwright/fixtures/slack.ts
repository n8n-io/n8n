import type { SlackBlock } from 'n8n-containers/services/gym';
import type { IWorkflowBase } from 'n8n-workflow';
import { customAlphabet, nanoid } from 'nanoid';

import { test as base, expect } from './base';

const channelSuffix = customAlphabet('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', 10);

export interface SlackFixture {
	withCredential(workflow: Partial<IWorkflowBase>): Partial<IWorkflowBase>;
	deliveredBlocks(expectedMessage: string): Promise<SlackBlock[]>;
}

export const test = base.extend<{ slack: SlackFixture }>({
	slack: async ({ api, services }, use) => {
		const { slack } = services.gym;
		const channelId = 'C' + channelSuffix();
		await slack.createChannel(channelId);
		const { id, name } = await api.credentials.createCredential({
			name: `Slack ${nanoid()}`,
			type: 'slackApi',
			data: { accessToken: slack.token },
		});
		async function deliveredBlocks(expectedMessage: string) {
			const messages = await slack.getMessages(channelId);
			expect(messages).toHaveLength(1);
			const { blocks } = messages[0];
			expect(blocks).toContainEqual(
				expect.objectContaining({ text: expect.objectContaining({ text: expectedMessage }) }),
			);
			return blocks;
		}

		await use({
			withCredential(workflow) {
				const node = workflow.nodes?.find((entry) => entry.name === 'Slack');
				if (!node) throw new Error('Expected a Slack node in the workflow');
				node.parameters.channelId = { __rl: true, mode: 'id', value: channelId };
				node.credentials = { slackApi: { id, name } };
				return workflow;
			},
			deliveredBlocks,
		});
		await api.credentials.deleteCredential(id);
	},
});

export { expect };
