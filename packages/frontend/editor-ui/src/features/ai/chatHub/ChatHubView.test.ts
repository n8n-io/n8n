import { createComponentRenderer } from '@/__tests__/render';
import { registerToastNotifier } from '@/app/init/toastNotifier';
import { emptyChatModelsResponse } from '@n8n/api-types';
import { within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, reactive } from 'vue';
import {
	createChatHubModuleSettings,
	createMockAgent,
	createMockConversationResponse,
	createMockMessageDto,
	createMockModelsResponse,
	createMockSession,
} from './__test__/data';
import type { useChatStore } from './chat.store';
import * as chatApi from './chat.api';
import ChatHubView from './ChatHubView.vue';

// Mock external stores and modules
const checkLowBalanceAfterReplyMock = vi.hoisted(() => vi.fn());
// Read once at render, so set it before rendering.
const lowBalanceNudgeMock = vi.hoisted(() => ({
	value: undefined as { level: 'low' | 'empty'; balance: number; runsLeft: number } | undefined,
	currentChatKey: undefined as (() => string | undefined) | undefined,
}));
vi.mock('@/experiments/gatewayCreditsTopUpNudges/composables/useLowBalanceChatNudge', async () => {
	const { computed } = await import('vue');
	return {
		useLowBalanceChatNudge: (
			_placement: string,
			options: { currentChatKey?: () => string | undefined },
		) => {
			lowBalanceNudgeMock.currentChatKey = options.currentChatKey;
			return {
				nudge: computed(() => lowBalanceNudgeMock.value),
				checkAfterReply: checkLowBalanceAfterReplyMock,
				dismiss: vi.fn(),
			};
		},
	};
});

vi.mock('@n8n/stores/users.store', () => ({
	useUsersStore: () => ({
		currentUserId: 'user-123',
		currentUser: {
			id: 'user-123',
			firstName: 'Test',
			fullName: 'Test User',
		},
	}),
}));

vi.mock('@/app/stores/ui.store', () => ({
	useUIStore: () => ({
		openModal: vi.fn(),
		modalsById: {},
	}),
}));

vi.mock('@/features/credentials/credentials.store', () => ({
	useCredentialsStore: () => ({
		fetchCredentialTypes: vi.fn().mockResolvedValue(undefined),
		fetchAllCredentials: vi.fn().mockResolvedValue(undefined),
		fetchUsableCredentials: vi.fn().mockResolvedValue([]),
		getCredentialById: vi.fn().mockReturnValue(undefined),
		getCredentialsByType: vi.fn().mockReturnValue([]),
		getCredentialTypeByName: vi.fn().mockReturnValue(undefined),
		allCredentials: [],
		allCredentialTypes: [],
	}),
}));

vi.mock('./chat.api');

vi.mock('@n8n/stores/settings.store', () => ({
	useSettingsStore: () => ({
		settings: {},
		moduleSettings: {
			'chat-hub': createChatHubModuleSettings(),
		},
		isChatFeatureEnabled: true,
		isModuleActive: vi.fn().mockReturnValue(false),
	}),
}));

const { mockHasRole } = vi.hoisted(() => ({
	mockHasRole: vi.fn(() => true),
}));

vi.mock('@/app/utils/rbac/checks', async (importOriginal) => {
	const actual = await importOriginal();
	return {
		...(actual as object),
		hasRole: mockHasRole,
	};
});

vi.mock('@/features/collaboration/projects/projects.store', () => ({
	useProjectsStore: () => ({
		currentProjectId: 'project-123',
		personalProject: { id: 'project-123', type: 'personal' },
	}),
}));

vi.mock('@/app/stores/nodeTypes.store', () => ({
	useNodeTypesStore: () => ({
		loadNodeTypesIfNotLoaded: vi.fn().mockResolvedValue(undefined),
		nodeTypes: [],
		getNodeType: vi.fn(() => null),
		getAllNodeTypes: vi.fn().mockReturnValue({
			nodeTypes: {},
			init: async () => {},
			getByNameAndVersion: () => undefined,
		}),
	}),
}));

vi.mock('@/app/stores/pushConnection.store', () => ({
	usePushConnectionStore: () => ({
		pushConnect: vi.fn(),
		pushDisconnect: vi.fn(),
		addEventListener: vi.fn(() => vi.fn()),
		isConnected: { value: true },
	}),
}));

const mockRoute = reactive<{ params: Record<string, unknown>; query: Record<string, unknown> }>({
	params: {},
	query: {},
});

const mockRouterPush = vi.fn((route) => {
	// Simulate route navigation by updating mockRoute
	if (typeof route === 'object' && route.params) {
		Object.assign(mockRoute.params, route.params);
	}
});

