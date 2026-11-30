import flatted from 'flatted';

import { test, expect } from '../../../fixtures/base';

// Seed sends one item to two Filter nodes with Always Output Data on. Drop All
// keeps no items, Keep All keeps the item. A Set node after each reads the item
// it gets and the Seed item behind it.
const TRIGGER_NAME = 'When clicking ‘Execute workflow’';

type Run = { data: { main: Array<Array<{ json: Record<string, unknown> }>> } };

test.describe(
	'Always Output Data',
	{
		annotation: [{ type: 'owner', description: 'Core Execution' }],
	},
	() => {
		test('should send one empty item from a node that returned no items @engine:v2', async ({
			api,
		}) => {
			const { workflowId } = await api.workflows.importWorkflowFromFile('Always_output_data.json');

			const { executionId } = await api.workflows.runManually(workflowId, TRIGGER_NAME);
			const execution = await api.workflows.waitForExecutionById(executionId);

			expect(execution.status).toBe('success');

			const { resultData } = flatted.parse(execution.data);
			const itemsOf = (nodeName: string) =>
				(resultData.runData[nodeName] as Run[]).map((run) =>
					run.data.main[0].map(({ json }) => json),
				);

			expect(itemsOf('Drop All')).toEqual([[{}]]);
			// The next node runs on the empty item, which links back to the Seed item.
			expect(itemsOf('After Drop')).toEqual([[{ fields: 0, origin: 7 }]]);

			// A node that returned items sends them as they are.
			expect(itemsOf('Keep All')).toEqual([[{ origin: 7 }]]);
			expect(itemsOf('After Keep')).toEqual([[{ fields: 1, origin: 7 }]]);
		});
	},
);
