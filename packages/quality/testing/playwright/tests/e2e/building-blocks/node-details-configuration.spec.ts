import { test, expect } from '../../../fixtures/base';

test.describe(
	'Node Details Configuration',
	{
		annotation: [{ type: 'owner', description: 'Core Application' }],
	},
	() => {
		test.beforeEach(async ({ n8n }) => {
			await n8n.start.fromBlankCanvas();
		});

		test('should configure webhook node', async ({ n8n }) => {
			await n8n.canvas.addNode('Webhook');

			await n8n.ndv.setupHelper.webhook({
				httpMethod: 'POST',
				path: 'test-webhook',
				authentication: 'Basic Auth',
			});

			await expect(n8n.ndv.getParameterInputField('path')).toHaveValue('test-webhook');
		});

		test('should configure HTTP Request node', async ({ n8n }) => {
			await n8n.canvas.addNode('HTTP Request');

			await n8n.ndv.setupHelper.httpRequest({
				method: 'POST',
				url: 'https://api.example.com/test',
				sendQuery: true,
				sendHeaders: false,
			});

			await expect(n8n.ndv.getParameterInputField('url')).toHaveValue(
				'https://api.example.com/test',
			);
		});

		test('should configure Edit Fields node with all field types', async ({ n8n }) => {
			await n8n.canvas.addNode('Edit Fields (Set)');

			await n8n.ndv.editFields.setFieldsValues([
				{ name: 'myString', type: 'string', value: 'Hello' },
				{ name: 'myNumber', type: 'number', value: 42 },
				{ name: 'myBoolean', type: 'boolean', value: false },
				{ name: 'myArray', type: 'array', value: '["item1", "item2"]' },
			]);

			await expect(n8n.ndv.getAssignments('assignments')).toHaveCount(4);
			await expect(n8n.ndv.getAssignmentNameTextbox('assignments', 0)).toHaveValue('myString');
		});
	},
);
