import flatted from 'flatted';

import { test, expect } from '../../../fixtures/base';
import type { ApiHelpers } from '../../../services/api-helper';

const TRIGGER_NAME = 'When clicking ‘Execute workflow’';

type Run = { data: { main: Array<Array<{ json: Record<string, unknown> }>> } };

test.describe(
	'Always Output Data',
	{
		annotation: [{ type: 'owner', description: 'Core Execution' }],
	},
	() => {
		const runAndRead = async (api: ApiHelpers, workflowFile: string) => {
			const { workflowId } = await api.workflows.importWorkflowFromFile(workflowFile);

			const { executionId } = await api.workflows.runManually(workflowId, TRIGGER_NAME);
			const execution = await api.workflows.waitForExecutionById(executionId);

			expect(execution.status).toBe('success');

			const { resultData } = flatted.parse(execution.data);
			const runData = resultData.runData as Record<string, Run[]>;
			return {
				ran: (nodeName: string) => nodeName in runData,
				itemsOf: (nodeName: string, output = 0) =>
					runData[nodeName].map((run) => (run.data.main[output] ?? []).map(({ json }) => json)),
			};
		};

		// Seed sends one item to two Filter nodes with Always Output Data on. Drop All
		// keeps no items, Keep All keeps the item.
		test('should send one empty item from a node that returned no items @engine:v2', async ({
			api,
		}) => {
			const { itemsOf } = await runAndRead(api, 'Always_output_data.json');

			expect(itemsOf('Drop All')).toEqual([[{}]]);
			// The next node runs on the empty item, which links back to the Seed item.
			expect(itemsOf('After Drop')).toEqual([[{ fields: 0, origin: 7 }]]);

			// A node that returned items sends them as they are.
			expect(itemsOf('Keep All')).toEqual([[{ origin: 7 }]]);
			expect(itemsOf('After Keep')).toEqual([[{ fields: 1, origin: 7 }]]);
		});

		// Engine v2 follows the n8n 3.x rule. Engine v1 on 2.x still sends an empty
		// item to the true branch, because only the first output counts there.
		test('should send no empty item from a node that returned items on another output @engine:v2-only', async ({
			api,
		}) => {
			const { ran, itemsOf } = await runAndRead(api, 'Always_output_data_several_outputs.json');

			expect(itemsOf('If', 0)).toEqual([[]]);
			expect(itemsOf('If', 1)).toEqual([[{ origin: 7 }]]);
			expect(ran('On True')).toBe(false);
			expect(itemsOf('On False')).toEqual([[{ via: 'false', origin: 7 }]]);
		});
	},
);
