/**
 * Regression coverage for LIGO-304: Executions list not loading on longer screens.
 *
 * On tall viewports (and at low browser zoom levels) the default 20 executions
 * fit without overflow, so no scrollbar appears. Without the fix the
 * IntersectionObserver disconnects after firing once, leaving the user stuck
 * at 20 executions with no way to load more.
 */

import { test, expect } from '../../../../../fixtures/base';

test.describe(
	'Executions list infinite scroll',
	{
		annotation: [
			{ type: 'owner', description: 'Lifecycle & Governance' },
			{ type: 'issue', description: 'LIGO-304' },
		],
	},
	() => {
		const TOTAL_EXECUTIONS = 25;
		const TALL_VIEWPORT = { width: 1920, height: 2000 };

		test('should auto-load remaining executions when the sidebar fits without a scrollbar', async ({
			n8n,
		}) => {
			const { workflowId } = await n8n.api.workflows.importWorkflowFromFile(
				'Test_workflow_4_executions_view.json',
			);
			await Promise.all(
				Array.from(
					{ length: TOTAL_EXECUTIONS },
					async () => await n8n.api.workflows.runManually(workflowId, "On clicking 'execute'"),
				),
			);
			await n8n.start.fromExistingWorkflow(workflowId);
			await n8n.canvas.clickExecutionsTab();
			await n8n.page.setViewportSize(TALL_VIEWPORT);

			await expect(n8n.executions.getExecutionsList()).toBeVisible();
			await expect(n8n.executions.getExecutionItems().first()).toBeVisible();

			const hasScrollbar = await n8n.executions.getExecutionsList().evaluate((listElement) => {
				return listElement.scrollHeight > listElement.clientHeight;
			});
			expect(hasScrollbar).toBe(false);

			await expect(n8n.executions.getExecutionItems()).toHaveCount(TOTAL_EXECUTIONS, {
				timeout: 15000,
			});
		});
	},
);
