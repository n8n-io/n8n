import { test } from './fixtures';

test.describe(
	'Smoke: n8n Assistant',
	{
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	() => {
		test('verifies n8n Assistant panel and response when enabled, or skips cleanly', async ({
			n8n,
			smokeUi,
		}, testInfo) => {
			await smokeUi.verifyAssistantOrSkip(n8n, testInfo);
		});
	},
);
