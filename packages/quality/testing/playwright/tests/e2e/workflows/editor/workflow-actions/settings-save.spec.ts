import { nanoid } from 'nanoid';
import type { INode } from 'n8n-workflow';

import { test, expect } from '../../../../../fixtures/base';

function singleNode(name: string, type: string): INode {
	return { id: nanoid(), name, type, typeVersion: 1, position: [0, 0], parameters: {} };
}

const manualTrigger = () => singleNode('Manual Trigger', 'n8n-nodes-base.manualTrigger');

test.describe(
	'Workflow Settings: save and reload',
	{
		annotation: [{ type: 'owner', description: 'Context' }],
	},
	() => {
		test('should store the core settings and the caller policy, and show them again after a reload', async ({
			n8n,
		}) => {
			const errorWorkflowName = `Error handler ${nanoid()}`;
			const errorWorkflow = await n8n.api.workflows.createWorkflow({
				name: errorWorkflowName,
				nodes: [singleNode('Error Trigger', 'n8n-nodes-base.errorTrigger')],
				connections: {},
			});
			await n8n.api.workflows.activate(errorWorkflow.id, errorWorkflow.versionId);

			const workflow = await n8n.api.workflows.createWorkflow({
				name: `Core settings ${nanoid()}`,
				nodes: [manualTrigger()],
				connections: {},
			});
			const callerIds = `${nanoid()}, ${nanoid()}`;
			await n8n.start.fromExistingWorkflow(workflow.id);

			const modal = n8n.workflowSettingsModal;
			await modal.open();
			// An option of this select has a label and a description. Match the label only.
			await modal.selectOption(modal.getExecutionOrderField(), /^v1 \(recommended\)/);
			await modal.selectErrorWorkflow(errorWorkflowName);
			await modal.selectOption(modal.getCallerPolicyField(), 'Selected workflows');
			await modal.getCallerIdsInput().fill(callerIds);
			await modal.selectTimezone('Asia/Tokyo');
			await modal.selectOption(modal.getSaveFailedExecutionsField(), 'Do not save');
			await modal.selectOption(modal.getSaveSuccessExecutionsField(), 'Do not save');
			await modal.selectOption(modal.getSaveManualExecutionsField(), 'Do not save');
			await modal.selectOption(modal.getSaveExecutionProgressField(), 'Save');
			await modal.getTimeoutSwitch().click();
			await modal.setTimeout({ hours: 0, minutes: 5, seconds: 30 });
			await modal.getTimeSavedInput().fill('15');
			// The field stores the value when it loses focus.
			await modal.getTimeSavedInput().blur();
			await modal.clickSave();
			await expect(modal.getModal()).toBeHidden();
			await expect(
				n8n.notifications.getSuccessNotifications().filter({ hasText: 'Workflow settings saved' }),
			).toBeVisible();

			const stored = await n8n.api.workflows.getWorkflow(workflow.id);
			expect(stored.settings).toMatchObject({
				executionOrder: 'v1',
				errorWorkflow: errorWorkflow.id,
				callerPolicy: 'workflowsFromAList',
				callerIds,
				timezone: 'Asia/Tokyo',
				saveDataErrorExecution: 'none',
				saveDataSuccessExecution: 'none',
				saveManualExecutions: false,
				saveExecutionProgress: true,
				executionTimeout: 330,
				timeSavedPerExecution: 15,
			});

			await n8n.start.fromExistingWorkflow(workflow.id);
			await modal.open();
			await expect(modal.getSelectLabel(modal.getExecutionOrderField())).toHaveText(
				'v1 (recommended)',
			);
			await expect(modal.getSelectInput(modal.getErrorWorkflowField())).toHaveValue(
				errorWorkflowName,
			);
			await expect(modal.getSelectLabel(modal.getCallerPolicyField())).toHaveText(
				'Selected workflows',
			);
			await expect(modal.getCallerIdsInput()).toHaveValue(callerIds);
			await expect(modal.getSelectInput(modal.getTimezoneField())).toHaveValue(/Tokyo/);
			await expect(modal.getSelectLabel(modal.getSaveFailedExecutionsField())).toHaveText(
				'Do not save',
			);
			await expect(modal.getSelectLabel(modal.getSaveSuccessExecutionsField())).toHaveText(
				'Do not save',
			);
			await expect(modal.getSelectLabel(modal.getSaveManualExecutionsField())).toHaveText(
				'Do not save',
			);
			await expect(modal.getSelectLabel(modal.getSaveExecutionProgressField())).toHaveText('Save');
			await expect(modal.getTimeoutSwitch()).toBeChecked();
			await expect(modal.getTimeoutHoursInput()).toHaveValue('0');
			await expect(modal.getTimeoutMinutesInput()).toHaveValue('5');
			await expect(modal.getTimeoutSecondsInput()).toHaveValue('30');
			await expect(modal.getTimeSavedInput()).toHaveValue('15');
		});
	},
);
