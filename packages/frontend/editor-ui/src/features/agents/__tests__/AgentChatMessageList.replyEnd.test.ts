import { createTestingPinia } from '@pinia/testing';
import { flushPromises, mount } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { h } from 'vue';
import AgentChatMessageList from '@/features/agents/components/AgentChatMessageList.vue';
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

function mountList(messages: ChatMessage[], replyEndKey?: string) {
	return mount(AgentChatMessageList, {
		props: { messages, messagingState: 'idle', replyEndKey },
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

	it.each<{ case: string; reply: Partial<ChatMessage> }>([
		{ case: 'ran tools', reply: { content: 'Found it', toolCalls: [toolCall] } },
		{
			case: 'only has a background job signal',
			reply: {
				content: '',
				backgroundJobSignal: {
					isFinal: true,
					tasks: [{ id: 'job', title: 'Research', kind: 'subagent', status: 'completed' }],
				},
			},
		},
	])('renders in a reply that $case', async ({ reply }) => {
		const wrapper = mountList([
			{ id: 'u1', role: 'user', content: 'Search', status: 'success' },
			{ id: 'a1', role: 'assistant', content: '', status: 'success', ...reply },
		]);
		await flushPromises();

		expect(wrapper.findAll('[data-testid="reply-end"]')).toHaveLength(1);
	});

	describe('with a replyEndKey', () => {
		const firstTurn: ChatMessage[] = [
			{ id: 'u1', role: 'user', content: 'Hi', status: 'success' },
			{ id: 'a1', role: 'assistant', content: 'First reply', status: 'success' },
		];
		const secondTurn: ChatMessage[] = [
			...firstTurn,
			{ id: 'u2', role: 'user', content: 'Again', status: 'success' },
			{ id: 'a2', role: 'assistant', content: 'Second reply', status: 'success' },
		];

		function slotFollows(wrapper: ReturnType<typeof mountList>, text: string) {
			const html = wrapper.html();
			const slotAt = html.indexOf('data-testid="reply-end"');
			const textAt = html.indexOf(text);
			return slotAt > textAt && !html.slice(textAt, slotAt).includes('Again');
		}

		it('stays under its reply when the chat continues', async () => {
			const wrapper = mountList(firstTurn, 'card');
			await flushPromises();

			await wrapper.setProps({ messages: secondTurn });
			await flushPromises();

			expect(wrapper.findAll('[data-testid="reply-end"]')).toHaveLength(1);
			expect(slotFollows(wrapper, 'First reply')).toBe(true);
		});

		it('stays under its reply when the history reload gives the reply a new id', async () => {
			const streamed: ChatMessage[] = [
				{ id: 'u1', role: 'user', content: 'Hi', status: 'success' },
				{ id: 'temp-a1', role: 'assistant', content: 'First reply', status: 'success' },
			];
			const wrapper = mountList(streamed, 'card');
			await flushPromises();
			await wrapper.setProps({ messages: firstTurn });
			await flushPromises();

			await wrapper.setProps({ messages: secondTurn });
			await flushPromises();

			expect(slotFollows(wrapper, 'First reply')).toBe(true);
		});

		it('moves to the latest reply when the key changes', async () => {
			const wrapper = mountList(firstTurn, 'card');
			await flushPromises();
			await wrapper.setProps({ messages: secondTurn });

			await wrapper.setProps({ replyEndKey: 'other-card' });
			await flushPromises();

			const html = wrapper.html();
			expect(html.indexOf('data-testid="reply-end"')).toBeGreaterThan(html.indexOf('Second reply'));
		});

		it('follows the latest reply without a key', async () => {
			const wrapper = mountList(firstTurn);
			await flushPromises();

			await wrapper.setProps({ messages: secondTurn });
			await flushPromises();

			const html = wrapper.html();
			expect(html.indexOf('data-testid="reply-end"')).toBeGreaterThan(html.indexOf('Second reply'));
		});
	});

	it('renders nothing before the agent replies', async () => {
		const wrapper = mountList([{ id: 'u1', role: 'user', content: 'Hi', status: 'success' }]);
		await flushPromises();

		expect(wrapper.find('[data-testid="reply-end"]').exists()).toBe(false);
	});
});
