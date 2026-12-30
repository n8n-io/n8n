import flatted from 'flatted';

import { test, expect } from '../../../fixtures/base';

// Manual Trigger -> Set (test = 'a') -> If (test == 'b') -> NoOp | Set (test2 = paired item's test)
const WORKFLOW_FILE = 'Test_Workflow_pairedItem_incomplete_manual_bug.json';
const TRIGGER_NAME = 'When clicking ‘Execute workflow’';

test.describe(
	'Manual run outcome',
	{
		annotation: [{ type: 'owner', description: 'Core Execution' }],
	},
	() => {
		test('should run a branching workflow and report its output through the executions API @engine:v2', async ({
			api,
		}) => {
			const { workflowId } = await api.workflows.importWorkflowFromFile(WORKFLOW_FILE);

			const { executionId } = await api.workflows.runManually(workflowId, TRIGGER_NAME);
			const execution = await api.workflows.waitForExecutionById(executionId);

			expect(execution.status).toBe('success');

			// The false branch ran, and its Set read the paired item from two nodes
			// upstream, so `test2` carries what `Init Data` put in `test`.
			const { resultData } = flatted.parse(execution.data);
			const output = resultData.runData['Test Expression'][0].data.main[0][0].json;
			// "Include Other Input Fields" is off, so test2 is the only key.
			expect(output).toEqual({ test2: 'a' });
		});

		// Manual Trigger -> Set (numbers = [1, 2]) -> Split Out -> If (numbers == 1)
		// -> false branch: Set (number = paired item's numbers from Split Out)
		test('should resolve a paired item through an If that kept the link of an earlier node @engine:v2', async ({
			api,
		}) => {
			const { workflowId } = await api.workflows.importWorkflowFromFile(
				'Paired_item_after_if_false_branch.json',
			);

			const { executionId } = await api.workflows.runManually(workflowId, TRIGGER_NAME);
			const execution = await api.workflows.waitForExecutionById(executionId);

			expect(execution.status).toBe('success');

			// The false branch received the second item. If passes its items on with
			// the link Split Out gave them, so the expression must still name item 2.
			const { resultData } = flatted.parse(execution.data);
			const output = resultData.runData['Read Split Out'][0].data.main[0][0].json;
			expect(output).toEqual({ fromSplitOut: 2 });
		});

		test('should run a node on the second output from the run data of a full run @engine:v2', async ({
			api,
		}) => {
			const { workflowId } = await api.workflows.importWorkflowFromFile(WORKFLOW_FILE);

			const fullRun = await api.workflows.runManually(workflowId, TRIGGER_NAME);
			const fullExecution = await api.workflows.waitForExecutionById(fullRun.executionId);
			const { runData } = flatted.parse(fullExecution.data).resultData;

			const { executionId } = await api.workflows.runToNode(workflowId, 'Test Expression', {
				runData,
			});
			const execution = await api.workflows.waitForExecutionById(executionId);

			expect(execution.status).toBe('success');
			const { resultData } = flatted.parse(execution.data);
			expect(resultData.runData['Test Expression'][0].data.main[0][0].json).toEqual({
				test2: 'a',
			});
		});

		// Manual Trigger -> 3x Set -> Merge (3 inputs) -> Set (item_N = paired item of Branch N+1)
		test('should keep the paired items of a Merge with more than two inputs @engine:v2', async ({
			api,
		}) => {
			const { workflowId } = await api.workflows.importWorkflowFromFile(
				'merge_node_inputs_paired_items.json',
			);

			const { executionId } = await api.workflows.runManually(workflowId, TRIGGER_NAME);
			const execution = await api.workflows.waitForExecutionById(executionId);

			expect(execution.status).toBe('success');
			const { resultData } = flatted.parse(execution.data);
			const items = resultData.runData['Edit Fields'][0].data.main[0];
			expect(items.map((item: { json: object }) => item.json)).toEqual([
				{ item_0: 'Branch 1 Value' },
				{ item_1: 'Branch 2 Value' },
				{ item_2: 'Branch 3 Value' },
			]);
		});
	},
);
