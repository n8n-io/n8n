import { describe, it, expect, vi, beforeEach } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import { useChatStore } from './chat.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import * as chatApi from './chat.api';
import {
	POLICY_VIOLATION_KIND,
	POLICY_VIOLATION_SUBJECT_TYPE,
	type ChatHubToolDto,
	type ChatHubAgentDto,
	type ChatHubSessionDto,
	type ChatModelDto,
	type PolicyViolation,
} from '@n8n/api-types';
import { ResponseError } from '@n8n/rest-api-client';
import type { INode } from 'n8n-workflow';
import { PolicyViolationToastBody } from '@n8n/frontend-module-type-availability-policies';
import { createMockMessageDto } from './__test__/data';

const { baseText, showError, showMessage, track } = vi.hoisted(() => ({
	baseText: vi.fn((key: string) => key),
	showError: vi.fn(),
	showMessage: vi.fn(),
	track: vi.fn(),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: {} }),
}));

vi.mock('@n8n/i18n', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/i18n')>()),
	useI18n: () => ({ baseText }),
	i18n: { baseText },
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError, showMessage }),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

function createMockNode(overrides: Partial<INode> = {}): INode {
	return {
		id: 'tool-1',
		name: 'Test Tool',
		type: 'n8n-nodes-base.testTool',
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		...overrides,
	};
}

function createMockToolDto(overrides: Partial<INode> = {}, enabled = true): ChatHubToolDto {
	return {
		definition: createMockNode(overrides),
		enabled,
	};
}

function createMockSession(overrides: Partial<ChatHubSessionDto> = {}): ChatHubSessionDto {
	return {
		id: 'session-1',
		title: 'Test Session',
		ownerId: 'user-1',
		createdAt: '2024-01-01T00:00:00.000Z',
		updatedAt: '2024-01-01T00:00:00.000Z',
		lastMessageAt: '2024-01-01T00:00:00.000Z',
		credentialId: null,
		provider: 'openai',
		model: 'gpt-4',
		workflowId: null,
		agentId: null,
		agentName: 'GPT-4',
		agentIcon: null,
		type: 'production',
		toolIds: [],
		...overrides,
	};
}

