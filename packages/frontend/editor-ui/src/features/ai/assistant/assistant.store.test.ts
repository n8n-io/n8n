import { describe, it, expect, beforeEach, afterEach, type MockInstance } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import {
	useChatPanelStore,
	DEFAULT_CHAT_WIDTH,
	MAX_CHAT_WIDTH,
	MIN_CHAT_WIDTH,
} from './chatPanel.store';
import { ASSISTANT_ENABLED_VIEWS } from './constants';

const ENABLED_VIEWS = ASSISTANT_ENABLED_VIEWS;
import { useAssistantStore } from '@/features/ai/assistant/assistant.store';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { createWorkflowDocumentId } from '@/app/stores/workflowDocument.store';
import type { ChatRequest } from '@/features/ai/assistant/assistant.types';
import { usePostHog } from '@/app/stores/posthog.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { defaultSettings } from '@n8n/frontend-test-utils';
import merge from 'lodash/merge';
import { DEFAULT_POSTHOG_SETTINGS } from '@/app/stores/posthog.store.test';
import { VIEWS } from '@n8n/frontend-constants/views';
import { reactive, shallowRef } from 'vue';
import * as chatAPI from '@/features/ai/assistant/assistant.api';
import * as telemetryModule from '@n8n/composables/useTelemetry';
import type { Telemetry } from '@/app/plugins/telemetry';
import type { ChatUI } from '@n8n/design-system';
import type { INodeUi } from '@/Interface';
import type { PushPayload } from '@n8n/api-types';

const { mockWorkflowDocumentStore } = vi.hoisted(() => ({
	mockWorkflowDocumentStore: {
		documentId: 'test-id',
		allNodes: [] as INodeUi[],
		workflowTriggerNodes: [] as INodeUi[],
		name: '',
		settings: {},
		getPinDataSnapshot: vi.fn().mockReturnValue({}),
		getNodeByName: vi.fn().mockReturnValue(null),
		getSnapshot: vi.fn().mockReturnValue({}),
	},
}));

vi.mock('@/app/stores/workflowDocument.store', () => ({
	useWorkflowDocumentStore: vi.fn().mockReturnValue(mockWorkflowDocumentStore),
	injectWorkflowDocumentStore: () => shallowRef(mockWorkflowDocumentStore),
	createWorkflowDocumentId: vi.fn().mockReturnValue('test-id'),
}));

let settingsStore: ReturnType<typeof useSettingsStore>;
let posthogStore: ReturnType<typeof usePostHog>;

// `restoreMocks` restores spies before each test, so these are (re)established
// in beforeEach rather than once at module scope.
let apiSpy: MockInstance;

const track = vi.fn();

const setAssistantEnabled = (enabled: boolean) => {
	settingsStore.setSettings(
		merge({}, defaultSettings, {
			aiAssistant: { enabled, setup: true, cloudUbbEnabled: false },
		}),
	);
};

let currentRouteName = ENABLED_VIEWS[0];
let currentRouteParams = {};
vi.mock('vue-router', () => ({
	useRoute: vi.fn(() =>
		reactive({
			path: '/',
			params: currentRouteParams,
			name: currentRouteName,
		}),
	),
	useRouter: vi.fn(),
	RouterLink: vi.fn(),
}));

