import { mount } from '@vue/test-utils';
import { createRouter, createMemoryHistory } from 'vue-router';
import { describe, it, expect } from 'vitest';
import { AGENT_SESSION_DETAIL_VIEW } from '@/features/agents/constants';
import SessionWakeupItem from '@/features/agents/components/timeline-items/SessionWakeupItem.vue';
import type { TimelineItem } from '@/features/agents/session-timeline.types';

function makeRouter() {
	return createRouter({
		history: createMemoryHistory(),
		routes: [
			{
				path: '/projects/:projectId/agents/:agentId/sessions/:threadId',
				name: AGENT_SESSION_DETAIL_VIEW,
				component: { template: '<div />' },
			},
		],
	});
}

describe('SessionWakeupItem', () => {
	it('renders "Woke up at" without a new-session link for same_session wakeups', () => {
		const item: TimelineItem = {
			id: 'wakeup:timer-1',
			kind: 'wakeup',
			executionId: 'wakeup:timer-1',
			timestamp: Date.parse('2026-12-15T17:26:47.000Z'),
			content: 'Confirm wake timer works',
			wakeupTimer: {
				id: 'timer-1',
				wakeAt: '2026-12-15T17:26:47.000Z',
				firedAt: '2026-12-15T17:26:47.000Z',
				status: 'fired',
				mode: 'same_session',
				reason: 'Confirm wake timer works',
				createdAt: '2026-12-15T17:25:47.000Z',
			},
		};

		const wrapper = mount(SessionWakeupItem, {
			props: { item, selected: false, projectId: 'proj-1', agentId: 'agent-1' },
			global: { plugins: [makeRouter()] },
		});

		expect(wrapper.text()).toContain('Woke up at');
		expect(wrapper.find('[data-test-id="session-wakeup-new-session-link"]').exists()).toBe(false);
	});

	it('renders "Woke up in a new session at" with a link to the spawned session for new_session wakeups', () => {
		const item: TimelineItem = {
			id: 'wakeup:timer-2',
			kind: 'wakeup',
			executionId: 'wakeup:timer-2',
			timestamp: Date.parse('2026-12-15T18:00:00.000Z'),
			content: 'Check evening deals in a fresh session',
			wakeupTimer: {
				id: 'timer-2',
				wakeAt: '2026-12-15T18:00:00.000Z',
				firedAt: '2026-12-15T18:00:00.000Z',
				status: 'fired',
				mode: 'new_session',
				targetThreadId: 'wakeup-timer-2',
				reason: 'Check evening deals in a fresh session',
				createdAt: '2026-12-15T17:25:47.000Z',
			},
		};

		const wrapper = mount(SessionWakeupItem, {
			props: { item, selected: false, projectId: 'proj-1', agentId: 'agent-1' },
			global: { plugins: [makeRouter()] },
		});

		expect(wrapper.text()).toContain('Woke up in a new session at');
		const link = wrapper.get('[data-test-id="session-wakeup-new-session-link"]');
		expect(link.text()).toContain('Open new session');
		expect(link.attributes('href')).toBe('/projects/proj-1/agents/agent-1/sessions/wakeup-timer-2');
	});
});
