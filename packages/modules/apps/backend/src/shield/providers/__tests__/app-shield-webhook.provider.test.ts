import type { HttpRequestClient, OutboundHttp } from '@n8n/backend-network';
import { mock } from 'vitest-mock-extended';

import type { AppShieldConfig } from '../../app-shield.config';
import type { AppShieldScanInput } from '../../app-shield-provider';
import { AppShieldWebhookProvider, toWebhookRequest } from '../app-shield-webhook.provider';

const input: AppShieldScanInput = {
	appId: 'app-1',
	versionId: 'version-1',
	files: new Map([
		['src/App.vue', Buffer.from('<template><div v-html="note" /></template>')],
		['public/logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff])],
	]),
	dependencies: [
		{
			name: 'lodash',
			version: '4.17.20',
			dev: false,
			direct: true,
			lockPath: 'node_modules/lodash',
		},
	],
};

function setup(config: Partial<AppShieldConfig> = {}) {
	const client = mock<HttpRequestClient>();
	const outboundHttp = mock<OutboundHttp>();
	outboundHttp.requests.mockReturnValue(client);
	const provider = new AppShieldWebhookProvider(
		mock<AppShieldConfig>({
			webhookUrl: 'https://scanner.example.com/check',
			webhookToken: 'secret-token',
			webhookMaxRequestBytes: 1024 * 1024,
			timeoutMs: 5000,
			...config,
		}),
		outboundHttp,
	);
	const respond = (statusCode: number, body: unknown) =>
		client.request.mockResolvedValue({ statusCode, body, headers: {}, statusMessage: '' });
	return { provider, client, respond };
}

const signal = new AbortController().signal;

describe('toWebhookRequest', () => {
	it('sends text files as text, binary files as base64, and the dependency list', () => {
		expect(toWebhookRequest(input)).toEqual({
			schemaVersion: 1,
			app: { id: 'app-1', versionId: 'version-1' },
			files: [
				{ path: 'public/logo.png', encoding: 'base64', content: 'iVBORwD/' },
				{
					path: 'src/App.vue',
					encoding: 'utf8',
					content: '<template><div v-html="note" /></template>',
				},
			],
			dependencies: [{ name: 'lodash', version: '4.17.20', dev: false, direct: true }],
		});
	});
});

describe('AppShieldWebhookProvider', () => {
	it('posts the app version with the bearer token and returns the findings', async () => {
		const { provider, client, respond } = setup();
		respond(200, {
			findings: [
				{
					severity: 'high',
					title: 'Unsafe HTML rendering',
					file: 'src/App.vue',
					line: 1,
					ruleId: 'acme.vue.v-html',
					tool: 'Semgrep',
				},
			],
		});

		const { findings } = await provider.scan(input, signal);

		expect(findings).toEqual([
			{
				severity: 'high',
				title: 'Unsafe HTML rendering',
				description: '',
				file: 'src/App.vue',
				line: 1,
				ruleId: 'acme.vue.v-html',
				tool: 'Semgrep',
			},
		]);
		const request = client.request.mock.calls[0][0];
		expect(request).toMatchObject({
			method: 'POST',
			url: 'https://scanner.example.com/check',
			headers: { Authorization: 'Bearer secret-token', 'Content-Type': 'application/json' },
			timeout: 5000,
			abortSignal: signal,
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
		});
		expect(typeof request.body).toBe('string');
		expect(JSON.parse(request.body as string)).toEqual(toWebhookRequest(input));
	});

	it('returns the tools that the scanner ran', async () => {
		const { provider, respond } = setup();
		respond(200, { findings: [], tools: ['Semgrep', 'npm audit'] });

		await expect(provider.scan(input, signal)).resolves.toEqual({
			findings: [],
			tools: ['Semgrep', 'npm audit'],
		});
	});

	it('sends no Authorization header without a token', async () => {
		const { provider, client, respond } = setup({ webhookToken: '' });
		respond(200, { findings: [] });

		await provider.scan(input, signal);

		expect(client.request.mock.calls[0][0].headers).not.toHaveProperty('Authorization');
	});

	it('reads a JSON body that arrives as text', async () => {
		const { provider, respond } = setup();
		respond(200, JSON.stringify({ findings: [{ severity: 'low', title: 'Note' }] }));

		await expect(provider.scan(input, signal)).resolves.toEqual({
			findings: [{ severity: 'low', title: 'Note', description: '' }],
		});
	});

	it('fails without a webhook URL', async () => {
		const { provider, client } = setup({ webhookUrl: '' });

		await expect(provider.scan(input, signal)).rejects.toThrow('The webhook URL is not set');
		expect(client.request).not.toHaveBeenCalled();
	});

	it('fails without sending when the request is larger than the limit', async () => {
		const { provider, client } = setup({ webhookMaxRequestBytes: 100 });

		await expect(provider.scan(input, signal)).rejects.toThrow(
			'The webhook accepts at most 100 bytes',
		);
		expect(client.request).not.toHaveBeenCalled();
	});

	it('fails on a status outside 2xx', async () => {
		const { provider, respond } = setup();
		respond(502, 'Bad gateway');

		await expect(provider.scan(input, signal)).rejects.toThrow('The webhook returned status 502.');
	});

	it('fails on a response in an unknown format, and says where', async () => {
		const { provider, respond } = setup();
		respond(200, { findings: [{ severity: 'urgent', title: 'x' }] });

		await expect(provider.scan(input, signal)).rejects.toThrow(
			/not in the expected format at "findings\.0\.severity"/,
		);
	});

	it('fails when the body is not JSON', async () => {
		const { provider, respond } = setup();
		respond(200, '<html>Login</html>');

		await expect(provider.scan(input, signal)).rejects.toThrow('not in the expected format');
	});

	it('passes network errors on, so n8n blocks the publish', async () => {
		const { provider, client } = setup();
		client.request.mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:5678'));

		await expect(provider.scan(input, signal)).rejects.toThrow('ECONNREFUSED');
	});
});
