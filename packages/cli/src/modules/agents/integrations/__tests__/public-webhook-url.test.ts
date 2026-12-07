import { isPublicWebhookBaseUrl, publicWebhookUrlWarning } from '../public-webhook-url';

describe('isPublicWebhookBaseUrl', () => {
	it.each([
		'https://n8n.example.com/',
		'https://abc123.ngrok-free.app/',
		'https://8.8.8.8/',
		'https://[2001:4860:4860::8888]/',
	])('accepts %s', (url) => {
		expect(isPublicWebhookBaseUrl(url)).toBe(true);
	});

	it.each([
		'http://n8n.example.com/',
		'http://localhost:5678/',
		'https://localhost:5678/',
		'https://n8n.localhost/',
		'https://my-mac.local/',
		'https://host.docker.internal/',
		'https://n8n/',
		'https://127.0.0.1/',
		'https://0.0.0.0/',
		'https://10.0.0.5/',
		'https://172.16.0.1/',
		'https://192.168.1.10/',
		'https://169.254.1.1/',
		'https://100.64.0.1/',
		'https://[::1]/',
		'https://[fd00::1]/',
		'https://[fe80::1]/',
		'https://[fe81::1]/',
		'https://[::ffff:192.168.1.1]/',
		'https://[::ffff:127.0.0.1]/',
		'https://192.0.0.1/',
		'https://198.18.0.1/',
		'https://0x7f000001/',
		'https://localhost./',
		'https://n8n.internal./',
		'not a url',
	])('rejects %s', (url) => {
		expect(isPublicWebhookBaseUrl(url)).toBe(false);
	});
});

describe('publicWebhookUrlWarning', () => {
	it('names the channel, the URL and the fix', () => {
		const warning = publicWebhookUrlWarning('Slack', 'http://localhost:5678/');

		expect(warning).toContain(
			'Slack sends its events to this n8n instance at http://localhost:5678/',
		);
		expect(warning).toContain('N8N_WEBHOOK_URL');
		expect(warning).toContain('set up the Slack channel again');
	});
});
