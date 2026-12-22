import type { SlackTenant } from 'n8n-containers/services/gym';
import type { IWorkflowBase } from 'n8n-workflow';
import { nanoid } from 'nanoid';

import { test as base } from './base';

export { expect } from './base';

export interface SlackFixture extends SlackTenant {
	withCredential: (workflow: Partial<IWorkflowBase>) => Partial<IWorkflowBase>;
}

export const test = base.extend<{ slack: SlackFixture }>({
	slack: async ({ services, api }, use) => {
		// The Send and Wait workflows target this channel by ID.
		await services.gym.withSlackTenant('C12345678', async (tenant) => {
			const { id, name } = await api.credentials.createCredential({
				name: `Slack ${nanoid()}`,
				type: 'slackApi',
				data: { accessToken: tenant.token },
			});
			try {
				await use({
					...tenant,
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
		});
	},
});
