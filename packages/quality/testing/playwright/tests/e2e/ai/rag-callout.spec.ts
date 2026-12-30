import { test, expect } from '../../../fixtures/base';

test.describe(
	'RAG callout experiment',
	{
		annotation: [{ type: 'owner', description: 'Agent' }],
	},
	() => {
		test('should show the callouts and open the template on click', async ({ n8n }) => {
			await n8n.start.fromBlankCanvas();

			const openTemplate = async () => {
				const popupPromise = n8n.page.waitForEvent('popup');
				await n8n.canvas.clickRagTemplateLink();
				const popup = await popupPromise;
				expect(popup.url()).toContain('/workflows/templates/rag-starter-template?fromJson=true');
				await popup.close();
			};

			await test.step('search callout', async () => {
				await n8n.canvas.clickNodeCreatorPlusButton();
				await n8n.canvas.fillNodeCreatorSearchBar('rag');
				await expect(n8n.canvas.getRagTemplateLink()).toBeVisible();

				await openTemplate();
				await n8n.canvas.nodeCreator.close();
			});

			await test.step('NDV callout', async () => {
				await n8n.canvas.addNode('Simple Vector Store', {
					action: 'Add documents to vector store',
					closeNDV: false,
				});
				await expect(n8n.canvas.getRagCalloutTip()).toBeVisible();

				await openTemplate();
			});
		});
	},
);
