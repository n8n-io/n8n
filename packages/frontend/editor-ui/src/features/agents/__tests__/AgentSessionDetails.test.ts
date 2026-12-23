import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { computed } from 'vue';

import { SESSION_TIMELINE_FIX_ERRORS_KEY } from '@/features/agents/components/agentChatInjectionKeys';
import AgentSessionDetails from '@/features/agents/components/session-details/AgentSessionDetails.vue';
import type { TimelineItem } from '@/features/agents/session-timeline.types';
import type { SessionTimelineMetadata } from '@/features/agents/types';

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, string> }) =>
			options?.interpolate ? `${key}:${JSON.stringify(options.interpolate)}` : key,
	}),
}));

vi.mock('@n8n/design-system', () => ({
	N8nText: { template: '<span><slot /></span>' },
	N8nIcon: { template: '<i :data-icon="icon"></i>', props: ['icon'] },
	N8nTooltip: { template: '<span :data-content="content"><slot /></span>', props: ['content'] },
	N8nScrollArea: { template: '<div><slot /></div>' },
	N8nIconButton: {
		template: '<button v-bind="$attrs" @click="$emit(\'click\')" />',
		emits: ['click'],
	},
}));

const metadata: SessionTimelineMetadata = {
	trigger: { source: 'slack', icon: 'message-circle', label: 'Slack' },
	totalTokens: 1250,
	totalCost: 0.012,
	durationLabel: '12 seconds',
};

enableAutoUnmount(afterEach);

function mountDetails(overrides: Partial<SessionTimelineMetadata> = {}) {
	return mount(AgentSessionDetails, {
		props: { metadata: { ...metadata, ...overrides }, items: [] },
	});
}

function tokensRow(wrapper: ReturnType<typeof mountDetails>) {
	return wrapper.get('[data-testid="agent-session-details-tokens"]');
}

function tokenCount(wrapper: ReturnType<typeof mountDetails>) {
	return tokensRow(wrapper).get('[data-content]').attributes('data-content');
}

