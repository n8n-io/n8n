import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AgentChannelTestGuidance from './AgentChannelTestGuidance.vue';

const rootStore = { urlBaseWebhook: 'https://n8n.example.com/' };

vi.mock('@n8n/stores/useRootStore', () => ({ useRootStore: () => rootStore }));

vi.mock('@n8n/i18n', async (importOriginal) => ({
	...(await importOriginal()),
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, string> }) =>
			options?.interpolate ? `${key} ${JSON.stringify(options.interpolate)}` : key,
	}),
}));

function render(props: Partial<InstanceType<typeof AgentChannelTestGuidance>['$props']> = {}) {
	return mount(AgentChannelTestGuidance, {
		props: {
			integrationType: 'slack',
			integrationLabel: 'Slack',
			isPublished: true,
			hasUnpublishedChanges: false,
			...props,
		},
	});
}

const find = (wrapper: ReturnType<typeof render>, id: string) =>
	wrapper.find(`[data-testid="agent-channel-test-guidance-${id}"]`);

describe('AgentChannelTestGuidance', () => {
	beforeEach(() => {
		rootStore.urlBaseWebhook = 'https://n8n.example.com/';
	});

	it('shows the steps with the bot name when the platform reports one', () => {
		const wrapper = render({ botName: 'AcmeBot' });

		expect(find(wrapper, 'steps').text()).toBe(
			'agents.channels.testGuidance.steps.slack {"bot":"@AcmeBot"}',
		);
	});

	it('falls back to a generic bot name', () => {
		const wrapper = render();

		expect(find(wrapper, 'steps').text()).toContain(
			'"bot":"agents.channels.testGuidance.botFallback"',
		);
	});

	it.each(['unknown', 'n8n_chat'])('shows nothing for %s', (integrationType) => {
		const wrapper = render({ integrationType });

		expect(wrapper.find('[data-testid="agent-channel-test-guidance"]').exists()).toBe(false);
	});

	it.each([
		[false, false, 'agents.channels.testGuidance.notPublished'],
		[false, true, 'agents.channels.testGuidance.notPublished'],
		[true, true, 'agents.channels.testGuidance.unpublishedChanges'],
	])(
		'tells how to publish when published=%s and changes=%s',
		(isPublished, hasUnpublishedChanges, key) => {
			const wrapper = render({ isPublished, hasUnpublishedChanges });

			expect(find(wrapper, 'publication').text()).toBe(key);
		},
	);

	it('shows no publication notice when the published version is current', () => {
		expect(find(render(), 'publication').exists()).toBe(false);
	});

	it.each([
		'http://n8n.example.com/',
		'https://localhost:5678/',
		'https://127.0.0.1/',
		'https://app.localhost/',
		'https://n8n.local/',
		'https://10.1.2.3/',
		'https://172.16.0.5:5678/',
		'https://172.31.255.1/',
		'https://192.168.1.20/',
		'https://169.254.10.10/',
		'https://[::1]/',
		'https://[fd12:3456::1]/',
		'https://[fe80::1]/',
		'https://n8n/',
		'https://nas.internal/',
		'https://router.home.arpa/',
		'https://100.64.0.1/',
		'https://100.127.255.1/',
		'https://0.0.0.0/',
		'https://localhost./',
		'https://n8n.local./',
	])('warns that %s is not reachable for webhook-based channels', (url) => {
		rootStore.urlBaseWebhook = url;
		const wrapper = render();

		expect(find(wrapper, 'unreachable').text()).toBe(
			`agents.channels.testGuidance.unreachable ${JSON.stringify({ channel: 'Slack', url: url.replace(/\/$/, '') })}`,
		);
	});

	it.each(['telegram', 'discord', 'webhook'])(
		'does not warn that messages cannot arrive for %s, which works locally',
		(type) => {
			rootStore.urlBaseWebhook = 'http://localhost:5678/';

			expect(find(render({ integrationType: type }), 'unreachable').exists()).toBe(false);
		},
	);

	it.each(['https://192.168.1.20/', 'https://n8n/'])(
		'warns for Telegram when the backend would use webhooks for %s',
		(url) => {
			rootStore.urlBaseWebhook = url;
			const wrapper = render({ integrationType: 'telegram', integrationLabel: 'Telegram' });

			expect(find(wrapper, 'unreachable').exists()).toBe(true);
		},
	);

	it.each(['http://192.168.1.20/', 'https://localhost:5678/', 'https://n8n.example.com/'])(
		'does not warn for Telegram on %s, where it polls or can reach n8n',
		(url) => {
			rootStore.urlBaseWebhook = url;

			expect(find(render({ integrationType: 'telegram' }), 'unreachable').exists()).toBe(false);
		},
	);

	it('warns that Discord approval buttons need a public URL', () => {
		rootStore.urlBaseWebhook = 'http://localhost:5678/';
		const wrapper = render({ integrationType: 'discord', integrationLabel: 'Discord' });

		expect(find(wrapper, 'discord-buttons').text()).toBe(
			'agents.channels.testGuidance.discordButtonsUnreachable {"url":"http://localhost:5678"}',
		);
	});

	it('does not warn about Discord buttons on a public HTTPS URL, or for other channels', () => {
		expect(find(render({ integrationType: 'discord' }), 'discord-buttons').exists()).toBe(false);

		rootStore.urlBaseWebhook = 'http://localhost:5678/';
		expect(find(render({ integrationType: 'telegram' }), 'discord-buttons').exists()).toBe(false);
	});

	it.each([
		'https://n8n.example.com/',
		'https://172.32.0.1/',
		'https://192.169.1.1/',
		'https://8.8.8.8/',
		'https://[2001:db8::1]/',
		'https://100.63.255.1/',
		'https://100.128.0.1/',
		'https://n8n.example.com./',
	])('does not warn for the public HTTPS URL %s', (url) => {
		rootStore.urlBaseWebhook = url;

		expect(find(render(), 'unreachable').exists()).toBe(false);
	});
});
