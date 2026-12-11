import flatted from 'flatted';

import { test, expect } from '../../../fixtures/base';

const TRIGGER_NAME = 'When clicking ‘Execute workflow’';

type Run = { data: { main: Array<Array<{ json: Record<string, unknown> }>> } };

test.describe(
	'Execute Once',
	{
		annotation: [{ type: 'owner', description: 'Core Execution' }],
	},
	() => {
		// Items sends three items to Once, which has Execute Once on.
		test('should run a node with Execute Once on the first item only @engine:v2', async ({
			api,
		}) => {
			const { workflowId } = await api.workflows.importWorkflowFromFile('Execute_once.json');

			const { executionId } = await api.workflows.runManually(workflowId, TRIGGER_NAME);
			const execution = await api.workflows.waitForExecutionById(executionId);

			expect(execution.status).toBe('success');

			const { resultData } = flatted.parse(execution.data);
			const runData = resultData.runData as Record<string, Run[]>;
			const itemsOf = (nodeName: string) =>
				runData[nodeName].map((run) => run.data.main[0].map(({ json }) => json));

			expect(itemsOf('Items')).toEqual([[{ list: 1 }, { list: 2 }, { list: 3 }]]);
			// The node runs once, and its item links back to the first input item.
			// Expressions still see every input item.
			expect(itemsOf('Once')).toEqual([[{ first: 1, linked: 1, inputs: 3 }]]);
			expect(itemsOf('After')).toEqual([[{ seen: 1 }]]);
		});

		// Fails has Execute Once on, fails, and continues with its input. v1 passes
		// every input item on. Engine v2 passes only the item the node ran on.
		for (const { engine, passedOn } of [
			{ engine: '@engine:v1-only', passedOn: [1, 2, 3] },
			{ engine: '@engine:v2-only', passedOn: [1] },
		]) {
			test(`should pass ${passedOn.length} of 3 input items on when a node with Execute Once fails and continues ${engine}`, async ({
				api,
			}) => {
				const { workflowId } = await api.workflows.importWorkflowFromFile(
					'Execute_once_continue_on_fail.json',
				);

				const { executionId } = await api.workflows.runManually(workflowId, TRIGGER_NAME);
				const execution = await api.workflows.waitForExecutionById(executionId);

				expect(execution.status).toBe('success');

				const { resultData } = flatted.parse(execution.data);
				const runData = resultData.runData as Record<string, Run[]>;
				const itemsOf = (nodeName: string) =>
					runData[nodeName].map((run) => run.data.main[0].map(({ json }) => json));

				expect(itemsOf('Fails')).toEqual([passedOn.map((list) => ({ list }))]);
				expect(itemsOf('After')).toEqual([passedOn.map((seen) => ({ seen }))]);
			});
		}
	},
);