describe('AI Assistant store', () => {
	beforeEach(() => {
		// Use fake timers so store-scheduled timeouts can't leak past teardown.
		vi.useFakeTimers();
		vi.clearAllMocks();
		apiSpy = vi.spyOn(chatAPI, 'chatWithAssistant');
		vi.spyOn(telemetryModule, 'useTelemetry').mockImplementation(
			() => ({ track }) as unknown as Telemetry,
		);
		currentRouteParams = {};
		mockWorkflowDocumentStore.allNodes = [];
		setActivePinia(createPinia());
		settingsStore = useSettingsStore();
		settingsStore.setSettings(
			merge({}, defaultSettings, {
				posthog: DEFAULT_POSTHOG_SETTINGS,
				aiAssistant: { enabled: true, setup: true, cloudUbbEnabled: false },
			}),
		);
		window.posthog = {
			init: () => {},
			identify: () => {},
		};
		posthogStore = usePostHog();
		posthogStore.init();
		track.mockReset();
	});

	afterEach(() => {
		// Drop any pending timers before restoring real timers so none survive into teardown.
		vi.clearAllTimers();
		vi.useRealTimers();
	});

	it('initializes with default values', () => {
		const assistantStore = useAssistantStore();
		const chatPanelStore = useChatPanelStore();

		expect(chatPanelStore.width).toBe(DEFAULT_CHAT_WIDTH);
		expect(assistantStore.chatMessages).toEqual([]);
		expect(chatPanelStore.isOpen).toBe(false);
		expect(assistantStore.streaming).toBeUndefined();
	});

	it('can change chat width', () => {
		const chatPanelStore = useChatPanelStore();

		chatPanelStore.updateWidth(400);
		expect(chatPanelStore.width).toBe(400);
	});

	it('should not allow chat width to be less than the minimal width', () => {
		const chatPanelStore = useChatPanelStore();

		chatPanelStore.updateWidth(100);
		expect(chatPanelStore.width).toBe(MIN_CHAT_WIDTH);
	});

	it('should not allow chat width to be more than the maximal width', () => {
		const chatPanelStore = useChatPanelStore();

		chatPanelStore.updateWidth(2000);
		expect(chatPanelStore.width).toBe(MAX_CHAT_WIDTH);
	});

	it('should open chat window', async () => {
		const chatPanelStore = useChatPanelStore();

		await chatPanelStore.open({ mode: 'assistant' });
		expect(chatPanelStore.isOpen).toBe(true);
	});

	it('should close chat window', () => {
		const chatPanelStore = useChatPanelStore();

		chatPanelStore.close();
		expect(chatPanelStore.isOpen).toBe(false);
	});

	it('can add a simple assistant message', () => {
		const assistantStore = useAssistantStore();

		const message: ChatRequest.MessageResponse = {
			type: 'message',
			role: 'assistant',
			text: 'Hello!',
		};
		assistantStore.addAssistantMessages([message], '1');
		expect(assistantStore.chatMessages.length).toBe(1);
		expect(assistantStore.chatMessages[0]).toEqual({
			id: '1',
			type: 'text',
			role: 'assistant',
			content: 'Hello!',
			quickReplies: undefined,
			read: false,
		});
	});

	it('can add an assistant message with quick replies', () => {
		const assistantStore = useAssistantStore();

		const message: ChatRequest.MessageResponse = {
			type: 'message',
			role: 'assistant',
			text: 'Hello!',
			quickReplies: [
				{ text: 'Yes', type: 'text' },
				{ text: 'No', type: 'text' },
			],
		};
		assistantStore.addAssistantMessages([message], '1');
		expect(assistantStore.chatMessages.length).toBe(1);
		expect(assistantStore.chatMessages[0]).toEqual({
			id: '1',
			type: 'text',
			role: 'assistant',
			content: 'Hello!',
			read: false,
			quickReplies: [
				{ text: 'Yes', type: 'text' },
				{ text: 'No', type: 'text' },
			],
		});
	});

	it('keeps the code snippet of an assistant message', () => {
		const assistantStore = useAssistantStore();

		assistantStore.addAssistantMessages(
			[
				{
					type: 'message',
					role: 'assistant',
					text: 'Use this expression',
					codeSnippet: '{{$json.body.city}}',
				},
			],
			'1',
		);

		expect(assistantStore.chatMessages[0]).toMatchObject({
			type: 'text',
			content: 'Use this expression',
			codeSnippet: '{{$json.body.city}}',
		});
	});

	it('can add an assistant code-diff message', () => {
		const assistantStore = useAssistantStore();

		const message: ChatRequest.MessageResponse = {
			type: 'code-diff',
			role: 'assistant',
			description: 'Here is the suggested code change',
			codeDiff: 'diff --git a/file1 b/file2',
			suggestionId: '1',
			solution_count: 1,
			quickReplies: [
				{ text: 'Yes', type: 'text' },
				{ text: 'No', type: 'text' },
			],
		};
		assistantStore.addAssistantMessages([message], '1');
		expect(assistantStore.chatMessages.length).toBe(1);
		expect(assistantStore.chatMessages[0]).toEqual({
			id: '1',
			type: 'code-diff',
			role: 'assistant',
			description: 'Here is the suggested code change',
			codeDiff: 'diff --git a/file1 b/file2',
			suggestionId: '1',
			read: false,
			quickReplies: [
				{ text: 'Yes', type: 'text' },
				{ text: 'No', type: 'text' },
			],
		});
	});

	it('can add an assistant summary message', () => {
		const assistantStore = useAssistantStore();

		const message: ChatRequest.MessageResponse = {
			type: 'summary',
			role: 'assistant',
			title: 'Summary',
			content: 'Here is the summary',
			quickReplies: [
				{ text: 'Yes', type: 'text' },
				{ text: 'No', type: 'text' },
			],
		};
		assistantStore.addAssistantMessages([message], '1');
		expect(assistantStore.chatMessages.length).toBe(1);
		expect(assistantStore.chatMessages[0]).toEqual({
			id: '1',
			type: 'block',
			role: 'assistant',
			title: 'Summary',
			content: 'Here is the summary',
			read: false,
			quickReplies: [
				{ text: 'Yes', type: 'text' },
				{ text: 'No', type: 'text' },
			],
		});
	});

	it('can add an agent suggestion message', () => {
		const assistantStore = useAssistantStore();

		const message: ChatRequest.MessageResponse = {
			type: 'agent-suggestion',
			role: 'assistant',
			title: 'A Suggestion',
			text: 'Here is a suggestion',
			quickReplies: [
				{ text: 'Yes', type: 'text' },
				{ text: 'No', type: 'text' },
			],
		};
		assistantStore.addAssistantMessages([message], '1');
		expect(assistantStore.chatMessages.length).toBe(1);
		expect(assistantStore.chatMessages[0]).toEqual({
			id: '1',
			type: 'block',
			role: 'assistant',
			title: 'A Suggestion',
			content: 'Here is a suggestion',
			read: false,
			quickReplies: [
				{ text: 'Yes', type: 'text' },
				{ text: 'No', type: 'text' },
			],
		});
	});

	it('should reset assistant chat session', () => {
		const assistantStore = useAssistantStore();

		const message: ChatRequest.MessageResponse = {
			type: 'message',
			role: 'assistant',
			text: 'Hello!',
			quickReplies: [
				{ text: 'Yes', type: 'text' },
				{ text: 'No', type: 'text' },
			],
		};
		assistantStore.addAssistantMessages([message], '1');
		expect(assistantStore.chatMessages.length).toBe(1);

		assistantStore.resetAssistantChat('test-workflow-id');
		expect(assistantStore.chatMessages).toEqual([]);
		expect(assistantStore.currentSessionId).toBeUndefined();
	});

	it('should not show assistant if disabled in settings', () => {
		const assistantStore = useAssistantStore();

		setAssistantEnabled(false);
		expect(assistantStore.isAssistantEnabled).toBe(false);
	});

	it('should show assistant if all conditions are met', () => {
		const assistantStore = useAssistantStore();

		setAssistantEnabled(true);
		expect(assistantStore.isAssistantEnabled).toBe(true);
	});

	it('should not show assistant if on a settings page', () => {
		currentRouteName = VIEWS.SSO_SETTINGS;
		const assistantStore = useAssistantStore();

		setAssistantEnabled(true);
		expect(assistantStore.isAssistantEnabled).toBe(true);
	});

	[VIEWS.PROJECTS_CREDENTIALS, VIEWS.TEMPLATE_SETUP, VIEWS.CREDENTIALS].forEach((view) => {
		it(`should show assistant if on ${view} page`, () => {
			currentRouteName = view;
			const assistantStore = useAssistantStore();

			setAssistantEnabled(true);
			expect(assistantStore.isAssistantEnabled).toBe(true);
		});
	});

	[
		{ view: VIEWS.WORKFLOW, nodeId: 'nodeId' },
		{ view: VIEWS.NEW_WORKFLOW },
		{ view: VIEWS.EXECUTION_DEBUG },
	].forEach(({ view, nodeId }) => {
		it(`should show ai assistant floating button if on ${view} page`, () => {
			currentRouteName = view;
			currentRouteParams = nodeId ? { nodeId } : {};

			const testNode: INodeUi = {
				id: 'test-node',
				name: 'Test Node',
				type: 'test',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};
			mockWorkflowDocumentStore.getNodeByName.mockReturnValue(testNode);
			const ndvStore = useNDVStore(createWorkflowDocumentId('test-workflow'));
			ndvStore.setActiveNodeName(testNode.name, 'other');

			const assistantStore = useAssistantStore();

			setAssistantEnabled(true);
			expect(assistantStore.hideAssistantFloatingButton).toBe(false);
		});
	});

	[{ view: VIEWS.WORKFLOW }, { view: VIEWS.NEW_WORKFLOW }].forEach(({ view }) => {
		it(`should hide ai assistant floating button if on canvas of ${view} page`, () => {
			currentRouteName = view;

			mockWorkflowDocumentStore.getNodeByName.mockReturnValue(null);
			const ndvStore = useNDVStore(createWorkflowDocumentId('test-workflow'));
			ndvStore.unsetActiveNodeName();

			const assistantStore = useAssistantStore();

			setAssistantEnabled(true);
			expect(assistantStore.hideAssistantFloatingButton).toBe(true);
		});
	});

	it('should initialize assistant chat session on node error', async () => {
		const context: ChatRequest.ErrorContext = {
			error: {
				description: '',
				message: 'Hey',
				name: 'NodeOperationError',
			},
			node: {
				id: '1',
				type: 'n8n-nodes-base.stopAndError',
				typeVersion: 1,
				name: 'Stop and Error',
				position: [250, 250],
				parameters: {},
			},
		};
		const assistantStore = useAssistantStore();
		await assistantStore.initErrorHelper('test-workflow', context);
		expect(apiSpy).toHaveBeenCalled();
	});

	describe('node execution after an error session', () => {
		const context: ChatRequest.ErrorContext = {
			error: { description: '', message: 'Hey', name: 'NodeOperationError' },
			node: {
				id: '1',
				type: 'n8n-nodes-base.code',
				typeVersion: 1,
				name: 'Code',
				position: [250, 250],
				parameters: {},
			},
		};

		const executed = (nodeName: string, failed = false) =>
			({
				nodeName,
				data: failed
					? { executionStatus: 'error', error: context.error }
					: { executionStatus: 'success' },
			}) as unknown as PushPayload<'nodeExecuteAfter'>;

		const sentEvents = () =>
			apiSpy.mock.calls
				.map(([, request]) => (request as ChatRequest.RequestPayload).payload)
				.filter((payload) => payload.type === 'event')
				.map((payload) => ('eventName' in payload ? payload.eventName : undefined));

		beforeEach(() => {
			apiSpy.mockImplementation(
				(
					_context: unknown,
					_payload: unknown,
					onMessage: (msg: ChatRequest.ResponsePayload) => void,
					onDone: () => void,
				) => {
					onMessage({ sessionId: 'session-1', messages: [] });
					onDone();
				},
			);
		});

		it('sends the success event once and ignores later runs of the node', async () => {
			const assistantStore = useAssistantStore();
			await assistantStore.initErrorHelper('test-workflow', context);

			await assistantStore.onNodeExecution(executed('Code'));
			expect(sentEvents()).toEqual(['node-execution-succeeded']);

			await assistantStore.onNodeExecution(executed('Code', true));
			await assistantStore.onNodeExecution(executed('Code'));
			expect(sentEvents()).toEqual(['node-execution-succeeded']);
		});

		it('sends the success event after a failed run', async () => {
			const assistantStore = useAssistantStore();
			await assistantStore.initErrorHelper('test-workflow', context);

			await assistantStore.onNodeExecution(executed('Code', true));
			await assistantStore.onNodeExecution(executed('Code'));

			expect(sentEvents()).toEqual(['node-execution-errored', 'node-execution-succeeded']);
		});

		it('ignores the runs of other nodes', async () => {
			const assistantStore = useAssistantStore();
			await assistantStore.initErrorHelper('test-workflow', context);

			await assistantStore.onNodeExecution(executed('Edit Fields'));

			expect(sentEvents()).toEqual([]);
		});
	});

	it('should call telemetry for opening assistant with error', async () => {
		const context: ChatRequest.ErrorContext = {
			error: {
				description: '',
				message: 'Hey',
				name: 'NodeOperationError',
			},
			node: {
				id: '1',
				type: 'n8n-nodes-base.stopAndError',
				typeVersion: 1,
				name: 'Stop and Error',
				position: [250, 250],
				parameters: {},
			},
		};
		const mockSessionId = 'test';

		const assistantStore = useAssistantStore();
		apiSpy.mockImplementation((_ctx, _payload, onMessage) => {
			onMessage({
				messages: [],
				sessionId: mockSessionId,
			});
		});

		await assistantStore.initErrorHelper('test-workflow', context);
		expect(apiSpy).toHaveBeenCalled();
		expect(assistantStore.currentSessionId).toEqual(mockSessionId);

		assistantStore.trackUserOpenedAssistant({
			workflowId: 'test-workflow',
			task: 'error',
			source: 'error',
			has_existing_session: true,
		});
		expect(track).toHaveBeenCalledWith('Assistant session started', {
			chat_session_id: 'test',
			node_type: 'n8n-nodes-base.stopAndError',
			task: 'error',
			credential_type: undefined,
		});

		expect(track).toHaveBeenCalledWith('User opened assistant', {
			chat_session_id: 'test',
			error: {
				description: '',
				message: 'Hey',
				name: 'NodeOperationError',
			},
			has_existing_session: true,
			node_type: 'n8n-nodes-base.stopAndError',
			source: 'error',
			task: 'error',
			workflow_id: 'test-workflow',
			instance_id: '',
			canvas_status: 'empty',
		});
	});

	it('should call telemetry for opening assistant with build_with_ai source on empty canvas', () => {
		const assistantStore = useAssistantStore();

		// Ensure canvas is empty
		mockWorkflowDocumentStore.allNodes = [];

		assistantStore.trackUserOpenedAssistant({
			workflowId: '',
			task: 'placeholder',
			source: 'build_with_ai',
			has_existing_session: false,
		});

		expect(track).toHaveBeenCalledWith('User opened assistant', {
			source: 'build_with_ai',
			task: 'placeholder',
			has_existing_session: false,
			instance_id: '',
			workflow_id: '',
			canvas_status: 'empty',
			node_type: undefined,
			error: undefined,
			chat_session_id: undefined,
		});
	});

	it('should call telemetry for opening assistant on existing workflow', () => {
		const assistantStore = useAssistantStore();
		const workflowsStore = useWorkflowsStore();

		// Set workflow id so workflowDocumentStore is created
		workflowsStore.workflowId = 'test-wf';

		// Add a node to the workflow
		mockWorkflowDocumentStore.allNodes = [
			{
				id: '1',
				type: 'n8n-nodes-base.start',
				typeVersion: 1,
				name: 'Start',
				position: [250, 250],
				parameters: {},
			},
		] as INodeUi[];

		assistantStore.trackUserOpenedAssistant({
			workflowId: 'test-wf',
			task: 'placeholder',
			source: 'canvas',
			has_existing_session: false,
		});

		expect(track).toHaveBeenCalledWith('User opened assistant', {
			source: 'canvas',
			task: 'placeholder',
			has_existing_session: false,
			instance_id: '',
			workflow_id: 'test-wf',
			canvas_status: 'existing_workflow',
			node_type: undefined,
			error: undefined,
			chat_session_id: undefined,
		});
	});

	it('should call the function again if retry is called after handleServiceError', async () => {
		const mockFn = vi.fn();

		const assistantStore = useAssistantStore();

		assistantStore.handleServiceError(new Error('test error'), '125', mockFn);
		expect(assistantStore.chatMessages.length).toBe(1);
		const message = assistantStore.chatMessages[0];
		expect(message.type).toBe('error');

		const errorMessage = message as ChatUI.ErrorMessage;
		expect(errorMessage.retry).toBeDefined();

		// This simulates the button click from the UI
		await errorMessage.retry?.();

		expect(mockFn).toHaveBeenCalled();
	});

	it('should not add error message when handleServiceError receives an AbortError', () => {
		const assistantStore = useAssistantStore();
		const abortError = new Error('The operation was aborted');
		abortError.name = 'AbortError';

		assistantStore.handleServiceError(abortError, '125');
		expect(assistantStore.chatMessages.length).toBe(0);
		expect(assistantStore.streaming).toBe(false);
	});

	it('should pass abort signal to chatWithAssistant when initializing support chat', async () => {
		const assistantStore = useAssistantStore();
		setAssistantEnabled(true);

		await assistantStore.initSupportChat('test-workflow', 'hello');

		expect(apiSpy).toHaveBeenCalledWith(
			expect.anything(),
			expect.anything(),
			expect.any(Function),
			expect.any(Function),
			expect.any(Function),
			expect.any(AbortSignal),
		);
	});

	it('should pass abort signal to chatWithAssistant when initializing error helper', async () => {
		const context: ChatRequest.ErrorContext = {
			error: {
				description: '',
				message: 'Hey',
				name: 'NodeOperationError',
			},
			node: {
				id: '1',
				type: 'n8n-nodes-base.stopAndError',
				typeVersion: 1,
				name: 'Stop and Error',
				position: [250, 250],
				parameters: {},
			},
		};

		const assistantStore = useAssistantStore();
		await assistantStore.initErrorHelper('test-workflow', context);

		expect(apiSpy).toHaveBeenCalledWith(
			expect.anything(),
			expect.anything(),
			expect.any(Function),
			expect.any(Function),
			expect.any(Function),
			expect.any(AbortSignal),
		);
	});

	it('should abort streaming and stop when abortStreaming is called', async () => {
		const assistantStore = useAssistantStore();
		const mockSessionId = 'test-session';

		apiSpy.mockImplementationOnce((_ctx, _payload, onMessage) => {
			onMessage({
				messages: [{ type: 'message', role: 'assistant', text: 'Hello!' }],
				sessionId: mockSessionId,
			});
			// Don't call onDone to simulate ongoing streaming
		});

		await assistantStore.initSupportChat('test-workflow', 'hello');
		expect(assistantStore.streaming).toBe(true);

		assistantStore.abortStreaming();
		expect(assistantStore.streaming).toBe(false);
	});

	it('should properly clear messages on retry in a chat session', async () => {
		const assistantStore = useAssistantStore();
		const mockSessionId = 'mockSessionId';

		const message: ChatRequest.MessageResponse = {
			type: 'message',
			role: 'assistant',
			text: 'Hello!',
			quickReplies: [
				{ text: 'Yes', type: 'text' },
				{ text: 'No', type: 'text' },
			],
		};

		apiSpy.mockImplementationOnce((_ctx, _payload, onMessage, onDone) => {
			onMessage({ messages: [message], sessionId: mockSessionId });
			onDone();
		});
		apiSpy.mockImplementationOnce((_ctx, _payload, _onMessage, _onDone, onError) =>
			onError(new Error('test error')),
		);
		apiSpy.mockImplementationOnce((_ctx, _payload, onMessage, onDone) => {
			onMessage({ messages: [message], sessionId: mockSessionId });
			onDone();
		});

		await assistantStore.initSupportChat('test-workflow', 'hello');

		expect(assistantStore.chatMessages.length).toBe(2);
		expect(assistantStore.chatMessages[0].type).toBe('text');
		expect(assistantStore.chatMessages[1].type).toBe('text');

		await assistantStore.sendMessage('test-workflow', { text: 'test' });

		expect(assistantStore.chatMessages.length).toBe(4);
		expect(assistantStore.chatMessages[0].type).toBe('text');
		expect(assistantStore.chatMessages[1].type).toBe('text');
		expect(assistantStore.chatMessages[2].type).toBe('text');
		expect(assistantStore.chatMessages[3].type).toBe('error');

		expect(assistantStore.chatMessages[3]).toHaveProperty('retry');
		// This simulates the functionality triggered from the consumer (e.g. UI Button)
		await (assistantStore.chatMessages[3] as ChatUI.ErrorMessage).retry?.();

		expect(assistantStore.chatMessages.length).toBe(4);
		expect(assistantStore.chatMessages[0].type).toBe('text');
		expect(assistantStore.chatMessages[1].type).toBe('text');
		expect(assistantStore.chatMessages[2].type).toBe('text');
		expect(assistantStore.chatMessages[3].type).toBe('text');
	});
});
