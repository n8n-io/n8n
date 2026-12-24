import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AgentChatMessageList from '../components/AgentChatMessageList.vue';
import type { ChatMessage } from '@/features/ai/shared/agentsChat/types';

/**
 * The scroll position and the load trigger belong to `N8nChatScrollArea`.
 * These tests cover only what the list shows for older messages.
 */

vi.mock('@/features/agents/components/AgentChatMessageActions.vue', () => ({
	default: { template: '<div />' },
}));

vi.mock('@/features/agents/components/AgentMarkdownChunk.vue', () => ({
	default: { props: ['source'], template: '<div>{{ source }}</div>' },
}));

function message(id: string, role: ChatMessage['role'], createdAt?: number): ChatMessage {
	return { id, role, content: `${role} ${id}`, status: 'success', createdAt };
}

beforeEach(() => setActivePinia(createPinia()));

describe('AgentChatMessageList older messages', () => {
	it('adds a timestamp divider between pages only when the revealed gap exceeds the window', async () => {
		const baseTime = new Date('2026-04-26T14:00:00').getTime();
		const newest = [message('u2', 'user', baseTime), message('a2', 'assistant', baseTime)];
		const wrapper = mount(AgentChatMessageList, {
			props: { messages: newest, messagingState: 'idle' },
		});
		await flushPromises();
		const dividers = () => wrapper.findAll('[data-testid="agent-chat-timestamp-divider"]');
		expect(dividers()).toHaveLength(0);

		const recentOlder = [
			message('u1', 'user', baseTime - 2 * 60_000),
			message('a1', 'assistant', baseTime - 2 * 60_000),
			...newest,
		];
		await wrapper.setProps({ messages: recentOlder });

		expect(dividers()).toHaveLength(0);

		await wrapper.setProps({
			messages: [
				message('u0', 'user', baseTime - 2 * 60 * 60_000),
				message('a0', 'assistant', baseTime - 2 * 60 * 60_000),
				...recentOlder,
			],
		});

		expect(dividers()).toHaveLength(1);
		expect(dividers()[0].element.nextElementSibling?.textContent).toContain('user u1');
	});

	it('shows a spinner while older messages load', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [message('u1', 'user')],
				messagingState: 'idle',
				loadingOlderMessages: true,
			},
		});

		expect(wrapper.find('[data-testid="agent-chat-older-messages-loading"]').exists()).toBe(true);
	});

	it('shows a retry after a failed load and emits the retry', async () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [message('u1', 'user')],
				messagingState: 'idle',
				loadOlderMessagesFailed: true,
			},
		});

		const error = wrapper.find('[data-testid="agent-chat-older-messages-error"]');
		expect(error.exists()).toBe(true);
		expect(error.attributes('role')).toBe('alert');

		await error.find('button').trigger('click');

		expect(wrapper.emitted('retry-load-older')).toHaveLength(1);
	});
});
