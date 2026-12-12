import { randomUUID } from 'node:crypto';

import { setContextModuleSettings } from '../../../config/intercepts';
import { expect, test } from '../../../fixtures/base';
import {
	AGENT_BUILDER_CHAT_MODES_STORAGE,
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

test.beforeEach(async ({ setupRequirements }) => {
	await setupRequirements({
		storage: AGENT_BUILDER_CHAT_MODES_STORAGE,
	});
});

test.describe(
	'Agent builder chat modes',
	{ annotation: [{ type: 'owner', description: 'Agent' }] },
	() => {
		for (const [cohort, width, toggle, wide, inline] of [
			['outside', 'wide', 'toggle-wide', false, false],
			['chat-width', 'control', 'toggle-wide', false, false],
			['chat-width', 'wide', 'toggle-wide', true, false],
			['test-toggle', 'wide', 'control', false, false],
			['test-toggle', 'wide', 'toggle-current', false, true],
			['test-toggle', 'wide', 'toggle-wide', true, true],
		] as const) {
			test(`applies ${cohort} / ${width} / ${toggle} in the Agents UI`, async ({ n8n, api }) => {
				setContextModuleSettings(n8n.page.context(), INSTANCE_AI_CHAT_MODES_SETTINGS);
				const { project, agent, name } = await createRunnableAgent(api);
				await n8n.page.setViewportSize({ width: 1920, height: 1080 });
				await n8n.start.fromHome();
				const builder = n8n.agentBuilder;
				await builder.goto(project.id, agent.id);
				await expect(builder.getComposer('build')).toBeVisible();
				await builder.setExperiment(cohort, width, toggle);
				await builder.openAssistantIfClosed();
				await expect
					.poll(async () => await builder.getConfigurationWidthRatio())
					.toBeCloseTo(wide ? 0.35 : 0.7, 2);
				await expect(builder.getModeButton('test')).toHaveCount(inline ? 1 : 0);
				await (inline ? builder.getModeButton('test') : builder.getHeaderTestButton()).click();
				await expect(builder.getComposer('test')).toBeVisible();
				await expect(builder.getComposer('build')).toBeVisible({ visible: !inline });
				await (inline ? builder.getModeButton('build') : builder.getHeaderTestButton()).click();

				const threadId = randomUUID();
				await api.instanceAi.createAgentArtifactThread({
					threadId,
					projectId: project.id,
					agentId: agent.id,
					name,
				});
				await n8n.instanceAi.gotoThread(threadId);
				await expect(n8n.instanceAi.getComposer()).toBeVisible();
				await expect(builder.getModeButton('test')).toHaveCount(0);
				await builder.getHeaderTestButton().click();
				await expect(builder.getComposer('test')).toBeVisible();
				await expect(n8n.instanceAi.getComposer()).toBeVisible();
			});
		}
	},
);
