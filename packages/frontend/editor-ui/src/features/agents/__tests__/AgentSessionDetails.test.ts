import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';

import AgentSessionDetails from '../components/session-details/AgentSessionDetails.vue';
import type { SessionTimelineMetadata } from '../types';

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, string> }) =>
			options?.interpolate ? `${key}:${JSON.stringify(options.interpolate)}` : key,
	}),
}));

vi.mock('@n8n/design-system', () => ({
	N8nText: { template: '<span><slot /></span>' },
	N8nIcon: { template: '<i :data-icon="icon"></i>', props: ['icon'] },
}));

const metadata: SessionTimelineMetadata = {
	trigger: { source: 'slack', icon: 'message-circle', label: 'Slack' },
	totalTokens: 1250,
	totalCost: 0.012,
	durationLabel: '12 seconds',
};

enableAutoUnmount(afterEach);

function mountDetails(overrides: Partial<SessionTimelineMetadata> = {}) {
	return mount(AgentSessionDetails, { props: { metadata: { ...metadata, ...overrides } } });
}

function tokensRow(wrapper: ReturnType<typeof mountDetails>) {
	return wrapper.get('[data-testid="agent-session-details-tokens"]');
}

describe('AgentSessionDetails metadata', () => {
	it('displays the trigger, tokens, cost, and duration', () => {
		const wrapper = mountDetails();
		const list = wrapper.get('[data-testid="agent-session-details-metadata"]');

		expect(list.findAll('li')).toHaveLength(3);
		expect(list.find('[data-icon="message-circle"]').exists()).toBe(true);
		expect(list.text()).toContain('Slack');
		expect(tokensRow(wrapper).text()).toBe('1.3K$0.012');
		expect(list.text()).toContain('12 seconds');
	});

	it('omits an empty trigger', () => {
		const wrapper = mountDetails({ trigger: { source: null, icon: 'bolt-filled', label: '' } });
		const list = wrapper.get('[data-testid="agent-session-details-metadata"]');

		expect(list.findAll('li')).toHaveLength(2);
		expect(list.find('[data-icon="bolt-filled"]').exists()).toBe(false);
	});

	it.each([
		[0, '0'],
		[999, '999'],
		[1250, '1.3K'],
		[1000000, '1M'],
	])('formats %i tokens as %s', (totalTokens, expected) => {
		expect(tokensRow(mountDetails({ totalTokens })).text()).toBe(`${expected}$0.012`);
	});

	it.each([
		[0, '0'],
		[0.123456, '0.1235'],
		[1.5, '1.5'],
	])('formats cost %s as %s', (totalCost, expected) => {
		expect(tokensRow(mountDetails({ totalCost })).text()).toContain(`$${expected}`);
	});

	it('shows no price when the cost is unknown', () => {
		const wrapper = mountDetails({ totalCost: null });

		expect(wrapper.find('[data-testid="agent-session-details-price"]').exists()).toBe(false);
	});

	it('shows credits instead of the cost when the session used Assistant credits', () => {
		const price = mountDetails({ totalCredits: 3.456 }).get(
			'[data-testid="agent-session-details-price"]',
		);

		expect(price.text()).toBe('agentSessions.timeline.credits:{"count":"3.46"}');
	});

	it('updates the displayed details when props change', async () => {
		const wrapper = mountDetails();

		await wrapper.setProps({
			metadata: {
				trigger: { source: null, icon: 'calendar', label: 'Schedule' },
				totalTokens: 1000000,
				totalCost: 0.5,
				durationLabel: '1 minute',
			},
		});

		expect(wrapper.text()).toContain('Schedule');
		expect(tokensRow(wrapper).text()).toBe('1M$0.5');
		expect(wrapper.text()).toContain('1 minute');
		expect(wrapper.text()).not.toContain('Slack');
	});
});