vi.mock('vue-router', async (importOriginal) => {
	const actual = await importOriginal<typeof import('vue-router')>();

	return {
		...actual,
		useRoute: () => mockRoute,
		useRouter: () => ({
			push: mockRouterPush,
			resolve: vi.fn(),
		}),
	};
});

const renderComponent = createComponentRenderer(ChatHubView);

describe('ChatHubView', () => {
	let pinia: ReturnType<typeof createPinia>;
	let chatStore: ReturnType<typeof useChatStore>;

	// Helper to simulate WebSocket stream events
	function simulateStreamChunk(
		type: 'begin' | 'item' | 'end',
		content: string,
		metadata: {
			messageId: string;
			previousMessageId: string | null;
			retryOfMessageId?: string | null;
		},
	) {
		if (type === 'begin') {
			chatStore.handleWebSocketStreamBegin({
				sessionId: chatStore.streaming?.sessionId ?? '',
				messageId: metadata.messageId,
				previousMessageId: metadata.previousMessageId,
				retryOfMessageId: metadata.retryOfMessageId ?? null,
			});
		} else if (type === 'item') {
			chatStore.handleWebSocketStreamChunk({
				sessionId: chatStore.streaming?.sessionId ?? '',
				messageId: metadata.messageId,
				content,
			});
		} else if (type === 'end') {
			chatStore.handleWebSocketStreamEnd({
				sessionId: chatStore.streaming?.sessionId ?? '',
				messageId: metadata.messageId,
				status: 'success',
			});
		}
	}

	function simulateStreamDone() {
		chatStore.handleWebSocketExecutionEnd({
			sessionId: chatStore.streaming?.sessionId ?? '',
			status: 'success',
		});
	}

	// Helper to simulate human message created event (sent from backend when message is accepted)
	function simulateHumanMessageCreated(metadata: {
		sessionId: string;
		messageId: string;
		previousMessageId: string | null;
		content: string;
	}) {
		chatStore.handleHumanMessageCreated({
			sessionId: metadata.sessionId,
			messageId: metadata.messageId,
			previousMessageId: metadata.previousMessageId,
			content: metadata.content,
			attachments: [],
			timestamp: Date.now(),
		});
	}

	beforeEach(async () => {
		// The error-toast test below asserts on rendered toast content, which needs
		// the notifier the app registers at bootstrap. Explicit here because it no
		// longer arrives as a side effect of importing
		// `@n8n/composables/useToast` (N8N-104).
		registerToastNotifier();

		pinia = createPinia();
		setActivePinia(pinia);

		// Import chat store dynamically to get fresh instance with active pinia
		const { useChatStore: useChatStoreImport } = await import('./chat.store');
		chatStore = useChatStoreImport();

		mockRoute.params = {};
		mockRoute.query = {};
		mockRouterPush.mockClear();
		mockHasRole.mockClear();
		mockHasRole.mockReturnValue(true);
		localStorage.clear();
		// Skip welcome screen in tests by marking user as having had a conversation before
		localStorage.setItem('user-123_N8N_CHAT_HUB_HAD_CONVERSATION_BEFORE', 'true');

		vi.mocked(chatApi.sendMessageApi).mockClear();
		vi.mocked(chatApi.sendMessageApi).mockResolvedValue({ status: 'streaming' });
		vi.mocked(chatApi.editMessageApi).mockClear();
		vi.mocked(chatApi.editMessageApi).mockResolvedValue({ status: 'streaming' });
		vi.mocked(chatApi.regenerateMessageApi).mockClear();
		vi.mocked(chatApi.regenerateMessageApi).mockResolvedValue({
			status: 'streaming',
		});
		vi.mocked(chatApi.stopGenerationApi).mockClear();
		vi.mocked(chatApi.fetchToolsApi).mockResolvedValue([]);

		vi.mocked(chatApi.fetchChatModelsApi).mockResolvedValue(
			createMockModelsResponse({
				'custom-agent': {
					models: [
						createMockAgent({
							name: 'Test Custom Agent',
							description: 'A test custom agent',
							model: { provider: 'custom-agent', agentId: 'agent-123' },
						}),
						createMockAgent({
							name: 'My Custom Agent',
							model: { provider: 'custom-agent', agentId: 'agent-456' },
						}),
						createMockAgent({
							name: 'Another Custom Agent',
							model: { provider: 'custom-agent', agentId: 'agent-789' },
						}),
					],
				},
				n8n: {
					models: [
						createMockAgent({
							name: 'My Workflow Agent',
							model: { provider: 'n8n', workflowId: 'workflow-789' },
						}),
						createMockAgent({
							name: 'Another Workflow Agent',
							model: { provider: 'n8n', workflowId: 'workflow-999' },
						}),
					],
				},
				openai: {
					models: [
						createMockAgent({
							name: 'GPT-4',
							model: { provider: 'openai', model: 'gpt-4' },
						}),
						createMockAgent({
							name: 'GPT-3.5',
							model: { provider: 'openai', model: 'gpt-3.5-turbo' },
						}),
					],
				},
				anthropic: {
					models: [
						createMockAgent({
							name: 'Claude 3',
							model: { provider: 'anthropic', model: 'claude-3' },
						}),
					],
				},
			}),
		);
		vi.mocked(chatApi.fetchSingleConversationApi).mockResolvedValue(
			createMockConversationResponse({
				session: createMockSession({
					id: 'session-id',
					provider: null,
					model: null,
				}),
			}),
		);
		vi.mocked(chatApi.fetchConversationsApi).mockResolvedValue({
			data: [],
			nextCursor: null,
			hasMore: false,
		});
		vi.mocked(chatApi.updateConversationApi).mockClear();
	});

	describe('Rendering the new chat UI', () => {
		it('displays greeting message', async () => {
			const rendered = renderComponent({ pinia });

			const greetingText = await rendered.findByText('Start a chat with');
			expect(greetingText).toBeInTheDocument();

			// Find the agent name within the greetings container
			const greetingsContainer = greetingText.closest('.greetings') as HTMLElement;
			expect(greetingsContainer).not.toBeNull();
			expect(within(greetingsContainer).getByText('GPT-4')).toBeInTheDocument();
		});

		it('preselects agent from agentId query parameter', async () => {
			mockRoute.query = { agentId: 'agent-456' };

			const rendered = renderComponent({ pinia });

			expect(await rendered.findByRole('button', { name: /My Custom Agent/i })).toBeInTheDocument();
		});

		it('preselects agent from workflowId query parameter', async () => {
			mockRoute.query = { workflowId: 'workflow-789' };

			const rendered = renderComponent({ pinia });

			expect(
				await rendered.findByRole('button', { name: /My Workflow Agent/i }),
			).toBeInTheDocument();
		});

		it('preselects agent from localStorage', async () => {
			localStorage.setItem(
				'user-123_N8N_CHAT_HUB_SELECTED_MODEL',
				JSON.stringify({ provider: 'openai', model: 'gpt-4' }),
			);

			const rendered = renderComponent({ pinia });

			expect(await rendered.findByRole('button', { name: /gpt-4/ })).toBeInTheDocument();
		});

		it('preselects first available agent when no preference exists', async () => {
			vi.mocked(chatApi.fetchChatModelsApi).mockResolvedValueOnce(
				createMockModelsResponse({
					openai: {
						models: [
							createMockAgent({
								name: 'GPT-4',
								model: { provider: 'openai', model: 'gpt-4' },
							}),
						],
					},
					anthropic: {
						models: [
							createMockAgent({
								name: 'Claude 3',
								model: { provider: 'anthropic', model: 'claude-3' },
							}),
						],
					},
				}),
			);

			const rendered = renderComponent({ pinia });

			expect(await rendered.findByRole('button', { name: /GPT-4/ })).toBeInTheDocument();
		});

		it('should show callout if no agent is available', async () => {
			vi.mocked(chatApi.fetchChatModelsApi).mockResolvedValue(emptyChatModelsResponse);

			const rendered = renderComponent({ pinia });

			expect(await rendered.findByText('select a model')).toBeInTheDocument();
			expect(await rendered.findByRole('textbox')).toBeDisabled();
		});

		it('displays welcome screen for first-time users and allows dismissing it', async () => {
			const user = userEvent.setup();

			// Make welcome screen visible for first-time user
			localStorage.removeItem('user-123_N8N_CHAT_HUB_HAD_CONVERSATION_BEFORE');
			mockHasRole.mockReturnValue(false);

			const rendered = renderComponent({ pinia });

			// Manually trigger sessions fetch since the sidebar (which normally does this) isn't rendered in this test
			const { useChatStore } = await import('./chat.store');
			const chatStore = useChatStore();
			await chatStore.fetchSessions(true);

			// Verify welcome screen is displayed
			expect(await rendered.findByText('Your agents, any model')).toBeInTheDocument();
			expect(
				rendered.getByText("One place to talk to everything you've built or connected"),
			).toBeInTheDocument();
			expect(rendered.getByTestId('welcome-card-workflow-agents')).toBeInTheDocument();
			expect(rendered.getByTestId('welcome-card-personal-agents')).toBeInTheDocument();
			expect(rendered.getByTestId('welcome-card-base-models')).toBeInTheDocument();

			// Verify chat input is not visible while welcome screen is shown
			expect(rendered.queryByRole('textbox')).not.toBeInTheDocument();

			// Click "Start new chat" to dismiss welcome screen
			await user.click(rendered.getByTestId('welcome-start-new-chat'));

			// Verify chat interface is now shown
			expect(await rendered.findByRole('textbox')).toBeInTheDocument();
			expect(rendered.queryByText('Your agents, any model')).not.toBeInTheDocument();
		});
	});

	describe('Rendering existing sessions', () => {
		beforeEach(() => {
			mockRoute.params = { id: 'existing-session-123' };

			vi.mocked(chatApi.fetchSingleConversationApi).mockResolvedValue(
				createMockConversationResponse({
					session: createMockSession({
						id: 'existing-session-123',
						title: 'Test Conversation',
						lastMessageAt: new Date().toISOString(),
						provider: 'custom-agent',
						agentId: 'agent-123',
						// Deliberately differs from the live agent's name, so tests can tell
						// which of the two the UI rendered
						agentName: 'Name Cached On Session',
					}),
					conversation: {
						messages: {
							'msg-1': createMockMessageDto({
								id: 'msg-1',
								sessionId: 'existing-session-123',
								content: [{ type: 'text', content: 'What is the weather today?' }],
							}),
							'msg-2': createMockMessageDto({
								id: 'msg-2',
								sessionId: 'existing-session-123',
								type: 'ai',
								name: 'Assistant',
								content: [{ type: 'text', content: 'The weather is sunny today.' }],
								provider: 'custom-agent',
								agentId: 'agent-123',
								previousMessageId: 'msg-1',
							}),
						},
					},
				}),
			);
		});

		it('preselects agent set for the session', async () => {
			const rendered = renderComponent({ pinia });

			expect(
				await rendered.findByRole('button', { name: /Test Custom Agent/i }),
			).toBeInTheDocument();
		});

		it('displays conversation with messages loaded from API', async () => {
			const rendered = renderComponent({ pinia });

			await vi.waitFor(() => {
				const messages = rendered.container.querySelectorAll('[data-message-id]');

				expect(messages).toHaveLength(2);
				expect(messages[0]).toHaveTextContent('What is the weather today?');
				expect(messages[1]).toHaveTextContent('The weather is sunny today.');
			});
		});

		it('displays error toast and redirects to chat view when fetching conversation fails', async () => {
			vi.mocked(chatApi.fetchSingleConversationApi).mockRejectedValue(
				new Error('Conversation not found'),
			);

			const rendered = renderComponent({ pinia });

			expect(await rendered.findByText(/Failed to load conversation/i)).toBeInTheDocument();

			await vi.waitFor(() => expect(mockRouterPush).toHaveBeenCalledWith({ name: 'chat' }));
		});

		// An agent can drop out of the model list (credentials revoked, provider disabled)
		// while the session keeps its reference to it. `chatStore.getAgent` then falls back
		// to a placeholder built from the name cached on the session, so the conversation
		// stays readable and usable rather than blanking out. A deleted agent differs:
		// `agentId` goes NULL and the reselect-a-model callout renders instead.
		it('keeps the conversation usable when the selected agent is missing from the model list', async () => {
			vi.mocked(chatApi.fetchChatModelsApi).mockResolvedValue(emptyChatModelsResponse);

			const rendered = renderComponent({ pinia });

			// Wait for both fetches to settle before asserting. The header shows the cached
			// name transiently while the agent list is still in flight, whether or not the
			// agent still exists, so asserting earlier would pass either way.
			await vi.waitFor(() => {
				expect(chatStore.agentsReady).toBe(true);
				expect(rendered.container.querySelectorAll('[data-message-id]')).toHaveLength(2);
			});
			await nextTick();

			// The live agent is gone, so the header keeps the name cached on the session
			expect(rendered.queryByRole('button', { name: /Test Custom Agent/i })).toBeNull();
			expect(rendered.getByRole('button', { name: /Name Cached On Session/i })).toBeInTheDocument();

			// ...and the conversation stays usable: no callout, input not disabled
			expect(rendered.queryByText(/reselect a model/i)).not.toBeInTheDocument();
			expect(rendered.getByRole('textbox')).not.toBeDisabled();
		});

		// The deleted-agent half of the pair above: the agent row is gone, so the session's
		// `agentId` goes to NULL (`FK_chat_hub_sessions_agentId`, ON DELETE SET NULL).
		// `unflattenModel` then has nothing to rebuild a model from, `selectedModel` is null
		// and `messagingState` becomes 'missingAgent'. This is the path that reaches the
		// `selectModel.existing` callout — ChatHubPrompt.test.ts covers the prop, nothing
		// covered the path (N8N-155).
		it('asks the user to reselect a model when the agent of the conversation was deleted', async () => {
			vi.mocked(chatApi.fetchSingleConversationApi).mockResolvedValue(
				createMockConversationResponse({
					session: createMockSession({
						id: 'existing-session-123',
						title: 'Test Conversation',
						lastMessageAt: new Date().toISOString(),
						provider: 'custom-agent',
						agentId: null,
						agentName: 'Name Cached On Session',
					}),
					conversation: { messages: {} },
				}),
			);

			const rendered = renderComponent({ pinia });

			// The callout is gated on the agent list having arrived, so asserting before
			// that would pass for the wrong reason
			await vi.waitFor(() => expect(chatStore.agentsReady).toBe(true));
			await nextTick();

			expect(await rendered.findByText(/reselect a model/i)).toBeInTheDocument();
			expect(rendered.getByRole('textbox')).toBeDisabled();
		});
	});

	describe('low Gateway credits card', () => {
		async function sendAndFinishReply(rendered: ReturnType<typeof renderComponent>) {
			const user = userEvent.setup();
			const textarea = await rendered.findByRole('textbox');
			await user.click(textarea);
			await user.type(textarea, 'Has my order shipped?');
			await user.click(rendered.getByRole('button', { name: /send/i }));

			const [, request] = vi.mocked(chatApi.sendMessageApi).mock.calls[0];
			simulateHumanMessageCreated({
				sessionId: request.sessionId,
				messageId: request.messageId,
				previousMessageId: null,
				content: 'Has my order shipped?',
			});
			const metadata = { messageId: 'ai-message-1', previousMessageId: request.messageId };
			simulateStreamChunk('begin', '', metadata);
			simulateStreamChunk('item', 'Yes.', metadata);
			simulateStreamChunk('end', '', metadata);
			simulateStreamDone();
			await rendered.findByText('Yes.');
			return request.sessionId;
		}

		function useWorkflowAgent(scopes: string[]) {
			const agent = createMockAgent({
				name: 'Support agent',
				model: { provider: 'n8n', workflowId: 'workflow-789' },
			});
			agent.metadata.scopes = scopes as typeof agent.metadata.scopes;
			vi.mocked(chatApi.fetchChatModelsApi).mockResolvedValue(
				createMockModelsResponse({ n8n: { models: [agent] } }),
			);
			mockRoute.query = { workflowId: 'workflow-789' };
		}

		beforeEach(() => {
			checkLowBalanceAfterReplyMock.mockClear();
		});

		afterEach(() => {
			lowBalanceNudgeMock.value = undefined;
			vi.restoreAllMocks();
		});

		it('shows the card between the last reply and the prompt', async () => {
			lowBalanceNudgeMock.value = { level: 'low', balance: 0.2, runsLeft: 0 };
			useWorkflowAgent(['workflow:read', 'workflow:update']);
			const rendered = renderComponent({ pinia });

			await sendAndFinishReply(rendered);

			const card = await rendered.findByText('Your Gateway credits are running low.');
			const follows = (a: Node, b: Node) =>
				(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
			expect(follows(rendered.getByText('Yes.'), card)).toBe(true);
			expect(follows(card, rendered.getByRole('textbox'))).toBe(true);
		});

		it('keeps the scroll-to-bottom button above the card', async () => {
			// The user scrolled up: the chat is taller than its viewport.
			vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1000);
			vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
			lowBalanceNudgeMock.value = { level: 'low', balance: 0.2, runsLeft: 0 };
			useWorkflowAgent(['workflow:read', 'workflow:update']);
			const rendered = renderComponent({ pinia });
			await sendAndFinishReply(rendered);

			const card = await rendered.findByText('Your Gateway credits are running low.');
			const button = await rendered.findByTitle('Scroll to bottom');
			expect(button.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
			await userEvent.click(button);
		});

		it('checks the balance after a reply from a workflow agent that the user can edit', async () => {
			useWorkflowAgent(['workflow:read', 'workflow:update']);

			const sessionId = await sendAndFinishReply(renderComponent({ pinia }));

			await vi.waitFor(() =>
				expect(checkLowBalanceAfterReplyMock).toHaveBeenCalledWith(
					expect.objectContaining({ chatKey: sessionId, workflowId: 'workflow-789' }),
				),
			);
			// The card shows only in the chat that it was set for.
			expect(lowBalanceNudgeMock.currentChatKey?.()).toBe(sessionId);
		});

		it('does not check the balance for a user who cannot edit the workflow', async () => {
			useWorkflowAgent(['workflow:read']);

			await sendAndFinishReply(renderComponent({ pinia }));

			expect(checkLowBalanceAfterReplyMock).not.toHaveBeenCalled();
		});
	});

	describe('Sending messages', () => {
		it('sends message in new session, calls API, navigates to conversation view, and displays user message', async () => {
			const user = userEvent.setup();

			mockRoute.query = { agentId: 'agent-123' };

			const rendered = renderComponent({ pinia });
			const textarea = await rendered.findByRole('textbox');

			await user.click(textarea);
			await user.type(textarea, 'What is n8n?');
			await user.click(rendered.getByRole('button', { name: /send/i }));

			expect(chatApi.sendMessageApi).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({
					message: 'What is n8n?',
					model: { provider: 'custom-agent', agentId: 'agent-123' },
					sessionId: expect.any(String),
					credentials: {},
				}),
			);

			const apiCallArgs = vi.mocked(chatApi.sendMessageApi).mock.calls[0];
			const messageIdFromApi = apiCallArgs[1].messageId;
			const sessionIdFromApi = apiCallArgs[1].sessionId;

			// Simulate human message created event (sent from backend when message is accepted)
			simulateHumanMessageCreated({
				sessionId: sessionIdFromApi,
				messageId: messageIdFromApi,
				previousMessageId: null,
				content: 'What is n8n?',
			});

			simulateStreamChunk('begin', '', {
				messageId: 'ai-message-123',
				previousMessageId: messageIdFromApi,
			});

			await vi.waitFor(() => expect(textarea).toHaveValue(''));
			await rendered.findByText('What is n8n?');

			simulateStreamChunk('item', 'n8n is', {
				messageId: 'ai-message-123',
				previousMessageId: messageIdFromApi,
			});

			expect(await rendered.findByText(/n8n is/)).toBeInTheDocument();

			simulateStreamChunk('item', ' a workflow', {
				messageId: 'ai-message-123',
				previousMessageId: messageIdFromApi,
			});

			expect(await rendered.findByText(/n8n is a workflow/)).toBeInTheDocument();

			simulateStreamChunk('item', ' automation tool.', {
				messageId: 'ai-message-123',
				previousMessageId: messageIdFromApi,
			});

			simulateStreamChunk('end', '', {
				messageId: 'ai-message-123',
				previousMessageId: messageIdFromApi,
			});

			simulateStreamDone();

			expect(await rendered.findByText('n8n is a workflow automation tool.')).toBeInTheDocument();
			expect(mockRouterPush).toHaveBeenCalledWith({
				name: 'chat-conversation',
				params: { id: sessionIdFromApi },
			});

			const messages = rendered.container.querySelectorAll('[data-message-id]');

			expect(messages).toHaveLength(2);
			expect(messages[0]).toHaveTextContent('What is n8n?');
			expect(messages[1]).toHaveTextContent('n8n is a workflow automation tool.');
		});

		it('sends message in existing session and displays both user and AI messages', async () => {
			const user = userEvent.setup();

			mockRoute.params = { id: 'existing-session-123' };

			vi.mocked(chatApi.fetchSingleConversationApi).mockResolvedValue(
				createMockConversationResponse({
					session: createMockSession({
						id: 'existing-session-123',
						title: 'Existing Conversation',
						lastMessageAt: new Date().toISOString(),
						provider: 'custom-agent',
						agentId: 'agent-123',
					}),
					conversation: {
						messages: {
							'msg-1': createMockMessageDto({
								id: 'msg-1',
								sessionId: 'existing-session-123',
								content: [{ type: 'text', content: 'Previous question' }],
							}),
							'msg-2': createMockMessageDto({
								id: 'msg-2',
								sessionId: 'existing-session-123',
								type: 'ai',
								name: 'Assistant',
								content: [{ type: 'text', content: 'Previous answer' }],
								provider: 'openai',
								model: 'gpt-4',
								previousMessageId: 'msg-1',
							}),
						},
					},
				}),
			);

			const rendered = renderComponent({ pinia });
			const textarea = await rendered.findByRole('textbox');

			await user.click(textarea);
			await user.type(textarea, 'New question');
			await user.click(rendered.getByRole('button', { name: /send/i }));

			expect(chatApi.sendMessageApi).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({
					message: 'New question',
					model: { provider: 'custom-agent', agentId: 'agent-123' },
					sessionId: 'existing-session-123',
					credentials: {},
					previousMessageId: 'msg-2',
				}),
			);

			const apiCallArgs = vi.mocked(chatApi.sendMessageApi).mock.calls[0];
			const messageIdFromApi = apiCallArgs[1].messageId;

			// Simulate human message created event (sent from backend when message is accepted)
			simulateHumanMessageCreated({
				sessionId: 'existing-session-123',
				messageId: messageIdFromApi,
				previousMessageId: 'msg-2',
				content: 'New question',
			});

			simulateStreamChunk('begin', '', {
				messageId: 'ai-message-456',
				previousMessageId: messageIdFromApi,
			});

			await vi.waitFor(() => expect(textarea).toHaveValue(''));

			simulateStreamChunk('item', 'AI response here', {
				messageId: 'ai-message-456',
				previousMessageId: messageIdFromApi,
			});
			simulateStreamChunk('end', '', {
				messageId: 'ai-message-456',
				previousMessageId: messageIdFromApi,
			});
			simulateStreamDone();

			expect(await rendered.findByText('AI response here')).toBeInTheDocument();

			const messages = rendered.container.querySelectorAll('[data-message-id]');
			expect(messages).toHaveLength(4);
			expect(messages[0]).toHaveTextContent('Previous question');
			expect(messages[1]).toHaveTextContent('Previous answer');
			expect(messages[2]).toHaveTextContent('New question');
			expect(messages[3]).toHaveTextContent('AI response here');

			expect(mockRouterPush).not.toHaveBeenCalled();
		});

		it('stops streaming when user clicks stop button and calls stopGeneration API', async () => {
			const user = userEvent.setup();

			mockRoute.query = { agentId: 'agent-123' };

			vi.mocked(chatApi.stopGenerationApi).mockResolvedValue(undefined);

			const rendered = renderComponent({ pinia });

			const textarea = (await rendered.findByRole('textbox')) as HTMLTextAreaElement;
			await user.click(textarea);
			await user.type(textarea, 'Hello, AI!{Enter}');

			const sendApiCall = vi.mocked(chatApi.sendMessageApi).mock.calls[0];
			const messageIdFromApi = sendApiCall[1].messageId;
			const sessionId = sendApiCall[1].sessionId;

			simulateStreamChunk('begin', '', {
				messageId: 'ai-message-123',
				previousMessageId: messageIdFromApi,
			});

			simulateStreamChunk('item', 'Starting response...', {
				messageId: 'ai-message-123',
				previousMessageId: messageIdFromApi,
			});

			await user.click(await rendered.findByRole('button', { name: /stop/i }));

			expect(chatApi.stopGenerationApi).toHaveBeenCalledWith(
				expect.anything(),
				sessionId,
				'ai-message-123',
			);
		});
	});

	describe('Suggested prompts', () => {
		it('clicking a suggested prompt populates the input with the prompt text', async () => {
			const user = userEvent.setup();

			mockRoute.query = { workflowId: 'workflow-with-prompts' };

			vi.mocked(chatApi.fetchChatModelsApi).mockResolvedValueOnce(
				createMockModelsResponse({
					n8n: {
						models: [
							createMockAgent({
								name: 'Prompt Agent',
								model: { provider: 'n8n', workflowId: 'workflow-with-prompts' },
								suggestedPrompts: [
									{ text: 'Summarize this document' },
									{ text: 'Translate to Spanish' },
								],
							}),
						],
					},
				}),
			);

			const rendered = renderComponent({ pinia });

			// Wait for the suggested prompts to appear
			const promptButton = await rendered.findByRole('button', {
				name: /Summarize this document/,
			});

			await user.click(promptButton);

			const textarea = rendered.getByRole('textbox');
			expect(textarea).toHaveValue('Summarize this document');
		});

		it('renders all suggested prompts for the selected agent', async () => {
			mockRoute.query = { workflowId: 'workflow-with-prompts' };

			vi.mocked(chatApi.fetchChatModelsApi).mockResolvedValueOnce(
				createMockModelsResponse({
					n8n: {
						models: [
							createMockAgent({
								name: 'Multi Prompt Agent',
								model: { provider: 'n8n', workflowId: 'workflow-with-prompts' },
								suggestedPrompts: [
									{ text: 'Help me write an email' },
									{ text: 'Explain this code' },
									{ text: 'Create a summary' },
								],
							}),
						],
					},
				}),
			);

			const rendered = renderComponent({ pinia });

			expect(
				await rendered.findByRole('button', { name: /Help me write an email/ }),
			).toBeInTheDocument();
			expect(rendered.getByRole('button', { name: /Explain this code/ })).toBeInTheDocument();
			expect(rendered.getByRole('button', { name: /Create a summary/ })).toBeInTheDocument();
		});

		it('does not render suggested prompts for base LLM models', async () => {
			mockRoute.query = {};

			vi.mocked(chatApi.fetchChatModelsApi).mockResolvedValueOnce(
				createMockModelsResponse({
					openai: {
						models: [
							createMockAgent({
								name: 'GPT-4',
								model: { provider: 'openai', model: 'gpt-4' },
								suggestedPrompts: [{ text: 'Should not appear' }], // Perhaps we'll implement this one day
							}),
						],
					},
				}),
			);

			const rendered = renderComponent({ pinia });

			// Wait for the greeting to appear (LLM models show "Start a chat with")
			await rendered.findByText('Start a chat with');

			expect(rendered.queryByRole('button', { name: /Should not appear/ })).not.toBeInTheDocument();
		});

		it('does not render suggested prompts when agent has none', async () => {
			mockRoute.query = { agentId: 'agent-no-prompts' };

			vi.mocked(chatApi.fetchChatModelsApi).mockResolvedValueOnce(
				createMockModelsResponse({
					'custom-agent': {
						models: [
							createMockAgent({
								name: 'No Prompt Agent',
								model: { provider: 'custom-agent', agentId: 'agent-no-prompts' },
							}),
						],
					},
				}),
			);

			const rendered = renderComponent({ pinia });

			// Wait for the agent card to render with the agent name
			await rendered.findAllByText('No Prompt Agent');

			// No suggested prompt buttons should exist (only non-prompt buttons like send, model selector)
			expect(
				rendered.queryByRole('button', { name: /Summarize|Translate|Help|Explain|Create/ }),
			).not.toBeInTheDocument();
		});
	});

	describe('Editing messages', () => {
		beforeEach(() => {
			mockRoute.params = { id: 'existing-session-123' };

			vi.mocked(chatApi.fetchSingleConversationApi).mockResolvedValue(
				createMockConversationResponse({
					session: createMockSession({
						id: 'existing-session-123',
						provider: 'custom-agent',
						agentId: 'agent-123',
					}),
					conversation: {
						messages: {
							'msg-1': createMockMessageDto({
								id: 'msg-1',
								sessionId: 'existing-session-123',
								content: [{ type: 'text', content: 'Please analyze these files' }],
								attachments: [
									{ fileName: 'file1.txt', mimeType: 'text/plain' },
									{ fileName: 'file2.pdf', mimeType: 'application/pdf' },
									{ fileName: 'file3.jpg', mimeType: 'image/jpeg' },
								],
							}),
							'msg-2': createMockMessageDto({
								id: 'msg-2',
								sessionId: 'existing-session-123',
								type: 'ai',
								name: 'Assistant',
								content: [{ type: 'text', content: 'Analysis complete' }],
								provider: 'custom-agent',
								agentId: 'agent-123',
								previousMessageId: 'msg-1',
							}),
						},
					},
				}),
			);
		});

		it('edits message with adding and removing files', async () => {
			const user = userEvent.setup();
			const rendered = renderComponent({ pinia });

			await rendered.findByText('Please analyze these files');

			const humanMessage = rendered.getByTestId('chat-message-msg-1');

			await user.click(within(humanMessage).getByTestId('chat-message-edit'));

			const attachments = within(humanMessage).getAllByTestId('chat-file');
			const fileInput = within(humanMessage).getByTestId('message-edit-file-input');
			const newFile = new File(['new content'], 'new-file.md', { type: 'text/markdown' });

			expect(within(humanMessage).getByRole('textbox')).toHaveValue('Please analyze these files');
			expect(attachments).toHaveLength(3);

			await user.click(within(attachments[1]).getByTestId('chat-file-remove'));
			await user.upload(fileInput, newFile);
			await user.click(within(humanMessage).getByText('Send'));

			await vi.waitFor(() => expect(chatApi.editMessageApi).toHaveBeenCalled());

			expect(chatApi.editMessageApi).toHaveBeenCalledWith(expect.anything(), {
				sessionId: 'existing-session-123',
				editId: 'msg-1',
				payload: expect.objectContaining({
					message: 'Please analyze these files',
					model: { provider: 'custom-agent', agentId: 'agent-123' },
					keepAttachmentIndices: [0, 2], // Kept file1.txt (index 0) and file3.jpg (index 2)
					newAttachments: [
						expect.objectContaining({
							fileName: 'new-file.md',
							mimeType: 'text/markdown',
							data: expect.any(String), // base64 data
						}),
					],
				}),
			});

			const promptId = vi.mocked(chatApi.editMessageApi).mock.calls[0][1].payload.messageId;

			simulateStreamChunk('begin', '', {
				messageId: 'ai-message-revised',
				previousMessageId: promptId,
			});

			simulateStreamChunk('item', 'Updated analysis complete', {
				messageId: 'ai-message-revised',
				previousMessageId: promptId,
			});

			simulateStreamChunk('end', '', {
				messageId: 'ai-message-revised',
				previousMessageId: promptId,
			});

			simulateStreamDone();

			expect(await rendered.findByText('Updated analysis complete')).toBeInTheDocument();
		});
	});
});