describe('chat.store - tool methods', () => {
	let store: ReturnType<typeof useChatStore>;

	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createPinia());
		store = useChatStore();
	});

	describe('fetchConfiguredTools', () => {
		it('should fetch tools and update state', async () => {
			const tools = [createMockToolDto({ id: 'tool-1' }), createMockToolDto({ id: 'tool-2' })];
			vi.spyOn(chatApi, 'fetchToolsApi').mockResolvedValue(tools);

			const result = await store.fetchConfiguredTools();

			expect(chatApi.fetchToolsApi).toHaveBeenCalledWith({});
			expect(result).toEqual(tools);
			expect(store.configuredTools).toEqual(tools);
			expect(store.configuredToolsLoaded).toBe(true);
		});

		it('should set configuredToolsLoaded even when empty', async () => {
			vi.spyOn(chatApi, 'fetchToolsApi').mockResolvedValue([]);

			await store.fetchConfiguredTools();

			expect(store.configuredTools).toEqual([]);
			expect(store.configuredToolsLoaded).toBe(true);
		});
	});

	describe('addConfiguredTool', () => {
		it('should create tool via API and append to state', async () => {
			const node = createMockNode({ id: 'new-tool' });
			const created = createMockToolDto({ id: 'new-tool' });
			vi.spyOn(chatApi, 'createToolApi').mockResolvedValue(created);

			store.configuredTools = [createMockToolDto({ id: 'existing-tool' })];

			const result = await store.addConfiguredTool(node);

			expect(chatApi.createToolApi).toHaveBeenCalledWith({}, node);
			expect(result).toEqual(created);
			expect(store.configuredTools).toHaveLength(2);
			expect(store.configuredTools[1].definition.id).toBe('new-tool');
		});
	});

	describe('updateConfiguredTool', () => {
		it('should update tool via API and replace in state', async () => {
			const original = createMockToolDto({ id: 'tool-1', name: 'Original' });
			const updatedDef = createMockNode({ id: 'tool-1', name: 'Updated' });
			const updated = createMockToolDto({ id: 'tool-1', name: 'Updated' });
			vi.spyOn(chatApi, 'updateToolApi').mockResolvedValue(updated);

			store.configuredTools = [original, createMockToolDto({ id: 'tool-2' })];

			const result = await store.updateConfiguredTool('tool-1', updatedDef);

			expect(chatApi.updateToolApi).toHaveBeenCalledWith({}, 'tool-1', {
				definition: updatedDef,
			});
			expect(result).toEqual(updated);
			expect(store.configuredTools[0].definition.name).toBe('Updated');
			expect(store.configuredTools[1].definition.id).toBe('tool-2');
		});

		it('should not modify other tools', async () => {
			const tool1 = createMockToolDto({ id: 'tool-1', name: 'Tool 1' });
			const tool2 = createMockToolDto({ id: 'tool-2', name: 'Tool 2' });
			const updated = createMockToolDto({ id: 'tool-1', name: 'Updated' });
			vi.spyOn(chatApi, 'updateToolApi').mockResolvedValue(updated);

			store.configuredTools = [tool1, tool2];

			await store.updateConfiguredTool('tool-1', createMockNode({ id: 'tool-1' }));

			expect(store.configuredTools[1]).toStrictEqual(tool2);
		});
	});

	describe('toggleToolEnabled', () => {
		it('should enable a disabled tool', async () => {
			const tool = createMockToolDto({ id: 'tool-1' }, false);
			const updated = createMockToolDto({ id: 'tool-1' }, true);
			vi.spyOn(chatApi, 'updateToolApi').mockResolvedValue(updated);

			store.configuredTools = [tool];

			const result = await store.toggleToolEnabled('tool-1', true);

			expect(chatApi.updateToolApi).toHaveBeenCalledWith({}, 'tool-1', { enabled: true });
			expect(result).toEqual(updated);
			expect(store.configuredTools[0].enabled).toBe(true);
		});

		it('should disable an enabled tool', async () => {
			const tool = createMockToolDto({ id: 'tool-1' }, true);
			const updated = createMockToolDto({ id: 'tool-1' }, false);
			vi.spyOn(chatApi, 'updateToolApi').mockResolvedValue(updated);

			store.configuredTools = [tool];

			await store.toggleToolEnabled('tool-1', false);

			expect(chatApi.updateToolApi).toHaveBeenCalledWith({}, 'tool-1', { enabled: false });
			expect(store.configuredTools[0].enabled).toBe(false);
		});
	});

	describe('removeConfiguredTool', () => {
		it('should delete tool via API and remove from state', async () => {
			vi.spyOn(chatApi, 'deleteToolApi').mockResolvedValue(undefined);

			store.configuredTools = [
				createMockToolDto({ id: 'tool-1' }),
				createMockToolDto({ id: 'tool-2' }),
				createMockToolDto({ id: 'tool-3' }),
			];

			await store.removeConfiguredTool('tool-2');

			expect(chatApi.deleteToolApi).toHaveBeenCalledWith({}, 'tool-2');
			expect(store.configuredTools).toHaveLength(2);
			expect(store.configuredTools.map((t) => t.definition.id)).toEqual(['tool-1', 'tool-3']);
		});

		it('should handle removing the last tool', async () => {
			vi.spyOn(chatApi, 'deleteToolApi').mockResolvedValue(undefined);

			store.configuredTools = [createMockToolDto({ id: 'tool-1' })];

			await store.removeConfiguredTool('tool-1');

			expect(store.configuredTools).toEqual([]);
		});
	});

	describe('toggleCustomAgentTool', () => {
		it('should add tool to custom agent when not present', async () => {
			vi.spyOn(chatApi, 'updateAgentApi').mockResolvedValue({} as ChatHubAgentDto);

			store.customAgents = {
				'agent-1': {
					id: 'agent-1',
					name: 'Test Agent',
					toolIds: ['existing-tool'],
				} as ChatHubAgentDto,
			};

			await store.toggleCustomAgentTool('agent-1', 'new-tool');

			expect(chatApi.updateAgentApi).toHaveBeenCalledWith({}, 'agent-1', {
				toolIds: ['existing-tool', 'new-tool'],
			});
			expect(store.customAgents['agent-1']?.toolIds).toEqual(['existing-tool', 'new-tool']);
		});

		it('should remove tool from custom agent when already present', async () => {
			vi.spyOn(chatApi, 'updateAgentApi').mockResolvedValue({} as ChatHubAgentDto);

			store.customAgents = {
				'agent-1': {
					id: 'agent-1',
					name: 'Test Agent',
					toolIds: ['tool-a', 'tool-b'],
				} as ChatHubAgentDto,
			};

			await store.toggleCustomAgentTool('agent-1', 'tool-a');

			expect(chatApi.updateAgentApi).toHaveBeenCalledWith({}, 'agent-1', {
				toolIds: ['tool-b'],
			});
			expect(store.customAgents['agent-1']?.toolIds).toEqual(['tool-b']);
		});

		it('should throw when agent not found', async () => {
			store.customAgents = {};

			await expect(store.toggleCustomAgentTool('nonexistent', 'tool-1')).rejects.toThrow(
				'Custom agent with ID nonexistent not found',
			);
		});

		it('should handle agent with no toolIds', async () => {
			vi.spyOn(chatApi, 'updateAgentApi').mockResolvedValue({} as ChatHubAgentDto);

			store.customAgents = {
				'agent-1': {
					id: 'agent-1',
					name: 'Test Agent',
				} as ChatHubAgentDto,
			};

			await store.toggleCustomAgentTool('agent-1', 'tool-1');

			expect(chatApi.updateAgentApi).toHaveBeenCalledWith({}, 'agent-1', {
				toolIds: ['tool-1'],
			});
		});
	});

	describe('toggleSessionTool', () => {
		it('should add tool to session when not present', async () => {
			const session = createMockSession({ id: 'session-1', toolIds: ['tool-a'] });
			store.sessions.byId['session-1'] = session;

			vi.spyOn(chatApi, 'updateConversationApi').mockResolvedValue({
				session: { ...session, toolIds: ['tool-a', 'tool-b'] },
				conversation: { messages: {} },
			});

			await store.toggleSessionTool('session-1', 'tool-b');

			expect(chatApi.updateConversationApi).toHaveBeenCalledWith({}, 'session-1', {
				toolIds: ['tool-a', 'tool-b'],
			});
			expect(store.sessions.byId['session-1']?.toolIds).toEqual(['tool-a', 'tool-b']);
		});

		it('should remove tool from session when already present', async () => {
			const session = createMockSession({ id: 'session-1', toolIds: ['tool-a', 'tool-b'] });
			store.sessions.byId['session-1'] = session;

			vi.spyOn(chatApi, 'updateConversationApi').mockResolvedValue({
				session: { ...session, toolIds: ['tool-b'] },
				conversation: { messages: {} },
			});

			await store.toggleSessionTool('session-1', 'tool-a');

			expect(chatApi.updateConversationApi).toHaveBeenCalledWith({}, 'session-1', {
				toolIds: ['tool-b'],
			});
		});

		it('should throw when session not found', async () => {
			await expect(store.toggleSessionTool('nonexistent', 'tool-1')).rejects.toThrow(
				'Session with ID nonexistent not found',
			);
		});

		it('should handle session with no toolIds', async () => {
			const session = createMockSession({ id: 'session-1' });
			// Explicitly set toolIds to undefined to simulate missing field
			(session as unknown as Record<string, unknown>).toolIds = undefined;
			store.sessions.byId['session-1'] = session;

			vi.spyOn(chatApi, 'updateConversationApi').mockResolvedValue({
				session: { ...session, toolIds: ['tool-1'] },
				conversation: { messages: {} },
			});

			await store.toggleSessionTool('session-1', 'tool-1');

			expect(chatApi.updateConversationApi).toHaveBeenCalledWith({}, 'session-1', {
				toolIds: ['tool-1'],
			});
		});
	});

	describe('fetchAgents', () => {
		const CUSTOM_AGENT_MODEL = {
			model: { provider: 'custom-agent' as const, agentId: 'agent-1' },
			agentId: 'agent-1',
			name: 'My Custom Agent',
			description: 'A personal agent',
			icon: { type: 'emoji' as const, value: '🤖' },
			createdAt: '2024-01-01T00:00:00.000Z',
			updatedAt: '2024-01-01T00:00:00.000Z',
			metadata: {
				capabilities: { functionCalling: true },
				inputModalities: [],
				available: true,
			},
			groupName: null,
			groupIcon: null,
		};

		function createModelsResponse(customAgentModels: Array<typeof CUSTOM_AGENT_MODEL> = []) {
			return {
				openai: {
					models: [
						{
							model: { provider: 'openai' as const, model: 'gpt-4' },
							name: 'GPT-4',
							description: null,
							icon: null,
							createdAt: '',
							updatedAt: '',
							metadata: {
								capabilities: { functionCalling: true },
								inputModalities: [],
								available: true,
							},
							groupName: null,
							groupIcon: null,
						},
					],
				},
				anthropic: { models: [] },
				google: { models: [] },
				azureOpenAi: { models: [] },
				azureEntraId: { models: [] },
				ollama: { models: [] },
				awsBedrock: { models: [] },
				'custom-agent': { models: customAgentModels },
			};
		}

		it('should fetch models and populate agents state', async () => {
			const response = createModelsResponse();
			vi.spyOn(chatApi, 'fetchChatModelsApi').mockResolvedValue(response as never);

			await store.fetchAgents({ openai: 'cred-1' });

			expect(chatApi.fetchChatModelsApi).toHaveBeenCalledWith(
				{},
				{ credentials: { openai: 'cred-1' } },
			);
			expect(store.agents).toEqual(response);
		});

		it('should include custom agents in the response', async () => {
			const response = createModelsResponse([CUSTOM_AGENT_MODEL]);
			vi.spyOn(chatApi, 'fetchChatModelsApi').mockResolvedValue(response as never);

			await store.fetchAgents({ openai: 'cred-1' });

			expect(store.agents['custom-agent'].models).toHaveLength(1);
			expect(store.agents['custom-agent'].models[0].name).toBe('My Custom Agent');
			expect(store.agents['custom-agent'].models[0].model).toEqual({
				provider: 'custom-agent',
				agentId: 'agent-1',
			});
		});

		describe('getCustomAgent', () => {
			it('should retrieve custom agent by agentId', async () => {
				const response = createModelsResponse([CUSTOM_AGENT_MODEL]);
				vi.spyOn(chatApi, 'fetchChatModelsApi').mockResolvedValue(response as never);

				await store.fetchAgents({ openai: 'cred-1' });

				const agent = store.getCustomAgent('agent-1');
				expect(agent).toBeDefined();
				expect(agent?.name).toBe('My Custom Agent');
			});

			it('should return undefined for non-existent custom agent', async () => {
				const response = createModelsResponse([CUSTOM_AGENT_MODEL]);
				vi.spyOn(chatApi, 'fetchChatModelsApi').mockResolvedValue(response as never);

				await store.fetchAgents({ openai: 'cred-1' });

				expect(store.getCustomAgent('nonexistent')).toBeUndefined();
			});
		});
	});
});

