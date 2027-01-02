import { test, expect } from '../../../fixtures/base';

test.describe(
	'AI-812-partial-execs-broken-when-using-chat-trigger',
	{
		annotation: [{ type: 'owner', description: 'Agent' }],
	},
	() => {
		test.beforeEach(async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('Test_chat_partial_execution.json');
			await n8n.notifications.quickCloseAll();
			await n8n.canvas.clickZoomToFitButton();
			await n8n.canvas.deselectAll();
		});

		// TODO(CET-309): engine v2 does not run the chat trigger yet.
		test('should do partial and full executions when using chat trigger @engine:v2-pending', async ({
			n8n,
		}) => {
			const { logsPanel } = n8n.canvas;

			const expectReply = async (message: string, reply: string, messageCount: number) => {
				await expect(logsPanel.getManualChatInput()).toBeVisible();
				await logsPanel.sendManualChatMessage(message);

				await expect(logsPanel.getManualChatMessages()).toHaveCount(messageCount);
				await expect(logsPanel.getManualChatMessages().nth(messageCount - 2)).toContainText(
					message,
				);
				await expect(logsPanel.getManualChatMessages().last()).toContainText(
					`${reply} with chatInput: ${message}`,
				);
			};

			const expectFullExecution = async () => {
				await n8n.notifications.quickCloseAll();
				await logsPanel.clearExecutionData();
				await expectReply('Test Full Execution', 'Set 3', 4);
			};

			await test.step('should do partial execution when clicking NDV execute node', async () => {
				await n8n.canvas.openNode('Edit Fields1');
				await n8n.ndv.execute();
				await expectReply('Test Partial Execution', 'Set 2', 2);
				await expectFullExecution();
			});

			await logsPanel.clearExecutionData();
			await logsPanel.refreshSession();
			await expect(logsPanel.getManualChatMessages()).toHaveCount(0);
			// The chat opens again when the next partial execution is ready for a message.
			await n8n.canvas.closeManualChatModal();
			await expect(logsPanel.getManualChatInput()).toBeHidden();

			await test.step('should do partial execution when using context-menu execute node', async () => {
				// Workaround to prevent the context menu be blocked by the tabbar
				await n8n.canvas.dragNodeToRelativePosition('Edit Fields', 0, -100);
				await n8n.canvas.executeNodeFromContextMenu('Edit Fields');
				await expectReply('Test Partial Execution', 'Set 1', 2);
				await expectFullExecution();
			});
		});
	},
);
