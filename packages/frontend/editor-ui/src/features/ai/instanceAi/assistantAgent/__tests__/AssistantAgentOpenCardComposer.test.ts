/**
 * Mounts the real chat panel and the real chat stream with the Assistant card
 * extension, as an Assistant host does. Only the history request and `fetch`
 * are mocked, so the test sees the requests that a send makes.
 */
import { defineComponent, h, ref, type PropType } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { waitFor } from '@testing-library/vue';
import type { AgentChatMessagesResponse } from '@n8n/api-types';

import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { usePushConnectionStore } from '@/app/stores/pushConnection.store';
import AgentChatPanel from '@/features/agents/components/AgentChatPanel.vue';

import type { AgentsChatInteractionExtension } from '@/features/ai/shared/agentsChat/interactionRegistry';

import { assistantConfirmationExtension } from '../assistantConfirmation';
import { ASSISTANT_AGENT_ID } from '../assistantAgentThreads';

const { getChatMessagesMock } = vi.hoisted(() => ({ getChatMessagesMock: vi.fn() }));

vi.mock('@/features/agents/composables/useAgentApi', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@/features/agents/composables/useAgentApi')>();
	return {
		...actual,
		getChatMessages: getChatMessagesMock,
		getAgentChatQueue: vi.fn(async () => ({ items: [], steerableExecutionId: null })),
	};
});

const THREAD_ID = 'thread-1';
const STEER_TEXT = 'Reply with exactly the word INTERRUPTED';
const HOST_TEXT = 'Build a daily digest';

/** A thread whose last turn waits on an Assistant approval card. */
const historyWithOpenApproval: AgentChatMessagesResponse = {
	messages: [
		{
			id: 'm-user',
			role: 'user',
			content: [{ type: 'text', text: 'Create a data table named orphan_x' }],
		},
		{
			id: 'm-assistant',
			role: 'assistant',
			content: [
				{
					type: 'tool-call',
					toolName: 'data-tables',
					toolCallId: 'tc-approval',
					input: { action: 'create', name: 'orphan_x' },
					state: 'pending',
				},
			],
		},
	],
	openSuspensions: [
		{
			toolCallId: 'tc-approval',
			runId: 'run-approval',
			suspendPayload: {
				requestId: 'request-1',
				message: 'Create the data table "orphan_x"?',
				severity: 'warning',
			},
		},
	],
	activeExecutionId: null,
};

const fetchMock = vi.fn<typeof fetch>();

function resumeRequests() {
	return fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/resume'));
}

/**
 * Mounts the panel the way an Assistant host does. The host button sends a
 * message from outside the composer, as a suggestion click does.
 */
const Host = defineComponent({
	props: {
		panelProps: { type: Object as PropType<Record<string, unknown>>, default: () => ({}) },
	},
	setup(props) {
		const panel = ref<InstanceType<typeof AgentChatPanel>>();
		return () => [
			h(AgentChatPanel, {
				ref: panel,
				projectId: 'project-1',
				agentId: ASSISTANT_AGENT_ID,
				mode: 'inline',
				continueSessionId: THREAD_ID,
				agentConfig: null,
				agentStatus: 'production',
				connectedTriggers: [],
				channel: 'system',
				interactionExtensions: [assistantConfirmationExtension],
				...props.panelProps,
			}),
			h('button', {
				'data-test-id': 'host-send',
				onClick: () => panel.value?.sendMessageFromOutside(HOST_TEXT),
			}),
		];
	},
});

const renderHost = createComponentRenderer(Host);

async function renderWithOpenCard(props: Record<string, unknown> = {}) {
	const pinia = createTestingPinia();
	mockedStore(usePushConnectionStore).addEventListener.mockReturnValue(() => {});
	const result = renderHost({ pinia, props: { panelProps: props } });
	// The card is an async component, so its first import can be slow.
	await waitFor(
		() =>
			expect(
				result.container.querySelector('[data-test-id="assistant-agent-approval"]'),
			).not.toBeNull(),
		{ timeout: 10_000 },
	);
	const composer = result.container.querySelector('textarea');
	if (!composer) throw new Error('The composer did not render');
	return { ...result, composer };
}

describe('Assistant composer while a card waits for an answer', () => {
	const originalFetch = globalThis.fetch;

	beforeEach(() => {
		getChatMessagesMock.mockResolvedValue(structuredClone(historyWithOpenApproval));
		fetchMock.mockReset();
		fetchMock.mockResolvedValue(new Response(null, { status: 500 }));
		globalThis.fetch = fetchMock;
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
	});

	describe('when the host does not steer open cards', () => {
		it('disables the composer', async () => {
			const { composer } = await renderWithOpenCard({ steerOpenCards: false });

			expect(composer).toBeDisabled();
		});

		it('does not cancel the card or show the typed message', async () => {
			const { composer, queryByText } = await renderWithOpenCard({ steerOpenCards: false });

			await userEvent.type(composer, `${STEER_TEXT}{Enter}`);

			expect(resumeRequests()).toHaveLength(0);
			expect(queryByText(STEER_TEXT)).toBeNull();
		});

		it('keeps Stop available when the composer holds a draft', async () => {
			const { container } = await renderWithOpenCard({
				steerOpenCards: false,
				inputDraft: 'A draft from before the card',
			});

			expect(container.querySelector('[data-test-id="instance-ai-stop-button"]')).not.toBeNull();
		});

		it('keeps a host send as a draft when the card takes the composer text as its answer', async () => {
			const answersFromComposer: AgentsChatInteractionExtension = {
				...assistantConfirmationExtension,
				composerResumeData: (_input, text) => ({ answer: text }),
			};
			const { composer, getByTestId } = await renderWithOpenCard({
				steerOpenCards: false,
				interactionExtensions: [answersFromComposer],
			});

			await userEvent.click(getByTestId('host-send'));

			await waitFor(() => expect(composer).toHaveValue(HOST_TEXT));
			expect(resumeRequests()).toHaveLength(0);
		});
	});

	describe('by default', () => {
		it('cancels the card and steers with the typed message', async () => {
			const { composer } = await renderWithOpenCard();

			await userEvent.type(composer, `${STEER_TEXT}{Enter}`);

			await waitFor(() => expect(resumeRequests()).toHaveLength(1));
			const [, init] = resumeRequests()[0];
			expect(JSON.parse(String(init?.body))).toMatchObject({
				runId: 'run-approval',
				resumeData: { _type: 'agent.cancellation', message: STEER_TEXT },
			});
		});
	});
});
