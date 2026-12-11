import type { AgentPersistedMessageDto, AgentSseEvent } from '@n8n/api-types';
import { createTestingPinia } from '@pinia/testing';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, ref } from 'vue';

import AgentChatMessageList from '../components/AgentChatMessageList.vue';
import { useAgentChatStream } from '../composables/useAgentChatStream';
import { convertDbMessages } from '@/features/ai/shared/agentsChat/messageMappers';
import type { ChatMessage } from '@/features/ai/shared/agentsChat/types';

/**
 * A failed run keeps the reply text that arrived before the failure. Only the
 * separate error notice of the run gets the error style. The tests send the
 * messages from the real history mapper and the real live stream into the real
 * message list.
 */

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: 'http://localhost:5678' } }),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: vi.fn() }),
}));

vi.mock('@/app/stores/pushConnection.store', () => ({
	usePushConnectionStore: () => ({
		pushConnect: vi.fn(),
		isConnected: false,
		addEventListener: () => () => {},
	}),
}));

vi.mock('../composables/useAgentApi', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../composables/useAgentApi')>();
	return {
		...actual,
		getAgentChatQueue: vi.fn().mockResolvedValue({ items: [] }),
		getChatMessages: vi.fn().mockRejectedValue({ httpStatusCode: 404 }),
		getTestChatMessages: vi.fn().mockRejectedValue({ httpStatusCode: 404 }),
	};
});

vi.mock('@/features/agents/components/AgentChatMessageActions.vue', () => ({
	default: { template: '<div />' },
}));

vi.mock('@/features/agents/components/AgentMarkdownChunk.vue', () => ({
	default: { props: ['source'], template: '<div data-testid="markdown-chunk">{{ source }}</div>' },
}));

const ERROR_NOTICE = '[data-testid="agent-chat-error-notice"]';
const RESTART_ERROR =
	'Agent execution stopped because n8n restarted, for example after a crash or an update.';
const PROVIDER_ERROR = 'The model provider returned an error.';

function mountList(messages: ChatMessage[]) {
	return mount(AgentChatMessageList, {
		props: { messages, messagingState: 'idle' },
		global: { plugins: [createTestingPinia()] },
	});
}

function textsIn(wrapper: ReturnType<typeof mountList>, selector: string): string[] {
	return wrapper.findAll(selector).map((element) => element.text());
}

function interruptedTurn(
	content: AgentPersistedMessageDto['content'],
	executionError = RESTART_ERROR,
): AgentPersistedMessageDto[] {
	return [
		{
			id: 'exec-1:user',
			role: 'user',
			content: [{ type: 'text', text: 'Write an essay about automation.' }],
			executionId: 'exec-1',
		},
		{
			id: 'exec-1:assistant',
			role: 'assistant',
			content,
			executionId: 'exec-1',
			executionStatus: 'interrupted',
			executionError,
		},
	];
}

describe('AgentChatMessageList — failed run after a history reload', () => {
	it('shows only the run error as an error, not the partial reply', () => {
		const messages = convertDbMessages(
			interruptedTurn([{ type: 'text', text: 'Water mills were the first machines.' }]),
		);

		const wrapper = mountList(messages);

		expect(textsIn(wrapper, ERROR_NOTICE)).toEqual([RESTART_ERROR]);
		expect(textsIn(wrapper, '[data-testid="markdown-chunk"]')).toContain(
			'Water mills were the first machines.',
		);
		wrapper.unmount();
	});

	it('keeps the partial reply plain after tool steps', () => {
		const messages = convertDbMessages(
			interruptedTurn([
				{
					type: 'tool-call',
					toolCallId: 'tc-1',
					toolName: 'lookup',
					input: {},
					state: 'resolved',
					output: 'ok',
				},
				{ type: 'text', text: 'Water mills were the first machines.' },
			]),
		);

		const wrapper = mountList(messages);

		expect(textsIn(wrapper, ERROR_NOTICE)).toEqual([RESTART_ERROR]);
		expect(textsIn(wrapper, '[data-testid="markdown-chunk"]')).toContain(
			'Water mills were the first machines.',
		);
		wrapper.unmount();
	});

	it('shows the run error as an error when the run failed after tool steps only', () => {
		const messages = convertDbMessages(
			interruptedTurn(
				[{ type: 'tool-call', toolCallId: 'tc-1', toolName: 'lookup', input: {} }],
				PROVIDER_ERROR,
			),
		);

		const wrapper = mountList(messages);

		expect(textsIn(wrapper, ERROR_NOTICE)).toEqual([PROVIDER_ERROR]);
		wrapper.unmount();
	});

	it('shows the run error as an error when the run failed before any output', () => {
		const messages = convertDbMessages(interruptedTurn([], PROVIDER_ERROR));

		const wrapper = mountList(messages);

		expect(textsIn(wrapper, ERROR_NOTICE)).toEqual([PROVIDER_ERROR]);
		wrapper.unmount();
	});
});

describe('AgentChatMessageList — failed run in the live stream', () => {
	let originalFetch: typeof fetch;
	const scopes: Array<ReturnType<typeof effectScope>> = [];

	beforeEach(() => {
		originalFetch = globalThis.fetch;
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
		for (const scope of scopes.splice(0)) scope.stop();
	});

	function sseResponse(events: AgentSseEvent[]): Response {
		const encoder = new TextEncoder();
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				for (const event of events) {
					controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
				}
				controller.close();
			},
		});
		return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
	}

	async function streamTurn(events: AgentSseEvent[]): Promise<ChatMessage[]> {
		globalThis.fetch = vi.fn(async () =>
			sseResponse([
				{ type: 'execution-started', executionId: 'exec-live', sessionId: 'thread-1' },
				...events,
			]),
		);
		const scope = effectScope();
		scopes.push(scope);
		const hook = scope.run(() => useAgentChatStream({ projectId: ref('p1'), agentId: ref('a1') }))!;
		await hook.sendMessage('Write an essay about automation.');
		await flushPromises();
		return hook.messages.value;
	}

	it('shows only the error notice as an error when the reply fails mid-way', async () => {
		const messages = await streamTurn([
			{ type: 'text-delta', id: 'text-1', delta: 'Water mills were the first machines.' },
			{ type: 'error', message: PROVIDER_ERROR, errorCode: 'runtime_error' },
		]);

		const wrapper = mountList(messages);

		expect(textsIn(wrapper, ERROR_NOTICE)).toEqual([PROVIDER_ERROR]);
		expect(textsIn(wrapper, '[data-testid="markdown-chunk"]')).toContain(
			'Water mills were the first machines.',
		);
		wrapper.unmount();
	});

	it('keeps the final reply of a tool run plain when it fails mid-way', async () => {
		const messages = await streamTurn([
			{ type: 'start-step' },
			{ type: 'tool-call', toolCallId: 'tc-1', toolName: 'lookup', input: {} },
			{ type: 'tool-result', toolCallId: 'tc-1', toolName: 'lookup', output: 'ok' },
			{ type: 'finish-step' },
			{ type: 'start-step' },
			{ type: 'text-delta', id: 'text-1', delta: 'Water mills were the first machines.' },
			{ type: 'error', message: PROVIDER_ERROR, errorCode: 'runtime_error' },
		]);

		const wrapper = mountList(messages);

		expect(textsIn(wrapper, ERROR_NOTICE)).toEqual([PROVIDER_ERROR]);
		expect(textsIn(wrapper, '[data-testid="markdown-chunk"]')).toContain(
			'Water mills were the first machines.',
		);
		wrapper.unmount();
	});
});