describe('chat.store - setChatEnabled', () => {
	let store: ReturnType<typeof useChatStore>;

	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createPinia());
		store = useChatStore();
	});

	it('should call the api and refresh module settings when enabling', async () => {
		const updateSpy = vi
			.spyOn(chatApi, 'updateChatEnabledApi')
			.mockResolvedValue({ enabled: true });
		const settingsStore = useSettingsStore();
		const refreshSpy = vi.spyOn(settingsStore, 'getModuleSettings').mockResolvedValue();

		await store.setChatEnabled(true);

		expect(updateSpy).toHaveBeenCalledWith(expect.anything(), true);
		expect(refreshSpy).toHaveBeenCalled();
	});

	it('should call the api and refresh module settings when disabling', async () => {
		const updateSpy = vi
			.spyOn(chatApi, 'updateChatEnabledApi')
			.mockResolvedValue({ enabled: false });
		const settingsStore = useSettingsStore();
		const refreshSpy = vi.spyOn(settingsStore, 'getModuleSettings').mockResolvedValue();

		await store.setChatEnabled(false);

		expect(updateSpy).toHaveBeenCalledWith(expect.anything(), false);
		expect(refreshSpy).toHaveBeenCalled();
	});
});

describe('chat.store - policy toasts', () => {
	let store: ReturnType<typeof useChatStore>;

	const agent = {
		model: { provider: 'openai', model: 'gpt-4' },
		name: 'GPT-4',
	} as ChatModelDto;

	const violation: PolicyViolation = {
		kind: POLICY_VIOLATION_KIND.nodeTypeUnavailable,
		checkId: 'node-type-policy',
		message: 'Date & Time is blocked',
		subject: 'n8n-nodes-base.dateTimeTool',
		subjectType: POLICY_VIOLATION_SUBJECT_TYPE.nodeType,
		scope: 'instance',
	};

	const send = async () => await store.sendMessage('session-1', 'Say OK.', agent, {});
	const dropped = { toolNames: ['My date tool'], violations: [violation] };

	/** A human message and its AI reply, so the reply can be regenerated. */
	async function seedConversation() {
		vi.spyOn(chatApi, 'fetchSingleConversationApi').mockResolvedValueOnce({
			session: createMockSession({ id: 'session-1' }),
			conversation: {
				messages: {
					'human-1': createMockMessageDto({ id: 'human-1', sessionId: 'session-1' }),
					'ai-1': createMockMessageDto({
						id: 'ai-1',
						sessionId: 'session-1',
						type: 'ai',
						previousMessageId: 'human-1',
						createdAt: '2024-01-15T12:00:01Z',
					}),
				},
			},
		});
		await store.fetchMessages('session-1');
	}

	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createPinia());
		store = useChatStore();
		showMessage.mockReturnValue({ close: vi.fn() });
		vi.spyOn(chatApi, 'fetchSingleConversationApi').mockResolvedValue({
			session: createMockSession({ title: 'Titled' }),
			conversation: { messages: {} },
		} as never);
		vi.spyOn(chatApi, 'fetchConversationsApi').mockResolvedValue({
			data: [],
			nextCursor: null,
			hasMore: false,
		} as never);
	});

	it.each([
		{
			action: 'send',
			mockApi: () => vi.spyOn(chatApi, 'sendMessageApi'),
			run: send,
		},
		{
			action: 'edit',
			mockApi: () => vi.spyOn(chatApi, 'editMessageApi'),
			run: async () => await store.editMessage('session-1', 'human-1', 'Say OK.', agent, {}),
		},
		{
			action: 'regenerate',
			mockApi: () => vi.spyOn(chatApi, 'regenerateMessageApi'),
			run: async () => {
				await seedConversation();
				await store.regenerateMessage('session-1', 'ai-1', agent, {});
			},
		},
	])('should warn which tools the server left out on $action', async ({ mockApi, run }) => {
		mockApi().mockResolvedValue({ status: 'streaming', droppedTools: dropped });

		await run();

		expect(showMessage).toHaveBeenCalledTimes(1);
		const [options, withTelemetry] = showMessage.mock.calls[0];
		expect(withTelemetry).toBe(false);
		expect(options.duration).toBe(0);
		// The toast body draws its own title and icon, so the toast itself has neither.
		expect(options).not.toHaveProperty('type');
		expect(options).not.toHaveProperty('title');
		expect(options.message.type).toBe(PolicyViolationToastBody);
		expect(options.message.props).toMatchObject({
			title: 'chatHub.warning.toolsDropped.title',
			description: 'chatHub.warning.toolsDropped.description',
			violations: [violation],
		});
		expect(baseText).toHaveBeenCalledWith('chatHub.warning.toolsDropped.description', {
			interpolate: { tools: 'My date tool' },
		});
	});

	it('should replace the previous warning instead of stacking it', async () => {
		vi.spyOn(chatApi, 'sendMessageApi').mockResolvedValue({
			status: 'streaming',
			droppedTools: dropped,
		});
		const first = { close: vi.fn() };
		showMessage.mockReturnValueOnce(first);

		await send();
		await send();

		expect(first.close).toHaveBeenCalledTimes(1);
		expect(showMessage).toHaveBeenCalledTimes(2);
	});

	it('should close the warning once a send leaves no tool out', async () => {
		const sendSpy = vi.spyOn(chatApi, 'sendMessageApi').mockResolvedValue({
			status: 'streaming',
			droppedTools: dropped,
		});
		const warning = { close: vi.fn() };
		showMessage.mockReturnValueOnce(warning);
		await send();

		sendSpy.mockResolvedValue({ status: 'streaming' });
		await send();

		expect(warning.close).toHaveBeenCalledTimes(1);
		expect(showMessage).toHaveBeenCalledTimes(1);
	});

	it('should show the policy reason when the server refuses the message', async () => {
		vi.spyOn(chatApi, 'sendMessageApi').mockRejectedValue(
			new ResponseError('Blocked by policy', {
				httpStatusCode: 403,
				meta: { violations: [violation] },
			}),
		);

		await send();

		expect(showError).not.toHaveBeenCalled();
		expect(showMessage).toHaveBeenCalledWith(expect.objectContaining({ duration: 0 }), false);
		expect(baseText).toHaveBeenCalledWith('chatHub.error.policyBlocked');
		expect(track).toHaveBeenCalledWith(
			'Instance FE emitted error',
			expect.objectContaining({ error_message: violation.message }),
		);
		expect(store.streaming).toBeUndefined();
	});

	it('should keep the generic message for a refusal without policy reasons', async () => {
		vi.spyOn(chatApi, 'sendMessageApi').mockRejectedValue(
			new ResponseError('Forbidden', { httpStatusCode: 403 }),
		);

		await send();

		expect(showMessage).not.toHaveBeenCalled();
		expect(showError).toHaveBeenCalledWith(
			new Error('chatHub.error.forbidden'),
			'chatHub.error.sendMessageFailed',
		);
	});
});
