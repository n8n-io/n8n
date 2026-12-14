import { randomUUID } from 'node:crypto';

import { setContextModuleSettings } from '../../../config/intercepts';
import { expect, test } from '../../../fixtures/base';
import {
	INSTANCE_AI_CHAT_MODES_SETTINGS,
	createRunnableAgent,
} from './agent-builder-chat-modes-helpers';

test.use({
	capability: {
		env: {
			N8N_ENABLED_MODULES: 'agents,instance-ai',
			TEST_ISOLATION: 'agent-builder-chat-modes-matrix',
		},
	},
});

test.describe(
	'Agent builder chat modes',
	{ annotation: [{ type: 'owner', description: 'Agent' }] },
	() => {
		test('uses the wide chat layout with a separate Test dock in the Agents UI and leaves Assistant artifacts unchanged', async ({
			n8n,
			api,
		}) => {
			setContextModuleSettings(n8n.page.context(), INSTANCE_AI_CHAT_MODES_SETTINGS);
			const { project, agent, name } = await createRunnableAgent(api);
			await n8n.page.setViewportSize({ width: 1920, height: 1080 });
			await n8n.start.fromHome();
			const builder = n8n.agentBuilder;
			await builder.goto(project.id, agent.id);
			await expect(builder.getComposer('build')).toBeVisible();
			await expect
				.poll(async () => await builder.getConfigurationWidthRatio())
				.toBeCloseTo(0.35, 2);
			await builder.getHeaderTestButton().click();
			await expect(builder.getComposer('test')).toBeVisible();
			await expect(builder.getComposer('build')).toBeVisible();
			await builder.getHeaderTestButton().click();

			const threadId = randomUUID();
			await api.instanceAi.createAgentArtifactThread({
				threadId,
				projectId: project.id,
				agentId: agent.id,
				name,
			});
			await n8n.instanceAi.gotoThread(threadId);
			await expect(n8n.instanceAi.getComposer()).toBeVisible();
			await builder.getHeaderTestButton().click();
			await expect(builder.getComposer('test')).toBeVisible();
			await expect(n8n.instanceAi.getComposer()).toBeVisible();
		});
	},
);
