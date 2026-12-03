import { Container } from '@n8n/di';

import { AppShieldConfig } from '../app-shield.config';

afterEach(() => {
	vi.unstubAllEnvs();
	Container.reset();
});

it('turns the checks off by default', () => {
	expect(Container.get(AppShieldConfig)).toMatchObject({
		providers: [],
		blockSeverity: 'high',
		timeoutMs: 30_000,
	});
});

it('reads a comma-separated provider list', () => {
	vi.stubEnv('N8N_APPS_SHIELD_PROVIDERS', ' OSV, webhook ,,');
	vi.stubEnv('N8N_APPS_SHIELD_BLOCK_SEVERITY', 'medium');
	vi.stubEnv('N8N_APPS_SHIELD_TIMEOUT_MS', '5000');

	expect(Container.get(AppShieldConfig)).toMatchObject({
		providers: ['osv', 'webhook'],
		blockSeverity: 'medium',
		timeoutMs: 5000,
	});
});

it('keeps an unknown provider name, so publishing blocks instead of skipping the check', () => {
	vi.stubEnv('N8N_APPS_SHIELD_PROVIDERS', 'osv,unknown');

	expect(Container.get(AppShieldConfig).providers).toEqual(['osv', 'unknown']);
});

it('reads the webhook settings', () => {
	vi.stubEnv('N8N_APPS_SHIELD_WEBHOOK_URL', 'https://scanner.example.com/check');
	vi.stubEnv('N8N_APPS_SHIELD_WEBHOOK_TOKEN', 'secret-token');
	vi.stubEnv('N8N_APPS_SHIELD_WEBHOOK_MAX_REQUEST_BYTES', '2048');

	expect(Container.get(AppShieldConfig)).toMatchObject({
		webhookUrl: 'https://scanner.example.com/check',
		webhookToken: 'secret-token',
		webhookMaxRequestBytes: 2048,
	});
});
