import { isPlatformWebhookPath } from '../platform-webhook-body-limit';

describe('isPlatformWebhookPath', () => {
	const restPrefix = '/rest/projects/';

	it.each([
		'/rest/projects/p1/agents/v2/a1/webhooks/slack',
		'/rest/projects/p1/agents/v2/a1/webhooks/telegram/',
	])('matches the platform webhook route %s', (path) => {
		expect(isPlatformWebhookPath(path, restPrefix)).toBe(true);
	});

	it.each([
		'/rest/projects/p1/agents/v2/a1',
		'/rest/projects/p1/agents/v2/a1/webhooks',
		'/rest/projects/p1/agents/v2/a1/webhooks/slack/extra',
		'/rest/projects/p1/agents/v1/a1/webhooks/slack',
		'/rest/projects//agents/v2/a1/webhooks/slack',
		'/webhook/p1/agents/v2/a1/webhooks/slack',
	])('does not match %s', (path) => {
		expect(isPlatformWebhookPath(path, restPrefix)).toBe(false);
	});
});
