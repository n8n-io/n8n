import { expect, test } from './fixtures';

test.describe(
	'Smoke: Sign in and load editor',
	{
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	() => {
		test('signs in (or bootstraps owner) in browser and loads the workflow editor', async ({
			page,
			smokeUi,
		}, testInfo) => {
			const n8n = await smokeUi.bootstrapOrSignInInBrowser(page, testInfo);

			await n8n.start.fromHome();
			await expect(n8n.page).toHaveURL(/\/home\/workflows/);

			await n8n.start.fromBlankCanvas();
			await expect(n8n.canvas.canvasPane()).toBeVisible();
			await expect(n8n.notifications.getErrorNotifications()).toHaveCount(0);
		});
	},
);
