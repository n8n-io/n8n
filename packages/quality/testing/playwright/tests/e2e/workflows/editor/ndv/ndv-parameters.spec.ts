import { test, expect } from '../../../../../fixtures/base';

test.describe(
	'NDV Parameters',
	{
		annotation: [{ type: 'owner', description: 'NODES' }],
	},
	() => {
		test.describe('Parameter Management - Advanced', () => {
			test.beforeEach(async ({ n8n }) => {
				await n8n.start.fromBlankCanvas();
			});

			test('Should clear mismatched collection parameters', async ({ n8n }) => {
				await n8n.canvas.addNode('Manual Trigger');
				await n8n.canvas.addNode('Notion', { action: 'Create a database page', closeNDV: false });
				await expect(n8n.ndv.container).toBeVisible();

				const properties = n8n.ndv.getFixedCollection('propertiesUi');
				await expect(properties).toBeVisible();
				// The parameters can load again after the panel opens, and then the new item is lost
				await expect(async () => {
					await n8n.ndv.addItemToFixedCollection('propertiesUi');
					await expect(properties).not.toContainText('Currently no items exist', { timeout: 2000 });
				}).toPass();

				await n8n.ndv.changeNodeOperation('Update');

				await expect(properties).toContainText('Currently no items exist');
			});

			test('Should not clear resource/operation after credential change', async ({ n8n }) => {
				await n8n.canvas.addNode('Manual Trigger');
				await n8n.canvas.addNode('Discord', { closeNDV: false, action: 'Delete a message' });
				await expect(n8n.ndv.container).toBeVisible();
				await n8n.credentialsComposer.createFromNdv({
					botToken: 'sk_test_123',
				});

				const resourceInput = n8n.ndv.getParameterInputField('resource');
				const operationInput = n8n.ndv.getParameterInputField('operation');

				await expect(resourceInput).toHaveValue('Message');
				await expect(operationInput).toHaveValue('Delete');
			});
		});

		test.describe('Node Creator Integration', () => {
			test('Should open appropriate node creator after clicking on connection hint link', async ({
				n8n,
			}) => {
				const hintMapper = {
					Memory: 'AI Nodes',
					'Output Parser': 'AI Nodes',
					'Token Splitter': 'Document Loaders',
					Tool: 'AI Nodes',
					Embeddings: 'Vector Stores',
					'Vector Store': 'Retrievers',
				};

				await n8n.start.fromBlankCanvas();
				await n8n.canvas.importWorkflow(
					'open_node_creator_for_connection.json',
					'open_node_creator_for_connection',
				);

				for (const [node, group] of Object.entries(hintMapper)) {
					await n8n.canvas.openNode(node);

					await n8n.ndv.clickNodeCreatorInsertOneButton();
					await expect(n8n.canvas.getNodeCreatorHeader(group)).toBeVisible();
					await expect(n8n.canvas.nodeCreator.getActiveItem()).toBeVisible();
					await n8n.page.keyboard.press('Escape');
					await expect(n8n.canvas.nodeCreator.getRoot()).toBeHidden();
				}
			});
		});
	},
);
