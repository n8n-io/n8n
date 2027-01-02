import { test, expect, executionLogsTestConfig } from './fixtures';

test.use(executionLogsTestConfig);

test.describe(
	'Logs of an AI workflow',
	{
		annotation: [{ type: 'owner', description: 'Core Execution' }],
	},
	() => {
		test('should show input and output data in the selected display mode', async ({
			n8n,
			anthropicCredential,
			setupRequirements,
		}) => {
			await setupRequirements({ workflow: 'Workflow_ai_agent.json' });

			await n8n.canvas.clickZoomToFitButton();
			await n8n.canvas.openNode('E2E Chat Model');
			await expect(n8n.ndv.getCredentialSelect()).toHaveValue(anthropicCredential.name);
			await n8n.ndv.close();
			await n8n.canvas.logsPanel.open();
			await n8n.canvas.logsPanel.sendManualChatMessage('Hi!');
			await expect(n8n.canvas.logsPanel.getManualChatMessages().nth(0)).toContainText('Hi!');
			await expect(n8n.canvas.logsPanel.getManualChatMessages().nth(1)).toContainText('Hello');
			await expect(n8n.canvas.logsPanel.getLogEntries().nth(2)).toHaveText('E2E Chat Model');

			await expect(n8n.canvas.logsPanel.outputPanel.get()).toContainText('Hello');
			await n8n.canvas.logsPanel.outputPanel.switchDisplayMode('table');
			await expect(n8n.canvas.logsPanel.outputPanel.getTbodyCell(0, 0)).toContainText('text:Hello');
			await expect(n8n.canvas.logsPanel.outputPanel.getTbodyCell(0, 1)).toContainText(
				/completionTokens:\d+promptTokens:\d+totalTokens:\d+/,
			);
			await n8n.canvas.logsPanel.outputPanel.switchDisplayMode('schema');
			await expect(n8n.canvas.logsPanel.outputPanel.get()).toContainText('generations[0]');
			await expect(n8n.canvas.logsPanel.outputPanel.get()).toContainText('Hello');
			await n8n.canvas.logsPanel.outputPanel.switchDisplayMode('json');
			await expect(n8n.canvas.logsPanel.outputPanel.get()).toContainText(
				/\[\s*{\s*"response":\s*{\s*"generations":\s*\[/,
			);

			await expect(n8n.canvas.logsPanel.inputPanel.get()).toContainText('Human: Hi!');
			await n8n.canvas.logsPanel.inputPanel.switchDisplayMode('table');
			await expect(n8n.canvas.logsPanel.inputPanel.getTbodyCell(0, 0)).toContainText(
				'0:Human: Hi!',
			);
			await n8n.canvas.logsPanel.inputPanel.switchDisplayMode('schema');
			await expect(n8n.canvas.logsPanel.inputPanel.get()).toContainText('messages[0]');
			await expect(n8n.canvas.logsPanel.inputPanel.get()).toContainText('Human: Hi!');
			await n8n.canvas.logsPanel.inputPanel.switchDisplayMode('json');
			await expect(n8n.canvas.logsPanel.inputPanel.get()).toContainText(
				/\[\s*{\s*"messages":\s*\[\s*"Human: Hi!"\s*\],/,
			);
		});

		test('should show logs for a past execution', async ({
			n8n,
			anthropicCredential,
			setupRequirements,
		}) => {
			await setupRequirements({ workflow: 'Workflow_ai_agent.json' });

			await n8n.canvas.clickZoomToFitButton();
			await n8n.canvas.openNode('E2E Chat Model');
			await expect(n8n.ndv.getCredentialSelect()).toHaveValue(anthropicCredential.name);
			await n8n.ndv.close();
			await n8n.canvas.logsPanel.open();

			await n8n.canvas.logsPanel.sendManualChatMessage('Hi!');
			await n8n.notifications.waitForNotificationAndClose('Successful');
			await n8n.canvas.openExecutions();
			await n8n.executions.getAutoRefreshButton().click();
			await expect(n8n.executions.logsPanel.getManualChatMessages().nth(0)).toContainText('Hi!');
			await expect(n8n.executions.logsPanel.getManualChatMessages().nth(1)).toContainText('Hello');
			await expect(
				n8n.executions.logsPanel.getOverviewStatus().filter({ hasText: /Success in [\d.]+m?s/ }),
			).toBeVisible();
			await expect(n8n.executions.logsPanel.getLogEntries()).toHaveCount(3);
			await expect(n8n.executions.logsPanel.getLogEntries().nth(0)).toContainText(
				'When chat message received',
			);
			await expect(n8n.executions.logsPanel.getLogEntries().nth(1)).toContainText('AI Agent');
			await expect(n8n.executions.logsPanel.getLogEntries().nth(2)).toContainText('E2E Chat Model');
		});

		test('should refresh chat history when switching between past executions', async ({
			n8n,
			anthropicCredential,
			setupRequirements,
		}) => {
			await setupRequirements({ workflow: 'Workflow_ai_agent.json' });

			await n8n.canvas.clickZoomToFitButton();
			await n8n.canvas.openNode('E2E Chat Model');
			await expect(n8n.ndv.getCredentialSelect()).toHaveValue(anthropicCredential.name);
			await n8n.ndv.close();
			await n8n.canvas.logsPanel.open();

			// Prompts must match MockServer expectations under expectations/execution.logs
			// (strictBodyMatching). Use refreshSession between turns so each Anthropic
			// request stays single-message and matches a recorded expectation.
			await n8n.canvas.logsPanel.sendManualChatMessage('Hi!');
			await expect(n8n.canvas.logsPanel.getManualChatMessages().nth(0)).toContainText('Hi!');
			await expect(n8n.canvas.logsPanel.getManualChatMessages().nth(1)).toContainText('Hello');

			await n8n.canvas.logsPanel.refreshSession();
			await expect(n8n.canvas.logsPanel.getManualChatMessages()).not.toBeAttached();

			await n8n.canvas.logsPanel.sendManualChatMessage('Hey!');
			await expect(n8n.canvas.logsPanel.getManualChatMessages().nth(0)).toContainText('Hey!');
			await expect(n8n.canvas.logsPanel.getManualChatMessages().nth(1)).toContainText('Hello');

			await n8n.canvas.openExecutions();
			await n8n.executions.getAutoRefreshButton().click();
			await expect(n8n.executions.getExecutionItems()).toHaveCount(2);

			// Newest execution first
			await n8n.executions.getExecutionItems().nth(0).click();
			await expect(n8n.executions.logsPanel.getManualChatMessages().nth(0)).toContainText('Hey!');
			await expect(n8n.executions.logsPanel.getManualChatMessages().nth(1)).toContainText('Hello');

			await n8n.executions.getExecutionItems().nth(1).click();
			await expect(n8n.executions.logsPanel.getManualChatMessages().nth(0)).toContainText('Hi!');
			await expect(n8n.executions.logsPanel.getManualChatMessages().nth(1)).toContainText('Hello');

			await n8n.executions.getExecutionItems().nth(0).click();
			await expect(n8n.executions.logsPanel.getManualChatMessages().nth(0)).toContainText('Hey!');
		});
	},
);
