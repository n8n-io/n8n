import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ResponseError } from '@n8n/rest-api-client';
import { defineComponent, h, inject, type PropType, type Ref, nextTick, ref } from 'vue';
import userEvent from '@testing-library/user-event';
import { fireEvent, within } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';
import { createTestingPinia } from '@pinia/testing';
import { mock } from 'vitest-mock-extended';
import type {
	AgentEvalVerdict,
	InstanceAiAgentNode,
	InstanceAiConfirmation,
	InstanceAiHandoffContext,
	SkillDetail,
	WorkflowSelfHealingStatus,
} from '@n8n/api-types';
import { USER_TYPED_MESSAGE } from '../prefills';
import { setActivePinia } from 'pinia';
import { createComponentRenderer } from '@/__tests__/render';
import { moveResize, startResize } from '@/__tests__/resize';
import { mockedStore } from '@/__tests__/utils';
import InstanceAiThreadView from '../InstanceAiThreadView.vue';
import { useInstanceAiStore, type ThreadRuntime } from '../instanceAi.store';
import { fetchThreadTabs } from '../instanceAi.memory.api';
import { usePushConnectionStore } from '@/app/stores/pushConnection.store';
import { usePostHog } from '@/app/stores/posthog.store';
import {
	INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT,
	INSTANCE_AI_SETUP_PANEL_EXPERIMENT,
} from '@/app/constants/experiments';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { INSTANCE_AI_VIEW, NEW_CONVERSATION_TITLE } from '../constants';
import { LOCAL_STORAGE_INSTANCE_AI_CHAT_PANEL_WIDTH_RATIO } from '@/app/constants';
import type { WorkflowFailuresReport } from '../components/InstanceAiWorkflowPreview.vue';
import {
	getPendingAgentAttachment,
	stashPendingAgentAttachment,
	stashPendingComposerDraft,
} from '../composables/useInstanceAiHandoff';
import { useAgentEvalsStore } from '@/features/agents/agentEvals.store';
import { handoffContextKey } from '../instanceAi.handoffContext';
import { injectOpenResource } from '@/features/ai/instanceAi/openResourceContext';
import { useAgentReturnContextStore } from '@/features/agents/agentReturnContext.store';
import { useRecentWorkflowsStore } from '@/app/stores/recentWorkflows.store';
import { useSkillsStore } from '@/features/settings/context/skills.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useAssistantCreditsStore } from '@/features/ai/instanceAi/assistantCredits.store';
import { createTestWorkflow } from '@/__tests__/mocks';
import {
	ProjectTypes,
	type ProjectListItem,
} from '@/features/collaboration/projects/projects.types';
import { getWorkflowSelfHealingStatuses } from '@/features/shared/selfHealing/selfHealing.api';
import {
	clearSelfHealingStatusCache,
	useSelfHealingStatus,
} from '@/features/shared/selfHealing/useSelfHealingStatus';
import { SELF_HEALING_CONFIGURATION_VIEW } from '@n8n/frontend-constants/self-healing';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import {
	defaultModuleSettings,
	InstanceAiInputStub,
	inputFocusSpy,
	inputSetTextSpy,
	inputState,
	makeThread,
} from './createThreadComponentRenderer';

const previewContextKey = handoffContextKey({
	source: 'agent-preview',
	agentId: 'agent-1',
	threadId: 'preview-thread-1',
});

const mockWindowSizeState = vi.hoisted(() => ({
	width: { value: 1200 } as Ref<number>,
}));

const mockThreadAreaSizeState = vi.hoisted(() => ({
	width: { value: 1600 } as Ref<number>,
}));

// The stored tabs of each thread, kept across renders like the backend keeps them.
const storedThreadTabs = vi.hoisted(() => new Map<string, unknown>());
const telemetryTrackSpy = vi.hoisted(() => vi.fn());
const routerPushSpy = vi.hoisted(() => vi.fn());
const routerReplaceSpy = vi.hoisted(() => vi.fn());
const showMessageSpy = vi.hoisted(() => vi.fn());
const showErrorSpy = vi.hoisted(() => vi.fn());
const FIX_WITH_ASSISTANT_DRAFT = 'Investigate the tool errors in this agent run and fix the agent';
const localStorageState = vi.hoisted(() => ({
	store: new Map<string, string>(),
}));

Object.defineProperty(globalThis, 'localStorage', {
	configurable: true,
	value: {
		getItem: vi.fn((key: string) => localStorageState.store.get(key) ?? null),
		setItem: vi.fn((key: string, value: string) => {
			localStorageState.store.set(key, value);
		}),
		removeItem: vi.fn((key: string) => {
			localStorageState.store.delete(key);
		}),
		clear: vi.fn(() => {
			localStorageState.store.clear();
		}),
	},
});

vi.mock('../instanceAi.memory.api', async (importOriginal) => ({
	...(await importOriginal<typeof import('../instanceAi.memory.api')>()),
	fetchThreadTabs: vi.fn(async (_context: unknown, threadId: string) => ({
		state: storedThreadTabs.get(threadId) ?? null,
	})),
	saveThreadTabs: vi.fn(async (_context: unknown, threadId: string, state: unknown) => {
		storedThreadTabs.set(threadId, state);
		return { state };
	}),
}));

const fetchCloudBrowserLiveViewSpy = vi.hoisted(() => vi.fn());
vi.mock('../instanceAi.api', async (importOriginal) => ({
	...(await importOriginal<typeof import('../instanceAi.api')>()),
	fetchCloudBrowserLiveView: fetchCloudBrowserLiveViewSpy,
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: telemetryTrackSpy }),
}));

const trackCanvasRendered = vi.fn();
vi.mock(
	'@/experiments/instanceAiDraftWorkflowPreview/useDraftWorkflowPreviewTelemetry',
	async (importOriginal) => ({
		...(await importOriginal()),
		useDraftWorkflowPreviewTelemetry: () => ({ trackCanvasRendered }),
	}),
);

vi.mock('@/features/shared/selfHealing/selfHealing.api');

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: showErrorSpy, showMessage: showMessageSpy }),
}));

vi.mock('@/app/composables/usePageRedirectionHelper', () => ({
	usePageRedirectionHelper: () => ({ goToUpgrade: vi.fn() }),
}));

const testAgentOfferState = vi.hoisted(() => ({
	evalsFlagEnabled: false,
	capabilitySummary: null as unknown,
}));

vi.mock('@/features/ai/evaluation.ee/composables/useAgentEvalsFlag', () => ({
	useAgentEvalsFlag: () => ({
		get value() {
			return testAgentOfferState.evalsFlagEnabled;
		},
	}),
}));

vi.mock('@/features/agents/composables/useAgentCapabilitySummary', () => ({
	useAgentCapabilitySummary: () => ({
		summary: {
			get value() {
				return testAgentOfferState.capabilitySummary;
			},
		},
		isLoading: { value: false },
		error: { value: null },
		fetch: vi.fn(),
	}),
}));

const gatewayActionsOfferState = vi.hoisted(() => ({
	current: null as unknown,
	options: undefined as
		| {
				artifactTurns: () => unknown[];
				requestText: () => string;
				isStreaming: () => boolean;
				canSend: () => boolean;
				attachedSlugs: () => string[];
				hiddenSlugs: () => string[];
		  }
		| undefined,
}));

vi.mock('@/features/ai/instanceAi/composables/useGatewayActionsOffer', async () => {
	const { computed, shallowRef } = await import('vue');
	// Reactive, so a test can set the offer after the render.
	const state = shallowRef(gatewayActionsOfferState.current);
	Object.defineProperty(gatewayActionsOfferState, 'current', {
		get: () => state.value,
		set: (value: unknown) => {
			state.value = value;
		},
	});
	return {
		useGatewayActionsOffer: (options: NonNullable<typeof gatewayActionsOfferState.options>) => {
			gatewayActionsOfferState.options = options;
			return computed(() => gatewayActionsOfferState.current);
		},
	};
});

const mockRouteState = vi.hoisted(() => ({
	params: { threadId: 'thread-1' } as { threadId?: string },
	query: { value: {} } as Ref<Record<string, string | undefined>>,
}));

vi.mock('vue-router', async (importOriginal) => {
	const [{ ref: createRef }, original] = await Promise.all([
		import('vue'),
		importOriginal<typeof import('vue-router')>(),
	]);
	mockRouteState.query = createRef(mockRouteState.query.value);

	return {
		...original,
		useRoute: () => ({
			params: mockRouteState.params,
			path: '/instance-ai/thread-1',
			matched: [],
			fullPath: '/instance-ai/thread-1',
			get query() {
				return mockRouteState.query.value;
			},
			hash: '',
			meta: {},
		}),
		useRouter: () => ({
			push: routerPushSpy,
			replace: routerReplaceSpy,
			currentRoute: {
				get value() {
					return { params: mockRouteState.params };
				},
			},
		}),
	};
});

vi.mock('@vueuse/core', async (importOriginal) => {
	const [{ ref: createRef }, original] = await Promise.all([
		import('vue'),
		importOriginal<typeof import('@vueuse/core')>(),
	]);
	mockWindowSizeState.width = createRef(mockWindowSizeState.width.value);
	mockThreadAreaSizeState.width = createRef(mockThreadAreaSizeState.width.value);

	return {
		...original,
		useScroll: () => ({ arrivedState: { bottom: true } }),
		useWindowSize: () => ({ width: mockWindowSizeState.width }),
		useElementSize: () => ({ width: mockThreadAreaSizeState.width }),
	};
});

let workflowPreviewEmit:
	| ((event: 'workflow-failures', payload: WorkflowFailuresReport) => void)
	| null = null;
let workflowLoadedEmit: ((event: 'workflow-loaded', workflowId: string) => void) | null = null;

const InstanceAiWorkflowDraftPreviewStub = defineComponent({
	name: 'InstanceAiWorkflowDraftPreviewStub',
	props: {
		draft: { type: Object, required: true },
		building: Boolean,
	},
	setup: (props) => () =>
		h('div', {
			'data-test-id': 'instance-ai-workflow-draft-preview-stub',
			'data-file-path': (props.draft as { filePath: string }).filePath,
			'data-building': String(props.building),
		}),
});

const InstanceAiWorkflowPreviewStub = defineComponent({
	name: 'InstanceAiWorkflowPreviewStub',
	props: {
		workflowId: { type: String, required: true },
		initialNodeId: { type: String, required: false },
	},
	emits: ['initial-node-id-consumed', 'workflow-failures', 'workflow-loaded'],
	setup(props, { emit, expose }) {
		workflowPreviewEmit = emit as typeof workflowPreviewEmit;
		workflowLoadedEmit = emit as typeof workflowLoadedEmit;
		const openWorkflowPreview = inject<((id: string) => boolean) | undefined>(
			'openWorkflowPreview',
			undefined,
		);
		expose({ requestFitView: vi.fn() });
		return () =>
			h(
				'div',
				{
					'data-test-id': 'instance-ai-workflow-preview-stub',
					'data-workflow-id': props.workflowId,
					'data-initial-node-id': props.initialNodeId,
				},
				[
					h(
						'button',
						{
							'data-test-id': 'instance-ai-workflow-preview-open-workflow',
							onClick: () => openWorkflowPreview?.(props.workflowId),
						},
						'Open workflow',
					),
				],
			);
	},
});

const InstanceAiAgentPreviewStub = defineComponent({
	name: 'InstanceAiAgentPreviewStub',
	props: {
		agentId: { type: String, required: true },
		projectId: { type: String, required: true },
		previewSessionId: { type: String, required: false },
		previewOpen: { type: Boolean, required: true },
	},
	emits: ['preview-open-change', 'assistant-handoff'],
	setup(props, { emit }) {
		const openAgentChatPreview = inject<
			((agentId: string, projectId: string, sessionId?: string) => boolean) | undefined
		>('openAgentChatPreview', undefined);

		return () =>
			h(
				'div',
				{
					'data-test-id': 'instance-ai-agent-preview-stub',
					'data-agent-id': props.agentId,
					'data-project-id': props.projectId,
					'data-preview-session-id': props.previewSessionId,
					'data-preview-open': String(props.previewOpen),
				},
				[
					h(
						'button',
						{
							'data-test-id': 'instance-ai-agent-preview-open-dock',
							onClick: () => emit('preview-open-change', true),
						},
						'Open preview dock',
					),
					h(
						'button',
						{
							'data-test-id': 'instance-ai-agent-preview-close-dock',
							onClick: () => emit('preview-open-change', false),
						},
						'Close preview dock',
					),
					h(
						'button',
						{
							'data-test-id': 'instance-ai-agent-preview-fix-with-assistant',
							onClick: () =>
								emit('assistant-handoff', {
									projectId: props.projectId,
									agentId: props.agentId,
									threadId: 'preview-session-1',
									executionId: 'execution-1',
									initialDraft: {
										text: 'Fix the failed tool calls',
										prefillType: 'handoff_agent_change_request',
									},
								}),
						},
						'Fix with Assistant',
					),
					h(
						'button',
						{
							'data-test-id': 'instance-ai-agent-preview-link',
							onClick: () => openAgentChatPreview?.(props.agentId, props.projectId),
						},
						'Preview',
					),
					h(
						'button',
						{
							'data-test-id': 'instance-ai-agent-preview-card-link',
							onClick: () => openAgentChatPreview?.(props.agentId, props.projectId, 'card-session'),
						},
						'Test run card',
					),
					h(
						'button',
						{
							'data-test-id': 'instance-ai-agent-external-preview-link',
							onClick: () => openAgentChatPreview?.('agent-2', 'proj-2'),
						},
						'External preview',
					),
				],
			);
	},
});

const InstanceAiConfirmationPanelStub = defineComponent({
	name: 'InstanceAiConfirmationPanelStub',
	props: {
		kind: { type: String, required: true },
	},
	setup(props) {
		return () =>
			h('div', { 'data-test-id': `instance-ai-confirmation-panel-${props.kind}` }, [
				// Like the approval card: a focusable details region before its actions.
				h('div', { tabindex: 0 }, 'Details'),
				h('div', { role: 'toolbar' }, [
					h(
						'button',
						{ 'data-test-id': `instance-ai-confirmation-control-${props.kind}` },
						'Answer',
					),
				]),
			]);
	},
});

const AgentSectionStub = defineComponent({
	name: 'AgentSectionStub',
	props: {
		agentNode: { type: Object as PropType<InstanceAiAgentNode>, required: true },
	},
	setup(props) {
		return () =>
			h(
				'div',
				{
					'data-test-id': 'agent-section-stub',
					'data-agent-id': props.agentNode.agentId,
				},
				props.agentNode.title ?? props.agentNode.role,
			);
	},
});

const InstanceAiArtifactsPanelStub = defineComponent({
	name: 'InstanceAiArtifactsPanelStub',
	setup() {
		const pendingComposerContext = inject<
			Readonly<Ref<InstanceAiHandoffContext | null>> | undefined
		>('pendingComposerContext', undefined);
		const dismissPendingComposerContext = inject<((key: string) => boolean) | undefined>(
			'dismissPendingComposerContext',
			undefined,
		);
		return () =>
			h(
				'button',
				{
					'data-test-id': 'instance-ai-artifacts-dismiss-pending-context',
					disabled: !pendingComposerContext?.value,
					onClick: () => {
						const context = pendingComposerContext?.value;
						if (context) dismissPendingComposerContext?.(handoffContextKey(context));
					},
				},
				'Dismiss pending context',
			);
	},
});

const InstanceAiSetupPanelStub = defineComponent({
	props: { workflowId: String, projectId: String },
	setup: (props) => () =>
		h('div', {
			'data-test-id': 'setup-panel',
			'data-workflow-id': props.workflowId,
			'data-project-id': props.projectId,
		}),
});

const InstanceAiDataTablePreviewStub = {
	template: '<div data-test-id="data-table-preview-stub" />',
};

const InstanceAiAppPreviewStub = defineComponent({
	props: {
		appId: { type: String, required: true },
		projectId: { type: String, required: true },
	},
	setup: (props) => () =>
		h('div', {
			'data-test-id': 'instance-ai-app-preview-stub',
			'data-app-id': props.appId,
			'data-project-id': props.projectId,
		}),
});

const InstanceAiMcpServerPreviewStub = defineComponent({
	props: {
		serverId: { type: String, required: true },
		projectId: { type: String, required: true },
		refreshKey: { type: Number, default: 0 },
	},
	setup: (props) => () =>
		h('div', {
			'data-test-id': 'instance-ai-mcp-server-preview-stub',
			'data-server-id': props.serverId,
			'data-project-id': props.projectId,
			'data-refresh-key': String(props.refreshKey),
		}),
});

const InstanceAiMcpServerEmptyStateStub = defineComponent({
	props: {
		serverId: { type: String, required: true },
		projectId: { type: String, required: true },
	},
	emits: ['select'],
	setup:
		(props, { emit }) =>
		() =>
			h(
				'button',
				{
					'data-test-id': 'instance-ai-mcp-server-empty-state-stub',
					'data-server-id': props.serverId,
					onClick: () =>
						emit('select', {
							text: 'Add the workflows that fit this server.',
							prefillType: 'mcp_server_suggestion',
						}),
				},
				'Suggestion',
			),
});

// Picking a resource emits a fixed workflow, so the tests do not depend on the resource search.
const InstanceAiResourcePickerStub = defineComponent({
	props: {
		projectId: { type: String, required: true },
		contentTestId: { type: String, default: 'instance-ai-tab-picker' },
	},
	emits: ['select'],
	setup:
		(props, { emit }) =>
		() =>
			h('button', {
				'data-test-id': props.contentTestId,
				'data-project-id': props.projectId,
				onClick: () =>
					emit('select', {
						type: 'workflow',
						id: 'wf-picked',
						name: 'Picked workflow',
						icon: 'workflow',
						projectId: props.projectId,
					}),
			}),
});

// Reused by tests that need to override one stub (e.g. swap in a controllable
// `InstanceAiTestAgentPreviewPanel`) without losing the rest — the renderer's
// per-call `global.stubs` replaces the whole map rather than merging into it.
const defaultViewStubs = {
	InstanceAiSetupPanel: InstanceAiSetupPanelStub,
	InstanceAiInput: InstanceAiInputStub,
	InstanceAiWorkflowPreview: InstanceAiWorkflowPreviewStub,
	InstanceAiWorkflowDraftPreview: InstanceAiWorkflowDraftPreviewStub,
	InstanceAiAgentPreview: InstanceAiAgentPreviewStub,
	InstanceAiConfirmationPanel: InstanceAiConfirmationPanelStub,
	AgentSection: AgentSectionStub,
	InstanceAiDataTablePreview: InstanceAiDataTablePreviewStub,
	InstanceAiAppPreview: InstanceAiAppPreviewStub,
	InstanceAiMcpServerPreview: InstanceAiMcpServerPreviewStub,
	InstanceAiMcpServerEmptyState: InstanceAiMcpServerEmptyStateStub,
	InstanceAiArtifactsPanel: InstanceAiArtifactsPanelStub,
	InstanceAiResourcePicker: InstanceAiResourcePickerStub,
};

const renderView = createComponentRenderer(InstanceAiThreadView, {
	global: {
		stubs: defaultViewStubs,
	},
});

