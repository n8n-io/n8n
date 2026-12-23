import { describe, it, expect, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import AgentSessionListItem from '@/features/agents/components/AgentSessionListItem.vue';
import type { SessionTreeRow } from '@/features/agents/utils/session-tree';

vi.mock('@/features/agents/composables/useAgentsN8nChatVariantC', () => ({
	n8nChatOriginLabelKey: () => 'agentSessions.origin.n8nChat',
}));

enableAutoUnmount(afterEach);

function makeRow(overrides: Partial<SessionTreeRow['thread']> = {}): SessionTreeRow {
	return {
		thread: {
			id: 'thread-1',
			agentId: 'agent-1',
			agentName: 'Release Monitor',
			projectId: 'project-1',
			title: 'Monitor staging deployment',
			emoji: null,
			sessionNumber: 1,
			totalPromptTokens: 1000,
			totalCompletionTokens: 200,
			totalCost: 0.005,
			totalDuration: 1200,
			createdAt: '2026-12-14T12:00:00.000Z',
			updatedAt: '2026-12-14T12:05:00.000Z',
			firstMessage: 'Check staging in 30m',
			source: 'chat',
			status: 'awaiting',
			nextWakeAt: '2026-12-14T12:30:00.000Z',
			latestActivity: null,
			canContinueInPreview: true,
			parentThreadId: null,
			parentAgentId: null,
			taskId: null,
			failureSummary: null,
			...overrides,
		},
		depth: 0,
		hasChildren: false,
		isLast: true,
		guides: [],
	};
}

describe('AgentSessionListItem', () => {
	const mountItem = (overrides: Partial<SessionTreeRow['thread']> = {}) =>
		mount(AgentSessionListItem, {
			props: {
				row: makeRow(overrides),
				projectId: 'project-1',
				agentId: 'agent-1',
				actions: [],
			},
			global: {
				stubs: {
					RouterLink: { template: '<a><slot /></a>' },
					N8nDropdownMenu: { template: '<div />' },
					N8nIconButton: { template: '<button />' },
					N8nTooltip: { template: '<div><slot /></div>' },
					N8nVisuallyHidden: { template: '<span><slot /></span>' },
					AgentGoldCaseToggle: { template: '<div />' },
					N8nIcon: {
						props: ['icon', 'color'],
						template: '<i :data-icon="icon" :data-color="color" />',
					},
					N8nSpinner: {
						props: ['size'],
						template: '<span data-spinner="true" />',
					},
					N8nBadge: {
						template: '<span><slot /></span>',
					},
					N8nText: {
						template: '<span><slot /></span>',
					},
				},
			},
		});

	it('renders the running spinner and inline "Waking up in" label for a future wakeup without a pill', () => {
		const futureWakeAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
		const wrapper = mountItem({ nextWakeAt: futureWakeAt });

		expect(wrapper.find('[data-spinner="true"]').exists()).toBe(true);
		const wakeLabel = wrapper.get('[data-test-id="agent-session-wake-label"]');
		expect(wakeLabel.text()).toContain('Waking up in 30m');
		expect(wrapper.find('[data-test-id="agent-session-wake-pill"]').exists()).toBe(false);
	});

	it('renders "Waking up soon" with a visually hidden timestamp when a pending wakeup is past due', () => {
		const wrapper = mountItem({ nextWakeAt: '2026-12-14T12:30:00.000Z' });

		const wakeLabel = wrapper.get('[data-test-id="agent-session-wake-label"]');
		expect(wakeLabel.text()).toContain('Waking up soon');
		expect(wakeLabel.text()).toContain('Dec 14');
	});

	it('keeps the circle icon for awaiting sessions without a pending wakeup', () => {
		const wrapper = mountItem({ status: 'awaiting', nextWakeAt: null });

		expect(wrapper.find('i[data-icon="circle"][data-color="secondary"]').exists()).toBe(true);
		expect(wrapper.find('[data-test-id="agent-session-wake-label"]').exists()).toBe(false);
	});

	it('still shows the pending wake time when the latest turn errored', () => {
		const futureWakeAt = new Date(Date.now() + 20 * 60 * 1000).toISOString();
		const wrapper = mountItem({ status: 'error', nextWakeAt: futureWakeAt });

		expect(wrapper.find('i[data-icon="circle-alert"][data-color="danger"]').exists()).toBe(true);
		expect(wrapper.find('[data-spinner="true"]').exists()).toBe(false);
		expect(wrapper.get('[data-test-id="agent-session-wake-label"]').text()).toContain(
			'Waking up in 20m',
		);
	});
});
