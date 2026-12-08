import { createTestingPinia } from '@pinia/testing';
import { flushPromises, mount } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { h } from 'vue';
import AgentChatMessageList from '../components/AgentChatMessageList.vue';
import type { ChatMessage, ToolCall } from '@/features/ai/shared/agentsChat/types';

vi.mock('@/features/agents/components/AgentChatMessageActions.vue', () => ({
	default: { template: '<div data-testid="message-actions" />' },
}));

vi.mock('@/features/agents/components/AgentMarkdownChunk.vue', () => ({
	default: { props: ['source'], template: '<div>{{ source }}</div>' },
}));

const toolCall: ToolCall = {
	tool: 'search',
	toolCallId: 'call-1',
	input: { query: 'n8n' },
	state: 'done',
};

function mountList(messages: ChatMessage[]) {
	return mount(AgentChatMessageList, {
		props: { messages, messagingState: 'idle' },
		slots: { 'reply-end': () => h('div', { 'data-testid': 'reply-end' }) },
	});
}

describe('AgentChatMessageList reply-end slot', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
	});

	it('renders once, in the last assistant reply', async () => {
		const wrapper = mountList([
			{ id: 'u1', role: 'user', content: 'Hi', status: 'success' },
			{ id: 'a1', role: 'assistant', content: 'First reply', status: 'success' },
			{ id: 'u2', role: 'user', content: 'Again', status: 'success' },
			{ id: 'a2', role: 'assistant', content: 'Second reply', status: 'success' },
		]);
		await flushPromises();

		const slots = wrapper.findAll('[data-testid="reply-end"]');
		expect(slots).toHaveLength(1);
		const html = wrapper.html();
		expect(html.indexOf('data-testid="reply-end"')).toBeGreaterThan(html.indexOf('Second reply'));
	});

	it('renders in a reply that ran tools', async () => {
		const wrapper = mountList([
			{ id: 'u1', role: 'user', content: 'Search', status: 'success' },
			{
				id: 'a1',
				role: 'assistant',
				content: 'Found it',
				status: 'success',
				toolCalls: [toolCall],
			},
		]);
		await flushPromises();

		expect(wrapper.findAll('[data-testid="reply-end"]')).toHaveLength(1);
	});

	it('renders in a reply that only has a background job signal', async () => {
		const wrapper = mountList([
			{ id: 'u1', role: 'user', content: 'Research', status: 'success' },
			{
				id: 'a1',
				role: 'assistant',
				content: '',
				status: 'success',
				backgroundJobSignal: {
					isFinal: true,
					tasks: [{ id: 'job', title: 'Research', kind: 'subagent', status: 'completed' }],
				},
			},
		]);
		await flushPromises();

		expect(wrapper.findAll('[data-testid="reply-end"]')).toHaveLength(1);
	});

	it('renders nothing before the agent replies', async () => {
		const wrapper = mountList([{ id: 'u1', role: 'user', content: 'Hi', status: 'success' }]);
		await flushPromises();

		expect(wrapper.find('[data-testid="reply-end"]').exists()).toBe(false);
	});
});
