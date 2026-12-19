import { test, expect } from '../../../../fixtures/base';

// Other tests share the server and need its original execution mode.
test.use({
	n8n: async ({ n8n }, use) => {
		const { queueMode, workerView } = await n8n.api.getWorkerSettings();
		await use(n8n);
		await Promise.all([
			n8n.api.setQueueMode(queueMode),
			n8n.api.setFeature('workerView', workerView),
		]);
	},
});

test.describe
	.serial('Worker View', () => {
		test.describe(
			'unlicensed',
			{
				annotation: [{ type: 'owner', description: 'Core Execution' }],
			},
			() => {
				test.beforeEach(async ({ n8n }) => {
					await n8n.api.disableFeature('workerView');
					await n8n.api.setQueueMode(false);
				});

				test('should not show up in the menu sidebar', async ({ n8n }) => {
					await n8n.workerView.goto();
					await expect(n8n.workerView.getWorkerMenuItem()).toBeHidden();
				});

				test('should show action box', async ({ n8n }) => {
					await n8n.workerView.goto();
					await expect(n8n.workerView.getWorkerViewUnlicensed()).toBeVisible();
				});
			},
		);

		test.describe('licensed', () => {
			test.beforeEach(async ({ n8n }) => {
				await n8n.api.enableFeature('workerView');
				await n8n.api.setQueueMode(true);
			});

			test('should show up in the menu sidebar', async ({ n8n }) => {
				await n8n.workerView.goto();
				await expect(n8n.workerView.getWorkerMenuItem()).toBeVisible();
			});

			test('should show worker list view', async ({ n8n }) => {
				await n8n.workerView.goto();
				await expect(n8n.workerView.getWorkerViewLicensed()).toBeVisible();
			});
		});
	});
