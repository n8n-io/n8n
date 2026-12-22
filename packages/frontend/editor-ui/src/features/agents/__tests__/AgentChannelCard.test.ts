import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

import AgentChannelCard from '../components/AgentChannelCard.vue';

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (key: string) => key }),
}));

const integration = {
	type: 'slack',
	label: 'Slack',
	icon: 'slack',
	credentialTypes: ['slackOAuth2Api'],
};

const stubs = {
	N8nButton: { template: '<button><slot /></button>' },
	N8nCard: { template: '<div data-testid="agent-channel-card"><slot /></div>' },
	N8nIcon: { props: ['icon'], template: '<i :data-icon="icon" />' },
	N8nText: { template: '<span><slot /></span>' },
	N8nTooltip: {
		props: ['content', 'disabled'],
		template: '<div :data-tooltip="content" :data-tooltip-disabled="disabled"><slot /></div>',
	},
};

function mountCard(
	configured: boolean,
	connected: boolean,
	extra: {
		notRunning?: boolean;
		runtimeError?: string;
		description?: string;
		requirement?: string;
	} = {},
) {
	return mount(AgentChannelCard, {
		props: {
			integration,
			configured,
			connected,
			connectAction: { label: 'generic.connect' },
			...extra,
		},
		global: { stubs },
	});
}

describe('AgentChannelCard', () => {
	it.each([
		{ configured: true, connected: false, label: 'agents.channels.modal.configured' },
		{ configured: true, connected: true, label: 'agents.channels.modal.connected' },
		{ configured: false, connected: false, label: 'generic.connect' },
	])('renders the channel state for $label', ({ configured, connected, label }) => {
		const wrapper = mountCard(configured, connected);

		expect(wrapper.text()).toContain(label);
		expect(wrapper.find('[data-testid="agent-channel-connected-indicator"]').exists()).toBe(
			configured,
		);
		if (configured) {
			expect(wrapper.find('[data-icon="check"]').exists()).toBe(true);
		}
	});

	it('shows the description under the name', () => {
		const wrapper = mountCard(false, false, {
			description: 'agents.channels.slack.description',
		});

		expect(wrapper.get('[data-testid="agent-channel-description"]').text()).toBe(
			'agents.channels.slack.description',
		);
	});

	it('leaves the description out when the channel has none', () => {
		const wrapper = mountCard(false, false);

		expect(wrapper.find('[data-testid="agent-channel-description"]').exists()).toBe(false);
	});

	it('shows the requirement under the description', () => {
		const wrapper = mountCard(false, false, {
			requirement: 'agents.channels.slack.requirement',
		});

		expect(wrapper.get('[data-testid="agent-channel-requirement"]').text()).toBe(
			'agents.channels.slack.requirement',
		);
	});

	it('leaves the requirement out when the channel has none', () => {
		const wrapper = mountCard(false, false);

		expect(wrapper.find('[data-testid="agent-channel-requirement"]').exists()).toBe(false);
	});

	describe('a channel that failed to start', () => {
		it('reads as not running rather than configured', () => {
			const wrapper = mountCard(true, false, { notRunning: true });

			expect(wrapper.text()).toContain('agents.channels.modal.notRunning');
			expect(wrapper.text()).not.toContain('agents.channels.modal.configured');
			expect(wrapper.find('[data-testid="agent-channel-not-running-indicator"]').exists()).toBe(
				true,
			);
			expect(wrapper.find('[data-testid="agent-channel-connected-indicator"]').exists()).toBe(
				false,
			);
		});

		it('explains why on hover', () => {
			const wrapper = mountCard(true, false, {
				notRunning: true,
				runtimeError: 'This Telegram credential is already connected to agent "Support"',
			});

			expect(wrapper.get('[data-tooltip]').attributes('data-tooltip')).toBe(
				'This Telegram credential is already connected to agent "Support"',
			);
			expect(wrapper.get('[data-tooltip]').attributes('data-tooltip-disabled')).toBe('false');
		});

		it('still says something when the failure came with no message', () => {
			const wrapper = mountCard(true, false, { notRunning: true });

			expect(wrapper.get('[data-tooltip]').attributes('data-tooltip')).toBe(
				'agents.channels.modal.notRunning.tooltip',
			);
		});

		it('leaves the tooltip off a healthy channel', () => {
			const wrapper = mountCard(true, true);

			expect(wrapper.get('[data-tooltip]').attributes('data-tooltip-disabled')).toBe('true');
		});
	});

	it('emits edit when the connected status is clicked', async () => {
		const wrapper = mountCard(true, true);

		await wrapper.get('[data-testid="agent-channel-connected-trigger"]').trigger('click');

		expect(wrapper.emitted('edit')).toEqual([['slack']]);
	});

	it('renders registry-provided connect action metadata', () => {
		const wrapper = mount(AgentChannelCard, {
			props: {
				integration,
				configured: false,
				connected: false,
				connectAction: { label: 'Add to Slack', icon: 'plus' },
			},
			global: {
				stubs: {
					...stubs,
					N8nButton: {
						props: ['icon'],
						template: '<button :data-icon="icon"><slot /></button>',
					},
				},
			},
		});

		expect(wrapper.get('button').text()).toContain('Add to Slack');
		expect(wrapper.get('button').attributes('data-icon')).toBe('plus');
	});
});
