import { test } from './fixtures';

test.describe(
	'Smoke: n8n Assistant',
	{
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	() => {
		test('verifies n8n Assistant when SMOKE_ASSISTANT_ENABLED=true, or skips when unset or AI credentials are absent', async ({
			n8n,
			smokeUi,
		}, testInfo) => {
			await smokeUi.verifyAssistantOrSkip(n8n, testInfo);
		});
	},
);
