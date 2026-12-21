import type { InstanceAiRichMessagesResponse } from '@n8n/api-types';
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
			TEST_ISOLATION: 'agent-builder-chat-modes-interactions',
		},
	},
});

test.describe(
	'Agent builder chat modes interactions',
	{ annotation: [{ type: 'owner', description: 'Agent' }] },
	() => {
		test('disables legacy Test buttons while the embedded Assistant is working', async ({
			n8n,
			api,
		}) => {
			setContextModuleSettings(n8n.page.context(), INSTANCE_AI_CHAT_MODES_SETTINGS);
			const { project, agent } = await createRunnableAgent(api);
			await n8n.page.setViewportSize({ width: 1920, height: 1080 });
			await n8n.start.fromHome();
			const builder = n8n.agentBuilder;
			const composer = builder.getComposer('build');
			await builder.goto(project.id, agent.id);
			await expect(composer).toBeVisible();
			await builder.openAssistantIfClosed();
			const response = Promise.withResolvers<undefined>();
			await n8n.page.route('**/rest/instance-ai/chat/*', async (route) => {
				await response.promise;
				await route.fulfill({ status: 400, json: { message: 'Test request finished' } });
			});
			try {
				const request = n8n.page.waitForRequest(
					(request) =>
						request.method() === 'POST' && request.url().includes('/rest/instance-ai/chat/'),
				);
				await composer.fill('Update the instructions');
				await composer.press('Enter');
				await request;
				for (const button of [builder.getHeaderTestButton(), builder.getTriggersTestButton()]) {
					await expect(button).toBeDisabled();
					await expect(button).toHaveAttribute('aria-disabled', 'true');
					await builder.hoverTestButtonWarning(button);
					await expect(builder.getPreviewWorkingWarning()).toBeVisible();
					await composer.hover();
					await expect(builder.getPreviewWorkingWarning()).toHaveCount(0);
					await button.focus();
					await expect(button).toBeFocused();
					await expect(builder.getPreviewWorkingWarning()).toBeVisible();
					await expect(button).toHaveAccessibleDescription(
						'Wait for the Assistant to finish working',
					);
					await button.press('Enter');
					await expect(builder.getPreviewDock()).toHaveAttribute('aria-hidden', 'true');
					await button.press('Space');
					await expect(builder.getPreviewDock()).toHaveAttribute('aria-hidden', 'true');
					await composer.focus();
					await expect(builder.getPreviewWorkingWarning()).toHaveCount(0);
				}
				await expect(builder.getPreviewDock()).toHaveAttribute('aria-hidden', 'true');
			} finally {
				response.resolve(undefined);
			}
			await expect(builder.getHeaderTestButton()).toBeEnabled();
			await expect(builder.getTriggersTestButton()).toBeEnabled();
			await builder.getHeaderTestButton().click();
			await expect(builder.getComposer('test')).toBeVisible();
		});

		test('switches to Test from Assistant preview links without page navigation', async ({
			n8n,
			api,
		}) => {
			setContextModuleSettings(n8n.page.context(), INSTANCE_AI_CHAT_MODES_SETTINGS);
			const { project, agent, name } = await createRunnableAgent(api);
			const threadId = randomUUID();
			await api.instanceAi.createAgentArtifactThread({
				threadId,
				projectId: project.id,
				agentId: agent.id,
				name,
			});
			const path = `/projects/${project.id}/agents/${agent.id}`;
			const messages: InstanceAiRichMessagesResponse = {
				threadId,
				projectId: project.id,
				nextEventId: 1,
				messages: [
					{
						id: randomUUID(),
						role: 'assistant',
						createdAt: new Date().toISOString(),
						content: `[Try legacy preview](${path}/preview)\n\n[Try current preview](${path}?openPreview=true)`,
						reasoning: '',
						isStreaming: false,
					},
				],
			};
			await n8n.page.route(`**/rest/instance-ai/threads/${threadId}/messages*`, async (route) => {
				await route.fulfill({ json: { data: messages } });
			});
			await n8n.start.fromHome();
			const builder = n8n.agentBuilder;
			let documentRequests = 0;
			n8n.page.on('request', (request) => {
				if (request.isNavigationRequest() && request.resourceType() === 'document') {
					documentRequests++;
				}
			});
			const composer = builder.getComposer('build');
			await builder.goto(project.id, agent.id);
			for (const label of ['Try legacy preview', 'Try current preview']) {
				await expect(builder.getPreviewLink(label)).toBeVisible();
				await composer.fill('Keep my Build draft');
				const url = n8n.page.url();
				documentRequests = 0;
				await builder.getPreviewLink(label).click();
				await expect(builder.getComposer('test')).toBeVisible();
				await expect(n8n.page).toHaveURL(url);
				expect(documentRequests).toBe(0);
				await builder.getCloseChatButton('test').click();
				await expect(composer).toHaveValue('Keep my Build draft');
			}
		});

		test('returns from Test links to Build without replacing a draft', async ({ n8n, api }) => {
			setContextModuleSettings(n8n.page.context(), INSTANCE_AI_CHAT_MODES_SETTINGS);
			const { project, agent, name } = await createRunnableAgent(api);
			const threadId = randomUUID();
			await api.instanceAi.createAgentArtifactThread({
				threadId,
				projectId: project.id,
				agentId: agent.id,
				name,
			});
			const request = 'Change your instructions to answer in German';
			const reply = '[Open Build](#agent-build) or [Edit with Assistant](#agent-edit)';
			const executionId = randomUUID();
			const agentPath = `**/rest/projects/${project.id}/agents/v2/${agent.id}`;
			// Test mode reads history only for a saved session. A new session has none.
			const now = new Date().toISOString();
			await n8n.page.route(`${agentPath}/threads*`, async (route) => {
				await route.fulfill({
					json: {
						data: {
							threads: [
								{
									id: randomUUID(),
									agentId: agent.id,
									agentName: name,
									parentThreadId: null,
									parentAgentId: null,
									projectId: project.id,
									taskId: null,
									sessionNumber: 1,
									title: null,
									emoji: null,
									totalPromptTokens: 0,
									totalCompletionTokens: 0,
									totalCost: 0,
									totalDuration: 0,
									createdAt: now,
									updatedAt: now,
									canContinueInPreview: true,
								},
							],
							nextCursor: null,
						},
					},
				});
			});
			await n8n.page.route(`${agentPath}/chat/*/messages*`, async (route) => {
				await route.fulfill({
					json: {
						data: {
							messages: [
								{
									id: 'request',
									role: 'user',
									executionId,
									content: [{ type: 'text', text: request }],
								},
								{
									id: 'reply',
									role: 'assistant',
									executionId,
									content: [{ type: 'text', text: reply }],
								},
							],
							openSuspensions: [],
							activeExecutionId: null,
						},
					},
				});
			});
			await n8n.start.fromHome();
			const builder = n8n.agentBuilder;
			const composer = builder.getComposer('build');
			await builder.goto(project.id, agent.id);
			await composer.fill('Keep my Build draft');
			await builder.getHeaderTestButton().click();
			await expect(builder.getPreviewLink('Open Build')).toBeVisible();
			let documentRequests = 0;
			let assistantRequests = 0;
			n8n.page.on('request', (outgoing) => {
				if (outgoing.isNavigationRequest() && outgoing.resourceType() === 'document')
					documentRequests++;
				if (outgoing.method() === 'POST' && outgoing.url().includes('/instance-ai/chat/'))
					assistantRequests++;
			});
			await builder.getPreviewLink('Open Build').click();
			await expect(composer).toHaveValue('Keep my Build draft');
			await builder.getHeaderTestButton().click();
			await builder.getPreviewLink('Edit with Assistant').click();
			await expect(builder.getComposer('test')).toBeVisible();
			await expect(composer).toHaveValue('Keep my Build draft');
			await composer.fill('');
			await builder.getPreviewLink('Edit with Assistant').click();
			await expect(composer).toBeVisible();
			await expect(composer).toHaveValue(new RegExp(request));
			expect(documentRequests).toBe(0);
			expect(assistantRequests).toBe(0);
		});

		test('preserves drafts and fits desktop and mobile layouts', async ({ n8n, api }) => {
			// This checks layout and draft routing. It does not send model requests.
			setContextModuleSettings(n8n.page.context(), INSTANCE_AI_CHAT_MODES_SETTINGS);
			const { project, agent } = await createRunnableAgent(api);
			await n8n.page.setViewportSize({ width: 1440, height: 900 });
			await n8n.start.fromHome();
			await n8n.sideBar.expand();
			await n8n.agentBuilder.goto(project.id, agent.id);
			const builder = n8n.agentBuilder;
			await expect(builder.getComposer('build')).toBeVisible();
			await expect(builder.getOpenFullAssistantButton()).toBeHidden();
			await expect
				.poll(async () => await builder.getConfigurationWidthRatio())
				.toBeCloseTo(0.35, 3);
			for (const width of [1280, 1920, 2560]) {
				await n8n.page.setViewportSize({ width, height: 900 });
				await expect
					.poll(async () => await builder.getConfigurationWidthRatio())
					.toBeCloseTo(0.35, 3);
			}
			await n8n.page.setViewportSize({ width: 1440, height: 900 });
			await expect(builder.getBuildAgentAttachment()).toBeVisible();
			await builder.getComposer('build').fill('Add a project knowledge tool');
			await builder.resizeConfiguration(600);
			// The resize wrapper excludes the one-pixel divider border.
			await expect
				.poll(async () =>
					Math.abs(((await builder.getConfiguration().boundingBox())?.width ?? 0) - 600),
				)
				.toBeLessThanOrEqual(1);
			const resizedRatio = await builder.getConfigurationWidthRatio();
			await n8n.page.setViewportSize({ width: 1920, height: 900 });
			// Tolerate sub-pixel rounding of the panel width after the resize (about 1px in 1000).
			await expect
				.poll(async () => await builder.getConfigurationWidthRatio())
				.toBeCloseTo(resizedRatio, 2);
			await n8n.page.setViewportSize({ width: 1100, height: 900 });
			await builder.getChatResizeHandle().dblclick();
			await expect
				.poll(async () => (await builder.getConfiguration().boundingBox())?.width)
				.toBe(360);
			await n8n.page.setViewportSize({ width: 1440, height: 900 });
			await expect
				.poll(async () => await builder.getConfigurationWidthRatio())
				.toBeCloseTo(0.35, 3);

			for (const colorScheme of ['light', 'dark'] as const) {
				await n8n.page.emulateMedia({ colorScheme });
				for (const width of [860, 375, 320]) {
					await n8n.page.setViewportSize({ width, height: 667 });
					await expect(builder.getConfiguration()).toBeHidden();
					await expect
						.poll(async () => (await builder.getLayout().boundingBox())?.width)
						.toBe(width);
					await expect(builder.getComposer('build')).toBeVisible();
					await builder.getCloseChatButton('build').click();
					await expect(builder.getConfiguration()).toBeVisible();
					await expect(builder.getComposer('build')).toBeHidden();
					await expect(builder.getOpenChatButton()).toBeFocused();
					await expect
						.poll(async () => (await builder.getConfiguration().boundingBox())?.width)
						.toBe(width);
					await builder.getOpenChatButton().click();
					await expect(builder.getComposer('build')).toHaveValue('Add a project knowledge tool');
				}
			}
			await n8n.page.setViewportSize({ width: 1440, height: 900 });
			await expect(builder.getConfiguration()).toBeVisible();
			await expect
				.poll(async () => await builder.getConfigurationWidthRatio())
				.toBeCloseTo(0.35, 3);
<<<<<<< HEAD
			await expect(builder.getComposer('build')).toHaveValue('Add a project knowledge tool');
			await expect(builder.getCloseChatButton('build')).toBeHidden();
=======
			await expect
				.poll(async () => await builder.getBuildDraft())
				.toBe('Add a project knowledge tool');
			await expect(builder.getCloseChatButton('build')).toBeVisible();
			await builder.getCloseChatButton('build').click();
			await expect(builder.getComposer('build')).toBeHidden();
			await builder.openAssistantIfClosed();
			await expect(builder.getComposer('build')).toBeVisible();
			await expect.poll(async () => await builder.getBuildDraft()).toBe('');
>>>>>>> 7539967f8 (test(editor): Update Agent Builder desktop chat close assertion (#48070))
		});
	},
);
