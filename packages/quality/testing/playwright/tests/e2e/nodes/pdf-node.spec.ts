import flatted from 'flatted';

import { expect, test } from '../../../fixtures/base';

test.describe(
	'PDF Test',
	{
		annotation: [{ type: 'owner', description: 'NODES' }],
	},
	() => {
		test('Can read and write PDF files and extract text', async ({ api }) => {
			const { workflowId } = await api.workflows.importWorkflowFromFile('test_pdf_workflow.json');

			const { executionId } = await api.workflows.runManually(workflowId, 'Manual Trigger');

			const execution = await api.workflows.waitForExecutionById(executionId, 30_000);
			expect(execution.status).toBe('success');
			const { runData } = flatted.parse(execution.data).resultData;
			expect(runData['Extract from File'][0].data.main[0][0].json.text).toContain('Hello World');
		});
	},
);