describe('InstanceAiThreadView', () => {
	let store: ReturnType<typeof mockedStore<typeof useInstanceAiStore>>;
	let recentWorkflowsStore: ReturnType<typeof mockedStore<typeof useRecentWorkflowsStore>>;
	let thread: ThreadRuntime;

	beforeEach(() => {
		storedThreadTabs.clear();
		// Default `stubActions: true` — every store action becomes a no-op spy.
		const pinia = createTestingPinia();
		setActivePinia(pinia);

		useSettingsStore().moduleSettings = {
			'instance-ai': { ...defaultModuleSettings },
		};
		workflowPreviewEmit = null;

		thread = makeThread();

		store = mockedStore(useInstanceAiStore);
		recentWorkflowsStore = mockedStore(useRecentWorkflowsStore);
		store.getOrCreateRuntime.mockReturnValue(thread);
		store.getRuntime.mockReturnValue(thread);
		store.threads = [
			{
				id: 'thread-1',
				title: 'Test thread',
				createdAt: '2026-04-01T00:00:00.000Z',
				updatedAt: '2026-04-01T00:00:00.000Z',
			},
		] as typeof store.threads;
		store.getThreadMetadata.mockImplementation(
			(threadId) => store.threads.find((item) => item.id === threadId)?.metadata ?? undefined,
		);
		mockWindowSizeState.width.value = 1200;
		mockThreadAreaSizeState.width.value = 1600;

		// Auto-stubbed push-store actions return undefined by default; addEventListener's
		// caller expects a removeListener function, so return a no-op.
		const pushStore = mockedStore(usePushConnectionStore);
		pushStore.addEventListener.mockReturnValue(() => {});
		inputFocusSpy.mockClear();
		inputSetTextSpy.mockClear();
		showMessageSpy.mockClear();
		showErrorSpy.mockClear();
		telemetryTrackSpy.mockClear();
		routerPushSpy.mockClear();
		routerReplaceSpy.mockClear();
		mockRouteState.params = { threadId: 'thread-1' };
		mockRouteState.query.value = {};
		localStorageState.store.clear();
		inputState.initialDraft = '';
		inputState.hasAttachments = false;
		history.replaceState({}, '');
		testAgentOfferState.evalsFlagEnabled = false;
		testAgentOfferState.capabilitySummary = null;
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	async function renderAgentArtifact({
		threadAreaWidth = 1600,
		includeWorkflow = false,
	}: { threadAreaWidth?: number; includeWorkflow?: boolean } = {}) {
		mockThreadAreaSizeState.width.value = threadAreaWidth;
		thread.producedArtifacts = new Map([
			['agent-1', { type: 'agent', id: 'agent-1', projectId: 'proj-1', name: 'SEO Auditor' }],
		]) as typeof thread.producedArtifacts;
		if (includeWorkflow) {
			thread.producedArtifacts.set('workflow-1', {
				type: 'workflow',
				id: 'workflow-1',
				name: 'SEO Workflow',
			});
		}
		thread.messages = [
			{
				id: 'msg-agent',
				role: 'user',
				content: 'Update this agent',
				isStreaming: false,
				createdAt: '2026-04-01T00:00:00.000Z',
				attachments: [
					{
						type: 'agent',
						id: 'agent-1',
						projectId: 'proj-1',
						name: 'SEO Auditor',
					},
				],
			},
		] as typeof thread.messages;

		const user = userEvent.setup();
		const rendered = renderView({ props: { threadId: 'thread-1' } });
		await rendered.findByTestId('instance-ai-agent-preview-stub');

		return { ...rendered, user };
	}

	function seedWorkflowArtifact() {
		thread.producedArtifacts = new Map([
			['workflow-1', { type: 'workflow', id: 'workflow-1', name: 'Orders workflow' }],
		]) as typeof thread.producedArtifacts;
		thread.messages = [
			{
				id: 'msg-workflow',
				role: 'user',
				content: 'Open the workflow',
				isStreaming: false,
				createdAt: '2026-04-01T00:00:00.000Z',
				attachments: [{ type: 'workflow', id: 'workflow-1', name: 'Orders workflow' }],
			},
		] as typeof thread.messages;
	}

	it('registers a workflow opened through the injected preview handler', async () => {
		seedWorkflowArtifact();
		const workflowArtifact = thread.producedArtifacts.get('workflow-1');
		if (workflowArtifact) workflowArtifact.projectId = 'artifact-project';
		const user = userEvent.setup();
		const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

		await user.click(await findByTestId('instance-ai-workflow-preview-open-workflow'));

		expect(recentWorkflowsStore.registerWorkflowOpen).toHaveBeenCalledExactlyOnceWith(
			'workflow-1',
			'artifact-project',
		);
	});

	it('switches the preview when another app opens in the same thread', async () => {
		store.threads[0].metadata = {
			instanceAiAppTargets: [
				{ appId: 'app-1', projectId: 'project-1' },
				{ appId: 'app-2', projectId: 'project-1' },
			],
		};
		thread.producedArtifacts = new Map([
			['app-1', { type: 'app', id: 'app-1', projectId: 'project-1', name: 'First app' }],
			['app-2', { type: 'app', id: 'app-2', projectId: 'project-1', name: 'Second app' }],
		]) as typeof thread.producedArtifacts;
		mockRouteState.query.value = { appId: 'app-1' };
		const { findByTestId, getByTestId } = renderView({ props: { threadId: 'thread-1' } });

		expect(await findByTestId('instance-ai-app-preview-stub')).toHaveAttribute(
			'data-app-id',
			'app-1',
		);

		mockRouteState.query.value = { appId: 'app-2' };

		await vi.waitFor(() => {
			expect(getByTestId('instance-ai-app-preview-stub')).toHaveAttribute('data-app-id', 'app-2');
		});
	});

	it('opens a custom MCP server tab and shows its empty-state suggestion when the thread targets a server', async () => {
		const serverId = '0190a5d2-6f4b-7c3e-8a1d-2b3c4d5e6f71';
		store.threads[0].metadata = {
			instanceAiMcpServerTarget: {
				serverId,
				projectId: 'project-1',
				name: 'Marketing tools',
			},
		};
		thread.producedArtifacts = new Map([
			[
				serverId,
				{ type: 'mcp-server', id: serverId, projectId: 'project-1', name: 'Marketing tools' },
			],
		]) as typeof thread.producedArtifacts;
		const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

		const previewStub = await findByTestId('instance-ai-mcp-server-preview-stub');
		expect(previewStub).toHaveAttribute('data-server-id', serverId);
		expect(previewStub).toHaveAttribute('data-project-id', 'project-1');

		const emptyState = await findByTestId('instance-ai-mcp-server-empty-state-stub');
		expect(emptyState).toHaveAttribute('data-server-id', serverId);
	});

	it('puts the MCP server suggestion into the composer and sends its prefill type', async () => {
		const serverId = '0190a5d2-6f4b-7c3e-8a1d-2b3c4d5e6f71';
		store.threads[0].metadata = {
			instanceAiMcpServerTarget: { serverId, projectId: 'project-1', name: 'Marketing tools' },
		};
		const user = userEvent.setup();
		const { findByTestId, getByTestId } = renderView({ props: { threadId: 'thread-1' } });

		await user.click(await findByTestId('instance-ai-mcp-server-empty-state-stub'));

		expect(getByTestId('instance-ai-input-draft')).toHaveTextContent(
			'Add the workflows that fit this server.',
		);
		await user.click(getByTestId('instance-ai-input-submit'));
		expect(thread.sendMessage).toHaveBeenCalledWith(
			'Add the workflows that fit this server.',
			expect.objectContaining({
				authorship: {
					kind: 'prefill',
					prefillType: 'mcp_server_suggestion',
					promptModified: false,
				},
			}),
		);
	});

	describe('skill drafts', () => {
		async function renderSkillArtifacts() {
			const skillsStore = mockedStore(useSkillsStore);
			skillsStore.fetchSkill.mockImplementation(async (id) =>
				mock<SkillDetail>({
					id,
					name: id,
					canEdit: true,
					skillHash: `hash-${id}`,
					skill: {
						name: id,
						description: 'When to use this skill',
						instructions: 'Original instructions',
						references: [{ path: 'references/tone.md', content: 'Original reference' }],
					},
				}),
			);
			skillsStore.saveSkill.mockImplementation(async (id, payload) => ({
				id,
				versionId: 'version-2',
				version: 2,
				created: true,
				skill: {
					name: payload.name ?? id,
					description: payload.description ?? '',
					instructions: payload.instructions ?? '',
					references: payload.references,
				},
				skillHash: `saved-hash-${id}`,
			}));
			thread.producedArtifacts = new Map([
				['skill-1', { type: 'skill', id: 'skill-1', name: 'skill-1' }],
				['skill-2', { type: 'skill', id: 'skill-2', name: 'skill-2' }],
				['workflow-1', { type: 'workflow', id: 'workflow-1', name: 'Workflow' }],
			]);
			storedThreadTabs.set('thread-1', {
				tabs: [...thread.producedArtifacts.values()],
				closedTabs: [],
				activeTab: { type: 'skill', id: 'skill-1' },
				previewOpen: true,
			});
			const rendered = renderView({
				props: { threadId: 'thread-1' },
				global: {
					stubs: {
						...defaultViewStubs,
						MarkdownEditor: {
							props: ['modelValue', 'disabled'],
							emits: ['update:modelValue'],
							template:
								'<textarea :value="modelValue" :disabled="disabled" @input="$emit(\'update:modelValue\', $event.target.value)" />',
						},
					},
				},
			});
			await rendered.findByRole('button', { name: 'Save skill' });
			const field = (testId: string) =>
				rendered.container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
			const nameInput = () => field('agent-skill-name-input').querySelector('input')!;
			const selectTab = async (id: string) => {
				await userEvent.click(
					rendered.container.querySelector<HTMLElement>(`[data-tab-id="${id}"]`)!,
				);
				await flushPromises();
			};
			return { ...rendered, skillsStore, field, nameInput, selectTab };
		}

		it.each(['skill-2', 'workflow-1', 'hidden panel'])(
			'preserves unsaved fields and references after visiting %s',
			async (destination) => {
				const { getByRole, getAllByTestId, skillsStore, field, nameInput, selectTab } =
					await renderSkillArtifacts();
				await fireEvent.update(nameInput(), 'Unsaved name');
				await fireEvent.update(field('agent-skill-instructions-editor'), 'Unsaved instructions');
				await userEvent.click(field('agent-skill-reference-nav-item-references-tone-md'));
				await fireEvent.update(field('agent-skill-reference-editor'), 'Unsaved reference');

				if (destination === 'hidden panel') {
					const toggle = () =>
						getAllByTestId('instance-ai-artifacts-preview-toggle').find((element) =>
							element.hasAttribute('aria-pressed'),
						)!;
					await userEvent.click(toggle());
					await userEvent.click(toggle());
				} else {
					await selectTab(destination);
					if (destination === 'skill-2') {
						expect(nameInput()).toHaveValue('skill-2');
						await fireEvent.update(nameInput(), 'Other unsaved name');
					}
					await selectTab('skill-1');
				}

				expect(field('agent-skill-reference-editor')).toHaveValue('Unsaved reference');
				const save = getByRole('button', { name: 'Save skill' });
				expect(save).toBeEnabled();
				await userEvent.click(save);
				await flushPromises();
				expect(skillsStore.saveSkill).toHaveBeenCalledExactlyOnceWith('skill-1', {
					name: 'Unsaved name',
					description: 'When to use this skill',
					instructions: 'Unsaved instructions',
					references: [{ path: 'references/tone.md', content: 'Unsaved reference' }],
					baseSkillHash: 'hash-skill-1',
				});
				expect(save).toBeDisabled();
				expect(skillsStore.fetchSkill).toHaveBeenCalledTimes(destination === 'skill-2' ? 2 : 1);
				if (destination === 'skill-2') {
					await selectTab('skill-2');
					expect(nameInput()).toHaveValue('Other unsaved name');
				}
			},
		);

		it.each(['skill-2', 'workflow-1'])(
			'reloads a cached skill after an Assistant save while %s is pinned',
			async (pinnedTabId) => {
				const { getByRole, getByTestId, skillsStore, field, nameInput, selectTab } =
					await renderSkillArtifacts();
				thread.isStreaming = true;
				await selectTab(pinnedTabId);
				if (pinnedTabId === 'skill-2') {
					await fireEvent.update(nameInput(), 'Pinned skill draft');
				}
				const fetchCount = skillsStore.fetchSkill.mock.calls.length;
				skillsStore.fetchSkill.mockResolvedValueOnce({
					...mock<SkillDetail>(),
					id: 'skill-1',
					name: 'Updated skill',
					canEdit: true,
					skillHash: 'assistant-saved-hash',
					skill: {
						name: 'Updated skill',
						description: 'Updated description',
						instructions: 'Updated instructions',
						references: [{ path: 'references/tone.md', content: 'Updated reference' }],
					},
				});
				thread.messages = [
					{
						id: 'assistant-skill-update',
						role: 'assistant',
						content: '',
						reasoning: '',
						isStreaming: false,
						createdAt: '2026-04-01T00:00:00.000Z',
						agentTree: {
							agentId: 'orchestrator',
							role: 'orchestrator',
							status: 'completed',
							textContent: '',
							reasoning: '',
							children: [],
							timeline: [],
							toolCalls: [
								{
									toolCallId: 'skill-update',
									toolName: 'skills',
									args: { action: 'update', skillId: 'skill-1' },
									isLoading: false,
									result: { success: true, saved: { id: 'skill-1', created: true } },
								},
							],
						},
					},
				];
				await flushPromises();

				if (pinnedTabId === 'skill-2') {
					expect(nameInput()).toHaveValue('Pinned skill draft');
					expect(getByRole('button', { name: 'Save skill' })).toBeEnabled();
				} else {
					expect(getByTestId('instance-ai-workflow-preview-stub')).toHaveAttribute(
						'data-workflow-id',
						'workflow-1',
					);
				}
				expect(skillsStore.fetchSkill).toHaveBeenCalledTimes(fetchCount);

				thread.isStreaming = false;
				await selectTab('skill-1');

				expect(skillsStore.fetchSkill).toHaveBeenCalledTimes(fetchCount + 1);
				expect(skillsStore.fetchSkill).toHaveBeenLastCalledWith('skill-1');
				expect(nameInput()).toHaveValue('Updated skill');
				expect(field('agent-skill-instructions-editor')).toHaveValue('Updated instructions');
				expect(getByRole('button', { name: 'Save skill' })).toBeDisabled();
				await fireEvent.update(field('agent-skill-instructions-editor'), 'User instructions');
				await userEvent.click(getByRole('button', { name: 'Save skill' }));
				await flushPromises();

				expect(skillsStore.saveSkill).toHaveBeenCalledExactlyOnceWith('skill-1', {
					name: 'Updated skill',
					description: 'Updated description',
					instructions: 'User instructions',
					references: [{ path: 'references/tone.md', content: 'Updated reference' }],
					baseSkillHash: 'assistant-saved-hash',
				});
			},
		);
	});

	it('registers an explicit workflow open without a project as unscoped', async () => {
		seedWorkflowArtifact();
		thread.projectId = undefined;
		const user = userEvent.setup();
		const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

		await user.click(await findByTestId('instance-ai-workflow-preview-open-workflow'));

		expect(recentWorkflowsStore.registerWorkflowOpen).toHaveBeenCalledExactlyOnceWith(
			'workflow-1',
			undefined,
		);
	});

	it('tracks manual preview reopening but not automatic artifact opening', async () => {
		seedWorkflowArtifact();
		const user = userEvent.setup();
		const { findByTestId, getAllByTestId } = renderView({ props: { threadId: 'thread-1' } });

		await findByTestId('instance-ai-workflow-preview-stub');
		expect(recentWorkflowsStore.registerWorkflowOpen).not.toHaveBeenCalled();

		const closeToggle = getAllByTestId('instance-ai-artifacts-preview-toggle').find(
			(toggle) => toggle.getAttribute('aria-pressed') === 'true',
		);
		expect(closeToggle).toBeDefined();
		await user.click(closeToggle!);
		const reopenToggle = getAllByTestId('instance-ai-artifacts-preview-toggle').find(
			(toggle) => toggle.getAttribute('aria-pressed') === 'false',
		);
		expect(reopenToggle).toBeDefined();
		await user.click(reopenToggle!);

		expect(recentWorkflowsStore.registerWorkflowOpen).toHaveBeenCalledExactlyOnceWith(
			'workflow-1',
			'thread-project',
		);
	});

	describe('opening a resource from the composer', () => {
		// Stands in for the "+" menu: it shows the item only when the view provides the context.
		const OpenResourceInputStub = defineComponent({
			setup(_props, { expose }) {
				const openResource = injectOpenResource();
				// The conversation focuses its composer after a tab opens. The view reads
				// the draft state for the post-publish offer.
				expose({ focus: () => {}, isDirty: () => false });
				return () =>
					openResource?.isAvailable()
						? h('button', {
								'data-test-id': 'input-open-resource',
								'data-project-id': openResource.projectId(),
								onClick: () =>
									openResource.open({
										type: 'workflow',
										id: 'wf-picked',
										name: 'Picked workflow',
										icon: 'workflow',
										projectId: 'thread-project',
									}),
							})
						: null;
			},
		});
		const renderWithOpenResource = (props: { threadId: string }) =>
			renderView({
				props,
				global: { stubs: { ...defaultViewStubs, InstanceAiInput: OpenResourceInputStub } },
			});

		it('shows no open-resource button or preview toggle in the header while no tabs are open', async () => {
			const { findByTestId, queryByTestId, queryAllByTestId } = renderWithOpenResource({
				threadId: 'thread-1',
			});

			await findByTestId('input-open-resource');
			expect(queryByTestId('instance-ai-open-resource')).toBeNull();
			// The tab bar has its own toggle, which closes the preview. The header one opens it.
			expect(
				queryAllByTestId('instance-ai-artifacts-preview-toggle').filter(
					(toggle) => toggle.getAttribute('aria-pressed') === 'false',
				),
			).toHaveLength(0);
		});

		it('opens the resource that the composer picks in a preview tab', async () => {
			const user = userEvent.setup();
			const { findByTestId } = renderWithOpenResource({ threadId: 'thread-1' });

			const button = await findByTestId('input-open-resource');
			expect(button).toHaveAttribute('data-project-id', 'thread-project');
			await user.click(button);

			expect(await findByTestId('instance-ai-workflow-preview-stub')).toHaveAttribute(
				'data-workflow-id',
				'wf-picked',
			);
		});

		it('does not offer to open a resource until the stored tabs load', async () => {
			vi.mocked(fetchThreadTabs).mockReturnValueOnce(new Promise(() => {}));
			const { queryByTestId } = renderWithOpenResource({ threadId: 'thread-1' });
			await flushPromises();

			expect(queryByTestId('input-open-resource')).toBeNull();
		});
	});

	it('shows the preview toggle in the header while tabs are open', async () => {
		seedWorkflowArtifact();
		const user = userEvent.setup();
		const { findByTestId, getAllByTestId } = renderView({
			props: { threadId: 'thread-1' },
		});
		await findByTestId('instance-ai-workflow-preview-stub');

		const closeToggle = getAllByTestId('instance-ai-artifacts-preview-toggle').find(
			(toggle) => toggle.getAttribute('aria-pressed') === 'true',
		);
		await user.click(closeToggle!);

		const openToggle = getAllByTestId('instance-ai-artifacts-preview-toggle').find(
			(toggle) => toggle.getAttribute('aria-pressed') === 'false',
		);
		expect(openToggle).toBeEnabled();
	});

	it('uses the message-circle-plus icon for the new chat button', function () {
		const { getByRole } = renderView({ props: { threadId: 'thread-1' } });
		const button = getByRole('button', { name: 'New chat' });

		expect(button.querySelector('[data-icon="message-circle-plus"]')).toBeInTheDocument();
	});

	it('opens a new chat when the new chat button is clicked', async function () {
		const user = userEvent.setup();
		const { getByRole } = renderView({ props: { threadId: 'thread-1' } });

		await user.click(getByRole('button', { name: 'New chat' }));

		expect(routerPushSpy).toHaveBeenCalledExactlyOnceWith({ name: INSTANCE_AI_VIEW });
	});

	it('shows the session title in the history button', function () {
		const { getByRole } = renderView({ props: { threadId: 'thread-1' } });
		const button = getByRole('button', { name: 'Test thread' });

		expect(within(button).getByText('Test thread')).toBeVisible();
		expect(within(button).queryByText('Chat history')).not.toBeInTheDocument();
		expect(button).toHaveAttribute('aria-haspopup', 'menu');
	});

	it('shows the Chat history label when the session has no visible title', function () {
		store.threads = [{ ...store.threads[0], title: NEW_CONVERSATION_TITLE }];
		const { getByRole, queryByRole } = renderView({ props: { threadId: 'thread-1' } });
		const button = getByRole('button', { name: 'Chat history' });

		expect(queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
		expect(within(button).getByText('Chat history')).toBeVisible();
		expect(within(button).getByText('Chat history')).not.toHaveAttribute('aria-hidden', 'true');
		expect(button).not.toHaveAttribute('data-icon-only', 'true');
	});

	it('replaces Chat history with the title when the session title loads', async function () {
		store.threads = [{ ...store.threads[0], title: NEW_CONVERSATION_TITLE }];
		const { getByRole } = renderView({ props: { threadId: 'thread-1' } });
		const button = getByRole('button', { name: 'Chat history' });
		expect(within(button).getByText('Chat history')).toBeVisible();

		store.threads = [{ ...store.threads[0], title: 'Loaded session title' }];
		await nextTick();

		expect(within(button).getByText('Loaded session title')).toBeVisible();
		expect(within(button).queryByText('Chat history')).not.toBeInTheDocument();
		expect(button).toHaveAccessibleName('Loaded session title');
	});

	it('does not pass suggestions to its composer', () => {
		const { getByTestId } = renderView({ props: { threadId: 'thread-1' } });
		expect(getByTestId('instance-ai-input-stub')).toHaveTextContent('unset');
	});

	describe('setup panel', () => {
		function seedSetupArtifacts(enabled = true) {
			const variant = enabled ? 'variant' : 'control';
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_SETUP_PANEL_EXPERIMENT.name ? variant : undefined,
			);
			thread.hasMessages = true;
			thread.messages = [
				{
					id: 'setup-message',
					role: 'user',
					content: 'Configure these workflows',
					reasoning: '',
					isStreaming: false,
					createdAt: '2026-04-01T00:00:00.000Z',
				},
			];
			thread.producedArtifacts = new Map([
				['wf-1', { type: 'workflow', id: 'wf-1', name: 'First workflow', projectId: 'project-1' }],
				['wf-2', { type: 'workflow', id: 'wf-2', name: 'Second workflow', projectId: 'project-2' }],
				['agent-1', { type: 'agent', id: 'agent-1', name: 'Agent', projectId: 'project-3' }],
				['table-1', { type: 'data-table', id: 'table-1', name: 'Table', projectId: 'project-4' }],
			]);
		}

		it('uses the latest workflow and its project when no tab is selected', async () => {
			seedSetupArtifacts();
			const { getByTestId } = renderView({ props: { threadId: 'thread-1' } });
			expect(getByTestId('setup-panel')).toHaveAttribute('data-workflow-id', 'wf-2');
			expect(getByTestId('setup-panel')).toHaveAttribute('data-project-id', 'project-2');

			await fireEvent.click(getByTestId('instance-ai-input-submit'));
			expect(thread.sendMessage).toHaveBeenCalledWith('Normal message', {
				authorship: USER_TYPED_MESSAGE,
				attachments: undefined,
				pushRef: expect.any(String),
				handoffContext: undefined,
			});
		});

		it('shows an announced workflow before its first artifact exists', async () => {
			seedSetupArtifacts();
			thread.producedArtifacts = new Map();
			const rendered = renderView({ props: { threadId: 'thread-1' } });
			expect(rendered.queryByTestId('setup-panel')).not.toBeInTheDocument();
			thread.setupItemsByWorkflowId = {
				'wf-early': [
					{ id: 'wf-early:credential:slackApi', kind: 'credential', credentialType: 'slackApi' },
				],
			};
			thread.latestSetupWorkflowId = 'wf-early';
			await flushPromises();
			expect(rendered.getByTestId('setup-panel')).toHaveAttribute('data-workflow-id', 'wf-early');
			expect(rendered.getByTestId('setup-panel')).not.toHaveAttribute('data-project-id');
		});

		it('does not pick an arbitrary workflow from legacy setup rows', () => {
			seedSetupArtifacts();
			thread.producedArtifacts = new Map();
			thread.latestSetupWorkflowId = undefined;
			thread.setupItemsByWorkflowId = Object.fromEntries(
				['wf-1', 'wf-2'].map((id) => [
					id,
					[
						{
							id: `${id}:credential:slackApi`,
							kind: 'credential' as const,
							credentialType: 'slackApi',
						},
					],
				]),
			);
			const { queryByTestId } = renderView({ props: { threadId: 'thread-1' } });
			expect(queryByTestId('setup-panel')).not.toBeInTheDocument();
		});

		it('follows the selected workflow and project when tabs change', async () => {
			seedSetupArtifacts();
			thread.messages[0].attachments = [{ type: 'workflow', id: 'wf-1', name: 'First workflow' }];
			const { getByTestId, container } = renderView({ props: { threadId: 'thread-1' } });
			// The handed-off workflow opens once the stored tabs load.
			await flushPromises();
			expect(getByTestId('setup-panel')).toHaveAttribute('data-workflow-id', 'wf-1');
			expect(getByTestId('setup-panel')).toHaveAttribute('data-project-id', 'project-1');

			const secondTab = container.querySelector<HTMLElement>('[data-tab-id="wf-2"]');
			expect(secondTab).not.toBeNull();
			await userEvent.click(secondTab!);
			expect(getByTestId('setup-panel')).toHaveAttribute('data-workflow-id', 'wf-2');
			expect(getByTestId('setup-panel')).toHaveAttribute('data-project-id', 'project-2');
		});

		it.each(['agent-1', 'table-1'])(
			'hides the panel when the %s tab is selected',
			async (tabId) => {
				seedSetupArtifacts();
				thread.messages[0].attachments = [{ type: 'workflow', id: 'wf-1', name: 'First workflow' }];
				const { getByTestId, queryByTestId, container } = renderView({
					props: { threadId: 'thread-1' },
				});
				expect(getByTestId('setup-panel')).toBeInTheDocument();
				const tab = container.querySelector<HTMLElement>(`[data-tab-id="${tabId}"]`);
				expect(tab).not.toBeNull();
				await userEvent.click(tab!);
				expect(queryByTestId('setup-panel')).not.toBeInTheDocument();
				expect(getByTestId('instance-ai-input-submit')).toBeEnabled();
			},
		);

		it('does not mount the panel when the flag is off', () => {
			seedSetupArtifacts(false);
			const { queryByTestId, getByTestId } = renderView({ props: { threadId: 'thread-1' } });
			expect(queryByTestId('setup-panel')).not.toBeInTheDocument();
			expect(getByTestId('instance-ai-input-submit')).toBeEnabled();
		});
	});

	it('restores the canonical agent preview session when view metadata is unavailable', async () => {
		store.threads = [
			{
				...store.threads[0],
				metadata: {
					instanceAiAgentBuilderTarget: {
						agentId: 'agent-1',
						projectId: 'proj-1',
						name: 'SEO Auditor',
					},
					instanceAiAgentPreviewSession: {
						agentId: 'agent-1',
						threadId: 'canonical-preview-session',
						executionId: 'execution-1',
					},
				},
			},
		] as typeof store.threads;

		const { getByTestId } = await renderAgentArtifact();

		expect(getByTestId('instance-ai-agent-preview-stub')).toHaveAttribute(
			'data-preview-session-id',
			'canonical-preview-session',
		);
	});

	it('stages an agent preview handoff in the current Assistant thread', async () => {
		const { getByTestId, user } = await renderAgentArtifact();
		store.updateThreadMetadata.mockImplementationOnce(async (threadId, metadata) => {
			const summary = store.threads.find(({ id }) => id === threadId);
			if (summary) summary.metadata = { ...summary.metadata, ...metadata };
		});
		vi.mocked(thread.sendMessage).mockClear();
		routerPushSpy.mockClear();

		await user.click(getByTestId('instance-ai-agent-preview-fix-with-assistant'));

		expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent('SEO Auditor session');
		expect(getByTestId('instance-ai-input-draft')).toHaveTextContent('Fix the failed tool calls');
		expect(localStorageState.store.has('n8n-instance-ai-handoff-context:thread-1')).toBe(true);
		expect(
			JSON.parse(localStorageState.store.get('n8n-instance-ai-composer-draft:thread-1') ?? 'null'),
		).toEqual({
			text: 'Fix the failed tool calls',
			prefillType: 'handoff_agent_change_request',
		});
		expect(getByTestId('instance-ai-agent-preview-stub')).toHaveAttribute(
			'data-preview-session-id',
			'preview-session-1',
		);
		expect(routerPushSpy).not.toHaveBeenCalled();

		await user.click(getByTestId('instance-ai-input-submit'));

		expect(thread.sendMessage).toHaveBeenCalledWith('Fix the failed tool calls', {
			authorship: {
				kind: 'prefill',
				prefillType: 'handoff_agent_change_request',
				promptModified: false,
			},
			attachments: undefined,
			pushRef: expect.any(String),
			handoffContext: {
				source: 'agent-preview',
				agentId: 'agent-1',
				threadId: 'preview-session-1',
				executionId: 'execution-1',
			},
		});
		await vi.waitFor(() => {
			expect(getByTestId('instance-ai-agent-preview-stub')).toHaveAttribute(
				'data-preview-session-id',
				'preview-session-1',
			);
		});
	});

	it('drops a clicked test run card session on a later hand-off', async () => {
		const { getByTestId, user } = await renderAgentArtifact();
		store.updateThreadMetadata.mockResolvedValueOnce(undefined);
		const stub = () => getByTestId('instance-ai-agent-preview-stub');

		await user.click(getByTestId('instance-ai-agent-preview-card-link'));
		expect(stub()).toHaveAttribute('data-preview-session-id', 'card-session');

		await user.click(getByTestId('instance-ai-agent-preview-fix-with-assistant'));
		expect(stub()).toHaveAttribute('data-preview-session-id', 'preview-session-1');
	});

	it('drops a clicked test run card session when the test chat dock closes', async () => {
		const { getByTestId, user } = await renderAgentArtifact();

		await user.click(getByTestId('instance-ai-agent-preview-card-link'));
		await user.click(getByTestId('instance-ai-agent-preview-close-dock'));

		expect(getByTestId('instance-ai-agent-preview-stub')).not.toHaveAttribute(
			'data-preview-session-id',
		);
	});

	// The edit/accept distinction is the point of prompt_modified, so assert the
	// true path on a send that actually goes through.
	it('reports an edited pre-fill as modified when the send succeeds', async () => {
		const { getByTestId, user } = await renderAgentArtifact();
		store.updateThreadMetadata.mockResolvedValueOnce(undefined);
		vi.mocked(thread.sendMessage).mockClear();

		await user.click(getByTestId('instance-ai-agent-preview-fix-with-assistant'));
		await user.click(getByTestId('instance-ai-input-edit-draft'));
		await user.click(getByTestId('instance-ai-input-submit'));

		expect(thread.sendMessage).toHaveBeenCalledWith(
			'Edited user draft',
			expect.objectContaining({
				authorship: {
					kind: 'prefill',
					prefillType: 'handoff_agent_change_request',
					promptModified: true,
				},
			}),
		);
	});

	it('restores an edited fix draft and its attachments when sending fails', async () => {
		const { getByTestId, user } = await renderAgentArtifact();
		store.updateThreadMetadata.mockResolvedValueOnce(undefined);
		vi.mocked(thread.sendMessage).mockResolvedValueOnce(false);

		await user.click(getByTestId('instance-ai-agent-preview-fix-with-assistant'));
		await user.click(getByTestId('instance-ai-input-edit-draft'));
		await user.click(getByTestId('instance-ai-input-add-attachment'));
		await user.click(getByTestId('instance-ai-input-submit'));

		await vi.waitFor(() => {
			expect(getByTestId('instance-ai-input-draft')).toHaveTextContent('Edited user draft');
			expect(getByTestId('instance-ai-input-attachments')).toHaveTextContent('attached');
			expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent(
				'SEO Auditor session',
			);
		});
	});

	it('does not overwrite a new draft when an earlier send fails', async () => {
		const send = Promise.withResolvers<boolean>();
		const { getByTestId, user } = await renderAgentArtifact();
		store.updateThreadMetadata.mockResolvedValueOnce(undefined);
		vi.mocked(thread.sendMessage).mockReturnValueOnce(send.promise);

		await user.click(getByTestId('instance-ai-agent-preview-fix-with-assistant'));
		await user.click(getByTestId('instance-ai-input-add-attachment'));
		await user.click(getByTestId('instance-ai-input-submit'));
		await user.click(getByTestId('instance-ai-input-edit-draft'));
		send.resolve(false);

		await vi.waitFor(() => {
			expect(getByTestId('instance-ai-input-draft')).toHaveTextContent('Edited user draft');
			expect(getByTestId('instance-ai-input-attachments')).toBeEmptyDOMElement();
		});
	});

	it('clears the generated draft when pending context is dismissed from the artifacts panel', async () => {
		mockWindowSizeState.width.value = 900;
		const { findByTestId, getByTestId, user } = await renderAgentArtifact();
		store.updateThreadMetadata.mockResolvedValueOnce(undefined);

		await user.click(getByTestId('instance-ai-agent-preview-fix-with-assistant'));
		await vi.waitFor(() => {
			expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent(
				'SEO Auditor session',
			);
			expect(getByTestId('instance-ai-input-draft')).toHaveTextContent('Fix the failed tool calls');
		});

		await user.click(getByTestId('instance-ai-artifacts-preview-toggle'));
		await user.click(getByTestId('instance-ai-artifacts-panel-toggle'));
		await user.click(await findByTestId('instance-ai-artifacts-dismiss-pending-context'));

		expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent('');
		expect(getByTestId('instance-ai-input-draft')).toHaveTextContent('');
		expect(localStorageState.store.has('n8n-instance-ai-handoff-context:thread-1')).toBe(false);
		expect(localStorageState.store.has('n8n-instance-ai-composer-draft:thread-1')).toBe(false);
	});

	it('preserves edited text and attachments when artifacts-panel context is dismissed', async () => {
		mockWindowSizeState.width.value = 900;
		const { findByTestId, getByTestId, user } = await renderAgentArtifact();
		store.updateThreadMetadata.mockResolvedValueOnce(undefined);

		await user.click(getByTestId('instance-ai-agent-preview-fix-with-assistant'));
		await vi.waitFor(() => {
			expect(getByTestId('instance-ai-input-draft')).toHaveTextContent('Fix the failed tool calls');
		});
		await user.click(getByTestId('instance-ai-input-edit-draft'));
		await user.click(getByTestId('instance-ai-input-add-attachment'));
		expect(getByTestId('instance-ai-input-draft')).toHaveTextContent('Edited user draft');
		expect(getByTestId('instance-ai-input-attachments')).toHaveTextContent('attached');

		await user.click(getByTestId('instance-ai-artifacts-preview-toggle'));
		await user.click(getByTestId('instance-ai-artifacts-panel-toggle'));
		await user.click(await findByTestId('instance-ai-artifacts-dismiss-pending-context'));

		expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent('');
		expect(getByTestId('instance-ai-input-draft')).toHaveTextContent('Edited user draft');
		expect(getByTestId('instance-ai-input-attachments')).toHaveTextContent('attached');
		expect(localStorageState.store.has('n8n-instance-ai-handoff-context:thread-1')).toBe(false);
		expect(localStorageState.store.has('n8n-instance-ai-composer-draft:thread-1')).toBe(false);
	});

	// Leaving it open puts the agent chat beside the Assistant composer that now
	// holds the same request — two places to ask the same thing.
	it('closes the preview dock once the request is staged in the composer', async () => {
		const { getByTestId, user } = await renderAgentArtifact();
		store.updateThreadMetadata.mockResolvedValueOnce(undefined);

		await user.click(getByTestId('instance-ai-agent-preview-open-dock'));
		expect(getByTestId('instance-ai-agent-preview-stub')).toHaveAttribute(
			'data-preview-open',
			'true',
		);

		await user.click(getByTestId('instance-ai-agent-preview-fix-with-assistant'));

		expect(getByTestId('instance-ai-agent-preview-stub')).toHaveAttribute(
			'data-preview-open',
			'false',
		);
	});

	it('keeps the in-place handoff when preview view metadata cannot be saved', async () => {
		const { getByTestId, user } = await renderAgentArtifact();
		const error = new Error('Save failed');
		store.updateThreadMetadata.mockRejectedValueOnce(error);

		await user.click(getByTestId('instance-ai-agent-preview-fix-with-assistant'));

		expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent('SEO Auditor session');
		expect(getByTestId('instance-ai-input-draft')).toHaveTextContent('Fix the failed tool calls');
		await vi.waitFor(() => {
			expect(showErrorSpy).toHaveBeenCalledWith(error, 'Something went wrong');
		});
	});

	it.each([
		{ label: 'typed text', initialDraft: 'Keep my existing draft', hasAttachments: false },
		{ label: 'attachments', initialDraft: '', hasAttachments: true },
	])(
		'keeps existing composer $label instead of replacing it',
		async ({ initialDraft, hasAttachments }) => {
			inputState.initialDraft = initialDraft;
			inputState.hasAttachments = hasAttachments;
			const { getByTestId, user } = await renderAgentArtifact();

			await user.click(getByTestId('instance-ai-agent-preview-open-dock'));
			await user.click(getByTestId('instance-ai-agent-preview-fix-with-assistant'));

			expect(showMessageSpy).toHaveBeenCalledWith({
				title: 'Finish your current message',
				message: 'Send or clear it before sending this session to the Assistant',
				type: 'warning',
			});
			expect(getByTestId('instance-ai-input-draft')).toHaveTextContent(initialDraft);
			expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent('');
			expect(getByTestId('instance-ai-agent-preview-stub')).toHaveAttribute(
				'data-preview-open',
				'true',
			);
		},
	);

	describe('browser tab title', () => {
		it('names the tab after the thread it opens', () => {
			renderView({ props: { threadId: 'thread-1' } });
			expect(document.title).toBe('Test thread - n8n');
		});

		it('falls back to the feature title for a thread without a title', () => {
			store.threads = [
				{ ...store.threads[0], title: NEW_CONVERSATION_TITLE },
			] as typeof store.threads;

			renderView({ props: { threadId: 'thread-1' } });

			expect(document.title).toBe('n8n Assistant - n8n');
		});

		it('renames the tab when the thread gets a title', async () => {
			renderView({ props: { threadId: 'thread-1' } });

			store.threads = [{ ...store.threads[0], title: 'Renamed thread' }] as typeof store.threads;

			await vi.waitFor(() => {
				expect(document.title).toBe('Renamed thread - n8n');
			});
		});
	});

	it('reconnects on same-thread re-entry when SSE is disconnected', async () => {
		thread.sseState = 'disconnected';
		thread.messages = [
			{
				id: 'msg-history',
				role: 'assistant',
				content: 'already loaded',
				reasoning: '',
				isStreaming: false,
				createdAt: '2026-04-01T00:00:00.000Z',
			},
		];
		vi.mocked(thread.loadHistoricalMessages).mockResolvedValue('skipped');

		const callOrder: string[] = [];
		vi.mocked(thread.loadThreadStatus).mockImplementation(async () => {
			callOrder.push('loadThreadStatus');
		});
		vi.mocked(thread.connectSSE).mockImplementation(() => {
			callOrder.push('connectSSE');
		});

		renderView({ props: { threadId: 'thread-1' } });

		await vi.waitFor(() => {
			expect(thread.loadHistoricalMessages).toHaveBeenCalledWith();
		});
		await vi.waitFor(() => {
			expect(callOrder).toEqual(['loadThreadStatus', 'connectSSE']);
		});
	});

	it('settles idle hydration without reconnecting an already-connected thread', async () => {
		thread.hydrationStatus = 'idle';

		renderView({ props: { threadId: 'thread-1' } });

		await vi.waitFor(() => {
			expect(thread.loadHistoricalMessages).toHaveBeenCalledWith();
		});
		expect(thread.loadThreadStatus).not.toHaveBeenCalled();
		expect(thread.connectSSE).not.toHaveBeenCalled();
	});

	it('does not reconnect SSE when the runtime was replaced during status load', async () => {
		thread.sseState = 'disconnected';
		vi.mocked(thread.loadHistoricalMessages).mockResolvedValue('skipped');
		vi.mocked(thread.loadThreadStatus).mockImplementation(async () => {
			store.getRuntime.mockReturnValue({ id: 'thread-1' } as ThreadRuntime);
		});

		renderView({ props: { threadId: 'thread-1' } });

		await vi.waitFor(() => {
			expect(thread.loadThreadStatus).toHaveBeenCalledWith();
		});
		await vi.waitFor(() => {
			expect(thread.connectSSE).not.toHaveBeenCalled();
		});
	});

	it('prefills a fix draft and attaches its pending preview context on the first submit', async () => {
		thread.sseState = 'disconnected';
		vi.mocked(thread.loadHistoricalMessages).mockResolvedValue('skipped');
		store.threads = [
			{
				...store.threads[0],
				metadata: {
					instanceAiAgentBuilderTarget: {
						agentId: 'agent-1',
						projectId: 'proj-1',
						name: 'SEO Auditor',
					},
					instanceAiAgentPreviewView: {
						agentId: 'agent-1',
						threadId: 'preview-thread-1',
					},
				},
			},
		] as typeof store.threads;
		localStorageState.store.set(
			'n8n-instance-ai-handoff-context:thread-1',
			JSON.stringify({
				source: 'agent-preview',
				agentId: 'agent-1',
				threadId: 'preview-thread-1',
				executionId: 'exec-1',
			}),
		);
		stashPendingComposerDraft('thread-1', {
			text: FIX_WITH_ASSISTANT_DRAFT,
			prefillType: 'handoff_agent_change_request',
		});
		stashPendingAgentAttachment('thread-1', {
			type: 'agent',
			id: 'agent-1',
			projectId: 'proj-1',
			name: 'SEO Auditor',
		});
		thread.producedArtifacts = new Map([
			[
				'agent-1',
				{
					type: 'agent',
					id: 'agent-1',
					projectId: 'proj-1',
					name: 'SEO Auditor',
				},
			],
		]) as typeof thread.producedArtifacts;

		const { findByTestId, getByTestId } = renderView({ props: { threadId: 'thread-1' } });

		await vi.waitFor(() => {
			expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent(
				'SEO Auditor session',
			);
		});
		expect(await findByTestId('instance-ai-agent-preview-stub')).toHaveAttribute(
			'data-preview-session-id',
			'preview-thread-1',
		);
		expect(inputSetTextSpy).toHaveBeenCalledWith(FIX_WITH_ASSISTANT_DRAFT);
		expect(getByTestId('instance-ai-input-draft')).toHaveTextContent(FIX_WITH_ASSISTANT_DRAFT);

		await userEvent.click(getByTestId('instance-ai-input-submit'));

		expect(thread.sendMessage).toHaveBeenCalledWith(FIX_WITH_ASSISTANT_DRAFT, {
			authorship: {
				kind: 'prefill',
				prefillType: 'handoff_agent_change_request',
				promptModified: false,
			},
			attachments: [
				{
					type: 'agent',
					id: 'agent-1',
					projectId: 'proj-1',
					name: 'SEO Auditor',
				},
			],
			pushRef: expect.any(String),
			handoffContext: {
				source: 'agent-preview',
				agentId: 'agent-1',
				threadId: 'preview-thread-1',
				executionId: 'exec-1',
			},
		});
		await vi.waitFor(() => {
			expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent('');
			expect(getByTestId('instance-ai-agent-preview-stub')).toHaveAttribute(
				'data-preview-session-id',
				'preview-thread-1',
			);
		});
	});

	it('redirects to the empty view when the thread cannot be found', async () => {
		store.threads = [];
		const notFound = new ResponseError('Not found');
		notFound.httpStatusCode = 404;
		store.loadThread.mockRejectedValue(notFound);

		renderView({ props: { threadId: 'thread-1' } });

		await vi.waitFor(() =>
			expect(routerReplaceSpy).toHaveBeenCalledWith({ name: INSTANCE_AI_VIEW }),
		);
	});

	it('does not redirect when the user already navigated away from the missing thread', async () => {
		store.threads = [];
		const notFound = new ResponseError('Not found');
		notFound.httpStatusCode = 404;
		store.loadThread.mockRejectedValue(notFound);

		renderView({ props: { threadId: 'thread-1' } });
		// User navigated to a different thread before the load rejected.
		mockRouteState.params = { threadId: 'thread-2' };

		await flushPromises();

		expect(routerReplaceSpy).not.toHaveBeenCalled();
	});

	it('prefills pending composer state before the thread finishes loading', async () => {
		store.threads = [];
		let resolveThread!: () => void;
		store.loadThread.mockImplementation(
			() =>
				new Promise((resolve) => {
					resolveThread = resolve;
				}),
		);
		localStorageState.store.set(
			'n8n-instance-ai-handoff-context:thread-1',
			JSON.stringify({
				source: 'agent-preview',
				agentId: 'agent-1',
				threadId: 'preview-thread-1',
			}),
		);
		stashPendingComposerDraft('thread-1', {
			text: 'Fix the failed tool',
			prefillType: 'handoff_agent_change_request',
		});

		const { getByTestId } = renderView({ props: { threadId: 'thread-1' } });

		await vi.waitFor(() => {
			expect(store.loadThread).toHaveBeenCalledWith('thread-1');
			expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent('Preview session');
			expect(getByTestId('instance-ai-input-draft')).toHaveTextContent('Fix the failed tool');
		});

		store.threads = [
			{
				id: 'thread-1',
				title: 'Test thread',
				createdAt: '2026-04-01T00:00:00.000Z',
				updatedAt: '2026-04-01T00:00:00.000Z',
			},
		] as typeof store.threads;
		resolveThread();
		await flushPromises();
	});

	it('applies pending preview context before message hydration finishes', async () => {
		thread.sseState = 'disconnected';
		let resolveHydration!: (status: 'skipped') => void;
		vi.mocked(thread.loadHistoricalMessages).mockImplementation(
			() =>
				new Promise((resolve) => {
					resolveHydration = resolve;
				}),
		);
		localStorageState.store.set(
			'n8n-instance-ai-handoff-context:thread-1',
			JSON.stringify({
				source: 'agent-preview',
				agentId: 'agent-1',
				threadId: 'preview-thread-1',
			}),
		);
		thread.producedArtifacts = new Map([
			[
				'agent-1',
				{
					type: 'agent',
					id: 'agent-1',
					projectId: 'proj-1',
					name: 'SEO Auditor',
				},
			],
		]) as typeof thread.producedArtifacts;

		const { getByTestId } = renderView({ props: { threadId: 'thread-1' } });

		await vi.waitFor(() => {
			expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent(
				'SEO Auditor session',
			);
		});
		expect(thread.loadThreadStatus).not.toHaveBeenCalled();
		expect(localStorageState.store.has('n8n-instance-ai-handoff-context:thread-1')).toBe(true);

		await userEvent.click(getByTestId('instance-ai-input-submit'));

		expect(thread.sendMessage).toHaveBeenCalledWith('Normal message', {
			authorship: USER_TYPED_MESSAGE,
			attachments: undefined,
			pushRef: expect.any(String),
			handoffContext: {
				source: 'agent-preview',
				agentId: 'agent-1',
				threadId: 'preview-thread-1',
			},
		});
		await vi.waitFor(() => {
			expect(localStorageState.store.has('n8n-instance-ai-handoff-context:thread-1')).toBe(false);
		});

		resolveHydration('skipped');
		await vi.waitFor(() => {
			expect(thread.connectSSE).toHaveBeenCalled();
		});
	});

	it('keeps pending preview context after a failed send so retry can reattach it', async () => {
		thread.sseState = 'disconnected';
		vi.mocked(thread.loadHistoricalMessages).mockResolvedValue('skipped');
		vi.mocked(thread.sendMessage).mockResolvedValueOnce(false).mockResolvedValue(true);
		localStorageState.store.set(
			'n8n-instance-ai-handoff-context:thread-1',
			JSON.stringify({
				source: 'agent-preview',
				agentId: 'agent-1',
				threadId: 'preview-thread-1',
			}),
		);
		thread.producedArtifacts = new Map([
			[
				'agent-1',
				{
					type: 'agent',
					id: 'agent-1',
					projectId: 'proj-1',
					name: 'SEO Auditor',
				},
			],
		]) as typeof thread.producedArtifacts;

		const { getByTestId } = renderView({ props: { threadId: 'thread-1' } });

		await vi.waitFor(() => {
			expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent(
				'SEO Auditor session',
			);
		});

		await userEvent.click(getByTestId('instance-ai-input-submit'));

		expect(thread.sendMessage).toHaveBeenCalledWith('Normal message', {
			authorship: USER_TYPED_MESSAGE,
			attachments: undefined,
			pushRef: expect.any(String),
			handoffContext: {
				source: 'agent-preview',
				agentId: 'agent-1',
				threadId: 'preview-thread-1',
			},
		});
		await vi.waitFor(() => {
			expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent(
				'SEO Auditor session',
			);
			expect(getByTestId('instance-ai-input-draft')).toHaveTextContent('Normal message');
			expect(localStorageState.store.has('n8n-instance-ai-handoff-context:thread-1')).toBe(true);
		});

		await userEvent.click(getByTestId('instance-ai-input-submit'));

		expect(thread.sendMessage).toHaveBeenNthCalledWith(2, 'Normal message', {
			authorship: USER_TYPED_MESSAGE,
			attachments: undefined,
			pushRef: expect.any(String),
			handoffContext: {
				source: 'agent-preview',
				agentId: 'agent-1',
				threadId: 'preview-thread-1',
			},
		});
		await vi.waitFor(() => {
			expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent('');
			expect(localStorageState.store.has('n8n-instance-ai-handoff-context:thread-1')).toBe(false);
		});
	});

	it('attaches the new-agent context until the first successful message submission', async () => {
		thread.sseState = 'disconnected';
		vi.mocked(thread.loadHistoricalMessages).mockResolvedValue('skipped');
		store.threads = [
			{
				...store.threads[0],
				metadata: {
					instanceAiPendingAgentTarget: {
						agentId: 'agent-1',
						projectId: 'project-1',
					},
				},
			},
		] as typeof store.threads;
		thread.producedArtifacts = new Map([
			[
				'agent-1',
				{
					type: 'agent',
					id: 'agent-1',
					projectId: 'project-1',
					name: 'New Agent',
					pending: true,
				},
			],
		]) as typeof thread.producedArtifacts;
		stashPendingAgentAttachment('thread-1', {
			type: 'agent',
			id: 'agent-1',
			name: 'New Agent',
			projectId: 'project-1',
			pending: true,
		});
		vi.mocked(thread.sendMessage).mockResolvedValueOnce(false).mockResolvedValueOnce(true);

		const { findByTestId, getByTestId } = renderView({ props: { threadId: 'thread-1' } });

		const preview = await findByTestId('instance-ai-agent-preview-stub');
		expect(preview).toHaveAttribute('data-agent-id', 'agent-1');
		expect(preview).toHaveAttribute('data-project-id', 'project-1');
		expect(thread.sendMessage).not.toHaveBeenCalled();
		// A brand-new agent shows no composer chip — the attachment still rides.
		expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent('');

		await userEvent.click(getByTestId('instance-ai-input-submit'));

		expect(thread.sendMessage).toHaveBeenNthCalledWith(1, 'Normal message', {
			authorship: USER_TYPED_MESSAGE,
			attachments: [
				{
					type: 'agent',
					id: 'agent-1',
					name: 'New Agent',
					projectId: 'project-1',
					pending: true,
				},
			],
			pushRef: expect.any(String),
			handoffContext: undefined,
		});
		expect(getPendingAgentAttachment('thread-1')).not.toBeNull();
		expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent('');

		await userEvent.click(getByTestId('instance-ai-input-submit'));

		expect(thread.sendMessage).toHaveBeenNthCalledWith(2, 'Normal message', {
			authorship: USER_TYPED_MESSAGE,
			attachments: [
				{
					type: 'agent',
					id: 'agent-1',
					name: 'New Agent',
					projectId: 'project-1',
					pending: true,
				},
			],
			pushRef: expect.any(String),
			handoffContext: undefined,
		});
		await vi.waitFor(() => {
			expect(getPendingAgentAttachment('thread-1')).toBeNull();
			expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent('');
		});

		await userEvent.click(getByTestId('instance-ai-input-submit'));

		expect(thread.sendMessage).toHaveBeenNthCalledWith(3, 'Normal message', {
			authorship: USER_TYPED_MESSAGE,
			attachments: undefined,
			pushRef: expect.any(String),
			handoffContext: undefined,
		});
	});

	it('attaches the bound target when the new agent was persisted before the first message', async () => {
		thread.sseState = 'disconnected';
		vi.mocked(thread.loadHistoricalMessages).mockResolvedValue('skipped');
		store.threads = [
			{
				...store.threads[0],
				metadata: {
					instanceAiAgentBuilderTarget: {
						agentId: 'agent-1',
						projectId: 'project-1',
						name: 'Support Agent',
					},
				},
			},
		] as typeof store.threads;
		stashPendingAgentAttachment('thread-1', {
			type: 'agent',
			id: 'agent-1',
			name: 'New Agent',
			projectId: 'project-1',
			pending: true,
		});

		const { findByTestId, getByTestId } = renderView({ props: { threadId: 'thread-1' } });

		// The stash is still the pending new-agent one, so no chip — but the
		// attachment follows the bound target's persisted name.
		await findByTestId('instance-ai-agent-preview-stub');
		expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent('');
		await userEvent.click(getByTestId('instance-ai-input-submit'));

		expect(thread.sendMessage).toHaveBeenCalledWith('Normal message', {
			authorship: USER_TYPED_MESSAGE,
			attachments: [
				{
					type: 'agent',
					id: 'agent-1',
					name: 'Support Agent',
					projectId: 'project-1',
				},
			],
			pushRef: expect.any(String),
			handoffContext: undefined,
		});
	});

	it('detaches dismissed saved-agent context without closing its preview', async () => {
		thread.sseState = 'disconnected';
		vi.mocked(thread.loadHistoricalMessages).mockResolvedValue('skipped');
		thread.producedArtifacts = new Map([
			[
				'agent-1',
				{
					type: 'agent',
					id: 'agent-1',
					projectId: 'project-1',
					name: 'Support Agent',
				},
			],
		]) as typeof thread.producedArtifacts;
		stashPendingAgentAttachment('thread-1', {
			type: 'agent',
			id: 'agent-1',
			name: 'Support Agent',
			projectId: 'project-1',
		});

		const { findByTestId, getByTestId } = renderView({ props: { threadId: 'thread-1' } });
		const preview = await findByTestId('instance-ai-agent-preview-stub');

		expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent('Support Agent');
		await userEvent.click(getByTestId('instance-ai-input-dismiss-context-chip'));

		expect(getPendingAgentAttachment('thread-1')).toBeNull();
		expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent('');
		expect(preview).toBeInTheDocument();
		await userEvent.click(getByTestId('instance-ai-input-submit'));
		expect(thread.sendMessage).toHaveBeenCalledWith('Normal message', {
			authorship: USER_TYPED_MESSAGE,
			attachments: undefined,
			pushRef: expect.any(String),
			handoffContext: undefined,
		});
	});

	it('dismisses a pending preview-context chip without sending it', async () => {
		thread.sseState = 'disconnected';
		vi.mocked(thread.loadHistoricalMessages).mockResolvedValue('skipped');
		localStorageState.store.set(
			'n8n-instance-ai-handoff-context:thread-1',
			JSON.stringify({
				source: 'agent-preview',
				agentId: 'agent-1',
				threadId: 'preview-thread-1',
			}),
		);
		stashPendingComposerDraft('thread-1', {
			text: 'Fix the failed tool',
			prefillType: 'handoff_agent_change_request',
		});

		const { getByTestId } = renderView({ props: { threadId: 'thread-1' } });

		await vi.waitFor(() => {
			expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent('Preview session');
			expect(getByTestId('instance-ai-input-draft')).toHaveTextContent('Fix the failed tool');
		});

		await userEvent.click(getByTestId('instance-ai-input-dismiss-context-chip'));
		await vi.waitFor(() => {
			expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent('');
			expect(getByTestId('instance-ai-input-draft')).toHaveTextContent('');
		});

		await userEvent.click(getByTestId('instance-ai-input-submit'));

		expect(thread.sendMessage).toHaveBeenCalledWith('Normal message', {
			authorship: USER_TYPED_MESSAGE,
			attachments: undefined,
			pushRef: expect.any(String),
			handoffContext: undefined,
		});
	});

	it('shows a sent preview-context chip and dismisses it through thread metadata', async () => {
		thread.messages = [
			{
				role: 'user',
				context: {
					source: 'agent-preview',
					agentId: 'agent-1',
					threadId: 'preview-thread-1',
				},
			},
		] as typeof thread.messages;
		thread.producedArtifacts = new Map([
			[
				'agent-1',
				{
					type: 'agent',
					id: 'agent-1',
					projectId: 'proj-1',
					name: 'SEO Auditor',
				},
			],
		]) as typeof thread.producedArtifacts;
		store.getThreadMetadata.mockReturnValue(undefined);

		const { getByTestId } = renderView({ props: { threadId: 'thread-1' } });

		expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent('SEO Auditor session');

		await userEvent.click(getByTestId('instance-ai-input-dismiss-context-chip'));

		expect(store.updateThreadMetadata).toHaveBeenCalledWith('thread-1', {
			dismissedContextKeys: [previewContextKey],
		});
	});

	it('labels the preview-context chip with agent name + session title when carried', () => {
		thread.messages = [
			{
				role: 'user',
				context: {
					source: 'agent-preview',
					agentId: 'agent-1',
					threadId: 'preview-thread-1',
					agentName: 'SEO Auditor',
					agentIcon: 'megaphone',
					sessionTitle: 'Help with tone',
				},
			},
		] as typeof thread.messages;
		store.getThreadMetadata.mockReturnValue(undefined);

		const { getByTestId } = renderView({ props: { threadId: 'thread-1' } });

		expect(getByTestId('instance-ai-input-context-chip')).toHaveTextContent(
			'SEO Auditor — Help with tone',
		);
		expect(getByTestId('instance-ai-input-context-chip-icon')).toHaveTextContent('megaphone');
	});

	it('keeps the chat input visible when no floating-eligible confirmation is pending', () => {
		const { getByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

		expect(getByTestId('instance-ai-input-stub')).toBeTruthy();
		expect(queryByTestId('instance-ai-confirmation-panel-floating')).toBeNull();
		// Inline mount is always present so non-floating forms can render.
		expect(getByTestId('instance-ai-confirmation-panel-inline')).toBeTruthy();
	});

	it('shows an upfront unavailable state and blocks sends when the builder is unavailable', async () => {
		useSettingsStore().moduleSettings = {
			'instance-ai': {
				...defaultModuleSettings,
				sandboxEnabled: false,
				workflowBuilderAvailable: false,
			},
		};

		const { getByTestId, getByText } = renderView({ props: { threadId: 'thread-1' } });

		expect(getByTestId('instance-ai-workflow-builder-unavailable')).toBeVisible();
		expect(getByText('Workflow builder unavailable')).toBeVisible();
		expect(getByTestId('instance-ai-input-availability')).toHaveTextContent('unavailable');

		await userEvent.click(getByTestId('instance-ai-input-submit'));

		expect(thread.sendMessage).not.toHaveBeenCalled();
	});

	it('hides the chat input behind the floating panel when a generic approval is pending', () => {
		thread.pendingConfirmations = [
			{
				messageId: 'msg-floating',
				agentNode: { agentId: 'agent-1', role: 'orchestrator' },
				toolCall: {
					toolCallId: 'tc-1',
					toolName: 'workflow_builder_workflows',
					args: { action: 'run' },
					isLoading: true,
					confirmationStatus: 'pending',
					confirmation: { requestId: 'req-1', severity: 'info', message: 'Run?' },
				},
			},
		] as unknown as ThreadRuntime['pendingConfirmations'];

		const { getByTestId } = renderView({ props: { threadId: 'thread-1' } });

		expect(getByTestId('instance-ai-confirmation-panel-floating')).toBeTruthy();
		expect(getByTestId('instance-ai-input-stub')).not.toBeVisible();
	});

	it('hides the chat input behind the floating panel when questions are pending', () => {
		thread.pendingConfirmations = [
			{
				messageId: 'msg-questions',
				agentNode: { agentId: 'agent-1', role: 'orchestrator' },
				toolCall: {
					toolCallId: 'tc-q',
					toolName: 'ask_user',
					args: {},
					isLoading: true,
					confirmationStatus: 'pending',
					confirmation: {
						requestId: 'req-q',
						severity: 'info',
						message: 'Pick',
						inputType: 'questions',
						questions: [{ id: 'q1', question: 'Pick?', type: 'single', options: ['a'] }],
					},
				},
			},
		] as unknown as ThreadRuntime['pendingConfirmations'];

		const { getByTestId } = renderView({ props: { threadId: 'thread-1' } });

		expect(getByTestId('instance-ai-confirmation-panel-floating')).toBeTruthy();
		expect(getByTestId('instance-ai-input-stub')).not.toBeVisible();
	});

	it('connects the route thread when navigating to a known thread', async () => {
		mockRouteState.params.threadId = 'thread-2';
		thread.sseState = 'disconnected';
		store.threads = [
			...store.threads,
			{
				id: 'thread-2',
				title: 'Another',
				createdAt: '2026-04-02T00:00:00.000Z',
				updatedAt: '2026-04-02T00:00:00.000Z',
			},
		] as typeof store.threads;

		renderView({ props: { threadId: 'thread-2' } });

		await vi.waitFor(() => {
			expect(store.getOrCreateRuntime).toHaveBeenCalledWith('thread-2');
		});
		expect(thread.loadHistoricalMessages).toHaveBeenCalledWith();
	});

	it('opens artifacts when narrow and restores them in the pinned layout', async () => {
		mockWindowSizeState.width.value = 900;
		thread.messages = [
			{
				id: 'msg-1',
				role: 'assistant',
				content: 'already loaded',
				isStreaming: false,
				createdAt: '2026-04-01T00:00:00.000Z',
			},
		] as typeof thread.messages;
		Object.defineProperty(thread, 'hasMessages', { value: true, configurable: true });

		const user = userEvent.setup();
		const { getByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

		await vi.waitFor(() => {
			expect(getByTestId('instance-ai-artifacts-panel-toggle')).toBeInTheDocument();
		});
		expect(queryByTestId('instance-ai-artifacts-sidebar-edge')).not.toBeInTheDocument();
		expect(queryByTestId('instance-ai-artifacts-sidebar-slot')).not.toBeInTheDocument();

		await user.click(getByTestId('instance-ai-artifacts-panel-toggle'));

		expect(getByTestId('instance-ai-artifacts-sidebar-slot')).toBeInTheDocument();

		await user.click(getByTestId('instance-ai-content-area'));

		expect(queryByTestId('instance-ai-artifacts-sidebar-slot')).not.toBeInTheDocument();

		mockWindowSizeState.width.value = 1700;
		await vi.waitFor(() => {
			expect(getByTestId('instance-ai-artifacts-sidebar-slot')).toBeInTheDocument();
		});
		expect(store.updateThreadMetadata).not.toHaveBeenCalled();
	});

	it('keeps the artifacts panel toggle available when the panel is in the layout', async () => {
		mockWindowSizeState.width.value = 1700;
		thread.messages = [
			{
				id: 'msg-1',
				role: 'assistant',
				content: 'already loaded',
				isStreaming: false,
				createdAt: '2026-04-01T00:00:00.000Z',
			},
		] as typeof thread.messages;
		Object.defineProperty(thread, 'hasMessages', { value: true, configurable: true });

		const user = userEvent.setup();
		const { getByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

		await vi.waitFor(() => {
			expect(getByTestId('instance-ai-artifacts-panel-toggle')).toBeInTheDocument();
		});
		expect(getByTestId('instance-ai-artifacts-sidebar-slot')).toBeInTheDocument();

		await user.click(getByTestId('instance-ai-artifacts-panel-toggle'));

		expect(queryByTestId('instance-ai-artifacts-sidebar-slot')).not.toBeInTheDocument();

		await user.click(getByTestId('instance-ai-artifacts-panel-toggle'));

		expect(getByTestId('instance-ai-artifacts-sidebar-slot')).toBeInTheDocument();
	});

	it('restores an open preview when the artifact has no message attachment', async () => {
		thread.producedArtifacts = new Map([
			['workflow-1', { type: 'workflow', id: 'workflow-1', name: 'Lead enrichment workflow' }],
		]) as typeof thread.producedArtifacts;
		storedThreadTabs.set('thread-1', {
			tabs: [{ type: 'workflow', id: 'workflow-1', name: 'Lead enrichment workflow' }],
			closedTabs: [],
			activeTab: { type: 'workflow', id: 'workflow-1' },
			previewOpen: true,
		});

		const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

		expect(await findByTestId('instance-ai-workflow-preview-stub')).toBeInTheDocument();
		expect(await findByTestId('instance-ai-preview-panel')).toBeVisible();
	});

	it('renders the agent artifact preview when an agent is created', async () => {
		thread.producedArtifacts = new Map([
			['agent-1', { type: 'agent', id: 'agent-1', projectId: 'proj-1', name: 'SEO Auditor' }],
		]) as typeof thread.producedArtifacts;

		const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

		thread.messages.push({
			id: 'msg-agent',
			role: 'assistant',
			content: '',
			reasoning: '',
			isStreaming: false,
			createdAt: '2026-04-01T00:00:00.000Z',
			agentTree: {
				agentId: 'agent-builder',
				role: 'orchestrator',
				status: 'completed',
				textContent: '',
				reasoning: '',
				timeline: [],
				children: [],
				toolCalls: [
					{
						toolCallId: 'tc-create-agent',
						toolName: 'agent_builder_select_agent',
						args: { name: 'SEO Auditor' },
						isLoading: false,
						result: { ok: true, agentId: 'agent-1', projectId: 'proj-1', agentChange: 'created' },
					},
				],
			},
		} as never);

		const preview = await findByTestId('instance-ai-agent-preview-stub');

		expect(preview).toHaveAttribute('data-agent-id', 'agent-1');
		expect(preview).toHaveAttribute('data-project-id', 'proj-1');
	});

	it('keeps the artifact width and resize controls when the agent dock opens', async () => {
		const { getByTestId, queryByTestId, user } = await renderAgentArtifact({
			threadAreaWidth: 1200,
		});

		expect(queryByTestId('resize-handle')).toBeInTheDocument();
		const previewPanel = getByTestId('instance-ai-preview-panel');
		const threadArea = getByTestId('instance-ai-thread-area');
		const header = getByTestId('instance-ai-builder-chat-header');
		const content = getByTestId('instance-ai-content-area');
		expect(previewPanel.style.width).toBe('400px');
		await vi.waitFor(() => {
			expect(previewPanel).toHaveClass('agentPreviewLayoutTransition');
		});

		await user.click(getByTestId('instance-ai-agent-preview-open-dock'));

		expect(threadArea).toHaveClass('agentPreviewDockOpen');
		expect(previewPanel.style.width).toBe('400px');
		expect(queryByTestId('resize-handle')).toBeInTheDocument();

		await user.click(getByTestId('instance-ai-agent-preview-close-dock'));

		expect(threadArea).not.toHaveClass('agentPreviewDockOpen');
		expect(header).not.toHaveAttribute('inert');
		expect(content).not.toHaveAttribute('inert');
		expect(previewPanel.style.width).toBe('400px');
		expect(queryByTestId('resize-handle')).toBeInTheDocument();

		await startResize(getByTestId('resize-handle'), { width: 400 }, { clientX: 800 });

		expect(previewPanel).not.toHaveClass('agentPreviewLayoutTransition');
		await moveResize({ clientX: 720 });
		expect(previewPanel.style.width).toBe('480px');

		await fireEvent.mouseUp(window);

		await vi.waitFor(() => {
			expect(previewPanel).toHaveClass('agentPreviewLayoutTransition');
		});
		expect(localStorageState.store.get(LOCAL_STORAGE_INSTANCE_AI_CHAT_PANEL_WIDTH_RATIO)).toBe(
			'0.6',
		);

		await user.click(getByTestId('instance-ai-agent-preview-open-dock'));

		expect(threadArea).toHaveClass('agentPreviewDockOpen');
		expect(header).not.toHaveAttribute('hidden');
		expect(header).toHaveAttribute('inert');
		expect(header).toHaveAttribute('aria-hidden', 'true');
		expect(content).not.toHaveAttribute('hidden');
		expect(content).toHaveAttribute('inert');
		expect(content).toHaveAttribute('aria-hidden', 'true');
		expect(previewPanel).toBeVisible();
		expect(previewPanel.style.width).toBe('480px');
		expect(queryByTestId('resize-handle')).toBeInTheDocument();
		expect(routerPushSpy).not.toHaveBeenCalled();
	});

	it('opens the embedded agent chat when an Instance AI preview link is selected', async () => {
		const { getByTestId, user } = await renderAgentArtifact();
		const preview = getByTestId('instance-ai-agent-preview-stub');

		expect(preview).toHaveAttribute('data-preview-open', 'false');

		await user.click(getByTestId('instance-ai-agent-preview-link'));

		expect(preview).toHaveAttribute('data-preview-open', 'true');
		expect(getByTestId('instance-ai-thread-area')).toHaveClass('agentPreviewDockOpen');
	});

	it('opens a linked agent that is not a produced artifact', async () => {
		const { getByTestId, user } = await renderAgentArtifact();

		await user.click(getByTestId('instance-ai-agent-external-preview-link'));

		const preview = getByTestId('instance-ai-agent-preview-stub');
		expect(preview).toHaveAttribute('data-agent-id', 'agent-2');
		expect(preview).toHaveAttribute('data-project-id', 'proj-2');
		expect(preview).toHaveAttribute('data-preview-open', 'true');
	});

	it('restores the default or preferred preview width when available space grows', async () => {
		const { getByTestId } = await renderAgentArtifact({ threadAreaWidth: 1200 });
		const previewPanel = getByTestId('instance-ai-preview-panel');

		expect(previewPanel.style.width).toBe('400px');

		mockThreadAreaSizeState.width.value = 800;
		await vi.waitFor(() => expect(previewPanel.style.width).toBe('400px'));

		mockThreadAreaSizeState.width.value = 1200;
		await vi.waitFor(() => expect(previewPanel.style.width).toBe('400px'));

		await startResize(getByTestId('resize-handle'), { width: 400 }, { clientX: 800 });
		await moveResize({ clientX: 720 });
		await fireEvent.mouseUp(window);
		expect(previewPanel.style.width).toBe('480px');

		mockThreadAreaSizeState.width.value = 600;
		await vi.waitFor(() => expect(previewPanel.style.width).toBe('300px'));

		mockThreadAreaSizeState.width.value = 1200;
		await vi.waitFor(() => expect(previewPanel.style.width).toBe('480px'));
	});

	it('keeps the default ratio when dragging against the minimum width', async () => {
		const { getByTestId } = await renderAgentArtifact({ threadAreaWidth: 1200 });
		const previewPanel = getByTestId('instance-ai-preview-panel');

		expect(previewPanel.style.width).toBe('400px');

		await startResize(getByTestId('resize-handle'), { width: 400 }, { clientX: 800 });
		await moveResize({ clientX: 920 });
		await fireEvent.mouseUp(window);

		mockThreadAreaSizeState.width.value = 1600;
		await vi.waitFor(() => expect(previewPanel.style.width).toBe('800px'));
	});

	it('restores the stored chat panel width ratio', async () => {
		localStorageState.store.set(LOCAL_STORAGE_INSTANCE_AI_CHAT_PANEL_WIDTH_RATIO, '0.6');
		const { getByTestId } = await renderAgentArtifact({ threadAreaWidth: 1200 });

		expect(getByTestId('instance-ai-preview-panel').style.width).toBe('480px');
	});

	it('falls back to the default chat panel width when the stored ratio is not a number', async () => {
		localStorageState.store.set(LOCAL_STORAGE_INSTANCE_AI_CHAT_PANEL_WIDTH_RATIO, 'null');
		const { getByTestId } = await renderAgentArtifact({ threadAreaWidth: 1200 });

		expect(getByTestId('instance-ai-preview-panel').style.width).toBe('400px');
	});

	describe('app preview width', () => {
		async function renderAppArtifact() {
			mockThreadAreaSizeState.width.value = 1200;
			store.threads[0].metadata = {
				instanceAiAppTargets: [{ appId: 'app-1', projectId: 'project-1' }],
			};
			thread.producedArtifacts = new Map([
				['app-1', { type: 'app', id: 'app-1', projectId: 'project-1', name: 'First app' }],
			]) as typeof thread.producedArtifacts;
			mockRouteState.query.value = { appId: 'app-1' };
			const rendered = renderView({ props: { threadId: 'thread-1' } });
			await rendered.findByTestId('instance-ai-app-preview-stub');
			return rendered;
		}

		it('gives the chat 400px by default', async () => {
			const { getByTestId } = await renderAppArtifact();

			expect(getByTestId('instance-ai-preview-panel').style.width).toBe('800px');
		});

		it('uses the stored chat panel width ratio', async () => {
			localStorageState.store.set(LOCAL_STORAGE_INSTANCE_AI_CHAT_PANEL_WIDTH_RATIO, '0.6');
			const { getByTestId } = await renderAppArtifact();

			expect(getByTestId('instance-ai-preview-panel').style.width).toBe('480px');
		});
	});

	it('reveals the Assistant column when the agent dock opens from an expanded artifact', async () => {
		const { getByTestId, user } = await renderAgentArtifact();
		const previewPanel = getByTestId('instance-ai-preview-panel');
		const expandToggle = getByTestId('instance-ai-preview-expand-toggle');

		await user.click(expandToggle);
		expect(previewPanel).toHaveAttribute('data-expanded', 'true');

		await user.click(getByTestId('instance-ai-agent-preview-open-dock'));

		expect(previewPanel).toHaveAttribute('data-expanded', 'false');
		expect(getByTestId('instance-ai-thread-area')).toHaveClass('agentPreviewDockOpen');

		await user.click(getByTestId('instance-ai-agent-preview-close-dock'));
		expect(getByTestId('instance-ai-thread-area')).not.toHaveClass('agentPreviewDockOpen');
	});

	it('keeps the tab the user clicked while the agent is working', async () => {
		thread.producedArtifacts = new Map([
			['workflow-1', { type: 'workflow', id: 'workflow-1', name: 'First' }],
			['workflow-2', { type: 'workflow', id: 'workflow-2', name: 'Second' }],
		]) as typeof thread.producedArtifacts;
		thread.isStreaming = true;
		const pushBuildResult = (toolCallId: string, workflowId: string) => {
			thread.messages.push({
				id: `msg-${toolCallId}`,
				role: 'assistant',
				content: '',
				reasoning: '',
				isStreaming: false,
				createdAt: '2026-04-01T00:00:00.000Z',
				agentTree: {
					agentId: 'agent-1',
					role: 'orchestrator',
					status: 'completed',
					textContent: '',
					reasoning: '',
					timeline: [],
					children: [],
					toolCalls: [
						{
							toolCallId,
							toolName: 'workflow_builder_build_workflow',
							args: {},
							isLoading: false,
							result: { success: true, workflowId },
						},
					],
				},
			} as never);
		};
		const user = userEvent.setup();
		const { container } = renderView({ props: { threadId: 'thread-1' } });

		pushBuildResult('tc-1', 'workflow-1');
		const secondTab = await vi.waitFor(() => {
			const tab = container.querySelector<HTMLElement>('[data-tab-id="workflow-2"]');
			expect(tab).not.toBeNull();
			return tab!;
		});
		await user.click(secondTab);
		expect(secondTab).toHaveAttribute('data-state', 'active');

		pushBuildResult('tc-2', 'workflow-1');
		await nextTick();

		expect(secondTab).toHaveAttribute('data-state', 'active');
	});

	it('clears the agent dock layout when switching artifacts', async () => {
		const { container, getByTestId, user } = await renderAgentArtifact({
			includeWorkflow: true,
		});

		await user.click(getByTestId('instance-ai-agent-preview-open-dock'));
		expect(getByTestId('instance-ai-thread-area').className).toContain('agentPreviewDockOpen');

		const workflowTab = container.querySelector<HTMLElement>('[data-tab-id="workflow-1"]');
		expect(workflowTab).not.toBeNull();
		await user.click(workflowTab!);

		expect(getByTestId('instance-ai-thread-area').className).not.toContain('agentPreviewDockOpen');
	});

	it('clears the agent dock layout when switching threads', async () => {
		const { getByTestId, rerender, user } = await renderAgentArtifact();

		await user.click(getByTestId('instance-ai-agent-preview-open-dock'));
		expect(getByTestId('instance-ai-thread-area').className).toContain('agentPreviewDockOpen');

		await rerender({ threadId: 'thread-2' });

		expect(getByTestId('instance-ai-thread-area').className).not.toContain('agentPreviewDockOpen');
	});

	it('does not animate the agent dock layout during initial thread hydration', async () => {
		Reflect.set(thread, 'isHydratingThread', true);
		const { getByTestId, user } = await renderAgentArtifact({ threadAreaWidth: 1200 });
		await user.click(getByTestId('instance-ai-agent-preview-open-dock'));
		const builderChat = getByTestId('instance-ai-builder-chat');

		expect(builderChat).toHaveAttribute('data-layout-animated', 'false');
		expect(builderChat).not.toHaveClass('agentPreviewLayoutTransition');

		Reflect.set(thread, 'isHydratingThread', false);

		await vi.waitFor(() => {
			expect(builderChat).toHaveAttribute('data-layout-animated', 'true');
		});
		expect(builderChat).toHaveClass('agentPreviewLayoutTransition');
	});

	it('hoists an active builder section without leaving an empty assistant shell', async () => {
		const { findByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

		thread.messages.push({
			id: 'msg-active-builder',
			role: 'assistant',
			content: '',
			reasoning: '',
			isStreaming: false,
			createdAt: '2026-04-01T00:00:00.000Z',
			agentTree: {
				agentId: 'orchestrator-1',
				role: 'orchestrator',
				status: 'completed',
				textContent: '',
				reasoning: '',
				timeline: [
					{ type: 'tool-call', toolCallId: 'tc-build-agent', responseId: 'r1' },
					{ type: 'child', agentId: 'agent-builder-child', responseId: 'r1' },
				],
				children: [
					{
						agentId: 'agent-builder-child',
						role: 'agent-builder',
						kind: 'agent-builder',
						title: 'Building agent',
						status: 'active',
						textContent: '',
						reasoning: '',
						timeline: [],
						children: [],
						toolCalls: [],
						targetResource: {
							type: 'agent',
							id: 'agent-1',
							projectId: 'proj-1',
							name: 'SEO Auditor',
						},
					},
				],
				toolCalls: [
					{
						toolCallId: 'tc-build-agent',
						toolName: 'agent_builder_build_agent',
						args: { message: 'Build me an SEO auditor', name: 'SEO Auditor' },
						isLoading: true,
					},
				],
			},
		} as never);

		const builderSection = await findByTestId('agent-section-stub');

		expect(builderSection).toHaveAttribute('data-agent-id', 'agent-builder-child');
		expect(builderSection).toHaveTextContent('Building agent');
		expect(queryByTestId('instance-ai-assistant-message')).not.toBeInTheDocument();
	});

	it('fetches live views only for running browser tasks', async () => {
		fetchCloudBrowserLiveViewSpy.mockResolvedValue({ status: 'starting' });
		const browserAgent = (agentId: string, taskId: string, status: 'active' | 'completed') => ({
			agentId,
			role: 'cloud-browser',
			kind: 'cloud-browser',
			title: 'Find the price',
			taskId,
			status,
			textContent: '',
			reasoning: '',
			timeline: [],
			children: [],
			// Both tasks opened a session, so only the task state decides which one is fetched.
			toolCalls: [
				{
					toolCallId: `start-${taskId}`,
					toolName: 'browser_start_session',
					args: {},
					isLoading: false,
				},
			],
		});
		thread.messages = [
			{
				id: 'msg-browser',
				role: 'assistant',
				content: '',
				reasoning: '',
				isStreaming: false,
				createdAt: '2026-04-01T00:00:00.000Z',
				agentTree: {
					agentId: 'orchestrator-1',
					role: 'orchestrator',
					status: 'completed',
					textContent: '',
					reasoning: '',
					timeline: [],
					toolCalls: [],
					children: [
						browserAgent('browser-running', 'task-running', 'active'),
						browserAgent('browser-done', 'task-done', 'completed'),
					],
				},
			},
		] as never;

		renderView({ props: { threadId: 'thread-1' } });
		await flushPromises();

		expect(fetchCloudBrowserLiveViewSpy).toHaveBeenCalledTimes(1);
		expect(fetchCloudBrowserLiveViewSpy).toHaveBeenCalledWith(
			expect.anything(),
			'thread-1',
			'task-running',
		);
	});

	it('closes the agent artifact preview from the wrapper toggle', async () => {
		const { getByTestId, queryByTestId, user } = await renderAgentArtifact();
		const previewPanel = getByTestId('instance-ai-preview-panel');
		expect(previewPanel).toBeVisible();

		await user.click(getByTestId('instance-ai-agent-preview-open-dock'));
		expect(getByTestId('instance-ai-thread-area')).toHaveClass('agentPreviewDockOpen');

		await user.click(getByTestId('instance-ai-artifacts-preview-toggle'));

		await vi.waitFor(() => {
			expect(previewPanel).not.toBeVisible();
		});
		expect(queryByTestId('instance-ai-agent-preview-stub')).not.toBeInTheDocument();
		expect(getByTestId('instance-ai-thread-area')).not.toHaveClass('agentPreviewDockOpen');
	});

	it('keeps the new-agent artifact accessible and restores the closed preview after refresh', async () => {
		mockWindowSizeState.width.value = 1700;
		thread.producedArtifacts = new Map([
			[
				'agent-1',
				{
					type: 'agent',
					id: 'agent-1',
					projectId: 'proj-1',
					name: 'New Agent',
					pending: true,
				},
			],
		]) as typeof thread.producedArtifacts;

		const user = userEvent.setup();
		const firstRender = renderView({ props: { threadId: 'thread-1' } });

		await firstRender.findByTestId('instance-ai-agent-preview-stub');
		const previewPanel = await firstRender.findByTestId('instance-ai-preview-panel');
		expect(previewPanel).toBeVisible();

		await user.click(await firstRender.findByTestId('instance-ai-artifacts-preview-toggle'));

		await vi.waitFor(() => {
			expect(previewPanel).not.toBeVisible();
		});
		expect(firstRender.queryByTestId('instance-ai-agent-preview-stub')).not.toBeInTheDocument();
		expect(firstRender.getByTestId('instance-ai-artifacts-sidebar-slot')).toBeInTheDocument();
		expect(firstRender.getByTestId('instance-ai-artifacts-panel-toggle')).toBeInTheDocument();

		store.threads = [
			{
				...store.threads[0],
				metadata: {
					instanceAiAgentBuilderTarget: {
						agentId: 'agent-1',
						projectId: 'proj-1',
						name: 'Support Agent',
					},
				},
			},
		] as typeof store.threads;
		thread.producedArtifacts = new Map([
			[
				'agent-1',
				{
					type: 'agent',
					id: 'agent-1',
					projectId: 'proj-1',
					name: 'Support Agent',
				},
			],
		]) as typeof thread.producedArtifacts;

		// Unmounting saves the pending tab change, so the refresh loads the closed preview.
		firstRender.unmount();
		expect(storedThreadTabs.get('thread-1')).toMatchObject({ previewOpen: false });
		const refreshedRender = renderView({ props: { threadId: 'thread-1' } });

		expect(refreshedRender.queryByTestId('instance-ai-agent-preview-stub')).not.toBeInTheDocument();
		expect(await refreshedRender.findByTestId('instance-ai-preview-panel')).not.toBeVisible();
		expect(refreshedRender.getByTestId('instance-ai-artifacts-sidebar-slot')).toBeInTheDocument();
	});

	it('restores the workflow artifact selected before opening an agent', async () => {
		thread.producedArtifacts = new Map([
			['workflow-1', { type: 'workflow', id: 'workflow-1', name: 'First workflow' }],
			['workflow-2', { type: 'workflow', id: 'workflow-2', name: 'Selected workflow' }],
		]) as typeof thread.producedArtifacts;
		thread.messages = [
			{
				id: 'msg-workflow',
				role: 'user',
				content: 'Update this workflow',
				isStreaming: false,
				createdAt: '2026-04-01T00:00:00.000Z',
				attachments: [{ type: 'workflow', id: 'workflow-1', name: 'First workflow' }],
			},
		] as typeof thread.messages;
		const returnContextStore = mockedStore(useAgentReturnContextStore);
		returnContextStore.consumePendingArtifactReturn.mockReturnValueOnce({
			workflowId: 'workflow-2',
			nodeId: 'node-2',
		});

		const { findByTestId, unmount } = renderView({ props: { threadId: 'thread-1' } });
		const workflowPreview = await findByTestId('instance-ai-workflow-preview-stub');

		expect(workflowPreview).toHaveAttribute('data-workflow-id', 'workflow-2');
		expect(workflowPreview).toHaveAttribute('data-initial-node-id', 'node-2');

		unmount();
		const reopenedView = renderView({ props: { threadId: 'thread-1' } });
		const reopenedPreview = await reopenedView.findByTestId('instance-ai-workflow-preview-stub');

		expect(reopenedPreview).toHaveAttribute('data-workflow-id', 'workflow-1');
		expect(reopenedPreview).not.toHaveAttribute('data-initial-node-id');
	});

	describe('workflow drafts', () => {
		// The drafts belong to the variant of the draft workflow preview experiment.
		beforeEach(() => {
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'variant' : undefined,
			);
		});

		const filePath = 'src/workflows/demo.workflow.ts';
		const draft = (overrides: Record<string, unknown> = {}) => ({
			filePath,
			revision: 1,
			workflow: { name: 'Demo', nodes: [], connections: {} },
			...overrides,
		});

		it('shows the draft canvas for a new workflow before it is saved', async () => {
			const { findByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

			thread.workflowDrafts = { [filePath]: draft() };

			const preview = await findByTestId('instance-ai-workflow-draft-preview-stub');
			expect(preview).toHaveAttribute('data-file-path', filePath);
			expect(queryByTestId('instance-ai-workflow-preview-stub')).toBeNull();
		});

		it('does not tell the agent about the tab of an unsaved draft', async () => {
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

			thread.workflowDrafts = { [filePath]: draft() };
			await findByTestId('instance-ai-workflow-draft-preview-stub');

			const sentTabs = vi
				.mocked(thread.setOpenTabs)
				.mock.calls.flatMap(([tabs]) => (Array.isArray(tabs) ? tabs : []));
			expect(sentTabs.map((tab) => tab.id)).not.toContain(`draft:${filePath}`);
			expect(vi.mocked(thread.setActiveArtifactId).mock.calls).not.toContainEqual([
				`draft:${filePath}`,
			]);
		});

		it('covers the saved canvas with its draft until the saved workflow loads', async () => {
			thread.producedArtifacts = new Map([
				['wf-1', { type: 'workflow', id: 'wf-1', name: 'Demo' }],
			]) as typeof thread.producedArtifacts;
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });
			thread.isStreaming = true;

			thread.workflowDrafts = { [filePath]: draft({ workflowId: 'wf-1' }) };
			await findByTestId('instance-ai-workflow-draft-preview-stub');
			await findByTestId('instance-ai-workflow-preview-stub');

			thread.workflowDrafts = {
				[filePath]: draft({ workflowId: 'wf-1', savedWorkflowId: 'wf-1' }),
			};
			await vi.waitFor(() => expect(workflowLoadedEmit).not.toBeNull());
			workflowLoadedEmit?.('workflow-loaded', 'wf-1');

			expect(thread.dismissWorkflowDrafts).toHaveBeenCalledWith('wf-1');
		});

		function stageNewWorkflow() {
			thread.messages = [
				{
					id: 'staging-request',
					role: 'user',
					content: 'Build a workflow',
					reasoning: '',
					isStreaming: false,
					createdAt: '2026-04-01T00:00:00.000Z',
				},
				{
					id: 'staging-run',
					runId: 'run-1',
					role: 'assistant',
					content: '',
					reasoning: '',
					isStreaming: true,
					createdAt: '2026-04-01T00:00:01.000Z',
					agentTree: {
						runId: 'run-1',
						agentId: 'agent-root',
						role: 'orchestrator',
						status: 'active',
						textContent: '',
						reasoning: '',
						children: [],
						timeline: [],
						toolCalls: [
							{
								toolCallId: 'tc-skill',
								toolName: 'load_skill',
								args: { name: 'workflow-builder' },
								isLoading: false,
							},
							{
								toolCallId: 'tc-search',
								toolName: 'search_nodes',
								args: { queries: ['gmail', 'slack'] },
								isLoading: true,
							},
						],
					},
				},
			] as typeof thread.messages;
		}

		function pendingConfirmation(
			confirmation: Pick<InstanceAiConfirmation, 'requestId'> & Partial<InstanceAiConfirmation>,
		) {
			return {
				messageId: 'msg-run',
				agentNode: { agentId: 'agent-root', role: 'orchestrator' },
				toolCall: {
					toolCallId: `tc-${confirmation.requestId}`,
					toolName: 'ask_user',
					args: {},
					isLoading: true,
					confirmationStatus: 'pending',
					confirmation: { severity: 'info', message: 'Which sheet?', ...confirmation },
				},
			};
		}

		it('shows the staging canvas of a new workflow', async () => {
			trackCanvasRendered.mockClear();
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'variant' : undefined,
			);
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

			stageNewWorkflow();

			const preview = await findByTestId('instance-ai-workflow-draft-preview-stub');
			expect(preview).toHaveAttribute('data-file-path', 'staging:run-1');
			expect(trackCanvasRendered).toHaveBeenCalledWith('staging');
		});

		it('shows the building wave over the staging canvas while the agent works', async () => {
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'variant' : undefined,
			);
			const { findByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });
			thread.isStreaming = true;

			stageNewWorkflow();

			await findByTestId('instance-ai-draft-building-wave');
			expect(queryByTestId('instance-ai-canvas-waiting-pill')).toBeNull();
		});

		it('shows a waiting pill instead of the wave while the run waits for an answer', async () => {
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'variant' : undefined,
			);
			const { findByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });
			thread.isStreaming = true;
			stageNewWorkflow();
			await findByTestId('instance-ai-draft-building-wave');

			thread.pendingConfirmations = [
				pendingConfirmation({ requestId: 'req-ask', inputType: 'questions' }),
			] as unknown as ThreadRuntime['pendingConfirmations'];
			thread.isAwaitingUserInput = true;

			expect(await findByTestId('instance-ai-canvas-waiting-pill')).toHaveTextContent(
				'Waiting for your answer in the chat',
			);
			expect(queryByTestId('instance-ai-draft-building-wave')).toBeNull();
		});

		it('keeps the waiting pill after a reload that restores the question but not the run', async () => {
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'variant' : undefined,
			);
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

			stageNewWorkflow();
			thread.pendingConfirmations = [
				pendingConfirmation({ requestId: 'req-ask', inputType: 'questions' }),
			] as unknown as ThreadRuntime['pendingConfirmations'];

			expect(await findByTestId('instance-ai-canvas-waiting-pill')).toHaveTextContent(
				'Waiting for your answer in the chat',
			);
			expect(await findByTestId('instance-ai-workflow-draft-preview-stub')).toHaveAttribute(
				'data-building',
				'true',
			);
		});

		it('focuses the question in the chat when the user clicks the waiting pill', async () => {
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'variant' : undefined,
			);
			const user = userEvent.setup();
			const { findByTestId, getByTestId } = renderView({ props: { threadId: 'thread-1' } });
			thread.isStreaming = true;
			stageNewWorkflow();
			thread.pendingConfirmations = [
				pendingConfirmation({ requestId: 'req-ask', inputType: 'questions' }),
			] as unknown as ThreadRuntime['pendingConfirmations'];
			thread.isAwaitingUserInput = true;

			await user.click(await findByTestId('instance-ai-canvas-waiting-pill'));

			expect(getByTestId('instance-ai-confirmation-control-floating')).toHaveFocus();
		});

		it('asks for the answer while a continue card waits for the user', async () => {
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'variant' : undefined,
			);
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });
			thread.isStreaming = true;
			stageNewWorkflow();

			thread.pendingConfirmations = [
				pendingConfirmation({ requestId: 'req-continue', inputType: 'continue' }),
			] as unknown as ThreadRuntime['pendingConfirmations'];
			thread.isAwaitingUserInput = true;

			expect(await findByTestId('instance-ai-canvas-waiting-pill')).toHaveTextContent(
				'Waiting for your answer in the chat',
			);
		});

		it('asks for the setup while a setup card waits for the user', async () => {
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'variant' : undefined,
			);
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });
			thread.isStreaming = true;
			stageNewWorkflow();

			thread.pendingConfirmations = [
				pendingConfirmation({
					requestId: 'req-setup',
					setupRequests: [
						{
							node: {
								id: 'slack',
								name: 'Slack',
								type: 'n8n-nodes-base.slack',
								typeVersion: 2,
								parameters: {},
								position: [0, 0],
							},
							isTrigger: false,
						},
					],
				}),
				pendingConfirmation({
					requestId: 'req-credentials',
					credentialRequests: [],
					credentialFlow: { stage: 'generic' },
				}),
			] as unknown as ThreadRuntime['pendingConfirmations'];
			thread.isAwaitingUserInput = true;

			expect(await findByTestId('instance-ai-canvas-waiting-pill')).toHaveTextContent(
				'Waiting for your setup in the chat',
			);
		});

		it('names the card that takes the chat input when more than one card waits', async () => {
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'variant' : undefined,
			);
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });
			thread.isStreaming = true;
			stageNewWorkflow();

			thread.pendingConfirmations = [
				pendingConfirmation({ requestId: 'req-text', inputType: 'text' }),
				pendingConfirmation({ requestId: 'req-run' }),
			] as unknown as ThreadRuntime['pendingConfirmations'];
			thread.isAwaitingUserInput = true;

			expect(await findByTestId('instance-ai-canvas-waiting-pill')).toHaveTextContent(
				'Waiting for your approval in the chat',
			);
		});

		it('shows the building wave over a saved workflow that the run does not build', async () => {
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'variant' : undefined,
			);
			seedWorkflowArtifact();
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });
			await findByTestId('instance-ai-workflow-preview-stub');

			thread.isStreaming = true;

			await findByTestId('instance-ai-draft-building-wave');
		});

		it('asks for the approval over a saved workflow while the run waits for one', async () => {
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'variant' : undefined,
			);
			seedWorkflowArtifact();
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });
			await findByTestId('instance-ai-workflow-preview-stub');

			thread.isStreaming = true;
			thread.pendingConfirmations = [
				pendingConfirmation({ requestId: 'req-run' }),
			] as unknown as ThreadRuntime['pendingConfirmations'];
			thread.isAwaitingUserInput = true;

			expect(await findByTestId('instance-ai-canvas-waiting-pill')).toHaveTextContent(
				'Waiting for your approval in the chat',
			);
		});

		it('shows the building wave over a saved workflow in the control arm', async () => {
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'control' : undefined,
			);
			seedWorkflowArtifact();
			const { findByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });
			await findByTestId('instance-ai-workflow-preview-stub');

			thread.isStreaming = true;

			await findByTestId('instance-ai-draft-building-wave');
			expect(queryByTestId('instance-ai-canvas-waiting-pill')).toBeNull();
		});

		it('keeps the wave and shows no pill in the control arm while the run waits on the user', async () => {
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'control' : undefined,
			);
			seedWorkflowArtifact();
			const { findByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });
			await findByTestId('instance-ai-workflow-preview-stub');

			thread.isStreaming = true;
			thread.isAwaitingUserInput = true;

			await findByTestId('instance-ai-draft-building-wave');
			expect(queryByTestId('instance-ai-canvas-waiting-pill')).toBeNull();
		});

		it('shows no wave in the control arm over a workflow that a background builder does not lock', async () => {
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'control' : undefined,
			);
			seedWorkflowArtifact();
			thread.messages = [
				...thread.messages,
				{
					id: 'msg-background',
					runId: 'run-1',
					role: 'assistant',
					content: '',
					reasoning: '',
					isStreaming: false,
					createdAt: '2026-04-01T00:00:01.000Z',
					agentTree: {
						runId: 'run-1',
						agentId: 'agent-root',
						role: 'orchestrator',
						status: 'completed',
						textContent: '',
						reasoning: '',
						timeline: [],
						toolCalls: [],
						children: [
							{
								agentId: 'builder-1',
								role: 'workflow-builder',
								status: 'active',
								textContent: '',
								reasoning: '',
								timeline: [],
								toolCalls: [],
								children: [],
							},
						],
					},
				},
			] as typeof thread.messages;
			const { findByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });
			await findByTestId('instance-ai-workflow-preview-stub');
			await flushPromises();

			expect(queryByTestId('instance-ai-draft-building-wave')).toBeNull();
		});

		it('hides the building wave over the saved workflow while the run waits on the user', async () => {
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'variant' : undefined,
			);
			thread.producedArtifacts = new Map([
				['wf-1', { type: 'workflow', id: 'wf-1', name: 'Demo' }],
			]) as typeof thread.producedArtifacts;
			const { findByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });
			thread.isStreaming = true;
			stageNewWorkflow();
			thread.messages[1].agentTree!.toolCalls.splice(1, 0, {
				toolCallId: 'tc-read',
				toolName: 'get_workflow_as_code',
				args: { workflowId: 'wf-1' },
				isLoading: false,
			});
			thread.messages = [...thread.messages];
			await findByTestId('instance-ai-draft-building-wave');

			thread.isAwaitingUserInput = true;

			await vi.waitFor(() => expect(queryByTestId('instance-ai-draft-building-wave')).toBeNull());
		});

		it('shows the building wave over the saved workflow that the build edits', async () => {
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'variant' : undefined,
			);
			thread.producedArtifacts = new Map([
				['wf-1', { type: 'workflow', id: 'wf-1', name: 'Demo' }],
			]) as typeof thread.producedArtifacts;
			const { findByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

			thread.isStreaming = true;
			stageNewWorkflow();
			const run = thread.messages[1];
			run.agentTree!.toolCalls.splice(1, 0, {
				toolCallId: 'tc-read',
				toolName: 'get_workflow_as_code',
				args: { workflowId: 'wf-1' },
				isLoading: false,
			});
			thread.messages = [...thread.messages];

			await findByTestId('instance-ai-workflow-preview-stub');
			await findByTestId('instance-ai-draft-building-wave');
			expect(queryByTestId('instance-ai-workflow-draft-preview-stub')).toBeNull();
		});

		/** A streaming run whose only entry is reasoning, so its thinking step is active. */
		function streamReasoning() {
			stageNewWorkflow();
			const run = thread.messages[1];
			run.agentTree!.toolCalls = [];
			run.agentTree!.timeline = [{ type: 'reasoning', content: 'Checking the request.' }];
			thread.messages = [...thread.messages];
			thread.isStreaming = true;
		}

		it('shows a thinking word of the thread in the thinking step of the run', async () => {
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'variant' : undefined,
			);
			/** The last word of the general list. */
			const random = vi.spyOn(Math, 'random').mockReturnValue(0.999);
			onTestFinished(() => random.mockRestore());
			const { findByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

			streamReasoning();

			const step = await findByTestId('instance-ai-thinking-block');
			await vi.waitFor(() => expect(step).toHaveTextContent('Tracing the connections'));
			/** The thinking step shows the live activity, so the run activity row stays hidden. */
			expect(queryByTestId('instance-ai-run-activity')).toBeNull();
		});

		it('shows only "Thinking…", not a thinking word, in the control arm', async () => {
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'control' : undefined,
			);
			const random = vi.spyOn(Math, 'random').mockReturnValue(0.999);
			onTestFinished(() => random.mockRestore());
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

			streamReasoning();

			const step = await findByTestId('instance-ai-thinking-block');
			await vi.waitFor(() => expect(step).toHaveTextContent('Thinking…'));
			expect(step).not.toHaveTextContent('Checking the request.');
			expect(step).not.toHaveTextContent('Tracing the connections');
		});

		it('shows no staging canvas in the control arm', async () => {
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'control' : undefined,
			);
			const { queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

			stageNewWorkflow();
			await nextTick();

			expect(queryByTestId('instance-ai-workflow-draft-preview-stub')).toBeNull();
		});

		it('does not report a saved canvas render for a workflow that no build works on', async () => {
			trackCanvasRendered.mockClear();
			thread.producedArtifacts = new Map([
				['wf-2', { type: 'workflow', id: 'wf-2', name: 'Other' }],
			]) as typeof thread.producedArtifacts;
			renderView({ props: { threadId: 'thread-1' } });

			await vi.waitFor(() => expect(workflowLoadedEmit).not.toBeNull());
			workflowLoadedEmit?.('workflow-loaded', 'wf-2');

			expect(trackCanvasRendered).not.toHaveBeenCalledWith('saved');
		});

		it('reports the first draft and saved canvas renders', async () => {
			trackCanvasRendered.mockClear();
			mockedStore(usePostHog).getVariant.mockImplementation((name) =>
				name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? 'variant' : undefined,
			);
			thread.producedArtifacts = new Map([
				['wf-1', { type: 'workflow', id: 'wf-1', name: 'Demo' }],
			]) as typeof thread.producedArtifacts;
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });
			thread.isStreaming = true;

			thread.workflowDrafts = { [filePath]: draft({ workflowId: 'wf-1' }) };
			await findByTestId('instance-ai-workflow-draft-preview-stub');
			await vi.waitFor(() => expect(workflowLoadedEmit).not.toBeNull());
			workflowLoadedEmit?.('workflow-loaded', 'wf-1');

			expect(trackCanvasRendered).toHaveBeenCalledWith('draft');
			expect(trackCanvasRendered).toHaveBeenCalledWith('saved');
		});
	});

	describe('Fix with AI card', () => {
		const failureReport: WorkflowFailuresReport = {
			workflowId: 'wf-1',
			executionId: 'exec-1',
			errors: [{ nodeName: 'Extract Emails', errorMessage: 'Intentional break' }],
		};

		function seedThreadArtifact(workflowId = 'wf-1', workflowName = 'My Workflow') {
			thread.producedArtifacts = new Map([
				[workflowId, { type: 'workflow', id: workflowId, name: workflowName }],
			]) as typeof thread.producedArtifacts;
		}

		// Drives useCanvasPreview's auto-open watcher so the preview tab is
		// selected and the WorkflowPreview stub mounts (otherwise `v-if`
		// keeps it unrendered and `workflowPreviewEmit` is never captured).
		function openPreviewForBuild(workflowId = 'wf-1') {
			thread.messages.push({
				id: 'msg-build',
				role: 'assistant',
				content: '',
				reasoning: '',
				isStreaming: false,
				createdAt: '2026-04-01T00:00:00.000Z',
				agentTree: {
					agentId: 'agent-1',
					role: 'orchestrator',
					status: 'completed',
					textContent: '',
					reasoning: '',
					timeline: [],
					children: [],
					toolCalls: [
						{
							toolCallId: 'tc-build',
							toolName: 'workflow_builder_build_workflow',
							args: {},
							isLoading: false,
							result: { success: true, workflowId },
						},
					],
				},
			} as never);
		}

		async function emitFailure(report: WorkflowFailuresReport = failureReport) {
			await vi.waitFor(() => {
				expect(workflowPreviewEmit).not.toBeNull();
			});
			workflowPreviewEmit?.('workflow-failures', report);
		}

		it('renders the card when the iframe reports a workflow failure', async () => {
			seedThreadArtifact();
			const { getByTestId, findByTestId } = renderView({ props: { threadId: 'thread-1' } });
			openPreviewForBuild();

			await emitFailure();

			const panel = await findByTestId('instance-ai-fix-with-ai-panel');
			expect(panel).toHaveTextContent('Execution failed in ‘Extract Emails’ node');
			expect(getByTestId('instance-ai-fix-with-ai-button')).toBeInTheDocument();
		});

		it('hides the card after dismiss', async () => {
			seedThreadArtifact();
			const user = userEvent.setup();
			const { findByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });
			openPreviewForBuild();

			await emitFailure();
			await user.click(await findByTestId('instance-ai-fix-with-ai-dismiss'));

			await vi.waitFor(() => {
				expect(queryByTestId('instance-ai-fix-with-ai-panel')).not.toBeInTheDocument();
			});
		});

		it('sends a fix prompt that names the failed node, error and workflow', async () => {
			seedThreadArtifact('wf-1', 'My Workflow');
			const user = userEvent.setup();
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });
			openPreviewForBuild();

			await emitFailure();
			await user.click(await findByTestId('instance-ai-fix-with-ai-button'));

			expect(thread.sendMessage).toHaveBeenCalledOnce();
			const [prompt] = vi.mocked(thread.sendMessage).mock.calls[0];
			expect(prompt).toContain('Extract Emails');
			expect(prompt).toContain('Intentional break');
			expect(prompt).toContain('My Workflow');
		});

		it('attaches the failed execution to the fix prompt', async () => {
			seedThreadArtifact('wf-1', 'My Workflow');
			const user = userEvent.setup();
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });
			openPreviewForBuild();

			await emitFailure();
			await user.click(await findByTestId('instance-ai-fix-with-ai-button'));

			const [, options] = vi.mocked(thread.sendMessage).mock.calls[0];
			expect(options?.attachments).toEqual([
				{ type: 'workflow', id: 'wf-1', name: 'My Workflow', executionId: 'exec-1' },
			]);
		});

		it('hides the card while the chat is busy', async () => {
			seedThreadArtifact();
			thread.isStreaming = true;

			const { queryByTestId } = renderView({ props: { threadId: 'thread-1' } });
			openPreviewForBuild();

			await emitFailure();

			expect(queryByTestId('instance-ai-fix-with-ai-panel')).not.toBeInTheDocument();
		});
	});

	describe('Gateway credits actions offer', () => {
		const readWebPage = {
			slug: 'n8n-connect-read-web-page',
			nodeTypeName: '@n8n/mcp-registry.n8nConnectReadWebPage',
			title: 'Read web page',
			tags: ['web'],
		};

		afterEach(() => {
			gatewayActionsOfferState.current = null;
		});

		it('reads the thread, the credits and the composer for the offer', async () => {
			thread.messages = [
				{
					id: 'msg-user',
					role: 'user',
					content: 'Build an agent that reads web pages',
					isStreaming: false,
					createdAt: '2026-04-01T00:00:00.000Z',
				},
			] as typeof thread.messages;
			store.composerGatewayActionSlugs = ['n8n-connect-search-the-web'];
			store.menuGatewayActionSlugs = [readWebPage.slug];
			renderView({ props: { threadId: 'thread-1' } });
			await flushPromises();

			const options = gatewayActionsOfferState.options;
			expect(options?.artifactTurns()).toEqual(thread.artifactTurns);
			expect(options?.requestText()).toBe('Build an agent that reads web pages');
			expect(options?.isStreaming()).toBe(false);
			expect(options?.attachedSlugs()).toEqual(['n8n-connect-search-the-web']);
			expect(options?.hiddenSlugs()).toEqual([readWebPage.slug]);
			expect(options?.canSend()).toBe(true);

			const creditsStore = useAssistantCreditsStore();
			creditsStore.creditsQuota = 100;
			creditsStore.creditsClaimed = 100;
			expect(options?.canSend()).toBe(false);
		});

		it('sends every offered action in one message and hides the card', async () => {
			gatewayActionsOfferState.current = { targetId: 'agent-1', chips: [readWebPage] };
			const { findByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

			await userEvent.click(await findByTestId('instance-ai-gateway-actions-add-all'));
			await flushPromises();

			expect(thread.sendMessage).toHaveBeenCalledWith(
				'Add these tools to the agent, then test it again.',
				expect.objectContaining({
					authorship: { kind: 'prefill', prefillType: 'gateway_actions_offer' },
					attachments: [
						{
							type: 'gateway-action',
							slug: readWebPage.slug,
							nodeTypeName: readWebPage.nodeTypeName,
							title: readWebPage.title,
						},
					],
				}),
			);
			expect(queryByTestId('instance-ai-gateway-actions-offer')).not.toBeInTheDocument();
		});
	});

	describe('test-your-agent suggestion', () => {
		const AGENT_TARGET = { agentId: 'agent-1', projectId: 'project-1', name: 'Trip Planner' };

		function seedReadyAgent() {
			testAgentOfferState.evalsFlagEnabled = true;
			testAgentOfferState.capabilitySummary = {
				id: 'agent-1',
				name: 'Trip Planner',
				model: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
				channels: [],
				tools: [{ type: 'custom', name: 'search' }],
				mcpServers: [],
				skills: [],
				tasks: [],
			};
			store.getThreadMetadata.mockReturnValue({
				instanceAiAgentBuilderTarget: AGENT_TARGET,
			});
		}

		const PASS_VERDICT: AgentEvalVerdict = {
			status: 'completed',
			outcome: 'pass',
			reasoning: 'It answered the question.',
		};

		function seedPreviewRun(verdict: AgentEvalVerdict = PASS_VERDICT) {
			const evalsStore = mockedStore(useAgentEvalsStore);
			evalsStore.previewRun.mockResolvedValueOnce({
				status: 'completed',
				input: 'Summarize the thread',
				whatToCheck: 'mentions the outage',
				scenario: 'Vague',
				response: 'Done.',
				verdict,
			});
			return evalsStore;
		}

		it('renders the preview panel instead of the generic offer when the main eval flag is on', async () => {
			seedReadyAgent();
			seedPreviewRun();

			const { queryByTestId, findByTestId } = renderView({ props: { threadId: 'thread-1' } });

			expect(await findByTestId('instance-ai-test-agent-preview-panel')).toBeInTheDocument();
			expect(queryByTestId('instance-ai-test-agent-panel')).not.toBeInTheDocument();
		});

		// The builder's `call_agent` result has no rule and no judge verdict, so it
		// cannot be reported as a first check. The panel runs and judges its own.
		it("does not reuse the builder's own test call, since it has no rule or verdict", async () => {
			seedReadyAgent();
			const evalsStore = seedPreviewRun();
			thread.messages.push({
				id: 'msg-builder',
				role: 'assistant',
				content: '',
				reasoning: '',
				isStreaming: false,
				createdAt: '2026-04-01T00:00:00.000Z',
				agentTree: {
					agentId: 'agent-builder',
					role: 'orchestrator',
					status: 'completed',
					textContent: '',
					reasoning: '',
					timeline: [],
					children: [],
					// Identifies which real agent this tree's tool calls target — the
					// preview panel must only reuse a `call_agent` result from the
					// agent it is actually offering to test.
					targetResource: { type: 'agent', id: 'agent-1', projectId: 'project-1' },
					toolCalls: [
						{
							toolCallId: 'tc-call-1',
							toolName: 'agent_builder_call_agent',
							args: { message: 'Summarize the thread about the outage' },
							isLoading: false,
							result: {
								status: 'completed',
								response: 'Ticket #48219 is a P1 SSO outage.',
								executionId: 'exec-1',
								sessionId: 'session-1',
							},
						},
					],
				},
			});

			const { findByTestId, queryByText } = renderView({ props: { threadId: 'thread-1' } });

			expect(await findByTestId('instance-ai-test-agent-preview-example')).toHaveTextContent(
				'“Summarize the thread”',
			);
			expect(await findByTestId('instance-ai-test-agent-preview-check-harder')).toBeEnabled();
			expect(evalsStore.previewRun).toHaveBeenCalledTimes(1);
			expect(queryByText(/Summarize the thread about the outage/)).not.toBeInTheDocument();
			expect(evalsStore.generateDraftCases).not.toHaveBeenCalled();
			expect(evalsStore.startRun).not.toHaveBeenCalled();
		});

		it('persists the dismissal on "Later" without requesting the evals focus', async () => {
			seedReadyAgent();
			const evalsStore = seedPreviewRun();
			const user = userEvent.setup();
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

			await user.click(await findByTestId('instance-ai-test-agent-preview-later'));

			expect(store.updateThreadMetadata).toHaveBeenCalledWith('thread-1', {
				dismissedContextKeys: ['test-agent:agent-1'],
			});
			expect(evalsStore.requestEvalsFocus).not.toHaveBeenCalled();
		});

		it('persists the dismissal on "Looks good" without requesting the evals focus yet', async () => {
			seedReadyAgent();
			const evalsStore = seedPreviewRun();
			evalsStore.generateDraftCases.mockResolvedValueOnce({
				datasetId: 'dataset-2',
				dataTableId: 'table-2',
				cases: [{ input: 'a', whatToCheck: 'b', scenario: 'Vague' }],
			});
			const user = userEvent.setup();
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

			await user.click(await findByTestId('instance-ai-test-agent-preview-check-harder'));

			expect(store.updateThreadMetadata).toHaveBeenCalledWith('thread-1', {
				dismissedContextKeys: ['test-agent:agent-1'],
			});
			expect(evalsStore.requestEvalsFocus).not.toHaveBeenCalled();
		});

		it('drops the preview panel if the dataset cache populates from elsewhere before the user commits', async () => {
			seedReadyAgent();
			const evalsStore = seedPreviewRun();

			// `isLoaded`/`getDatasets` are automocked vi.fn()s, so a plain
			// `mockReturnValue` change is invisible to Vue's reactivity system —
			// backing them with real refs makes reading them inside the computed
			// register a dependency, so flipping the refs re-triggers it.
			//
			// The only way the cache can populate before "Looks good" is externally,
			// e.g. the user generating cases from the Evals tab while this offer is
			// still showing. The card would then offer to test an agent that already
			// has checks, so it goes. (After "Looks good" it stays: see the latch tests.)
			const isLoadedRef = ref(false);
			const datasetsRef = ref<Array<{ id: string }>>([]);
			evalsStore.isLoaded.mockImplementation(() => isLoadedRef.value);
			evalsStore.getDatasets.mockImplementation(() => datasetsRef.value as never);

			const { findByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

			expect(await findByTestId('instance-ai-test-agent-preview-panel')).toBeInTheDocument();

			isLoadedRef.value = true;
			datasetsRef.value = [{ id: 'dataset-1' }];
			await flushPromises();

			await vi.waitFor(() =>
				expect(queryByTestId('instance-ai-test-agent-preview-panel')).not.toBeInTheDocument(),
			);
			expect(queryByTestId('instance-ai-test-agent-panel')).not.toBeInTheDocument();
		});

		it('suggests testing once the agent is set up', async () => {
			seedReadyAgent();

			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

			expect(await findByTestId('instance-ai-test-agent-preview-panel')).toBeInTheDocument();
		});

		it.each([false, true])('stays hidden while the main flag is off, with force=%s', (force) => {
			seedReadyAgent();
			testAgentOfferState.evalsFlagEnabled = false;
			useSettingsStore().settings.evaluation = {
				...useSettingsStore().settings.evaluation,
				forceAgentWorthTesting: force,
			};

			const { queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

			expect(queryByTestId('instance-ai-test-agent-panel')).not.toBeInTheDocument();
			expect(queryByTestId('instance-ai-test-agent-preview-panel')).not.toBeInTheDocument();
		});

		it('stays hidden until the builder has persisted an agent', () => {
			seedReadyAgent();
			store.getThreadMetadata.mockReturnValue(undefined);

			const { queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

			expect(queryByTestId('instance-ai-test-agent-panel')).not.toBeInTheDocument();
			expect(queryByTestId('instance-ai-test-agent-preview-panel')).not.toBeInTheDocument();
		});

		it('stays hidden while the agent is still being built', () => {
			seedReadyAgent();
			thread.isStreaming = true;

			const { queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

			expect(queryByTestId('instance-ai-test-agent-panel')).not.toBeInTheDocument();
			expect(queryByTestId('instance-ai-test-agent-preview-panel')).not.toBeInTheDocument();
		});

		it('stays hidden once the agent already has test cases', () => {
			seedReadyAgent();
			const evalsStore = mockedStore(useAgentEvalsStore);
			evalsStore.isLoaded.mockReturnValue(true);
			evalsStore.getDatasets.mockReturnValue([{ id: 'dataset-1' }] as never);

			const { queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

			expect(queryByTestId('instance-ai-test-agent-panel')).not.toBeInTheDocument();
			expect(queryByTestId('instance-ai-test-agent-preview-panel')).not.toBeInTheDocument();
		});

		it('still suggests when the dataset list has loaded and is empty', async () => {
			seedReadyAgent();
			const evalsStore = mockedStore(useAgentEvalsStore);
			evalsStore.isLoaded.mockReturnValue(true);
			evalsStore.getDatasets.mockReturnValue([]);

			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

			expect(await findByTestId('instance-ai-test-agent-preview-panel')).toBeInTheDocument();
		});

		it('stays hidden for an agent with no tools or skills', () => {
			seedReadyAgent();
			testAgentOfferState.capabilitySummary = {
				...(testAgentOfferState.capabilitySummary as Record<string, unknown>),
				tools: [],
				skills: [],
			};

			const { queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

			expect(queryByTestId('instance-ai-test-agent-panel')).not.toBeInTheDocument();
			expect(queryByTestId('instance-ai-test-agent-preview-panel')).not.toBeInTheDocument();
		});

		it('offers the suggestion when forced, even for an agent with no tools or skills', async () => {
			seedReadyAgent();
			testAgentOfferState.capabilitySummary = {
				...(testAgentOfferState.capabilitySummary as Record<string, unknown>),
				tools: [],
				skills: [],
			};
			useSettingsStore().settings.evaluation = {
				...useSettingsStore().settings.evaluation,
				forceAgentWorthTesting: true,
			};

			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

			// The main eval flag enables the preview. The force setting bypasses
			// the capability check for this agent with no tools or skills.
			expect(await findByTestId('instance-ai-test-agent-preview-panel')).toBeInTheDocument();
		});

		it('offers the preview when forced, with no PostHog override at all', async () => {
			seedReadyAgent();
			const evalsStore = mockedStore(useAgentEvalsStore);
			evalsStore.previewRun.mockResolvedValueOnce({
				status: 'completed',
				input: 'Summarize the thread',
				whatToCheck: 'mentions the outage',
				scenario: 'Vague',
				response: 'Done.',
				verdict: PASS_VERDICT,
			});
			useSettingsStore().settings.evaluation = {
				...useSettingsStore().settings.evaluation,
				forceAgentWorthTesting: true,
			};

			const { findByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

			expect(await findByTestId('instance-ai-test-agent-preview-panel')).toBeInTheDocument();
			expect(queryByTestId('instance-ai-test-agent-panel')).not.toBeInTheDocument();
		});

		it('stays hidden once dismissed for this agent', () => {
			seedReadyAgent();
			store.getThreadMetadata.mockReturnValue({
				instanceAiAgentBuilderTarget: AGENT_TARGET,
				dismissedContextKeys: ['test-agent:agent-1'],
			});

			const { queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

			expect(queryByTestId('instance-ai-test-agent-panel')).not.toBeInTheDocument();
			expect(queryByTestId('instance-ai-test-agent-preview-panel')).not.toBeInTheDocument();
		});

		it('still suggests when a different agent was dismissed', async () => {
			seedReadyAgent();
			store.getThreadMetadata.mockReturnValue({
				instanceAiAgentBuilderTarget: AGENT_TARGET,
				dismissedContextKeys: ['test-agent:agent-other'],
			});

			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

			expect(await findByTestId('instance-ai-test-agent-preview-panel')).toBeInTheDocument();
		});

		it('runs the initial preview without automatically starting saved checks', async () => {
			seedReadyAgent();
			const evalsStore = seedPreviewRun();
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

			await findByTestId('instance-ai-test-agent-preview-example');

			expect(evalsStore.previewRun).toHaveBeenCalledTimes(1);
			expect(evalsStore.startRun).not.toHaveBeenCalled();
			expect(evalsStore.requestEvalsFocus).not.toHaveBeenCalled();
		});

		it('still suggests when a finished run left a confirmation unresolved', async () => {
			// A lingering confirmation is not "still working" — suppressing on it
			// would hide the suggestion for the rest of the thread's life.
			seedReadyAgent();
			thread.isAwaitingConfirmation = true;

			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

			expect(await findByTestId('instance-ai-test-agent-preview-panel')).toBeInTheDocument();
		});

		it('drops an unclaimed focus request when the thread is left', () => {
			seedReadyAgent();
			const evalsStore = mockedStore(useAgentEvalsStore);
			const { unmount } = renderView({ props: { threadId: 'thread-1' } });

			mockRouteState.params = { threadId: 'thread-2' };
			unmount();

			expect(evalsStore.clearEvalsFocus).toHaveBeenCalledWith('agent-1');
		});

		it('keeps a focus request when a duplicate instance unmounts on the same thread', () => {
			seedReadyAgent();
			const evalsStore = mockedStore(useAgentEvalsStore);
			const { unmount } = renderView({ props: { threadId: 'thread-1' } });

			unmount();

			expect(evalsStore.clearEvalsFocus).not.toHaveBeenCalled();
		});

		it('persists the dismissal without requesting generation on "Later"', async () => {
			seedReadyAgent();
			const user = userEvent.setup();
			const evalsStore = seedPreviewRun();
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

			await user.click(await findByTestId('instance-ai-test-agent-preview-later'));

			expect(evalsStore.requestEvalsFocus).not.toHaveBeenCalled();
			expect(store.updateThreadMetadata).toHaveBeenCalledWith('thread-1', {
				dismissedContextKeys: ['test-agent:agent-1'],
			});
		});

		it("does not reuse another agent's call_agent result when the offer's own target has no agent id", async () => {
			// A thread metadata edge case (e.g. corrupted/partial persistence): the
			// builder target resolves to a truthy object, but with an empty agent
			// id. `latestCallAgentResult` must treat that the same as "no target"
			// rather than falling through to the loop below and matching some
			// unrelated agent's result.
			testAgentOfferState.evalsFlagEnabled = true;
			testAgentOfferState.capabilitySummary = {
				id: 'agent-1',
				name: 'Trip Planner',
				model: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
				channels: [],
				tools: [{ type: 'custom', name: 'search' }],
				mcpServers: [],
				skills: [],
				tasks: [],
			};
			store.getThreadMetadata.mockReturnValue({
				instanceAiAgentBuilderTarget: { agentId: '', projectId: 'project-1' },
			});
			useSettingsStore().settings.evaluation = {
				...useSettingsStore().settings.evaluation,
				forceAgentWorthTesting: true,
			};
			thread.messages.push({
				id: 'msg-builder',
				role: 'assistant',
				content: '',
				reasoning: '',
				isStreaming: false,
				createdAt: '2026-04-01T00:00:00.000Z',
				agentTree: {
					agentId: 'agent-builder',
					role: 'orchestrator',
					status: 'completed',
					textContent: '',
					reasoning: '',
					timeline: [],
					children: [],
					targetResource: { type: 'agent', id: 'agent-1', projectId: 'project-1' },
					toolCalls: [
						{
							toolCallId: 'tc-call-1',
							toolName: 'agent_builder_call_agent',
							args: { message: 'Summarize the thread about the outage' },
							isLoading: false,
							result: {
								status: 'completed',
								response: 'Ticket #48219 is a P1 SSO outage.',
								executionId: 'exec-1',
								sessionId: 'session-1',
							},
						},
					],
				},
			});
			const evalsStore = mockedStore(useAgentEvalsStore);
			evalsStore.previewRun.mockResolvedValueOnce({
				status: 'completed',
				input: 'A different question',
				whatToCheck: 'something else',
				scenario: 'Vague',
				response: 'A freshly generated answer.',
				verdict: PASS_VERDICT,
			});

			const { findByTestId, queryByText } = renderView({
				props: { threadId: 'thread-1' },
			});

			// Falls back to generating its own case instead of reusing the
			// unrelated `call_agent` result — proof the offer never got that
			// result as its `initialCase`.
			expect(await findByTestId('instance-ai-test-agent-preview-panel')).toBeInTheDocument();
			expect(evalsStore.previewRun).toHaveBeenCalled();
			expect(await findByTestId('instance-ai-test-agent-preview-example')).toHaveTextContent(
				'“A different question”',
			);
			expect(queryByText(/Ticket #48219 is a P1 SSO outage\./)).not.toBeInTheDocument();
		});

		it('clears the latch and opens the evals surface from "Open evals", without requesting generation', async () => {
			seedReadyAgent();
			const evalsStore = seedPreviewRun();
			const user = userEvent.setup();
			const { findByTestId, queryByTestId } = renderView({
				props: { threadId: 'thread-1' },
				global: {
					stubs: {
						...defaultViewStubs,
						// The real panel never wires its `open-evals` emit to a visible
						// control yet — stub it so the test can fire that emit directly.
						InstanceAiTestAgentPreviewPanel: defineComponent({
							name: 'InstanceAiTestAgentPreviewPanelStub',
							emits: ['confirm', 'dismiss', 'open-evals'],
							setup(_, { emit }) {
								return () =>
									h(
										'button',
										{
											'data-test-id': 'instance-ai-test-agent-preview-open-evals-stub',
											onClick: () => emit('open-evals'),
										},
										'Open evals',
									);
							},
						}),
					},
				},
			});

			await user.click(await findByTestId('instance-ai-test-agent-preview-open-evals-stub'));

			expect(evalsStore.requestEvalsFocus).toHaveBeenCalledWith('agent-1', false, undefined);
			// The stub only renders once `preview.activeAgentId`/`activeAgentProjectId`
			// resolve to this agent — its presence with the right id is proof
			// `preview.openAgentPreview` switched the canvas to it.
			const agentPreview = await findByTestId('instance-ai-agent-preview-stub');
			expect(agentPreview).toHaveAttribute('data-agent-id', 'agent-1');
			expect(agentPreview).toHaveAttribute('data-project-id', 'project-1');
			// The latch clears — the stub panel itself unmounts.
			await vi.waitFor(() => {
				expect(
					queryByTestId('instance-ai-test-agent-preview-open-evals-stub'),
				).not.toBeInTheDocument();
			});
		});
		it('opens the evals surface on one case without clearing the latch', async () => {
			seedReadyAgent();
			const evalsStore = seedPreviewRun();
			const user = userEvent.setup();
			const { findByTestId, queryByTestId } = renderView({
				props: { threadId: 'thread-1' },
				global: {
					stubs: {
						...defaultViewStubs,
						InstanceAiTestAgentPreviewPanel: defineComponent({
							name: 'InstanceAiTestAgentPreviewPanelStub',
							emits: ['confirm', 'dismiss', 'open-evals'],
							setup(_, { emit }) {
								return () =>
									h(
										'button',
										{
											'data-test-id': 'instance-ai-test-agent-preview-open-evals-stub',
											onClick: () => emit('open-evals', 'result-1'),
										},
										'Open case',
									);
							},
						}),
					},
				},
			});

			await user.click(await findByTestId('instance-ai-test-agent-preview-open-evals-stub'));

			expect(evalsStore.requestEvalsFocus).toHaveBeenCalledWith('agent-1', false, 'result-1');
			const agentPreview = await findByTestId('instance-ai-agent-preview-stub');
			expect(agentPreview).toHaveAttribute('data-agent-id', 'agent-1');
			// Opening one case is a peek, so the chat panel stays.
			expect(queryByTestId('instance-ai-test-agent-preview-open-evals-stub')).toBeInTheDocument();
		});

		describe('the offer latch', () => {
			// Exposes the target it was given and a way to fire `confirm`, which is
			// what commits the latch in the real panel.
			const PreviewPanelStub = defineComponent({
				name: 'InstanceAiTestAgentPreviewPanelStub',
				props: { target: { type: Object as PropType<{ agentId: string }>, required: true } },
				emits: ['confirm', 'dismiss', 'open-evals', 'try-agent'],
				setup(props, { emit }) {
					return () =>
						h('div', { 'data-test-id': 'preview-stub', 'data-agent-id': props.target.agentId }, [
							h('button', {
								'data-test-id': 'preview-stub-confirm',
								onClick: () => emit('confirm'),
							}),
						]);
				},
			});

			const renderWithStub = () =>
				renderView({
					props: { threadId: 'thread-1' },
					global: {
						stubs: { ...defaultViewStubs, InstanceAiTestAgentPreviewPanel: PreviewPanelStub },
					},
				});

			it('drops the card when the agent starts working again before the user commits', async () => {
				seedReadyAgent();
				seedPreviewRun();
				const { findByTestId, queryByTestId } = renderWithStub();
				await findByTestId('preview-stub');

				thread.isStreaming = true;

				await vi.waitFor(() => expect(queryByTestId('preview-stub')).not.toBeInTheDocument());
			});

			it('keeps the card once the user has committed, even though the live offer is gone', async () => {
				seedReadyAgent();
				seedPreviewRun();
				const user = userEvent.setup();
				const { findByTestId, queryByTestId } = renderWithStub();
				await user.click(await findByTestId('preview-stub-confirm'));

				thread.isStreaming = true;
				await nextTick();

				expect(queryByTestId('preview-stub')).toBeInTheDocument();
			});

			it('retargets to another agent built in the same thread, instead of staying on the first', async () => {
				seedReadyAgent();
				seedPreviewRun();
				const metadata = ref<Record<string, unknown>>({
					instanceAiAgentBuilderTarget: AGENT_TARGET,
				});
				store.getThreadMetadata.mockImplementation(() => metadata.value);
				const { findByTestId } = renderWithStub();
				expect(await findByTestId('preview-stub')).toHaveAttribute('data-agent-id', 'agent-1');

				metadata.value = {
					instanceAiAgentBuilderTarget: {
						agentId: 'agent-2',
						projectId: 'project-1',
						name: 'Other',
					},
				};

				await vi.waitFor(async () =>
					expect(await findByTestId('preview-stub')).toHaveAttribute('data-agent-id', 'agent-2'),
				);
			});

			it('shows the unclaimed preview only while the live offer exists', async () => {
				seedReadyAgent();
				const { findByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });
				expect(await findByTestId('instance-ai-test-agent-preview-panel')).toBeInTheDocument();

				thread.isStreaming = true;

				await vi.waitFor(() =>
					expect(queryByTestId('instance-ai-test-agent-preview-panel')).not.toBeInTheDocument(),
				);
			});
		});

		it('opens the offered agent’s chat preview from "Try agent yourself", keeping the panel and not touching evals', async () => {
			seedReadyAgent();
			const evalsStore = seedPreviewRun();
			const user = userEvent.setup();
			const { findByTestId, queryByTestId } = renderView({
				props: { threadId: 'thread-1' },
				global: {
					stubs: {
						...defaultViewStubs,
						InstanceAiTestAgentPreviewPanel: defineComponent({
							name: 'InstanceAiTestAgentPreviewPanelStub',
							emits: ['confirm', 'dismiss', 'open-evals', 'try-agent'],
							setup(_, { emit }) {
								return () =>
									h(
										'button',
										{
											'data-test-id': 'instance-ai-test-agent-preview-try-agent-stub',
											onClick: () => emit('try-agent'),
										},
										'Try agent yourself',
									);
							},
						}),
					},
				},
			});
			const tryAgent = await findByTestId('instance-ai-test-agent-preview-try-agent-stub');
			expect(queryByTestId('instance-ai-agent-preview-stub')).not.toBeInTheDocument();

			await user.click(tryAgent);

			// `openAgentChatPreview(agentId, projectId)` switches the canvas to that
			// agent and opens its chat dock — visible through the preview stub's props.
			const agentPreview = await findByTestId('instance-ai-agent-preview-stub');
			expect(agentPreview).toHaveAttribute('data-agent-id', 'agent-1');
			expect(agentPreview).toHaveAttribute('data-project-id', 'project-1');
			expect(agentPreview).toHaveAttribute('data-preview-open', 'true');
			// It's a handoff to chat, not a trip to evals: the panel stays and no evals
			// focus is requested.
			expect(queryByTestId('instance-ai-test-agent-preview-try-agent-stub')).toBeInTheDocument();
			expect(evalsStore.requestEvalsFocus).not.toHaveBeenCalled();
		});
	});

	describe('post-publish next steps', () => {
		const teamProject: ProjectListItem = {
			id: 'thread-project',
			name: 'Sales',
			type: ProjectTypes.Team,
			icon: null,
			createdAt: '',
			updatedAt: '',
			role: 'project:editor',
			scopes: ['project:read', 'project:update'],
		};

		beforeEach(() => {
			clearSelfHealingStatusCache();
			useSettingsStore().moduleSettings = {
				'instance-ai': { ...defaultModuleSettings, workflowSuggestionsEnabled: true },
			};
			useProjectsStore().myProjects = [teamProject];
			vi.mocked(getWorkflowSelfHealingStatuses).mockResolvedValue({});
			// Mirrors the store's optimistic write, so a dismissal hides the card.
			store.updateThreadMetadata.mockImplementation(async (threadId, metadata) => {
				const entry = store.threads.find((item) => item.id === threadId);
				if (entry) entry.metadata = { ...entry.metadata, ...metadata };
			});

			thread.producedArtifacts = new Map([
				['wf-1', { type: 'workflow', id: 'wf-1', name: 'Lead router' }],
			]) as typeof thread.producedArtifacts;
			thread.messages = [
				{
					id: 'msg-user',
					role: 'user',
					content: 'Publish it',
					isStreaming: false,
					createdAt: '2026-04-01T00:00:00.000Z',
				},
				{
					id: 'msg-publish',
					role: 'assistant',
					content: 'Your workflow is live.',
					reasoning: '',
					isStreaming: false,
					createdAt: '2026-04-01T00:00:01.000Z',
					agentTree: {
						agentId: 'agent-1',
						role: 'orchestrator',
						status: 'completed',
						textContent: '',
						reasoning: '',
						timeline: [],
						children: [],
						toolCalls: [
							{
								toolCallId: 'tc-publish',
								toolName: 'publish_workflow',
								args: { workflowId: 'wf-1' },
								isLoading: false,
								result: { success: true, activeVersionId: 'v-1', publishedWorkflowIds: ['wf-1'] },
							},
						],
					},
				},
			] as never;
		});

		it('replaces the composer, and Continue chatting brings the composer back', async () => {
			const user = userEvent.setup();
			const { findByTestId, getByTestId, queryByTestId } = renderView({
				props: { threadId: 'thread-1' },
			});

			expect(await findByTestId('instance-ai-post-publish-panel')).toHaveTextContent(
				'What do you want to do next?',
			);
			expect(getByTestId('instance-ai-input-stub')).not.toBeVisible();
			expect(telemetryTrackSpy).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.USER_VIEWED_ASSISTANT_POST_PUBLISH_NEXT_STEPS,
				{
					thread_id: 'thread-1',
					workflow_id: 'wf-1',
					runtime: 'instance-ai',
				},
			);

			inputFocusSpy.mockClear();
			await user.click(getByTestId('instance-ai-post-publish-continue'));

			await vi.waitFor(() => {
				expect(queryByTestId('instance-ai-post-publish-panel')).not.toBeInTheDocument();
			});
			expect(getByTestId('instance-ai-input-stub')).toBeVisible();
			expect(inputFocusSpy).toHaveBeenCalled();
			expect(store.updateThreadMetadata).toHaveBeenCalledWith('thread-1', {
				dismissedContextKeys: ['post-publish:wf-1'],
			});
			expect(thread.sendMessage).not.toHaveBeenCalled();
			expect(telemetryTrackSpy).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.USER_SELECTED_ASSISTANT_POST_PUBLISH_NEXT_STEP,
				{
					thread_id: 'thread-1',
					workflow_id: 'wf-1',
					runtime: 'instance-ai',
					option: 'continue_chatting',
				},
			);
		});

		it('keeps the card closed when the dismissal does not save', async () => {
			const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
			onTestFinished(() => consoleError.mockRestore());
			store.updateThreadMetadata.mockImplementation(async (threadId, metadata) => {
				const entry = store.threads.find((item) => item.id === threadId);
				if (entry) entry.metadata = { ...entry.metadata, ...metadata };
				throw new Error('Network error');
			});
			const user = userEvent.setup();
			const { findByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

			await user.click(await findByTestId('instance-ai-post-publish-continue'));

			await vi.waitFor(() => {
				expect(consoleError).toHaveBeenCalledWith(
					'Failed to save the dismissed Assistant offer',
					new Error('Network error'),
				);
			});
			expect(queryByTestId('instance-ai-post-publish-panel')).not.toBeInTheDocument();
		});

		it('waits for a fresh status, so a stale cached status does not show the card', async () => {
			// An earlier page cached the workflow as not covered.
			await useSelfHealingStatus().fetchWorkflowStatuses(['wf-1']);
			let finishStatus!: (statuses: Record<string, WorkflowSelfHealingStatus>) => void;
			vi.mocked(getWorkflowSelfHealingStatuses).mockReturnValueOnce(
				new Promise((resolve) => {
					finishStatus = resolve;
				}),
			);
			const { queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

			await flushPromises();
			expect(queryByTestId('instance-ai-post-publish-panel')).not.toBeInTheDocument();

			finishStatus({
				'wf-1': { covered: true, configurationId: 3, openFixCount: 0, latestOpenFix: null },
			});
			await flushPromises();
			expect(queryByTestId('instance-ai-post-publish-panel')).not.toBeInTheDocument();
		});

		it('opens a new self-healing configuration with the published workflow selected', async () => {
			const user = userEvent.setup();
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

			await user.click(await findByTestId('instance-ai-post-publish-self-healing'));

			expect(routerPushSpy).toHaveBeenCalledWith({
				name: SELF_HEALING_CONFIGURATION_VIEW,
				params: { projectId: 'thread-project', configurationId: 'new' },
				query: { scope: 'selected', workflowIds: ['wf-1'] },
			});
			expect(telemetryTrackSpy).toHaveBeenCalledWith(
				TELEMETRY_EVENT.SELF_HEALING.USER_CLICKED_SELF_HEALING_ENTRY_POINT,
				{
					source: 'assistant_post_publish',
					action: 'create_configuration',
					project_id: 'thread-project',
					workflow_id: 'wf-1',
				},
			);
			expect(telemetryTrackSpy).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.USER_SELECTED_ASSISTANT_POST_PUBLISH_NEXT_STEP,
				{
					thread_id: 'thread-1',
					workflow_id: 'wf-1',
					runtime: 'instance-ai',
					option: 'self_healing',
				},
			);
			expect(store.updateThreadMetadata).toHaveBeenCalledWith('thread-1', {
				dismissedContextKeys: ['post-publish:wf-1'],
			});
		});

		it('asks the Assistant to set up error notifications for the published workflow', async () => {
			const user = userEvent.setup();
			const { findByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

			await user.click(await findByTestId('instance-ai-post-publish-error-notifications'));

			expect(thread.sendMessage).toHaveBeenCalledOnce();
			const [prompt, options] = vi.mocked(thread.sendMessage).mock.calls[0];
			expect(prompt).toBe('Set up an error workflow that notifies me when this workflow fails');
			expect(options?.authorship).toEqual({
				kind: 'prefill',
				prefillType: 'post_publish_error_notifications',
			});
			expect(options?.attachments).toEqual([{ type: 'workflow', id: 'wf-1', name: 'Lead router' }]);
			expect(telemetryTrackSpy).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.USER_SELECTED_ASSISTANT_POST_PUBLISH_NEXT_STEP,
				{
					thread_id: 'thread-1',
					workflow_id: 'wf-1',
					runtime: 'instance-ai',
					option: 'error_notifications',
				},
			);
			await vi.waitFor(() => {
				expect(queryByTestId('instance-ai-post-publish-panel')).not.toBeInTheDocument();
			});
		});

		it('shows the card again when the Assistant does not take the error notifications message', async () => {
			vi.mocked(thread.sendMessage).mockResolvedValueOnce(false);
			const user = userEvent.setup();
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

			await user.click(await findByTestId('instance-ai-post-publish-error-notifications'));

			expect(await findByTestId('instance-ai-post-publish-panel')).toBeVisible();
			expect(store.updateThreadMetadata).not.toHaveBeenCalled();
		});

		it('hides the card while no credits are left, and offers it again once they come back', async () => {
			const creditsStore = useAssistantCreditsStore();
			creditsStore.creditsQuota = 100;
			creditsStore.creditsClaimed = 100;
			const { findByTestId, getByTestId, queryByTestId } = renderView({
				props: { threadId: 'thread-1' },
			});

			await flushPromises();
			expect(queryByTestId('instance-ai-post-publish-panel')).not.toBeInTheDocument();
			expect(getByTestId('instance-ai-input-stub')).toBeVisible();

			creditsStore.creditsQuota = 200;
			expect(await findByTestId('instance-ai-post-publish-panel')).toBeVisible();
		});

		it('hides the card while the workflow builder is not available', async () => {
			const moduleSettings = { ...defaultModuleSettings, workflowSuggestionsEnabled: true };
			useSettingsStore().moduleSettings = {
				'instance-ai': { ...moduleSettings, workflowBuilderAvailable: false },
			};
			const { findByTestId, getByTestId, queryByTestId } = renderView({
				props: { threadId: 'thread-1' },
			});

			await flushPromises();
			expect(queryByTestId('instance-ai-post-publish-panel')).not.toBeInTheDocument();
			expect(getByTestId('instance-ai-input-stub')).toBeVisible();

			useSettingsStore().moduleSettings = {
				'instance-ai': { ...moduleSettings, workflowBuilderAvailable: true },
			};
			expect(await findByTestId('instance-ai-post-publish-panel')).toBeVisible();
		});

		it('fetches the name of a workflow that the thread only published', async () => {
			thread.producedArtifacts = new Map() as typeof thread.producedArtifacts;
			const workflowsListStore = mockedStore(useWorkflowsListStore);
			// Mirrors the store cache that fetchWorkflow fills.
			workflowsListStore.fetchWorkflow.mockImplementation(async (id) => {
				const workflow = createTestWorkflow({ id, name: 'Lead router' });
				workflowsListStore.getWorkflowById.mockReturnValue(workflow);
				return workflow;
			});
			const user = userEvent.setup();
			const { findByTestId } = renderView({ props: { threadId: 'thread-1' } });

			await user.click(await findByTestId('instance-ai-post-publish-error-notifications'));

			expect(workflowsListStore.fetchWorkflow).toHaveBeenCalledWith('wf-1');
			expect(vi.mocked(thread.sendMessage).mock.calls[0][1]?.attachments).toEqual([
				{ type: 'workflow', id: 'wf-1', name: 'Lead router' },
			]);
		});

		it.each([
			[
				'self-healing is off',
				() => {
					useSettingsStore().moduleSettings = {
						'instance-ai': { ...defaultModuleSettings, workflowSuggestionsEnabled: false },
					};
				},
			],
			[
				'the user cannot configure self-healing in the project',
				() => {
					useProjectsStore().myProjects = [{ ...teamProject, scopes: ['project:read'] }];
				},
			],
			[
				'self-healing already covers the workflow',
				() => {
					vi.mocked(getWorkflowSelfHealingStatuses).mockResolvedValue({
						'wf-1': { covered: true, configurationId: 3, openFixCount: 0, latestOpenFix: null },
					});
				},
			],
			[
				'the user dismissed the card before',
				() => {
					store.threads[0].metadata = { dismissedContextKeys: ['post-publish:wf-1'] };
				},
			],
			[
				'the agent still works',
				() => {
					thread.isStreaming = true;
				},
			],
			[
				'the user has a draft',
				() => {
					inputState.initialDraft = 'Also post to Slack';
				},
			],
		])('keeps the composer when %s', async (_, arrange) => {
			arrange();
			const { getByTestId, queryByTestId } = renderView({ props: { threadId: 'thread-1' } });

			await flushPromises();

			expect(queryByTestId('instance-ai-post-publish-panel')).not.toBeInTheDocument();
			expect(getByTestId('instance-ai-input-stub')).toBeVisible();
			expect(telemetryTrackSpy).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.USER_VIEWED_ASSISTANT_POST_PUBLISH_NEXT_STEPS,
				expect.anything(),
			);
		});
	});

	describe('runtime disposal on unmount', () => {
		it('keeps the runtime when unmounting while the route still points at the thread', () => {
			// A duplicate instance created and discarded during a layout transition
			// (e.g. an editor hand-off) unmounts while the route still shows the
			// thread — it must not tear down the runtime the live instance renders.
			const { unmount } = renderView({ props: { threadId: 'thread-1' } });

			unmount();

			expect(store.disposeRuntime).not.toHaveBeenCalled();
		});

		it('disposes the runtime when unmounting after the route left the thread', () => {
			const { unmount } = renderView({ props: { threadId: 'thread-1' } });

			mockRouteState.params = { threadId: 'thread-2' };
			unmount();

			expect(store.disposeRuntime).toHaveBeenCalledWith('thread-1');
		});
	});

	it('keeps normal composer submissions as chat messages', async () => {
		const { getByTestId } = renderView({ props: { threadId: 'thread-1' } });

		await getByTestId('instance-ai-input-submit').click();

		expect(thread.sendMessage).toHaveBeenCalledWith('Normal message', {
			authorship: USER_TYPED_MESSAGE,
			attachments: undefined,
			pushRef: expect.any(String),
			handoffContext: undefined,
		});
		expect(thread.confirmAction).not.toHaveBeenCalled();
	});

	describe('cloud browser tabs', () => {
		const OpenBrowserTabButtons = {
			setup() {
				const openCloudBrowserTab = inject<((taskId: string) => void) | undefined>(
					'openCloudBrowserTab',
					undefined,
				);
				return () =>
					['task-1', 'task-2'].map((taskId) =>
						h(
							'button',
							{
								'data-test-id': `open-browser-tab-${taskId}`,
								onClick: () => openCloudBrowserTab?.(taskId),
							},
							taskId,
						),
					);
			},
		};

		const InstanceAiBrowserPreviewStub = defineComponent({
			props: { taskId: { type: String, required: true } },
			setup(props) {
				return () =>
					h('div', [
						h('div', {
							'data-test-id': 'instance-ai-browser-preview-stub',
							'data-task-id': props.taskId,
						}),
						h(OpenBrowserTabButtons),
					]);
			},
		});

		const browserStubs = {
			...defaultViewStubs,
			InstanceAiArtifactsPanel: OpenBrowserTabButtons,
			InstanceAiBrowserPreview: InstanceAiBrowserPreviewStub,
		};

		function seedBrowserTasks() {
			const browserAgent = (taskId: string) => ({
				agentId: `browser-${taskId}`,
				role: 'cloud-browser',
				kind: 'cloud-browser',
				title: `Task ${taskId}`,
				taskId,
				status: 'active',
				textContent: '',
				reasoning: '',
				timeline: [],
				children: [],
				toolCalls: [],
			});
			fetchCloudBrowserLiveViewSpy.mockResolvedValue({ status: 'starting' });
			thread.hasMessages = true;
			thread.messages = [
				{
					id: 'msg-browser',
					role: 'assistant',
					content: '',
					reasoning: '',
					isStreaming: false,
					createdAt: '2026-04-01T00:00:00.000Z',
					agentTree: {
						agentId: 'orchestrator-1',
						role: 'orchestrator',
						status: 'completed',
						textContent: '',
						reasoning: '',
						timeline: [],
						toolCalls: [],
						children: [browserAgent('task-1'), browserAgent('task-2')],
					},
				},
			] as never;
		}

		it('does not send browser tabs to the agent as open tabs or as the active artifact', async () => {
			seedBrowserTasks();
			thread.producedArtifacts = new Map([
				['workflow-1', { type: 'workflow', id: 'workflow-1', name: 'Orders workflow' }],
			]) as typeof thread.producedArtifacts;
			const user = userEvent.setup();
			const { findByTestId } = renderView({
				props: { threadId: 'thread-1' },
				global: { stubs: browserStubs },
			});
			await flushPromises();

			await user.click(await findByTestId('open-browser-tab-task-1'));
			await flushPromises();

			expect(await findByTestId('instance-ai-browser-preview-stub')).toBeVisible();
			expect(vi.mocked(thread.setOpenTabs).mock.lastCall?.[0]).toEqual([
				expect.objectContaining({ id: 'workflow-1' }),
			]);
			expect(vi.mocked(thread.setActiveArtifactId).mock.lastCall).toEqual([undefined]);
			for (const [tabs] of vi.mocked(thread.setOpenTabs).mock.calls) {
				expect(tabs?.some((tab) => tab.id.startsWith('browser:'))).toBeFalsy();
			}
			for (const [artifactId] of vi.mocked(thread.setActiveArtifactId).mock.calls) {
				expect(artifactId?.startsWith('browser:')).toBeFalsy();
			}
		});

		it('keeps one preview for each browser tab and shows only the active one', async () => {
			seedBrowserTasks();
			const user = userEvent.setup();
			const { findByTestId, findAllByTestId } = renderView({
				props: { threadId: 'thread-1' },
				global: { stubs: browserStubs },
			});
			await flushPromises();

			await user.click(await findByTestId('open-browser-tab-task-1'));
			const [firstPreview] = await findAllByTestId('instance-ai-browser-preview-stub');
			await user.click(within(firstPreview.parentElement!).getByTestId('open-browser-tab-task-2'));

			const previews = await findAllByTestId('instance-ai-browser-preview-stub');
			expect(previews.map((preview) => preview.dataset.taskId)).toEqual(['task-1', 'task-2']);
			expect(previews[0]).not.toBeVisible();
			expect(previews[1]).toBeVisible();
		});
	});
});
