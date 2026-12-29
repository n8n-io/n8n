/* eslint-disable import-x/no-extraneous-dependencies -- test-only Vue mounting */
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

import AgentRunSidePane from '@/features/agents/components/AgentRunSidePane.vue';

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, string> }) =>
			options?.interpolate ? `${key} ${JSON.stringify(options.interpolate)}` : key,
	}),
}));

vi.mock('@/features/agents/components/AgentChatMessageList.vue', () => ({
	default: {
		name: 'AgentChatMessageList',
		props: ['messages', 'messagingState'],
		template: '<div data-test-id="message-list" />',
	},
}));
vi.mock('@/features/agents/components/AgentSessionTimelinePanel.vue', () => ({
	default: { name: 'AgentSessionTimelinePanel', template: '<div />' },
}));

function mountPane(verdict: 'achieved' | 'not_achieved') {
	return mount(AgentRunSidePane, {
		props: {
			projectId: 'p-1',
			agentId: 'a-1',
			title: 'Refund over the limit',
			demoTile: {
				id: 'refund',
				title: 'Refund over the limit',
				phase: 'ended',
				lines: [],
				conversation: {
					question: 'I want a refund.',
					tool: 'Read the refund policy',
					reply: 'Explained the limit',
					goal: 'Get a refund',
					verdict,
					model: 'gpt-5.4-mini',
				},
			},
		},
	});
}

describe('AgentRunSidePane', () => {
	it('shows a demo test as the messages of a test chat, with its model and verdict', () => {
		const wrapper = mountPane('not_achieved');

		const list = wrapper.getComponent({ name: 'AgentChatMessageList' });
		const messages = list.props('messages') as Array<{ role: string; content: string }>;
		expect(messages.map((message) => [message.role, message.content])).toEqual([
			['user', 'I want a refund.'],
			['assistant', 'Explained the limit'],
		]);
		expect(wrapper.text()).toContain('agentImprove.testPane.model {"model":"gpt-5.4-mini"}');
		expect(wrapper.get('[data-test-id="agent-run-side-pane-verdict"]').text()).toContain(
			'agentImprove.testPane.missed',
		);
	});

	it('closes from its close button', async () => {
		const wrapper = mountPane('achieved');

		await wrapper.get('[data-test-id="agent-run-side-pane-close"]').trigger('click');

		expect(wrapper.emitted('close')).toHaveLength(1);
	});
});
