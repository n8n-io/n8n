import { expect, test } from './fixtures';

test.describe(
	'Smoke: Sign in and load editor',
	{
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	() => {
		test('signs in (or bootstraps owner) in browser and loads the workflow editor', async ({
			browser,
			smokeUi,
		}, testInfo) => {
			const session = await smokeUi.bootstrapOrSignInInBrowser(browser, testInfo);
			try {
				const { n8n } = session;

				await n8n.start.fromHome();
				await expect(n8n.page).toHaveURL(/\/home\/workflows/);

				await n8n.start.fromBlankCanvas();
				await expect(n8n.canvas.canvasPane()).toBeVisible();
				await expect(n8n.notifications.getErrorNotifications()).toHaveCount(0);
			} finally {
				await session.dispose();
			}
		});
	},
);