describe('AgentSessionDetails metadata', () => {
	it('displays the trigger, tokens, cost, and duration', () => {
		const wrapper = mountDetails();
		const list = wrapper.get('[data-testid="agent-session-details-metadata"]');

		expect(list.findAll('li')).toHaveLength(3);
		expect(list.find('[data-icon="message-circle"]').exists()).toBe(true);
		expect(list.text()).toContain('Slack');
		expect(tokensRow(wrapper).text()).toBe('$0.012');
		expect(tokenCount(wrapper)).toBe('agentSessions.details.tokenCount:{"count":"1.3K"}');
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
		expect(tokenCount(mountDetails({ totalTokens }))).toBe(
			`agentSessions.details.tokenCount:{"count":"${expected}"}`,
		);
	});

	it.each([
		[0, '0'],
		[0.123456, '0.1235'],
		[1.5, '1.5'],
	])('formats cost %s as %s', (totalCost, expected) => {
		expect(tokensRow(mountDetails({ totalCost })).text()).toContain(`$${expected}`);
	});

	it('shows the token count instead of a price when the cost is unknown', () => {
		const wrapper = mountDetails({ totalCost: null });

		expect(tokensRow(wrapper).text()).toBe('agentSessions.details.tokenCount:{"count":"1.3K"}');
	});

	it('shows no token row when the cost is unknown and there are no tokens', () => {
		const wrapper = mountDetails({ totalCost: null, totalTokens: 0 });

		expect(wrapper.find('[data-testid="agent-session-details-tokens"]').exists()).toBe(false);
	});

	it('shows credits instead of the cost when the session used Assistant credits', () => {
		const price = mountDetails({ totalCredits: 3.456 }).get(
			'[data-testid="agent-session-details-tokens"]',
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
		expect(tokensRow(wrapper).text()).toBe('$0.5');
		expect(tokenCount(wrapper)).toBe('agentSessions.details.tokenCount:{"count":"1M"}');
		expect(wrapper.text()).toContain('1 minute');
		expect(wrapper.text()).not.toContain('Slack');
	});
});

describe('AgentSessionDetails context', () => {
	const usage = {
		inputTokens: 26_328,
		cacheReadTokens: 25_864,
		cacheWriteTokens: 460,
		outputTokens: 43,
		totalTokens: 26_371,
		turns: 3,
	};

	it('shows the token split of the whole session', () => {
		const detail = mountDetails({ usage }).get('[data-testid="agent-session-details-usage"]');

		expect(detail.text()).not.toContain('25,864');
		expect(detail.text()).not.toContain('26,371');
		expect(detail.text()).toContain('98%');
	});

	it('shows the saved session total in the section header', () => {
		const total = mountDetails({ usage }).get('[data-testid="agent-session-details-usage-total"]');

		expect(total.text()).toBe('26.4K');
	});

	it('hides the context when the session has no saved turns', () => {
		const wrapper = mountDetails({ usage: { ...usage, turns: 0 } });

		expect(wrapper.find('[data-testid="agent-session-details-usage"]').exists()).toBe(false);
	});
});

describe('AgentSessionDetails alerts', () => {
	const failedExecution: TimelineItem = {
		kind: 'execution-error',
		executionId: 'e-1',
		executionStatus: 'error',
		timestamp: 100,
	};
	const pendingRequest: TimelineItem = {
		kind: 'suspension',
		executionId: 'e-2',
		toolCallId: 'tc-1',
		hitlRequestType: 'approval',
		hitlToolDisplayName: 'Delete row',
		timestamp: 200,
	};

	function mountWithItems(items: TimelineItem[], fixErrors?: () => void) {
		return mount(AgentSessionDetails, {
			props: { metadata, items },
			global: {
				provide: fixErrors
					? { [SESSION_TIMELINE_FIX_ERRORS_KEY]: { isAvailable: computed(() => true), fixErrors } }
					: {},
			},
		});
	}

	it('hides the alerts when the session has none', () => {
		const wrapper = mountWithItems([{ kind: 'agent', executionId: 'e-1', timestamp: 0 }]);

		expect(wrapper.find('[data-testid="agent-session-details-alerts"]').exists()).toBe(false);
	});

	it('shows each alert with its kind and the status of a request', () => {
		const wrapper = mountWithItems([failedExecution, pendingRequest]);
		const rows = wrapper.get('[data-testid="agent-session-details-alerts"]').findAll('li');

		expect(rows.map((row) => row.attributes('data-testid'))).toEqual([
			'agent-session-details-alert-error',
			'agent-session-details-alert-approval',
		]);
		expect(rows[1].find('[data-testid="agent-session-details-alert-dot"]').exists()).toBe(true);
		expect(rows[1].find('[data-testid="agent-session-details-alert-status"]').exists()).toBe(false);
	});

	it.each([
		['approved', 'agentSessions.timeline.approved'],
		['declined', 'agentSessions.timeline.declined'],
		['responded', 'agentSessions.details.responded'],
	] as const)(
		'shows a request that was %s with its status and no pulse dot',
		(hitlResponseStatus, label) => {
			const wrapper = mountWithItems([
				pendingRequest,
				{
					kind: 'hitl-response',
					executionId: 'e-2',
					toolCallId: 'tc-1',
					hitlRequestType: 'approval',
					hitlResponseStatus,
					timestamp: 300,
				},
			]);
			const row = wrapper.get('[data-testid="agent-session-details-alert-approval"]');

			expect(row.find('[data-icon="user-check"]').exists()).toBe(true);
			expect(row.find('[data-testid="agent-session-details-alert-dot"]').exists()).toBe(false);
			expect(row.get('[data-testid="agent-session-details-alert-status"]').text()).toBe(label);
		},
	);

	it('fixes the errors with the Assistant when the host allows it', async () => {
		const fixErrors = vi.fn();
		const wrapper = mountWithItems([failedExecution], fixErrors);

		await wrapper.get('[data-testid="agent-session-details-fix-error"]').trigger('click');

		expect(fixErrors).toHaveBeenCalledOnce();
	});

	it('shows no fix button for alerts that are not errors', () => {
		const wrapper = mountWithItems(
			[{ ...failedExecution, guardrailCode: 'budget.session' }, pendingRequest],
			vi.fn(),
		);

		expect(wrapper.find('[data-testid="agent-session-details-fix-error"]').exists()).toBe(false);
	});

	it('shows no fix button when the host does not allow it', () => {
		const wrapper = mountWithItems([failedExecution]);

		expect(wrapper.find('[data-testid="agent-session-details-fix-error"]').exists()).toBe(false);
	});
});
