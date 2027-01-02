import { i18nInstance } from '@n8n/i18n';
import { useUsersStore } from '@n8n/stores/users.store';
import { createPinia, setActivePinia } from 'pinia';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { computed, defineComponent, h, isReadonly, ref, nextTick, type Ref } from 'vue';
import Draggable from 'vuedraggable';
import { createMemoryHistory, createRouter } from 'vue-router';
import { AGENT_SESSION_DETAIL_VIEW } from '../constants';
import { AGENT_SUMMARY_WAIT_TIMEOUT } from '@/app/constants/durations';
import {
	AGENT_CHAT_DATA_ATTACHMENT_ACCEPT,
	AI_GATEWAY_MANAGED_TAG,
	APPROVAL_TOOL_NAME,
	N8N_CHAT_ACTION_TOOL_NAME,
	WAIT_TOOL_NAME,
} from '@n8n/api-types';
import type {
	AgentChatQueueItem,
	AgentConfigValidationIssue,
	AgentBackgroundJobDto,
	AgentSseEvent,
	ProviderAttachmentCapabilities,
} from '@n8n/api-types';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { ChatMessage } from '@/features/ai/shared/agentsChat/types';
import AgentChatPanel from '../components/AgentChatPanel.vue';
import type { AgentChatChannel } from '../composables/useAgentApi';
import AgentTestDock from '../components/AgentTestDock.vue';
import AgentTestChatPage from '../components/AgentTestChatPage.vue';
import {
	buildAgentConfigFingerprint,
	type AgentConfigFingerprint,
} from '../composables/agentTelemetry.utils';
import type { AgentChatSend, AgentJsonConfig } from '@/features/agents/types';
import AgentChatPlan from '../components/AgentChatPlan.vue';
import { planMessage, planView, planTask, planSnapshot } from './fixtures/agent-plan';
import type { AgentsChatInteractionExtension } from '@/features/ai/shared/agentsChat/interactionRegistry';
import { INTERACTION_EXTENSION_TOOL_NAME } from '@/features/ai/shared/agentsChat/constants';
import {
	TEST_EXTENSION_KEY,
	testInteractionExtensions,
} from '@/features/ai/shared/agentsChat/__tests__/fixtures/testInteractionExtension';

// A live panel from an earlier test retries its queued message when the shared mocks change.
enableAutoUnmount(afterEach);

beforeEach(() => {
	setActivePinia(createPinia());
});

type PanelVm = { sendMessageFromOutside: (message: string, files?: File[]) => void };
type FocusVm = { focusOpenInteraction: () => void; isAwaitingUserApproval: boolean };
const isMacOsMock = ref(false);
vi.mock('@/app/stores/posthog.store', () => ({
	usePostHog: () => ({
		isFeatureEnabled: () => false,
		isVariantEnabled: () => false,
		getVariant: () => undefined,
	}),
}));

vi.mock('@n8n/composables/useDeviceSupport', () => ({
	useDeviceSupport: () => ({ isMacOs: isMacOsMock.value }),
}));

const sendMessageMock = vi.fn();
const stopGeneratingMock = vi.fn();
const detachStreamMock = vi.fn();
const loadHistoryMock = vi.fn();
const refreshMock = vi.fn();
const resumeMock = vi.fn();
const cancelAndSteerMock = vi.fn();
const focusInputMock = vi.fn();
const openFilePickerMock = vi.fn();
const messagesMock = ref<ChatMessage[]>([]);
// Mirrors the real composable: clearing drops the codes from the live
// messages (and, untestable here, the pending-restore bucket).
const clearBudgetNoticesMock = vi.fn((codes: ReadonlySet<string>) => {
	messagesMock.value = messagesMock.value.map((message) => {
		if (!message.budgetNotices?.some((notice) => codes.has(notice.code))) return message;
		return {
			...message,
			budgetNotices: message.budgetNotices.filter((notice) => !codes.has(notice.code)),
		};
	});
});
const isStreamingMock = ref(false);
const lowBalanceNudgeMock = ref<{ level: 'low'; balance: number; runsLeft: number }>();
const checkLowBalanceAfterReplyMock = vi.fn();
let lowBalanceChatKeyMock: (() => string | undefined) | undefined;
vi.mock('@/experiments/gatewayCreditsTopUpNudges/composables/useLowBalanceChatNudge', () => ({
	useLowBalanceChatNudge: (
		_placement: string,
		options: { currentChatKey?: () => string | undefined },
	) => {
		lowBalanceChatKeyMock = options.currentChatKey;
		return {
			nudge: computed(() => lowBalanceNudgeMock.value),
			checkAfterReply: checkLowBalanceAfterReplyMock,
			dismiss: () => {
				lowBalanceNudgeMock.value = undefined;
			},
		};
	},
}));
vi.mock('@/experiments/gatewayCreditsTopUpNudges/components/LowBalanceChatCard.vue', () => ({
	default: {
		name: 'LowBalanceChatCard',
		props: ['nudge', 'subject', 'source'],
		template: '<div data-testid="low-balance-chat-card" />',
	},
}));
const sessionTestTaskIdMock = ref<string>();
const isSubmittingMock = ref(false);
const isLoadingHistoryMock = ref(false);
const trackSubmittedMessageMock = vi.fn();
const trackSentMessageToN8nChatAgentMock = vi.fn();
const queuedMessagesMock = ref<AgentChatQueueItem[]>([]);
const removeQueuedMessageMock = vi.fn();
const reorderQueuedMessageMock = vi.fn();
const isReorderingQueueMock = ref(false);
const steerQueuedMessageMock = vi.fn();
const canSteerMock = ref(false);
const steeringQueueIdsMock = ref(new Set<string>());
const isCancellingMock = ref(false);
const backgroundJobsMock = ref<AgentBackgroundJobDto[]>([]);
const pendingWakeupsMock = ref<import('@n8n/api-types').AgentWakeupTimerDto[]>([]);
const cancelWakeupsMock = vi.fn();
const isCancellingWakeupsMock = ref(false);
const respondToApprovalMock = vi.fn();
const stopAllMock = vi.fn();
const stopPlanMock = vi.fn(async () => await stopAllMock());
const livePlan = ref<import('../utils/agent-plan').AgentPlanView | null>(null);
const refreshPlanMock = vi.fn();
vi.mock('../composables/useAgentPlan', () => ({
	useAgentPlan: () => ({ plan: livePlan, refresh: refreshPlanMock }),
}));

// Supply the server view and the tool message as separate inputs.
function publishPlan(
	plan: ReturnType<typeof planView> | null,
	overrides: Parameters<typeof planMessage>[1] = {},
) {
	if (overrides.state !== 'running') livePlan.value = plan;

	return planMessage(plan, overrides);
}

const planStopState = ref<import('@n8n/api-types').AgentTaskCancellationState | null>(null);
vi.mock('../composables/useAgentTaskCancellation', () => ({
	useAgentTaskCancellation: () => ({
		state: planStopState,
		isStopping: isStoppingMock,
		stopAll: stopPlanMock,
	}),
}));
const isStoppingMock = ref(false);
const showErrorMock = vi.fn();
vi.mock('../composables/useAgentBackgroundJobs', () => ({
	useAgentBackgroundJobs: () => ({
		jobs: backgroundJobsMock,
		pendingWakeups: pendingWakeupsMock,
		respondToApproval: respondToApprovalMock,
		stopAll: stopAllMock,
		cancelWakeups: cancelWakeupsMock,
		isStopping: isStoppingMock,
		isCancellingWakeups: isCancellingWakeupsMock,
	}),
}));
vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: '/rest' } }),
}));
let onHistoryLoaded: ((count: number) => void) | undefined;
let onAgentUnavailable: (() => void) | undefined;
let onStreamEvent: ((event: AgentSseEvent) => void) | undefined;
let streamInteractionExtensions: readonly AgentsChatInteractionExtension[] | undefined;

const fatalErrorMock = ref<{ missing: string[] } | null>(null);

const defaultAgentConfig: AgentJsonConfig = {
	name: 'Agent',
	model: 'anthropic/claude-sonnet-5-5',
	instructions: 'Help.',
};

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: '/rest' } }),
}));

vi.mock('@n8n/i18n', async (importOriginal) => {
	const original = await importOriginal<typeof import('@n8n/i18n')>();
	const baseText = (
		key: string,
		options?: { interpolate?: Record<string, string | number>; adjustToNumber?: number },
	) => {
		const translations: Record<string, string> = {
			'agents.chat.tasks.stopAll': 'Stop all tasks',
			'agents.chat.tasks.stopping': 'Stopping tasks…',
			'agents.chat.tasks.stopped': 'Stopped',
			'agents.chat.tasks.retry': 'Retry stopping',
			'agents.chat.input.placeholder.withAgent': `Message ${options?.interpolate?.agentName}…`,
			'chat.messageQueue.title': `${options?.interpolate?.count} ${options?.adjustToNumber === 1 ? 'message' : 'messages'} up next`,
			'agents.chat.attachments.unsupportedType': `${options?.interpolate?.fileName} is not a supported file type`,
			'agents.chat.misconfigured.issuesPrefix': 'Check:',
			'agents.chat.misconfigured.missing.tools': 'Tool configuration',
			'agents.chat.misconfigured.missing.mcpServers': 'MCP server',
			'agents.chat.misconfigured.missing.subAgents.agents': 'Sub-agent',
			'agents.chat.backgroundTasks.runningCount': `Running ${options?.interpolate?.count} background ${String(options?.interpolate?.count) === '1' ? 'task' : 'tasks'}`,
			'agents.chat.backgroundTasks.stoppingCount': `Stopping ${options?.interpolate?.count} background ${options?.adjustToNumber === 1 ? 'task' : 'tasks'}…`,
			'agents.chat.backgroundTasks.subagent': `Sub-agent — ${options?.interpolate?.title}`,
			'agents.chat.backgroundTasks.workflow': `Workflow — ${options?.interpolate?.title}`,
			'agents.chat.backgroundTasks.viewTrace': 'View trace',
			'agents.chat.backgroundTasks.stopAll': 'Stop all tasks',
			'agents.chat.backgroundTasks.status.waiting': 'Waiting',
			'agents.chat.backgroundTasks.status.suspended': 'Waiting for approval',
			'agents.chat.backgroundTasks.status.waitingForYou': 'Waiting for you',
			'agents.chat.backgroundTasks.approvalFor': `Approval for ${options?.interpolate?.title}`,
			'agents.chat.backgroundTasks.status.running': 'Running',
			'agents.chat.backgroundTasks.status.stopping': 'Stopping…',
			'agents.chat.backgroundTasks.status.paused': 'Stopped',
			'agents.chat.backgroundTasks.status.completed': 'Completed',
			'agents.chat.backgroundTasks.status.failed': 'Failed',
			'agents.chat.backgroundTasks.status.cancelled': 'Canceled',
		};

		return translations[key] ?? key;
	};
	const i18n = { baseText };
	return { ...original, useI18n: () => i18n, i18n };
});

vi.mock('../components/AgentSessionTimelinePanel.vue', () => ({
	default: {
		name: 'AgentSessionTimelinePanel',
		props: ['projectId', 'agentId', 'threadId'],
		template: '<div data-testid="agent-preview-session-timeline" />',
	},
}));

vi.mock('@n8n/design-system', async (importOriginal) => ({
	N8nAttachment: (await importOriginal<typeof import('@n8n/design-system')>()).N8nAttachment,
	N8nAttachmentGroup: (await importOriginal<typeof import('@n8n/design-system')>())
		.N8nAttachmentGroup,
	N8nApprovalCard: (await importOriginal<typeof import('@n8n/design-system')>()).N8nApprovalCard,
	N8nAiActivityStepGroup: (await importOriginal<typeof import('@n8n/design-system')>())
		.N8nAiActivityStepGroup,
	N8nAiActivityStepButton: (await importOriginal<typeof import('@n8n/design-system')>())
		.N8nAiActivityStepButton,
	N8nAiActivityStepChevron: (await importOriginal<typeof import('@n8n/design-system')>())
		.N8nAiActivityStepChevron,
	N8nLink: (await importOriginal<typeof import('@n8n/design-system')>()).N8nLink,
	useDropdownSearch: (await importOriginal<typeof import('@n8n/design-system')>())
		.useDropdownSearch,
	N8nInput: (await importOriginal<typeof import('@n8n/design-system')>()).N8nInput,
	N8nVisuallyHidden: (await importOriginal<typeof import('@n8n/design-system')>())
		.N8nVisuallyHidden,
	N8nButton: { template: '<button><slot name="icon" /><slot /></button>' },
	N8nCallout: { template: '<div><slot /><slot name="trailingContent" /></div>' },
	N8nCard: { template: '<div><slot /></div>' },
	N8nDropdownMenu: { template: '<div><slot name="trigger" /></div>' },
	N8nHoverCard: { template: '<div><slot name="trigger" /></div>' },
	N8nSpinner: { name: 'N8nSpinner', props: ['type', 'size'], template: '<span />' },
	N8nIcon: { name: 'N8nIcon', props: ['icon'], template: '<i />' },
	N8nIconButton: {
		emits: ['click'],
		template: '<button v-bind="$attrs" @click="$emit(\'click\')" />',
	},
	N8nScrollArea: (await importOriginal<typeof import('@n8n/design-system')>()).N8nScrollArea,
	N8nChatScrollArea: {
		name: 'N8nChatScrollArea',
		template: '<div data-test-id="chat-scroll-area"><slot /><slot name="input" /></div>',
		methods: { scrollToBottom: vi.fn() },
	},
	N8nText: { template: '<span><slot /></span>' },
	N8nTooltip: { template: '<div><slot /></div>' },
	TOOLTIP_DELAY_MS: 500,
}));

vi.mock('@/app/components/KeyboardShortcutTooltip.vue', () => ({
	default: { template: '<div><slot /></div>' },
}));

vi.mock('@/app/composables/useKeybindings', () => ({
	useKeybindings: vi.fn(),
}));

vi.mock('@/app/composables/useMessage', function mockUseMessage() {
	return {
		useMessage: function useMessage() {
			return { confirm: vi.fn() };
		},
	};
});

vi.mock('../agentSessions.store', function mockAgentSessionsStore() {
	return {
		useAgentSessionsStore: function useAgentSessionsStore() {
			return { deleteThread: vi.fn() };
		},
	};
});

vi.mock('../components/AgentTestMoreMenu.vue', function mockPreviewMoreMenu() {
	return { default: { template: '<button />' } };
});

vi.mock('../composables/useAgentSessionLangSmithExport', () => ({
	useAgentSessionLangSmithExport: () => ({
		isEnabled: false,
		isExporting: false,
		sendSession: vi.fn(),
	}),
}));

// Reads a Pinia store for notifications — irrelevant to panel behavior.
const showMessageMock = vi.fn();
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showMessage: showMessageMock, showError: showErrorMock }),
}));

vi.mock('@/features/ai/shared/components/ChatInputBase.vue', async () => {
	const { defineComponent, ref } = await import('vue');
	return {
		default: defineComponent({
			name: 'ChatInputBase',
			template:
				'<form data-testid="chat-input-stub" @submit.prevent="$emit(\'submit\')"><slot name="header" /><slot name="above" /><slot name="attachments" /><textarea ref="input" :value="modelValue" /><slot name="footer-start" /><slot name="right-actions" /></form>',
			props: [
				'modelValue',
				'placeholder',
				'placeholderPreview',
				'isStreaming',
				'showStopButton',
				'canSubmit',
				'disabled',
				'maxLength',
				'showAttach',
				'showAttachButton',
				'acceptedMimeTypes',
			],
			emits: ['submit', 'stop', 'update:modelValue', 'files-selected'],
			setup(_, { expose }) {
				const input = ref<HTMLTextAreaElement>();
				expose({
					focus: (options?: FocusOptions) => {
						focusInputMock(options);
						input.value?.focus(options);
					},
					openFilePicker: openFilePickerMock,
					getInputElement: () => input.value,
					getEditorElement: () => input.value,
					getTokenEditor: () => undefined,
				});
				return { input };
			},
		}),
	};
});

vi.mock('../components/AgentChatEmptyState.vue', () => ({
	default: { template: '<div data-testid="empty-state-stub" />' },
}));

vi.mock('../components/AgentChatMessageList.vue', async () => {
	const { computed: vueComputed, inject } = await import('vue');
	const { AGENTS_CHAT_INTERACTION_EXTENSIONS } = await import(
		'@/features/ai/shared/agentsChat/interactionRegistry'
	);

	return {
		default: {
			name: 'AgentChatMessageList',
			// Renders the message-actions and after-reply slots once, as the real list does for a finished reply.
			template:
				'<div data-testid="message-list-stub" :data-extension-keys="extensionKeys"><slot name="message-actions" :message="{ id: \'reply-1\' }" execution-id="exec-1" /><slot name="after-reply" group-id="reply-1" :tool-calls="[]" :complete="true" /><slot name="reply-end" /><slot name="status" /></div>',
			props: [
				'messages',
				'messagingState',
				'canIncreaseBudget',
				'budgetIncreasePending',
				'retryMessageId',
				'retryDisabled',
				'taskTraceRoute',
				'preparingSummary',
				'summaryMissing',
				'testRun',
				'dockedToolCallId',
			],
			emits: ['send-to-assistant', 'increase-budget', 'retry'],
			setup() {
				// The real list renders cards through InteractiveCard, which injects these.
				const extensions = inject(AGENTS_CHAT_INTERACTION_EXTENSIONS, undefined);
				return {
					extensionKeys: vueComputed(
						() => extensions?.value.map((extension) => extension.key).join(',') ?? '',
					),
				};
			},
		},
	};
});

vi.mock('../composables/useAgentChatStream', () => ({
	useAgentChatStream: (options: {
		channel?: { value: 'chat' | 'n8n-chat' };
		onHistoryLoaded: (count: number) => void;
		onAgentUnavailable?: () => void;
		onStreamEvent?: (event: AgentSseEvent) => void;
		interactionExtensions?: readonly AgentsChatInteractionExtension[];
	}) => {
		onHistoryLoaded = options.onHistoryLoaded;
		onAgentUnavailable = options.onAgentUnavailable;
		onStreamEvent = options.onStreamEvent;
		streamInteractionExtensions = options.interactionExtensions;
		return {
			capabilities: computed(() => {
				// Mirrors the composable: every capability is off on the n8n Chat channel.
				const isPreview = options.channel?.value !== 'n8n-chat';
				return {
					previewHistory: isPreview,
					traceLinks: isPreview,
				};
			}),
			messages: messagesMock,
			isStreaming: isStreamingMock,
			isSubmitting: isSubmittingMock,
			isLoadingHistory: isLoadingHistoryMock,
			hasOlderMessages: ref(false),
			loadOlderMessages: vi.fn(),
			getFullHistory: async () => messagesMock.value,
			queuedMessages: queuedMessagesMock,
			removingQueueIds: ref(new Set()),
			steeringQueueIds: steeringQueueIdsMock,
			canSteer: canSteerMock,
			steerQueuedMessage: steerQueuedMessageMock,
			removeQueuedMessage: removeQueuedMessageMock,
			reorderQueuedMessage: reorderQueuedMessageMock,
			isReorderingQueue: isReorderingQueueMock,
			isCancelling: isCancellingMock,
			messagingState: computed(() => (isStreamingMock.value ? 'receiving' : 'idle')),
			fatalError: fatalErrorMock,
			loadHistory: loadHistoryMock,
			refresh: refreshMock,
			sendMessage: sendMessageMock,
			stopGenerating: stopGeneratingMock,
			detachStream: detachStreamMock,
			resume: resumeMock,
			cancelAndSteer: cancelAndSteerMock,
			dismissFatalError: vi.fn(),
			clearBudgetNotices: clearBudgetNoticesMock,
			sessionTestTaskId: sessionTestTaskIdMock,
		};
	},
}));

vi.mock('../composables/useAgentTelemetry', () => ({
	useAgentTelemetry: () => ({
		trackSubmittedMessage: trackSubmittedMessageMock,
		trackSentMessageToN8nChatAgent: trackSentMessageToN8nChatAgentMock,
		trackClickedNewTestChat: vi.fn(),
		trackStartedNewTestRun: vi.fn(),
	}),
}));

vi.mock('../composables/agentTelemetry.utils', () => ({
	deriveAgentStatus: vi.fn(() => 'draft'),
	buildAgentConfigFingerprint: vi.fn().mockResolvedValue({
		skills: [],
		triggers: [],
		memory: null,
		config_version: 'test-version',
	}),
}));

describe('AgentChatPanel', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		isMacOsMock.value = false;
		removeQueuedMessageMock.mockReset().mockResolvedValue('removed');
		reorderQueuedMessageMock.mockReset().mockResolvedValue(undefined);
		isReorderingQueueMock.value = false;
		messagesMock.value = [];
		isStreamingMock.value = false;
		lowBalanceNudgeMock.value = undefined;
		sessionTestTaskIdMock.value = undefined;
		isSubmittingMock.value = false;
		isLoadingHistoryMock.value = false;
		queuedMessagesMock.value = [];
		canSteerMock.value = false;
		steeringQueueIdsMock.value = new Set();
		isCancellingMock.value = false;
		backgroundJobsMock.value = [];
		pendingWakeupsMock.value = [];
		cancelWakeupsMock.mockReset();
		isCancellingWakeupsMock.value = false;
		stopAllMock.mockReset();
		stopPlanMock.mockReset().mockImplementation(async () => await stopAllMock());
		planStopState.value = null;
		livePlan.value = null;
		isStoppingMock.value = false;
		respondToApprovalMock.mockReset().mockResolvedValue(undefined);
		fatalErrorMock.value = null;
		onHistoryLoaded = undefined;
		onAgentUnavailable = undefined;
		streamInteractionExtensions = undefined;
	});

	function mountPanel(
		overrides: Partial<{
			agentId: string;
			visible: boolean;
			autofocus: boolean;
			continueSessionId: string;
			agentConfig: AgentJsonConfig | null;
			attachmentCapabilities: ProviderAttachmentCapabilities;
			acceptedMimeTypes: string;
			beforeSend: NonNullable<InstanceType<typeof AgentChatPanel>['$props']['beforeSend']>;
			backgroundJobsActive: boolean;
			scheduleTestDisabledReason: string;
			scheduleTestValidationIssues: AgentConfigValidationIssue[];
			increaseBudget: (payload: {
				field: 'monthlyBudgetUsd' | 'sessionCostCapUsd';
				amount: number;
			}) => Promise<boolean>;
			channel: AgentChatChannel;
			centerEmptyState: boolean;
			animateComposerMove: boolean;
			newSession: boolean;
			clientContext: (message: { text: string }) => Record<string, unknown> | undefined;
			placeholder: string;
			placeholderPreview: Readonly<Ref<string | undefined>>;
			showAttachButton: boolean;
			interactionExtensions: readonly AgentsChatInteractionExtension[];
			disabled: boolean;
			chatMode: 'test' | 'live';
			inputDraft: string;
		}> = {},
		attachTo?: HTMLElement,
		slots?: Record<string, string | ((props: Record<string, unknown>) => unknown)>,
	) {
		const router = createRouter({
			history: createMemoryHistory(),
			routes: [
				{ path: '/', component: { template: '<div />' } },
				{
					path: '/projects/:projectId/agents/:agentId/sessions/:threadId',
					name: AGENT_SESSION_DETAIL_VIEW,
					component: { template: '<div />' },
				},
			],
		});
		return mount(AgentChatPanel, {
			attachTo,
			slots,
			global: { plugins: [router, i18nInstance] },
			props: {
				projectId: 'p1',
				agentId: 'a1',
				agentConfig: defaultAgentConfig,
				agentStatus: 'draft',
				connectedTriggers: [],
				...overrides,
			},
		});
	}

	it.each([true, false])(
		'focuses only the visible Assistant composer (visible: %s)',
		async (visible) => {
			const wrapper = mountPanel({ autofocus: true, visible });
			await flushPromises();
			expect(focusInputMock).toHaveBeenCalledTimes(visible ? 1 : 0);
			await wrapper.setProps({ visible: true });
			await flushPromises();
			expect(focusInputMock).toHaveBeenCalled();
		},
	);

	it.each(['visible', 'autofocus'] as const)(
		'focuses the Assistant on page load and when %s is enabled',
		async (prop) => {
			const outside = document.createElement('input');
			document.body.append(outside);
			outside.focus();
			const wrapper = mountPanel({ autofocus: true }, document.body);
			try {
				await flushPromises();
				expect(document.activeElement).toBe(wrapper.get('textarea').element);
				await wrapper.setProps({ [prop]: false });
				outside.focus();
				await wrapper.setProps({ [prop]: true });
				await flushPromises();
				expect(document.activeElement).toBe(wrapper.get('textarea').element);
			} finally {
				wrapper.unmount();
				outside.remove();
			}
		},
	);

	it('reports draft changes without putting placeholder prompts in the draft', async () => {
		const wrapper = mountPanel({ placeholder: 'Build a news agent' });
		expect(wrapper.emitted('content-change')).toEqual([[false]]);
		const input = wrapper.findComponent({ name: 'ChatInputBase' });
		input.vm.$emit('update:modelValue', 'My draft');
		await nextTick();
		expect(wrapper.emitted('content-change')).toEqual([[false], [true]]);
		await wrapper.setProps({ placeholder: 'Build another agent' });
		expect(input.props('modelValue')).toBe('My draft');
		input.vm.$emit('update:modelValue', '');
		await nextTick();
		expect(wrapper.emitted('content-change')).toEqual([[false], [true], [false]]);
	});

	it('submits a message when Web Crypto is unavailable', async () => {
		const actual = await vi.importActual<typeof import('../composables/agentTelemetry.utils')>(
			'../composables/agentTelemetry.utils',
		);
		vi.mocked(buildAgentConfigFingerprint).mockImplementationOnce(
			actual.buildAgentConfigFingerprint,
		);
		vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
		try {
			sendMessageMock.mockResolvedValueOnce('sent');
			const wrapper = mountPanel();
			const input = wrapper.findComponent({ name: 'ChatInputBase' });
			input.vm.$emit('update:modelValue', 'Hello');
			await nextTick();
			input.vm.$emit('submit');
			await flushPromises();

			expect(sendMessageMock).toHaveBeenCalledExactlyOnceWith(
				'Hello',
				undefined,
				expect.any(Function),
				undefined,
				undefined,
			);
			sendMessageMock.mock.lastCall?.[2]?.();
			await nextTick();
			expect(input.props('modelValue')).toBe('');
			expect(trackSubmittedMessageMock).toHaveBeenCalledWith({
				agentId: 'a1',
				status: 'draft',
				agentConfig: {
					skills: [],
					tasks: [],
					triggers: [],
					memory: null,
					config_version: expect.stringMatching(/^[0-9a-f]{16}$/),
				},
			});
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('tells the after-reply slot of a complete reply that a later reply streams', async () => {
		messagesMock.value = [
			{ id: 'user-1', role: 'user', content: 'Post the update', status: 'success' },
			{ id: 'reply-1', role: 'assistant', content: 'Posted', status: 'success' },
		];
		const wrapper = mountPanel({}, undefined, {
			'after-reply': (slotProps) =>
				h('div', {
					'data-testid': 'after-reply',
					'data-group-id': String(slotProps.groupId),
					'data-streaming': String(slotProps.streaming),
				}),
		});
		await flushPromises();
		const slot = () => wrapper.get('[data-testid="after-reply"]');
		expect(slot().attributes('data-group-id')).toBe('reply-1');
		expect(slot().attributes('data-streaming')).toBe('false');

		isStreamingMock.value = true;
		await nextTick();
		expect(slot().attributes('data-streaming')).toBe('true');

		isStreamingMock.value = false;
		await nextTick();
		expect(slot().attributes('data-streaming')).toBe('false');
	});

	it.each(['dock', 'standalone test chat page'] as const)(
		'tells the after-reply slot of a complete reply that a send waits to start, in the %s',
		async (host) => {
			messagesMock.value = [
				{ id: 'user-1', role: 'user', content: 'Post the update', status: 'success' },
				{ id: 'reply-1', role: 'assistant', content: 'Posted', status: 'success' },
			];
			// The host holds the send while it saves the agent. Then the request goes to the server.
			const save = createDeferredPromise<void>();
			sendMessageMock.mockImplementation(async () => {
				isSubmittingMock.value = true;
				return await new Promise(() => {});
			});
			const props = {
				initialized: true,
				projectId: 'p1',
				agentId: 'a1',
				agent: null,
				localConfig: defaultAgentConfig,
				connectedTriggers: [],
				effectiveSessionId: 'session-1',
				beforeSend: async () => await save.promise,
			};
			const slots = {
				'after-reply': (slotProps: Record<string, unknown>) =>
					h('div', {
						'data-testid': 'after-reply',
						'data-streaming': String(slotProps.streaming),
					}),
			};
			const router = createRouter({
				history: createMemoryHistory(),
				routes: [{ path: '/', component: { template: '<div />' } }],
			});
			const wrapper =
				host === 'dock'
					? mount(AgentTestDock, {
							global: { plugins: [i18nInstance] },
							props: {
								...props,
								isOpen: true,
								sessionTitle: 'Session',
								sessionOptions: [],
								hasSession: true,
							},
							slots,
						})
					: mount(AgentTestChatPage, { global: { plugins: [router, i18nInstance] }, props, slots });
			await flushPromises();
			const slot = () => wrapper.get('[data-testid="after-reply"]');
			expect(slot().attributes('data-streaming')).toBe('false');

			const composer = wrapper.getComponent({ name: 'ChatInputBase' });
			composer.vm.$emit('update:modelValue', 'Post it again');
			await nextTick();
			composer.vm.$emit('submit');
			await flushPromises();
			expect(sendMessageMock).not.toHaveBeenCalled();
			expect(slot().attributes('data-streaming')).toBe('true');

			save.resolve();
			await flushPromises();
			expect(sendMessageMock).toHaveBeenCalledOnce();
			expect(slot().attributes('data-streaming')).toBe('true');

			isSubmittingMock.value = false;
			await nextTick();
			expect(slot().attributes('data-streaming')).toBe('false');
			wrapper.unmount();
		},
	);

	describe('resend after an error', () => {
		const failedMessages = (attachments?: ChatMessage['attachments']): ChatMessage[] => [
			{ id: 'user', role: 'user', content: 'Find the invoice', attachments },
			{
				id: 'error',
				role: 'assistant',
				content: 'The model finished without returning an answer. Try again or use another model.',
				status: 'error',
			},
		];
		const chatModeCases: Array<{ chatMode: 'test' | 'live'; testRun: boolean }> = [
			{ chatMode: 'test', testRun: true },
			{ chatMode: 'live', testRun: false },
		];
		it.each(chatModeCases)(
			'tells the message list whether the chat is a test run ($chatMode)',
			async (input) => {
				messagesMock.value = failedMessages([]);
				const wrapper = mountPanel({ chatMode: input.chatMode });
				await flushPromises();
				expect(wrapper.findComponent({ name: 'AgentChatMessageList' }).props('testRun')).toBe(
					input.testRun,
				);
				wrapper.unmount();
			},
		);

		it('sends the original text and attachment through the normal send action', async () => {
			const beforeSend = vi.fn();
			const file = new File(['invoice'], 'invoice.txt', { type: 'text/plain' });
			messagesMock.value = failedMessages([{ file, fileName: file.name, mimeType: file.type }]);
			const wrapper = mountPanel({ beforeSend });
			await flushPromises();
			const list = wrapper.findComponent({ name: 'AgentChatMessageList' });
			expect(list.props('retryMessageId')).toBe('user');
			list.vm.$emit('retry', 'user');
			await flushPromises();
			expect(beforeSend).toHaveBeenCalledOnce();
			expect(sendMessageMock).toHaveBeenCalledWith(
				'Find the invoice',
				[file],
				expect.any(Function),
				undefined,
				undefined,
			);
			expect(messagesMock.value.at(-1)?.status).toBe('error');
			wrapper.unmount();
		});

		it.each([false, true])(
			'resends from the preview page with attachments: %s',
			async (withFile) => {
				const file = new File(['invoice'], 'invoice.txt', { type: 'text/plain' });
				messagesMock.value = failedMessages(
					withFile ? [{ file, fileName: file.name, mimeType: file.type }] : undefined,
				);
				const router = createRouter({
					history: createMemoryHistory(),
					routes: [{ path: '/', component: { template: '<div />' } }],
				});
				const wrapper = mount(AgentTestChatPage, {
					global: { plugins: [router, i18nInstance] },
					props: {
						initialized: true,
						projectId: 'p1',
						agentId: 'a1',
						agent: null,
						localConfig: defaultAgentConfig,
						connectedTriggers: [],
						effectiveSessionId: 'thread-1',
					},
				});
				await flushPromises();
				wrapper.findComponent({ name: 'AgentChatMessageList' }).vm.$emit('retry', 'user');
				await flushPromises();
				expect(sendMessageMock).toHaveBeenCalledWith(
					'Find the invoice',
					withFile ? [file] : undefined,
					expect.any(Function),
					undefined,
					undefined,
				);
				wrapper.unmount();
			},
		);

		it.each(['draft', 'active', 'queue', 'budget'] as const)(
			'does not resend with %s work',
			async (state) => {
				messagesMock.value = failedMessages();
				const wrapper = mountPanel();
				await flushPromises();
				if (state === 'draft')
					wrapper
						.findComponent({ name: 'ChatInputBase' })
						.vm.$emit('update:modelValue', 'New draft');
				if (state === 'active') isStreamingMock.value = true;
				if (state === 'queue')
					queuedMessagesMock.value = [
						{
							id: 'q',
							message: 'Next message',
							attachments: [],
							steeringExecutionId: null,
							createdAt: new Date().toISOString(),
						},
					];
				if (state === 'budget')
					messagesMock.value[1].budgetNotices = [{ id: 'cap', code: 'budget.session' }];
				await nextTick();
				const list = wrapper.findComponent({ name: 'AgentChatMessageList' });
				expect(list.props('retryDisabled')).toBe(true);
				list.vm.$emit('retry', 'user');
				await flushPromises();
				expect(sendMessageMock).not.toHaveBeenCalled();
				wrapper.unmount();
			},
		);

		it('cancels resend if a turn starts while the attachment loads', async () => {
			messagesMock.value = failedMessages([
				{ fileId: 'stored', fileName: 'invoice.txt', mimeType: 'text/plain' },
			]);
			const download = createDeferredPromise<Response>();
			const fetchSpy = vi.spyOn(globalThis, 'fetch').mockReturnValue(download.promise);
			const wrapper = mountPanel();
			await flushPromises();
			const list = wrapper.findComponent({ name: 'AgentChatMessageList' });
			list.vm.$emit('retry', 'user');
			list.vm.$emit('retry', 'user');
			expect(fetchSpy).toHaveBeenCalledOnce();
			isStreamingMock.value = true;
			download.resolve(new Response('invoice'));
			await flushPromises();
			expect(sendMessageMock).not.toHaveBeenCalled();
			expect(wrapper.findComponent({ name: 'ChatInputBase' }).props('modelValue')).toBe('');
			fetchSpy.mockRestore();
			wrapper.unmount();
		});

		it('keeps the failed message when an attachment download fails', async () => {
			messagesMock.value = failedMessages([
				{ fileId: 'stored', fileName: 'invoice.txt', mimeType: 'text/plain' },
			]);
			const fetchSpy = vi
				.spyOn(globalThis, 'fetch')
				.mockResolvedValue(new Response(null, { status: 404 }));
			const wrapper = mountPanel();
			await flushPromises();
			wrapper.findComponent({ name: 'AgentChatMessageList' }).vm.$emit('retry', 'user');
			await flushPromises();
			expect(sendMessageMock).not.toHaveBeenCalled();
			expect(showErrorMock).toHaveBeenCalledWith(expect.any(Error), 'agents.chat.retry.error');
			expect(wrapper.findComponent({ name: 'ChatInputBase' }).props('modelValue')).toBe('');
			fetchSpy.mockRestore();
			wrapper.unmount();
		});

		it('does not offer resend for an earlier failed turn after a newer message', async () => {
			messagesMock.value = [
				...failedMessages(),
				{ id: 'new', role: 'user', content: 'New request' },
			];
			const wrapper = mountPanel();
			await flushPromises();
			expect(
				wrapper.findComponent({ name: 'AgentChatMessageList' }).props('retryMessageId'),
			).toBeUndefined();
			wrapper.unmount();
		});

		it('offers resend for the current stream-stall error', async () => {
			messagesMock.value = failedMessages();
			messagesMock.value[1].content =
				'The model stream stalled: no data received for 90 seconds. This is usually a transient connection issue — please try again.';
			const wrapper = mountPanel();
			await flushPromises();
			expect(wrapper.findComponent({ name: 'AgentChatMessageList' }).props('retryMessageId')).toBe(
				'user',
			);
			wrapper.unmount();
		});

		it.each([
			'Invalid API key. Check the credential and try again.',
			'The model reached its output token limit before it returned an answer. Reduce the request scope or use another model.',
			'Unknown error',
		])('does not offer or submit a retry for %s', async (content) => {
			messagesMock.value = failedMessages();
			messagesMock.value[1].content = content;
			const wrapper = mountPanel();
			await flushPromises();
			const list = wrapper.findComponent({ name: 'AgentChatMessageList' });
			expect(list.props('retryMessageId')).toBeUndefined();
			list.vm.$emit('retry', 'user');
			await flushPromises();
			expect(sendMessageMock).not.toHaveBeenCalled();
			wrapper.unmount();
		});
	});

	it('reports the first user message, for a title before the thread has one', async () => {
		messagesMock.value = [
			{ id: 'm1', role: 'assistant', content: 'Hi' } as ChatMessage,
			{ id: 'm2', role: 'user', content: 'Review my draft' } as ChatMessage,
		];
		const wrapper = mountPanel();
		await flushPromises();

		expect(wrapper.emitted('first-user-message')?.at(-1)).toEqual(['Review my draft']);
		wrapper.unmount();
	});

	describe('interactionExtensions', () => {
		beforeEach(() => {
			messagesMock.value = [{ id: 'm1', role: 'assistant', content: 'Hi' } as ChatMessage];
		});

		it('passes the extensions to the stream and to the cards of the message list', () => {
			const wrapper = mountPanel({ interactionExtensions: testInteractionExtensions });

			expect(streamInteractionExtensions).toEqual(testInteractionExtensions);
			expect(
				wrapper.get('[data-testid="message-list-stub"]').attributes('data-extension-keys'),
			).toBe(TEST_EXTENSION_KEY);
			wrapper.unmount();
		});

		it('uses no extensions by default', () => {
			const wrapper = mountPanel();

			expect(streamInteractionExtensions).toEqual([]);
			expect(
				wrapper.get('[data-testid="message-list-stub"]').attributes('data-extension-keys'),
			).toBe('');
			wrapper.unmount();
		});

		function openExtensionMessage(): ChatMessage {
			return {
				id: 'assistant-1',
				role: 'assistant',
				content: '',
				status: 'awaitingUser',
				interactive: {
					toolName: INTERACTION_EXTENSION_TOOL_NAME,
					extensionKey: TEST_EXTENSION_KEY,
					toolCallId: 'tc-ext',
					runId: 'run-ext',
					input: { question: 'Continue?', tool: 'ask_host' },
				},
			};
		}

		describe('open card in place of the composer', () => {
			const dockedToolCallId = (wrapper: ReturnType<typeof mountPanel>) =>
				wrapper.findComponent({ name: 'AgentChatMessageList' }).props('dockedToolCallId');

			it('shows the open card in place of the composer, then restores the draft', async () => {
				const wrapper = mountPanel(
					{ interactionExtensions: testInteractionExtensions },
					document.body,
				);
				try {
					wrapper.findComponent({ name: 'ChatInputBase' }).vm.$emit('update:modelValue', 'Draft');
					messagesMock.value = [openExtensionMessage()];
					await flushPromises();

					const docked = wrapper.get('[data-testid="agent-chat-approvals"]');
					expect(docked.find('[data-testid="test-card"]').exists()).toBe(true);
					expect(wrapper.findComponent({ name: 'ChatInputBase' }).exists()).toBe(false);
					expect(dockedToolCallId(wrapper)).toBe('tc-ext');

					(wrapper.vm as unknown as FocusVm).focusOpenInteraction();
					const answer = docked.get('[data-testid="test-card-answer"]');
					expect(document.activeElement).toBe(answer.element);

					await answer.trigger('click');
					expect(resumeMock).toHaveBeenCalledExactlyOnceWith(
						{ runId: 'run-ext', toolCallId: 'tc-ext', resumeData: { answer: 'yes' } },
						undefined,
					);

					messagesMock.value[0].interactive!.resolvedAt = 1;
					await flushPromises();
					const composer = wrapper.findComponent({ name: 'ChatInputBase' });
					expect(wrapper.find('[data-testid="agent-chat-approvals"]').exists()).toBe(false);
					expect(composer.props('modelValue')).toBe('Draft');
					expect(document.activeElement).toBe(composer.get('textarea').element);
					expect(dockedToolCallId(wrapper)).toBeUndefined();
				} finally {
					wrapper.unmount();
				}
			});

			it('keeps the composer for a card without a run to resume', async () => {
				const message = openExtensionMessage();
				message.interactive = { ...message.interactive!, runId: undefined };
				messagesMock.value = [message];
				const wrapper = mountPanel({ interactionExtensions: testInteractionExtensions });
				await flushPromises();

				expect(wrapper.find('[data-testid="agent-chat-approvals"]').exists()).toBe(false);
				expect(wrapper.findComponent({ name: 'ChatInputBase' }).exists()).toBe(true);
				expect(dockedToolCallId(wrapper)).toBeUndefined();
				wrapper.unmount();
			});
		});
	});

	describe('centerEmptyState', () => {
		const isCentered = (wrapper: ReturnType<typeof mountPanel>) =>
			wrapper
				.get('aside')
				.classes()
				.some((c) => c.includes('centeredEmpty'));

		it('centers an empty new chat, which already carries a minted session id', () => {
			expect(
				isCentered(
					mountPanel({ centerEmptyState: true, newSession: true, continueSessionId: 'minted' }),
				),
			).toBe(true);
		});

		it('stops centering once the chat has messages', () => {
			messagesMock.value = [{ id: 'm1', role: 'user', content: 'hi' } as ChatMessage];
			expect(isCentered(mountPanel({ centerEmptyState: true, newSession: true }))).toBe(false);
		});

		it('keeps the centered empty state while a new chat loads its history', () => {
			// The history load counts as a recovering run.
			isLoadingHistoryMock.value = true;
			isStreamingMock.value = true;
			const wrapper = mountPanel({ centerEmptyState: true, newSession: true });

			expect(isCentered(wrapper)).toBe(true);
			expect(wrapper.find('[data-testid="empty-state-stub"]').exists()).toBe(true);
		});

		it.each([true, false])(
			'keeps focus on the composer when the first send moves it to the bottom (animated: %s)',
			async (animateComposerMove) => {
				sendMessageMock.mockReturnValue(new Promise(() => {}));
				const wrapper = mountPanel(
					{ centerEmptyState: true, animateComposerMove, newSession: true },
					document.body,
				);
				try {
					wrapper.get('textarea').element.focus();

					(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('hello agent');
					await flushPromises();

					expect(isCentered(wrapper)).toBe(false);
					expect(document.activeElement).toBe(wrapper.get('textarea').element);
				} finally {
					wrapper.unmount();
				}
			},
		);

		it('hides the empty state while the history loads in other hosts', () => {
			isLoadingHistoryMock.value = true;
			isStreamingMock.value = true;
			const wrapper = mountPanel({ newSession: true });

			expect(wrapper.find('[data-testid="empty-state-stub"]').exists()).toBe(false);
		});

		describe('first message preview', () => {
			const messageList = (wrapper: ReturnType<typeof mountPanel>) =>
				wrapper.findComponent({ name: 'AgentChatMessageList' });

			it('shows the first message right away, with the waiting indicator, until the run starts', async () => {
				sendMessageMock.mockReturnValue(new Promise(() => {}));
				const wrapper = mountPanel({ centerEmptyState: true, newSession: true });

				(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('hello agent');
				await flushPromises();

				expect(isCentered(wrapper)).toBe(false);
				expect(wrapper.find('[data-testid="empty-state-stub"]').exists()).toBe(false);
				expect(messageList(wrapper).props('messages')).toEqual([
					expect.objectContaining({ role: 'user', content: 'hello agent' }),
				]);
				expect(messageList(wrapper).props('messagingState')).toBe('waitingFirstChunk');
				wrapper.unmount();
			});

			it('shows it already while history loads, for a handed-off message', async () => {
				isLoadingHistoryMock.value = true;
				const wrapper = mountPanel({ centerEmptyState: true, newSession: true });

				(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('hello agent');
				await flushPromises();

				expect(sendMessageMock).not.toHaveBeenCalled();
				expect(messageList(wrapper).props('messages')).toEqual([
					expect.objectContaining({ content: 'hello agent' }),
				]);
				wrapper.unmount();
			});

			it('does not repeat the previewed message as a pending composer row', async () => {
				sendMessageMock.mockReturnValue(new Promise(() => {}));
				const wrapper = mountPanel({ centerEmptyState: true, newSession: true });
				(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('hello agent');
				await flushPromises();
				// The server queues the previewed message as item '1'.
				sendMessageMock.mock.lastCall?.[2]?.('1');
				queuedMessagesMock.value = [
					{
						id: '1',
						steeringExecutionId: null,
						message: 'hello agent',
						createdAt: new Date().toISOString(),
					},
				];
				await flushPromises();

				expect(wrapper.text()).not.toContain('hello agent');
				wrapper.unmount();
			});

			it('hides only the queued copy of the previewed message, keeping a second queued message visible', async () => {
				sendMessageMock.mockReturnValue(new Promise(() => {}));
				const wrapper = mountPanel({ centerEmptyState: true, newSession: true });
				(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('hello agent');
				await flushPromises();
				// The server queues the previewed message as item '1'.
				sendMessageMock.mock.lastCall?.[2]?.('1');
				queuedMessagesMock.value = [
					{
						id: '1',
						steeringExecutionId: null,
						message: 'hello agent',
						createdAt: new Date().toISOString(),
					},
					{
						id: '2',
						steeringExecutionId: null,
						message: 'second message',
						createdAt: new Date().toISOString(),
					},
				];
				await flushPromises();

				const rows = wrapper.findAll('[data-testid="chat-queued-message"]');
				expect(rows).toHaveLength(1);
				expect(rows[0].text()).toContain('second message');
				wrapper.unmount();
			});

			it('blocks reordering while the preview hides a queued message', async () => {
				sendMessageMock.mockReturnValue(new Promise(() => {}));
				const wrapper = mountPanel({ centerEmptyState: true, newSession: true });
				(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('hello agent');
				await flushPromises();
				sendMessageMock.mock.lastCall?.[2]?.('1');
				queuedMessagesMock.value = ['1', '2', '3'].map((id) => ({
					id,
					steeringExecutionId: null,
					message: id === '1' ? 'hello agent' : `message ${id}`,
					createdAt: new Date().toISOString(),
				}));
				await flushPromises();

				// The hidden item would be missing from the reorder's expected ids.
				const handles = wrapper.findAll('[data-testid="chat-queue-drag-handle"]');
				expect(handles).toHaveLength(2);
				for (const handle of handles) {
					expect(handle.attributes('disabled')).toBeDefined();
				}
				wrapper.unmount();
			});

			it('does not edit the hidden previewed message with Alt+ArrowUp', async () => {
				sendMessageMock.mockReturnValue(new Promise(() => {}));
				const wrapper = mountPanel({ centerEmptyState: true, newSession: true });
				(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('hello agent');
				await flushPromises();
				sendMessageMock.mock.lastCall?.[2]?.('1');
				queuedMessagesMock.value = [
					{
						id: '1',
						steeringExecutionId: null,
						message: 'hello agent',
						createdAt: new Date().toISOString(),
					},
				];
				await flushPromises();

				await wrapper.get('textarea').trigger('keydown', { key: 'ArrowUp', altKey: true });
				await flushPromises();

				expect(removeQueuedMessageMock).not.toHaveBeenCalled();
				expect(wrapper.findComponent({ name: 'ChatInputBase' }).props('modelValue')).toBe('');
				wrapper.unmount();
			});

			it('edits the last visible queued message with Alt+ArrowUp while previewing the first message', async () => {
				sendMessageMock.mockReturnValue(new Promise(() => {}));
				const wrapper = mountPanel({ centerEmptyState: true, newSession: true });
				(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('hello agent');
				await flushPromises();
				sendMessageMock.mock.lastCall?.[2]?.('1');
				queuedMessagesMock.value = [
					{
						id: '2',
						steeringExecutionId: null,
						message: 'second message',
						createdAt: new Date().toISOString(),
					},
					{
						id: '1',
						steeringExecutionId: null,
						message: 'hello agent',
						createdAt: new Date().toISOString(),
					},
				];
				await flushPromises();

				await wrapper.get('textarea').trigger('keydown', { key: 'ArrowUp', altKey: true });
				await flushPromises();

				expect(removeQueuedMessageMock).toHaveBeenCalledExactlyOnceWith('2');
				expect(wrapper.findComponent({ name: 'ChatInputBase' }).props('modelValue')).toBe(
					'second message',
				);
				wrapper.unmount();
			});

			it('keeps the first message as the preview bubble when a second send arrives before the first run starts', async () => {
				const firstSend = createDeferredPromise<'sent' | 'busy'>();
				sendMessageMock.mockReturnValueOnce(firstSend.promise);
				sendMessageMock.mockReturnValueOnce(new Promise(() => {}));
				const wrapper = mountPanel({ centerEmptyState: true, newSession: true });

				(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('message one');
				await flushPromises();
				expect(messageList(wrapper).props('messages')).toEqual([
					expect.objectContaining({ content: 'message one' }),
				]);

				// A second send lands in the gap before the first run has started.
				const input = wrapper.findComponent({ name: 'ChatInputBase' });
				await input.vm.$emit('update:modelValue', 'message two');
				await input.vm.$emit('submit');
				await flushPromises();

				expect(messageList(wrapper).props('messages')).toEqual([
					expect.objectContaining({ content: 'message one' }),
				]);
				wrapper.unmount();
			});

			it('does not clear the first message preview when a second, unaccepted send comes back busy', async () => {
				const firstSend = createDeferredPromise<'sent' | 'busy'>();
				const secondSend = createDeferredPromise<'sent' | 'busy'>();
				sendMessageMock.mockReturnValueOnce(firstSend.promise);
				sendMessageMock.mockReturnValueOnce(secondSend.promise);
				const wrapper = mountPanel({ centerEmptyState: true, newSession: true });

				(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('message one');
				await flushPromises();

				const input = wrapper.findComponent({ name: 'ChatInputBase' });
				await input.vm.$emit('update:modelValue', 'message two');
				await input.vm.$emit('submit');
				await flushPromises();

				secondSend.resolve('busy');
				await flushPromises();

				expect(messageList(wrapper).props('messages')).toEqual([
					expect.objectContaining({ content: 'message one' }),
				]);
				wrapper.unmount();
			});

			it('gives way to the real messages once they arrive', async () => {
				sendMessageMock.mockReturnValue(new Promise(() => {}));
				const wrapper = mountPanel({ centerEmptyState: true, newSession: true });
				(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('hello agent');
				await flushPromises();

				const real = [{ id: 'm1', role: 'user', content: 'hello agent' } as ChatMessage];
				messagesMock.value = real;
				await flushPromises();
				messagesMock.value = [];
				await flushPromises();

				expect(messageList(wrapper).exists()).toBe(false);
				wrapper.unmount();
			});

			it('drops the preview when the send comes back busy', async () => {
				sendMessageMock.mockResolvedValue('busy');
				const wrapper = mountPanel({ centerEmptyState: true, newSession: true });

				(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('hello agent');
				await flushPromises();

				expect(messageList(wrapper).exists()).toBe(false);
				wrapper.unmount();
			});

			it('drops the preview when the send ends without being accepted', async () => {
				sendMessageMock.mockResolvedValue('sent');
				const wrapper = mountPanel({ centerEmptyState: true, newSession: true });

				(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('hello agent');
				await flushPromises();

				expect(messageList(wrapper).exists()).toBe(false);
				wrapper.unmount();
			});

			it('keeps the preview once the send is accepted, until the run adds the messages', async () => {
				sendMessageMock.mockImplementation(
					async (_text: string, _files: File[] | undefined, onAccepted: () => void) => {
						onAccepted();
						return 'sent';
					},
				);
				const wrapper = mountPanel({ centerEmptyState: true, newSession: true });

				(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('hello agent');
				await flushPromises();

				expect(messageList(wrapper).props('messages')).toEqual([
					expect.objectContaining({ content: 'hello agent' }),
				]);
				wrapper.unmount();
			});

			it('does not preview outside the n8n Chat entry page', async () => {
				sendMessageMock.mockReturnValue(new Promise(() => {}));
				const wrapper = mountPanel();

				(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('hello agent');
				await flushPromises();

				expect(messageList(wrapper).exists()).toBe(false);
				wrapper.unmount();
			});

			it('ignores a stale, unaccepted send after the target has moved on to a newer hand-off', async () => {
				const firstSend = createDeferredPromise<'sent' | 'busy'>();
				sendMessageMock.mockReturnValueOnce(firstSend.promise);
				const wrapper = mountPanel({
					centerEmptyState: true,
					newSession: true,
					continueSessionId: 's1',
				});

				(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('hello agent');
				await flushPromises();
				expect(messageList(wrapper).props('messages')).toEqual([
					expect.objectContaining({ content: 'hello agent' }),
				]);

				// Reused for a different session before the stale first send settles.
				await wrapper.setProps({ continueSessionId: 's2' });
				sendMessageMock.mockReturnValueOnce(new Promise(() => {}));
				(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('hello again');
				await flushPromises();
				expect(messageList(wrapper).props('messages')).toEqual([
					expect.objectContaining({ content: 'hello again' }),
				]);

				// The first send's response arrives late, never accepted.
				firstSend.resolve('sent');
				await flushPromises();

				expect(messageList(wrapper).props('messages')).toEqual([
					expect.objectContaining({ content: 'hello again' }),
				]);
				wrapper.unmount();
			});
		});

		it('does not center a continued thread or without the prop', () => {
			expect(isCentered(mountPanel({ centerEmptyState: true, continueSessionId: 's1' }))).toBe(
				false,
			);
			expect(isCentered(mountPanel())).toBe(false);
		});
	});

	it('drops only a blocked hand-off own files when its target is abandoned, keeping user picks', async () => {
		isLoadingHistoryMock.value = true;
		const wrapper = mountPanel({ continueSessionId: 's1' });
		const handOffFile = new File(['a'], 'hand-off.png', { type: 'image/png' });

		(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('hello agent', [handOffFile]);
		await flushPromises();
		expect(sendMessageMock).not.toHaveBeenCalled();

		// Reused for a different session — the blocked hand-off is abandoned.
		await wrapper.setProps({ continueSessionId: 's2' });
		isLoadingHistoryMock.value = false;

		const input = wrapper.findComponent({ name: 'ChatInputBase' });
		const userFile = new File(['b'], 'user-picked.png', { type: 'image/png' });
		input.vm.$emit('files-selected', [userFile]);
		input.vm.$emit('update:modelValue', 'new message');
		input.vm.$emit('submit');
		await flushPromises();

		expect(sendMessageMock).toHaveBeenCalledWith(
			'new message',
			[userFile],
			expect.any(Function),
			undefined,
			undefined,
		);
		wrapper.unmount();
	});

	it('restores composer focus as soon as Stop hides the plan', async () => {
		backgroundJobsMock.value = [
			{ id: 'job-1', kind: 'subagent', title: 'Research', status: 'running', startedAt: '' },
		];
		const plan = planView();
		messagesMock.value = [publishPlan(plan)];
		const wrapper = mountPanel(
			{ backgroundJobsActive: true, continueSessionId: 't1' },
			document.body,
		);

		try {
			await wrapper.get('[data-testid="agent-chat-plan"] button').trigger('click');
			const button = wrapper.get<HTMLButtonElement>('[data-testid="agent-chat-plan-stop"]');
			button.element.focus();
			stopAllMock.mockImplementationOnce(async () => {
				isStoppingMock.value = true;
				button.element.blur();
			});
			await button.trigger('click');
			await flushPromises();

			expect(document.activeElement).toBe(wrapper.get('textarea').element);

			backgroundJobsMock.value = [];
			planStopState.value = {
				planId: plan.planId,
				status: 'stopped',
				requestedAt: new Date().toISOString(),
				failures: [],
				plan: null,
			};
			isStoppingMock.value = false;
			await flushPromises();

			expect(document.activeElement).toBe(wrapper.get('textarea').element);
		} finally {
			wrapper.unmount();
		}
	});

	it('keeps two pending messages in the composer below background tasks and removes them without adding conversation bubbles', async () => {
		queuedMessagesMock.value = [
			{
				id: '1',
				steeringExecutionId: null,
				message: 'Next message',
				createdAt: new Date().toISOString(),
			},
			{
				id: '2',
				steeringExecutionId: null,
				message: '',
				createdAt: new Date().toISOString(),
				attachments: [
					{ id: 'file-1', fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: 5 },
				],
			},
		];
		backgroundJobsMock.value = [
			{
				id: 'job-1',
				kind: 'subagent',
				title: 'Research',
				status: 'running',
				startedAt: new Date().toISOString(),
			},
		];
		isStreamingMock.value = true;
		const wrapper = mountPanel({ backgroundJobsActive: true });
		const composer = wrapper.findComponent({ name: 'ChatInputBase' });
		expect(composer.find('[data-testid="chat-message-queue"]').exists()).toBe(true);
		expect(composer.find('[data-testid="agent-background-jobs"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="chat-message-queue"] [aria-expanded]').exists()).toBe(true);
		expect(
			wrapper
				.findAll('[data-testid="chat-queued-message"]')
				.map((row) => row.get('[title]').text()),
		).toEqual(['Next message', '']);
		expect(wrapper.find('[aria-label="notes.txt"]').exists()).toBe(true);
		expect(wrapper.html().indexOf('agent-background-jobs')).toBeLessThan(
			wrapper.html().indexOf('chat-message-queue'),
		);
		expect(messagesMock.value).toEqual([]);
		const removeButtons = wrapper.findAll('[aria-label="generic.delete"]');
		await removeButtons[1].trigger('click');
		expect(removeQueuedMessageMock).toHaveBeenCalledWith('2');
		queuedMessagesMock.value = [];
		await nextTick();
		expect(wrapper.find('[data-testid="chat-message-queue"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-background-jobs"]').exists()).toBe(true);
		wrapper.unmount();
	});

	it('renders pending wakeup timers above the composer with a live countdown and cancel button', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-15T17:00:00.000Z'));
		try {
			pendingWakeupsMock.value = [
				{
					id: 'wakeup-1',
					agentId: 'agent-1',
					projectId: 'project-1',
					threadId: 't1',
					wakeAt: '2026-12-15T17:00:45.000Z',
					reason: 'Check deployment status',
					mode: 'same_session',
					status: 'pending',
					metadata: null,
					firedAt: null,
					cancelledAt: null,
					createdAt: '2026-12-15T16:59:00.000Z',
				},
			];
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });
			await nextTick();

			const card = wrapper.get('[data-testid="agent-wakeup-timers"]');
			expect(card.get('[data-testid="agent-wakeup-timers-countdown"]').text()).toBe('0:45');

			vi.advanceTimersByTime(10_000);
			await nextTick();
			expect(card.get('[data-testid="agent-wakeup-timers-countdown"]').text()).toBe('0:35');

			await card.get('button').trigger('click');
			await nextTick();
			expect(card.text()).toContain('Check deployment status');
			const rowMeta = card.get('li [aria-live="off"]');
			expect(rowMeta.attributes('aria-hidden')).toBeUndefined();
			expect(rowMeta.text()).toBe('0:35');

			await card.get('[data-testid="agent-wakeup-timers-stop"]').trigger('click');
			expect(cancelWakeupsMock).toHaveBeenCalledOnce();
			wrapper.unmount();
		} finally {
			vi.useRealTimers();
		}
	});

	it('restores focus to the composer when the pending wakeup card closes with focus inside it', async () => {
		pendingWakeupsMock.value = [
			{
				id: 'wakeup-1',
				agentId: 'agent-1',
				projectId: 'project-1',
				threadId: 't1',
				wakeAt: '2026-12-15T17:00:45.000Z',
				reason: 'Check deployment status',
				mode: 'same_session',
				status: 'pending',
				metadata: null,
				firedAt: null,
				cancelledAt: null,
				createdAt: '2026-12-15T16:59:00.000Z',
			},
		];
		const container = document.createElement('div');
		document.body.append(container);
		const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' }, container);
		try {
			await nextTick();
			const card = wrapper.get('[data-testid="agent-wakeup-timers"]');
			await card.get('button').trigger('click');
			await nextTick();

			const stopButton = card.get('[data-testid="agent-wakeup-timers-stop"]')
				.element as HTMLElement;
			stopButton.focus();
			expect(document.activeElement).toBe(stopButton);

			pendingWakeupsMock.value = [];
			await nextTick();
			await nextTick();

			expect(document.activeElement).toBe(wrapper.get('textarea').element);
		} finally {
			wrapper.unmount();
			container.remove();
		}
	});

	it('drags messages across the collapsed boundary', async () => {
		const items: AgentChatQueueItem[] = [1, 2, 3, 4].map((id) => ({
			id: String(id),
			message: `Message ${id}`,
			createdAt: '2026-09-24T12:00:00.000Z',
			steeringExecutionId: id === 1 ? 'running' : null,
		}));
		queuedMessagesMock.value = items;
		const container = document.createElement('div');
		document.body.append(container);
		const wrapper = mountPanel({}, container);
		const queue = wrapper.get('[data-testid="chat-message-queue"]');
		const draggable = wrapper.getComponent(Draggable);
		expect(
			queue
				.get('[data-queue-id="1"] [data-testid="chat-queue-drag-handle"]')
				.attributes('disabled'),
		).toBeDefined();
		const saved = createDeferredPromise<void>();
		reorderQueuedMessageMock.mockImplementationOnce(async () => {
			isReorderingQueueMock.value = true;
			await saved.promise;
			queuedMessagesMock.value = [items[0], items[2], items[3], items[1]];
			isReorderingQueueMock.value = false;
		});
		draggable.vm.$emit('start');
		await nextTick();
		expect(queue.get('button[aria-expanded]').attributes('aria-expanded')).toBe('true');
		expect(queue.findAll('li').map((row) => row.attributes('data-queue-id'))).toEqual([
			'1',
			'2',
			'3',
			'4',
		]);
		draggable.vm.$emit('end', { oldIndex: 1, newIndex: 3 });
		await nextTick();
		expect(reorderQueuedMessageMock).toHaveBeenCalledWith('2', '4', ['2', '3', '4']);
		for (const button of queue.findAll('[data-testid="chat-queue-drag-handle"]')) {
			expect(button.attributes('disabled')).toBeDefined();
		}
		expect(queue.findAll('li').map((row) => row.attributes('data-queue-id'))).toEqual([
			'1',
			'3',
			'4',
			'2',
		]);
		saved.resolve();
		await flushPromises();
		const handle = queue.get('[data-queue-id="2"] [data-testid="chat-queue-drag-handle"]');
		expect(document.activeElement).not.toBe(handle.element);
		expect(reorderQueuedMessageMock).toHaveBeenCalledTimes(1);
		expect(stopGeneratingMock).not.toHaveBeenCalled();
		wrapper.unmount();
		container.remove();
	});

	it('uses the order at drag start and restores the refreshed queue after the reorder settles', async () => {
		const items = [1, 2, 3].map((id) => ({
			id: String(id),
			message: `Message ${id}`,
			createdAt: '2026-09-24T12:00:00.000Z',
			steeringExecutionId: null,
		}));
		queuedMessagesMock.value = items;
		const wrapper = mountPanel();
		const draggable = wrapper.getComponent(Draggable);
		draggable.vm.$emit('start');
		queuedMessagesMock.value = items.slice(1);
		await nextTick();
		draggable.vm.$emit('end', { oldIndex: 0, newIndex: 2 });
		await flushPromises();
		expect(reorderQueuedMessageMock).toHaveBeenCalledWith('1', '3', ['1', '2', '3']);
		expect(
			wrapper.findAll('[data-queue-id]').map((row) => row.attributes('data-queue-id')),
		).toEqual(['2', '3']);
		wrapper.unmount();
	});

	it('renders the attach button in the composer footer when the model accepts attachments', () => {
		const wrapper = mountPanel();

		expect(wrapper.find('[data-test-id="chat-input-attach-button"]').exists()).toBe(true);
	});

	it('hides the built-in composer attach button in favor of its own footer button', () => {
		const wrapper = mountPanel();

		expect(wrapper.findComponent({ name: 'ChatInputBase' }).props('showAttachButton')).toBe(false);
	});

	it('accepts data files when the model accepts no attachments', () => {
		const wrapper = mountPanel({
			agentConfig: { ...defaultAgentConfig, model: 'unknown-provider/model' },
		});

		expect(wrapper.find('[data-test-id="chat-input-attach-button"]').exists()).toBe(true);
		expect(wrapper.findComponent({ name: 'ChatInputBase' }).props('acceptedMimeTypes')).toBe(
			AGENT_CHAT_DATA_ATTACHMENT_ACCEPT,
		);
	});

	it('moves a queued message to the composer after removal and sends it through the normal path', async () => {
		queuedMessagesMock.value = [
			{
				id: '1',
				steeringExecutionId: null,
				message: 'original',
				createdAt: new Date().toISOString(),
			},
		];
		removeQueuedMessageMock.mockImplementationOnce(async () => {
			queuedMessagesMock.value = [];
			return 'removed';
		});
		const wrapper = mountPanel();
		const composer = wrapper.findComponent({ name: 'ChatInputBase' });
		await wrapper.get('[aria-label="generic.edit"]').trigger('click');
		await flushPromises();
		expect(removeQueuedMessageMock).toHaveBeenCalledExactlyOnceWith('1');
		expect(composer.props('modelValue')).toBe('original');
		expect(wrapper.find('[data-testid="chat-queued-message"]').exists()).toBe(false);
		expect(sendMessageMock).not.toHaveBeenCalled();
		composer.vm.$emit('update:modelValue', 'updated');
		composer.vm.$emit('submit');
		await flushPromises();
		expect(sendMessageMock).toHaveBeenCalledWith(
			'updated',
			undefined,
			expect.any(Function),
			undefined,
			undefined,
		);
		wrapper.unmount();
	});

	it.each([true, false])(
		'shows the OS shortcut while messages are queued (Mac: %s)',
		async (isMacOs) => {
			isMacOsMock.value = isMacOs;
			const wrapper = mountPanel();
			const composer = wrapper.findComponent({ name: 'ChatInputBase' });
			const defaultPlaceholder = composer.props('placeholder');
			queuedMessagesMock.value = [
				{
					id: '1',
					steeringExecutionId: null,
					message: 'queued',
					createdAt: new Date().toISOString(),
				},
			];
			await nextTick();
			expect(composer.props('placeholder')).toBe(
				isMacOs
					? 'agents.chat.input.placeholder.withQueue.mac'
					: 'agents.chat.input.placeholder.withQueue.other',
			);
			queuedMessagesMock.value = [];
			await nextTick();
			expect(composer.props('placeholder')).toBe(defaultPlaceholder);
			wrapper.unmount();
		},
	);

	it('focuses draft attachments with Up and restores input focus with Escape', async () => {
		const wrapper = mountPanel({}, document.body);
		try {
			const composer = wrapper.findComponent({ name: 'ChatInputBase' });
			composer.vm.$emit('files-selected', [
				new File(['notes'], 'notes.txt', { type: 'text/plain' }),
			]);
			await flushPromises();
			const textbox = wrapper.get('textarea');
			textbox.element.focus();
			await textbox.trigger('keydown', { key: 'ArrowUp' });
			expect(document.activeElement).toBe(wrapper.get('.n8n-attachment').element);
			await wrapper.get('.n8n-attachment').trigger('keydown', { key: 'Escape' });
			expect(document.activeElement).toBe(textbox.element);
			composer.vm.$emit('update:modelValue', 'Draft');
			await flushPromises();
			await textbox.trigger('keydown', { key: 'ArrowUp' });
			expect(document.activeElement).toBe(textbox.element);
		} finally {
			wrapper.unmount();
		}
	});

	it('edits the last queued message with Alt+ArrowUp from the composer', async () => {
		queuedMessagesMock.value = ['first', 'last'].map((message, index) => ({
			id: String(index + 1),
			steeringExecutionId: null,
			message,
			createdAt: new Date().toISOString(),
		}));
		const wrapper = mountPanel();
		await wrapper.get('textarea').trigger('keydown', { key: 'ArrowUp', altKey: true });
		await flushPromises();
		expect(removeQueuedMessageMock).toHaveBeenCalledExactlyOnceWith('2');
		expect(wrapper.findComponent({ name: 'ChatInputBase' }).props('modelValue')).toBe('last');
		wrapper.unmount();
	});

	it.each([
		{ key: 'ArrowUp' },
		{ key: 'ArrowUp', altKey: true, shiftKey: true },
		{ key: 'ArrowUp', altKey: true, ctrlKey: true },
		{ key: 'ArrowUp', altKey: true, metaKey: true },
		{ key: 'ArrowUp', altKey: true, isComposing: true },
		{ key: 'ArrowUp', altKey: true, repeat: true },
		{ key: 'ArrowDown', altKey: true },
	])('ignores other composer key combinations: %j', async (keys) => {
		queuedMessagesMock.value = [
			{
				id: '1',
				steeringExecutionId: null,
				message: 'original',
				createdAt: new Date().toISOString(),
			},
		];
		const wrapper = mountPanel();
		await wrapper.get('textarea').trigger('keydown', keys);
		await flushPromises();
		expect(removeQueuedMessageMock).not.toHaveBeenCalled();
		wrapper.unmount();
	});

	it('does not use the shortcut when the composer has a draft or the last item is busy', async () => {
		const item: AgentChatQueueItem = {
			id: '1',
			steeringExecutionId: null,
			message: 'original',
			createdAt: new Date().toISOString(),
		};
		queuedMessagesMock.value = [item];
		const wrapper = mountPanel();
		const composer = wrapper.findComponent({ name: 'ChatInputBase' });
		composer.vm.$emit('update:modelValue', 'draft');
		await nextTick();
		await wrapper.get('textarea').trigger('keydown', { key: 'ArrowUp', altKey: true });
		expect(removeQueuedMessageMock).not.toHaveBeenCalled();
		expect(composer.props('modelValue')).toBe('draft');
		composer.vm.$emit('update:modelValue', '');
		queuedMessagesMock.value = [{ ...item, steeringExecutionId: 'execution' }];
		await nextTick();
		await wrapper.get('textarea').trigger('keydown', { key: 'ArrowUp', altKey: true });
		expect(removeQueuedMessageMock).not.toHaveBeenCalled();
		wrapper.unmount();
	});

	it('keeps an existing composer draft and disables queue editing', async () => {
		queuedMessagesMock.value = [
			{
				id: '1',
				steeringExecutionId: null,
				message: 'original',
				createdAt: new Date().toISOString(),
			},
		];
		const wrapper = mountPanel();
		const composer = wrapper.findComponent({ name: 'ChatInputBase' });
		composer.vm.$emit('update:modelValue', 'next draft');
		await nextTick();
		expect(wrapper.get('[aria-label="generic.edit"]').attributes('disabled')).toBeDefined();
		expect(composer.props('modelValue')).toBe('next draft');
		expect(removeQueuedMessageMock).not.toHaveBeenCalled();
		wrapper.unmount();
	});

	it('keeps queued messages queued while the host disables the composer', async () => {
		queuedMessagesMock.value = [
			{
				id: '1',
				steeringExecutionId: null,
				message: 'original',
				createdAt: new Date().toISOString(),
			},
		];
		const wrapper = mountPanel({ disabled: true });
		const editButton = wrapper.get('[aria-label="generic.edit"]');
		expect(editButton.attributes('disabled')).toBeDefined();
		wrapper.findComponent({ name: 'ChatMessageQueue' }).vm.$emit('edit', '1');
		await flushPromises();
		expect(removeQueuedMessageMock).not.toHaveBeenCalled();
		expect(wrapper.findComponent({ name: 'ChatInputBase' }).props('modelValue')).toBe('');
		wrapper.unmount();
	});

	it('forwards a steering action from the queue', async () => {
		queuedMessagesMock.value = [
			{
				id: '1',
				message: 'Next message',
				createdAt: '2026-09-24T12:00:00.000Z',
				steeringExecutionId: null,
			},
		];
		canSteerMock.value = true;
		const wrapper = mountPanel();

		await wrapper.get('[aria-label="agents.chat.queue.steer"]').trigger('click');

		expect(steerQueuedMessageMock).toHaveBeenCalledExactlyOnceWith('1');
		wrapper.unmount();
	});

	it('restores attachments before sending the edited message', async () => {
		queuedMessagesMock.value = [
			{
				id: '1',
				steeringExecutionId: null,
				message: 'original',
				createdAt: new Date().toISOString(),
				attachments: [{ id: 'file', fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: 5 }],
			},
		];
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('notes'));
		const wrapper = mountPanel();
		try {
			await wrapper.get('[aria-label="generic.edit"]').trigger('click');
			await flushPromises();
			expect(fetchMock).toHaveBeenCalledWith(
				'/rest/projects/p1/agents/v2/a1/chat/attachments/file',
				{ credentials: 'include' },
			);
			wrapper.findComponent({ name: 'ChatInputBase' }).vm.$emit('submit');
			await flushPromises();
			expect(sendMessageMock).toHaveBeenCalledWith(
				'original',
				[expect.any(File)],
				expect.any(Function),
				undefined,
				undefined,
			);
			const files = sendMessageMock.mock.calls[0][1];
			expect(files[0].name).toBe('notes.txt');
			expect(files[0].type).toBe('text/plain');
		} finally {
			fetchMock.mockRestore();
			wrapper.unmount();
		}
	});

	it('does not restore a draft if queue removal fails', async () => {
		queuedMessagesMock.value = [
			{
				id: '1',
				steeringExecutionId: null,
				message: 'original',
				createdAt: new Date().toISOString(),
			},
		];
		removeQueuedMessageMock.mockResolvedValueOnce('failed');
		const wrapper = mountPanel();
		await wrapper.get('[aria-label="generic.edit"]').trigger('click');
		await flushPromises();
		expect(wrapper.findComponent({ name: 'ChatInputBase' }).props('modelValue')).toBe('');
		expect(wrapper.get('[data-testid="chat-queued-message"]').text()).toContain('original');
		wrapper.unmount();
	});

	it('ignores a completed removal after switching sessions', async () => {
		queuedMessagesMock.value = [
			{
				id: '1',
				steeringExecutionId: null,
				message: 'original',
				createdAt: new Date().toISOString(),
			},
		];
		const removal = createDeferredPromise<string>();
		removeQueuedMessageMock.mockReturnValueOnce(removal.promise);
		const wrapper = mountPanel();
		await wrapper.get('[aria-label="generic.edit"]').trigger('click');
		await flushPromises();
		await wrapper.setProps({ continueSessionId: 'another-session' });
		removal.resolve('removed');
		await flushPromises();
		expect(wrapper.findComponent({ name: 'ChatInputBase' }).props('modelValue')).toBe('');
		wrapper.unmount();
	});

	describe('plan card', () => {
		const job: AgentBackgroundJobDto = {
			id: 'plan-job',
			kind: 'subagent',
			title: 'Research',
			status: 'running',
			startedAt: '2026-10-01T10:00:00Z',
		};

		it('keeps Stop available between jobs and hides a completed plan', async () => {
			const plan = planView();
			messagesMock.value = [publishPlan(plan)];
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });
			await wrapper.getComponent(AgentChatPlan).get('button').trigger('click');

			for (const jobs of [[job], [{ ...job, status: 'completed' as const }], []]) {
				backgroundJobsMock.value = jobs;
				await nextTick();

				expect(
					wrapper.get('[data-testid="agent-chat-plan-stop"]').attributes('disabled'),
				).toBeUndefined();
			}

			messagesMock.value = [publishPlan({ ...plan, closed: true })];
			await nextTick();

			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(false);
		});

		it('keeps stopped rows when a new turn adds Groove and when a resume is only reserved', async () => {
			const plan = planView({
				document: { title: 'Research', items: [1, 2, 3].map((id) => planTask(id, 'paused')) },
			});

			messagesMock.value = [publishPlan(plan)];
			planStopState.value = {
				planId: plan.planId,
				requestedAt: '2026-10-01T10:00:30.000Z',
				status: 'resumed',
				failures: [],
				plan: planSnapshot(plan),
			};
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });

			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(false);

			backgroundJobsMock.value = [{ ...job, status: 'suspended', pauseRequested: true }];
			await nextTick();

			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(false);

			messagesMock.value.push(
				publishPlan({
					...plan,
					revision: 2,
					document: {
						title: 'Research',
						items: [...plan.document.items, { ...planTask(4, 'in_progress'), title: 'Groove' }],
					},
				}),
			);
			await nextTick();
			const card = wrapper.getComponent(AgentChatPlan);
			await card.get('button').trigger('click');

			expect(card.props('stopped')).toBe(false);
			expect(card.findAll('[data-status="paused"]')).toHaveLength(3);
			expect(card.findAll('[data-status="in_progress"]')).toHaveLength(1);
			expect(card.find('[data-testid="agent-chat-plan-stop"]').exists()).toBe(true);

			await wrapper.setProps({ channel: 'n8n-chat' });
			wrapper.unmount();
		});

		it('waits for the new summary when a later Stop of the same plan starts a new report', async () => {
			const plan = planView();
			messagesMock.value = [
				publishPlan(plan),
				{
					id: 'report-1-message',
					role: 'assistant',
					content: 'First summary.',
					stopReport: true,
					executionId: 'report-1',
				},
			];
			planStopState.value = {
				planId: plan.planId,
				status: 'stopped',
				requestedAt: '2026-10-01T10:00:00.000Z',
				failures: [],
				plan: null,
				report: { status: 'completed', executionId: 'report-1' },
			};
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });

			expect(wrapper.find('[data-testid="agent-task-stop-status"]').exists()).toBe(false);

			planStopState.value = {
				...planStopState.value,
				requestedAt: '2026-10-01T10:05:00.000Z',
				report: { status: 'running', executionId: 'report-2' },
			};
			await nextTick();

			expect(wrapper.get('[role="status"]').text()).toContain('agents.chat.tasks.inline.preparing');

			messagesMock.value.push({
				id: 'report-2-message',
				role: 'assistant',
				content: 'Second summary.',
				stopReport: true,
				executionId: 'report-2',
			});
			await nextTick();

			expect(wrapper.find('[data-testid="agent-task-stop-status"]').exists()).toBe(false);
			expect(
				wrapper
					.getComponent({ name: 'AgentChatMessageList' })
					.props('messages')
					.filter((message: ChatMessage) => message.stopReport),
			).toHaveLength(2);

			wrapper.unmount();
		});

		it('offers Retry when the report runs after the deadline with leftover work', async () => {
			const plan = planView();
			messagesMock.value = [publishPlan(plan)];
			planStopState.value = {
				planId: plan.planId,
				status: 'failed',
				requestedAt: new Date().toISOString(),
				failures: [{ jobId: 'job', title: 'Workflow' }],
				plan: null,
				report: { status: 'running', executionId: 'report' },
			};
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });

			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(false);

			messagesMock.value.push({
				id: 'report-message',
				role: 'assistant',
				content: 'Some work did not stop.',
				stopReport: true,
				executionId: 'report',
			});
			await nextTick();
			const notice = wrapper.get('[data-testid="agent-task-stop-status"]');

			expect(notice.text()).toContain('agents.chat.tasks.inline.failed');

			await notice.get('button').trigger('click');

			expect(stopPlanMock).toHaveBeenCalledOnce();

			wrapper.unmount();
		});

		it('shows Stop progress and summary progress without a child job', async () => {
			const plan = planView();
			messagesMock.value = [publishPlan(plan)];
			planStopState.value = {
				planId: plan.planId,
				status: 'stopping',
				requestedAt: new Date().toISOString(),
				failures: [],
				plan: null,
			};
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });

			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(false);
			expect(wrapper.get('[role="status"]').text()).toContain('agents.chat.tasks.inline.stopping');

			planStopState.value.status = 'stopped';
			planStopState.value.report = { status: 'running', executionId: 'report' };
			await nextTick();

			expect(wrapper.get('[role="status"]').text()).toContain('agents.chat.tasks.inline.preparing');

			messagesMock.value.push({
				id: 'report-message',
				role: 'assistant',
				content: 'Tasks stopped. You can continue.',
				stopReport: true,
				executionId: 'report',
			});
			await nextTick();

			expect(wrapper.find('[data-testid="agent-task-stop-status"]').exists()).toBe(false);
			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(false);

			planStopState.value.status = 'resumed';
			messagesMock.value.push({ id: 'next', role: 'user', content: 'Continue reading.' });
			await nextTick();
			const list = wrapper.getComponent({ name: 'AgentChatMessageList' });

			expect(list.props('messages')).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						stopReport: true,
						content: 'Tasks stopped. You can continue.',
					}),
				]),
			);
			expect(list.props('taskTraceRoute')).toMatchObject({ params: { threadId: 't1' } });

			wrapper.unmount();
		});

		it('hides the stack before Stop returns and announces the wait', async () => {
			messagesMock.value = [publishPlan(planView())];
			backgroundJobsMock.value = [job];
			const pending = createDeferredPromise<void>();
			stopAllMock.mockImplementationOnce(async () => {
				isStoppingMock.value = true;
				await pending.promise;
			});
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });
			await wrapper.getComponent(AgentChatPlan).get('button').trigger('click');
			await wrapper.get('[data-testid="agent-chat-plan-stop"]').trigger('click');

			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(false);

			const status = wrapper
				.getComponent({ name: 'AgentChatMessageList' })
				.get('[data-testid="agent-task-stop-status"]');

			expect(status.attributes('aria-live')).toBe('polite');
			expect(status.text()).toContain('agents.chat.tasks.inline.wait');
			expect(stopGeneratingMock).not.toHaveBeenCalled();

			pending.resolve();
			await flushPromises();
		});

		it('clears a failed Stop when another plan replaces the current plan', async () => {
			const plan = planView();
			livePlan.value = plan;
			backgroundJobsMock.value = [job];
			stopPlanMock.mockRejectedValueOnce(new Error('Request failed'));
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });

			await wrapper.getComponent(AgentChatPlan).get('button').trigger('click');
			await wrapper.get('[data-testid="agent-chat-plan-stop"]').trigger('click');
			await flushPromises();

			expect(stopPlanMock).toHaveBeenCalledOnce();
			expect(stopAllMock).not.toHaveBeenCalled();
			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(false);
			expect(wrapper.get('[data-testid="agent-task-stop-status"]').text()).toContain(
				'agents.chat.tasks.inline.failed',
			);

			livePlan.value = { ...plan, revision: plan.revision + 1 };
			await nextTick();

			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(false);

			livePlan.value = planView({ planId: '22222222-2222-4222-8222-222222222222' });
			await nextTick();

			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(true);
			expect(wrapper.find('[data-testid="agent-task-stop-status"]').exists()).toBe(false);

			wrapper.unmount();
		});

		it.each([{ channel: 'n8n-chat' as const }, { backgroundJobsActive: false }])(
			'clears a failed Stop when its mode changes to %j',
			async (props) => {
				livePlan.value = planView();
				backgroundJobsMock.value = [job];
				stopPlanMock.mockRejectedValueOnce(new Error('Request failed'));
				const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });

				await wrapper.getComponent(AgentChatPlan).get('button').trigger('click');
				await wrapper.get('[data-testid="agent-chat-plan-stop"]').trigger('click');
				await flushPromises();

				expect(wrapper.find('[data-testid="agent-task-stop-status"]').exists()).toBe(true);

				await wrapper.setProps(props);
				await wrapper.setProps({ channel: 'chat', backgroundJobsActive: true });

				expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(true);
				expect(wrapper.find('[data-testid="agent-task-stop-status"]').exists()).toBe(false);

				wrapper.unmount();
			},
		);

		it.each([
			{ projectId: 'p2' },
			{ agentId: 'a2' },
			{ continueSessionId: 't2' },
			{ channel: 'n8n-chat' as const },
			{ backgroundJobsActive: false },
		])('ignores a late Stop failure after its target changes to %j', async (props) => {
			livePlan.value = planView();
			backgroundJobsMock.value = [job];
			const pending = createDeferredPromise<void>();
			stopPlanMock.mockReturnValueOnce(pending.promise);
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });

			await wrapper.getComponent(AgentChatPlan).get('button').trigger('click');
			await wrapper.get('[data-testid="agent-chat-plan-stop"]').trigger('click');
			await wrapper.setProps(props);
			await wrapper.setProps({ channel: 'chat', backgroundJobsActive: true });
			pending.reject(new Error('Request failed'));
			await flushPromises();

			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(true);
			expect(wrapper.find('[data-testid="agent-task-stop-status"]').exists()).toBe(false);
			expect(showErrorMock).not.toHaveBeenCalled();

			wrapper.unmount();
		});

		it('shows a Stop failure after the same plan receives an update and a new job', async () => {
			const plan = planView();
			livePlan.value = plan;
			const pending = createDeferredPromise<void>();
			stopPlanMock.mockReturnValueOnce(pending.promise);
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });

			await wrapper.getComponent(AgentChatPlan).get('button').trigger('click');
			await wrapper.get('[data-testid="agent-chat-plan-stop"]').trigger('click');
			livePlan.value = { ...plan, revision: plan.revision + 1 };
			backgroundJobsMock.value = [job];
			await nextTick();
			pending.reject(new Error('Request failed'));
			await flushPromises();

			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(false);
			expect(wrapper.get('[data-testid="agent-task-stop-status"]').text()).toContain(
				'agents.chat.tasks.inline.failed',
			);

			wrapper.unmount();
		});

		it('ignores a late Stop failure after the current plan changes', async () => {
			livePlan.value = planView();
			backgroundJobsMock.value = [job];
			const pending = createDeferredPromise<void>();
			stopPlanMock.mockReturnValueOnce(pending.promise);
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });

			await wrapper.getComponent(AgentChatPlan).get('button').trigger('click');
			await wrapper.get('[data-testid="agent-chat-plan-stop"]').trigger('click');
			livePlan.value = planView({ planId: '22222222-2222-4222-8222-222222222222' });
			pending.reject(new Error('Request failed'));
			await flushPromises();

			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(true);
			expect(wrapper.find('[data-testid="agent-task-stop-status"]').exists()).toBe(false);

			wrapper.unmount();
		});

		it.each(['paused', 'cancelled'] as const)(
			'restores a %s stop outcome after reload',
			async (status) => {
				messagesMock.value = [
					publishPlan(planView({ document: { title: 'Plan', items: [planTask(1, status)] } })),
				];
				backgroundJobsMock.value = [{ ...job, status, pauseRequested: true }];
				const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });

				expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(false);

				backgroundJobsMock.value.push({ ...job, id: 'active-sibling' });
				livePlan.value = planView({
					document: { title: 'Plan', items: [planTask(1, status), planTask(2, 'in_progress')] },
				});
				await nextTick();

				expect(wrapper.getComponent(AgentChatPlan).props('stopped')).toBe(false);

				wrapper.unmount();
			},
		);

		it('keeps a summary failure in chat when work continues', async () => {
			const plan = planView();
			messagesMock.value = [publishPlan(plan)];
			planStopState.value = {
				planId: plan.planId,
				status: 'stopped',
				requestedAt: new Date().toISOString(),
				failures: [],
				plan: null,
				reportFailed: true,
				report: { status: 'failed', executionId: 'report' },
			};
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });

			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(false);
			expect(wrapper.get('[role="status"]').text()).toContain(
				'agents.chat.tasks.inline.reportFailed',
			);
			expect(wrapper.get('[role="status"]').text()).toContain('agents.chat.plan.viewTrace');

			const failedReport: ChatMessage = {
				id: 'failed-report',
				role: 'assistant',
				content: '',
				status: 'error',
				stopReport: true,
				executionId: 'report',
			};
			messagesMock.value.push(failedReport, { id: 'continue', role: 'user', content: 'Continue' });
			planStopState.value.status = 'resumed';
			livePlan.value = planView({
				document: { title: 'Research', items: [planTask(1, 'in_progress')] },
			});
			await nextTick();
			const card = wrapper.getComponent(AgentChatPlan);
			await card.get('button').trigger('click');

			expect(card.text()).not.toContain('agents.chat.tasks.reportFailed');
			expect(wrapper.find('[data-testid="agent-task-stop-status"]').exists()).toBe(false);
			expect(
				wrapper.getComponent({ name: 'AgentChatMessageList' }).props('messages'),
			).toContainEqual(failedReport);
		});

		it('keeps active work visible after a recovered tool error', () => {
			messagesMock.value = [
				publishPlan(planView()),
				{
					id: 'recovery',
					role: 'assistant',
					content: 'I will try another source.',
					toolCalls: [
						{ tool: 'search', toolCallId: 'search-1', state: 'error', output: 'Unavailable' },
					],
				},
			];
			backgroundJobsMock.value = [job, { ...job, id: 'finished', status: 'failed' }];
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });

			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(true);
			expect(wrapper.find('[data-testid="agent-task-stop-status"]').exists()).toBe(false);
		});

		it('keeps a failed workflow stop retryable after reload', async () => {
			messagesMock.value = [publishPlan(planView())];
			backgroundJobsMock.value = [{ ...job, kind: 'workflow', pauseRequested: true }];
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });
			const card = wrapper.getComponent(AgentChatPlan);
			await card.get('button').trigger('click');

			expect(card.props('stopped')).toBe(false);

			const stop = card.get('[data-testid="agent-chat-plan-stop"]');

			expect(stop.attributes('disabled')).toBeUndefined();
			expect(stop.text()).toBe('Retry stopping');

			await stop.trigger('click');

			expect(stopAllMock).toHaveBeenCalledOnce();

			wrapper.unmount();
		});

		it('does not restore an old stop after continued work finishes', () => {
			messagesMock.value = [publishPlan(planView())];
			backgroundJobsMock.value = [
				{ ...job, status: 'completed', settledAt: '2026-10-01T10:10:00Z' },
				{
					...job,
					id: 'workflow',
					kind: 'workflow',
					status: 'cancelled',
					pauseRequested: true,
					settledAt: '2026-10-01T10:05:00Z',
				},
			];
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });

			expect(wrapper.getComponent(AgentChatPlan).props('stopped')).toBe(false);

			wrapper.unmount();
		});

		it('does not apply an earlier stop to a newer or closed plan', async () => {
			messagesMock.value = [publishPlan(planView({ startedAt: '2026-10-01T11:00:00Z' }))];
			backgroundJobsMock.value = [
				{ ...job, status: 'paused', pauseRequested: true, settledAt: '2026-10-01T10:05:00Z' },
			];
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });

			expect(wrapper.getComponent(AgentChatPlan).props('stopped')).toBe(false);

			messagesMock.value = [publishPlan(planView({ closed: true }))];
			await nextTick();

			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(false);

			wrapper.unmount();
		});

		it('keeps plan stopping available in Preview and n8n Chat, not in the system chat', async () => {
			messagesMock.value = [publishPlan(planView())];
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });

			expect(wrapper.getComponent(AgentChatPlan).props('canStop')).toBe(true);

			await wrapper.setProps({ channel: 'n8n-chat' });

			expect(wrapper.getComponent(AgentChatPlan).props('canStop')).toBe(true);

			backgroundJobsMock.value = [{ ...job, status: 'paused', pauseRequested: true }];
			await wrapper.setProps({ channel: 'system' });

			expect(wrapper.getComponent(AgentChatPlan).props('stopped')).toBe(false);
			expect(wrapper.getComponent(AgentChatPlan).props('canStop')).toBe(false);

			isStoppingMock.value = true;
			await nextTick();

			expect(wrapper.getComponent(AgentChatPlan).props('showStop')).toBe(false);

			wrapper.unmount();
		});

		it('keeps the expanded plan and Stop available while approval replaces the composer', async () => {
			backgroundJobsMock.value = [
				{
					id: 'job-1',
					kind: 'subagent',
					title: 'Research',
					status: 'running',
					startedAt: '2026-10-01T10:00:00Z',
				},
			];
			messagesMock.value = [publishPlan(planView())];
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });
			await wrapper.get('[data-testid="agent-chat-plan"] button').trigger('click');
			messagesMock.value.push({
				...openInteractiveMessage(),
				interactive: {
					toolName: APPROVAL_TOOL_NAME,
					toolCallId: 'tc-1',
					runId: 'run-1',
					input: { type: 'approval', toolName: 'send_message', args: {} },
				},
			});
			await nextTick();

			expect(wrapper.find('[data-testid="agent-chat-approvals"]').exists()).toBe(true);
			expect(
				wrapper.get('[data-testid="agent-chat-plan"] button').attributes('aria-expanded'),
			).toBe('true');

			await wrapper.get('[data-testid="agent-chat-plan-stop"]').trigger('click');

			expect(stopAllMock).toHaveBeenCalledOnce();

			messagesMock.value.pop();
			await nextTick();

			expect(
				wrapper.get('[data-testid="agent-chat-plan"] button').attributes('aria-expanded'),
			).toBe('true');

			wrapper.unmount();
		});

		it('hides the card when live tasks finish without a plan revision change', async () => {
			livePlan.value = planView({
				document: { title: 'Plan', items: [planTask(1, 'in_progress')] },
			});
			const wrapper = mountPanel({ continueSessionId: 'thread', backgroundJobsActive: true });

			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(true);

			livePlan.value = planView({ document: { title: 'Plan', items: [planTask(1, 'done')] } });
			backgroundJobsMock.value = [{ ...job, status: 'completed' }];
			await nextTick();

			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(false);
			expect(messagesMock.value).toHaveLength(0);
			expect(wrapper.find('[data-testid="agent-task-stop-status"]').exists()).toBe(false);
		});

		it('does not restore a deleted plan from historical tool output', async () => {
			messagesMock.value = [planMessage(planView())];
			const wrapper = mountPanel({ continueSessionId: 'old-thread' });

			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(false);

			livePlan.value = planView({ planId: '22222222-2222-4222-8222-222222222222' });
			await nextTick();

			expect(wrapper.getComponent(AgentChatPlan).props('plan').planId).toBe(livePlan.value.planId);
		});

		it('renders live plan results above the input without changing submission', async () => {
			const wrapper = mountPanel();
			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(false);

			messagesMock.value = [publishPlan(planView(), { state: 'running', output: undefined })];
			await nextTick();
			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(false);
			messagesMock.value[0].toolCalls![0].state = 'done';
			messagesMock.value[0].toolCalls![0].output = planView();
			livePlan.value = planView();
			await nextTick();
			const card = wrapper.getComponent(AgentChatPlan);
			expect(card.props('plan').revision).toBe(1);
			expect(wrapper.get('[data-testid="chat-input"]').findComponent(AgentChatPlan).exists()).toBe(
				true,
			);
			const chatInput = wrapper.getComponent({ name: 'ChatInputBase' });
			chatInput.vm.$emit('update:modelValue', 'Continue the research');
			await nextTick();
			await wrapper.get('form').trigger('submit');
			expect(sendMessageMock).toHaveBeenCalled();
			wrapper.unmount();
		});

		it('restores history, preserves expansion across updates, and clears with the conversation', async () => {
			messagesMock.value = [publishPlan(planView())];
			const wrapper = mountPanel({ continueSessionId: 't1' });
			await wrapper.get('[data-testid="agent-chat-plan"] button').trigger('click');
			messagesMock.value.push(publishPlan(planView({ revision: 2 }), { tool: 'update_plan' }));
			await nextTick();
			expect(wrapper.getComponent(AgentChatPlan).props('plan').revision).toBe(2);
			expect(
				wrapper.get('[data-testid="agent-chat-plan"] button').attributes('aria-expanded'),
			).toBe('true');
			messagesMock.value.push(planMessage({ error: 'conflict' }, { tool: 'update_plan' }));
			await nextTick();
			expect(wrapper.getComponent(AgentChatPlan).props('plan').revision).toBe(2);
			await wrapper.setProps({ continueSessionId: 't2' });
			expect(
				wrapper.get('[data-testid="agent-chat-plan"] button').attributes('aria-expanded'),
			).toBe('false');
			messagesMock.value = [];
			livePlan.value = null;
			await nextTick();
			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(false);
			wrapper.unmount();
		});

		it('shows the background card only when no plan exists', async () => {
			messagesMock.value = [publishPlan(planView())];
			backgroundJobsMock.value = [
				{
					id: 'job-1',
					kind: 'subagent',
					title: 'Separate work',
					status: 'running',
					startedAt: '2026-09-30T10:00:00Z',
				},
			];
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });
			const card = wrapper.getComponent(AgentChatPlan);

			expect(wrapper.find('[data-testid="agent-background-jobs"]').exists()).toBe(false);

			await card.get('button').trigger('click');

			expect(card.find('[data-testid="agent-chat-plan-stop"]').exists()).toBe(true);

			messagesMock.value.push(publishPlan(planView({ closed: true }), { tool: 'update_plan' }));
			await nextTick();

			expect(wrapper.find('[data-testid="agent-background-jobs"]').exists()).toBe(false);

			messagesMock.value.push(publishPlan(null, { tool: 'read_plan' }));
			await nextTick();

			expect(wrapper.findComponent(AgentChatPlan).exists()).toBe(false);

			const job = wrapper.get('[data-testid="agent-background-jobs"]');
			await job.get('button').trigger('click');
			expect(job.text()).toContain('Separate work');
			expect(job.find('[data-testid="agent-background-jobs-stop"]').exists()).toBe(true);

			wrapper.unmount();
		});

		it('does not link a plan to the builder trace on the n8n Chat channel', async () => {
			messagesMock.value = [publishPlan(planView())];
			const wrapper = mountPanel({ continueSessionId: 't1', channel: 'n8n-chat' });
			await wrapper.get('[data-testid="agent-chat-plan"] button').trigger('click');
			expect(wrapper.find('[data-testid="agent-chat-plan-trace"]').exists()).toBe(false);
			wrapper.unmount();
		});

		it.each([undefined, 't1', 't2'])(
			'shows a trace link when session %s exists',
			async (continueSessionId) => {
				messagesMock.value = [publishPlan(planView())];
				const wrapper = mountPanel({ continueSessionId });

				try {
					await wrapper.get('[data-testid="agent-chat-plan"] button').trigger('click');

					expect(wrapper.find('[data-testid="agent-chat-plan-trace"]').exists()).toBe(
						Boolean(continueSessionId),
					);
				} finally {
					wrapper.unmount();
				}
			},
		);
	});

	describe('background task panel', () => {
		afterEach(() => vi.useRealTimers());
		const job: AgentBackgroundJobDto = {
			id: 'job-1',
			kind: 'subagent',
			title: 'Check escalations',
			status: 'running',
			startedAt: '2026-09-09T10:00:00.000Z',
		};
		const approval = {
			runId: 'background-job-job-1',
			toolCallId: 'gate-1',
			suspendPayload: {
				type: 'approval',
				toolName: 'send_email',
				supportsSessionApproval: true,
				args: { to: 'team@example.com' },
			},
		};

		it('says a job waits for the user, not for an approval, when it waits for a user action', async () => {
			const waitsForUser: AgentBackgroundJobDto = {
				...job,
				status: 'suspended',
				userAction: {
					runId: 'background-job-job-1',
					toolCallId: 'token-1',
					suspendPayload: { type: 'userAction', reason: 'Sign in.' },
				},
			};
			const waitsForApproval = { ...job, id: 'job-2', status: 'suspended' as const, approval };
			backgroundJobsMock.value = [waitsForUser, waitsForApproval];
			const wrapper = mountPanel(
				{ backgroundJobsActive: true, continueSessionId: 't1' },
				document.body,
			);
			try {
				expect(wrapper.get('[data-testid="agent-background-jobs"]').text()).toContain(
					'Waiting for you',
				);
				await wrapper.get('[data-testid="agent-background-jobs"] button').trigger('click');
				expect(wrapper.findAll('[aria-label="Waiting for you"]')).toHaveLength(1);
				expect(wrapper.findAll('[aria-label="Waiting for approval"]')).toHaveLength(1);
			} finally {
				wrapper.unmount();
			}
		});

		it('shows a job as running, not as waiting for the user, after the user took control', async () => {
			backgroundJobsMock.value = [
				{
					...job,
					status: 'suspended',
					userAction: {
						runId: 'background-job-job-1',
						toolCallId: 'token-1',
						suspendPayload: { type: 'userAction', reason: 'Sign in.', requestedBy: 'user' },
					},
				},
			];
			const wrapper = mountPanel(
				{ backgroundJobsActive: true, continueSessionId: 't1' },
				document.body,
			);
			try {
				const panel = wrapper.get('[data-testid="agent-background-jobs"]');
				expect(panel.text()).not.toContain('Waiting for');
				await panel.get('button').trigger('click');
				expect(wrapper.findAll('[aria-label="Waiting for you"]')).toHaveLength(0);
				expect(wrapper.findAll('[aria-label="Running"]')).toHaveLength(1);
			} finally {
				wrapper.unmount();
			}
		});

		it('restores composer focus when the pending stop disables the focused button', async () => {
			backgroundJobsMock.value = [job];
			const wrapper = mountPanel(
				{ backgroundJobsActive: true, continueSessionId: 't1' },
				document.body,
			);
			try {
				await wrapper.get('[data-testid="agent-background-jobs"] button').trigger('click');
				const stop = wrapper.get<HTMLButtonElement>('[data-testid="agent-background-jobs-stop"]');
				stop.element.focus();
				stopAllMock.mockImplementationOnce(async () => {
					stop.element.blur();
					backgroundJobsMock.value = [];
				});
				await stop.trigger('click');
				await flushPromises();
				expect(document.activeElement).toBe(wrapper.get('textarea').element);
			} finally {
				wrapper.unmount();
			}
		});

		it('shows new running jobs', async () => {
			backgroundJobsMock.value = [job];
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });
			const panel = wrapper.get('[data-testid="agent-background-jobs"]');
			expect(panel.get('button').getComponent({ name: 'N8nSpinner' }).props('type')).toBe('dots');

			await panel.get('button').trigger('click');
			expect(
				panel.get('[data-status="running"]').getComponent({ name: 'N8nSpinner' }).props('type'),
			).toBe('dots');

			expect(wrapper.get('[data-testid="agent-background-jobs"] button').text()).not.toContain(
				'Stopped',
			);
			expect(wrapper.get('[data-testid="agent-background-jobs"] button').text()).toContain(
				'Running',
			);

			wrapper.unmount();
		});

		it('keeps Stop available and focused while a workflow remains', async () => {
			const workflow: AgentBackgroundJobDto = { ...job, id: 'workflow', kind: 'workflow' };
			const completed: AgentBackgroundJobDto = { ...job, status: 'completed' };
			backgroundJobsMock.value = [completed, workflow];
			const wrapper = mountPanel(
				{ backgroundJobsActive: true, continueSessionId: 't1' },
				document.body,
			);

			try {
				await wrapper.get('[data-testid="agent-background-jobs"] button').trigger('click');
				const stop = wrapper.get<HTMLButtonElement>('[data-testid="agent-background-jobs-stop"]');
				stop.element.focus();
				await stop.trigger('click');
				await flushPromises();
				expect(document.activeElement).toBe(stop.element);

				backgroundJobsMock.value = [completed];
				await flushPromises();
				expect(wrapper.find('[data-testid="agent-background-jobs-stop"]').exists()).toBe(false);
				expect(wrapper.find('[data-testid="agent-background-jobs"]').exists()).toBe(false);
				expect(document.activeElement).toBe(wrapper.get('textarea').element);
			} finally {
				wrapper.unmount();
			}
		});

		it('keeps the stack hidden after a failed Stop and offers Retry stopping', async () => {
			backgroundJobsMock.value = [job];
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });
			await wrapper.get('[data-testid="agent-background-jobs"] button').trigger('click');
			stopAllMock.mockRejectedValueOnce(new Error('Request failed'));
			refreshPlanMock.mockClear();
			await wrapper.get('[data-testid="agent-background-jobs-stop"]').trigger('click');
			await flushPromises();

			expect(wrapper.find('[data-testid="agent-background-jobs"]').exists()).toBe(false);
			// A Retry must send the latest plan ID.
			expect(refreshPlanMock).toHaveBeenCalledOnce();

			const notice = wrapper.get('[data-testid="agent-task-stop-status"]');

			expect(notice.text()).toContain('agents.chat.tasks.inline.failed');
			expect(notice.get('button').text()).toBe('Retry stopping');
			expect(showErrorMock).not.toHaveBeenCalled();

			await notice.get('button').trigger('click');

			expect(stopAllMock).toHaveBeenCalledTimes(2);
		});

		it.each(['running', 'suspended'] as const)(
			'keeps stopped rows visible while a %s sub-agent is still stopping',
			async (status) => {
				const workflow: AgentBackgroundJobDto = {
					...job,
					id: 'workflow',
					kind: 'workflow',
					pauseRequested: true,
				};
				const stopping = { ...job, status, pauseRequested: true };
				const sibling = { ...job, id: 'sibling', title: 'Second task', pauseRequested: true };
				backgroundJobsMock.value = [stopping, sibling, workflow];
				const wrapper = mountPanel(
					{ backgroundJobsActive: true, continueSessionId: 't1' },
					document.body,
				);
				try {
					expect(wrapper.text()).toContain('Stopping 3 background tasks…');
					await wrapper.get('[data-testid="agent-background-jobs"] button').trigger('click');
					expect(wrapper.findAll('[aria-label="Stopping…"]')).toHaveLength(3);
					expect(wrapper.get('li').text()).toContain('Stopping…');

					const later = { ...job, id: 'later', title: 'Another task' };
					backgroundJobsMock.value = [
						stopping,
						{ ...sibling, status: 'paused' },
						{ ...workflow, status: 'cancelled' },
						later,
					];
					await nextTick();
					expect(wrapper.text()).toContain('Stopping 1 background task…');
					expect(wrapper.findAll('li')).toHaveLength(4);
					expect(wrapper.findAll('[aria-label="Stopping…"]')).toHaveLength(1);
					expect(wrapper.findAll('[aria-label="Stopped"]')).toHaveLength(2);
					expect(wrapper.get('[data-status="cancelled"]').attributes('aria-label')).toBe('Stopped');
					expect(wrapper.findAll('li')[1].text()).toContain('Second task');
					expect(wrapper.findAll('li')[1].text()).toContain('Stopped');
					expect(wrapper.findAll('[aria-label="Running"]')).toHaveLength(1);

					backgroundJobsMock.value = [later];
					await nextTick();
					expect(wrapper.text()).not.toContain('Stopping');
					expect(wrapper.text()).not.toContain('Stopped');
					expect(wrapper.find('[data-testid="agent-background-jobs"]').exists()).toBe(true);
					backgroundJobsMock.value = [
						job,
						{ ...workflow, id: 'replacement', pauseRequested: false },
						later,
					];
					await nextTick();
					expect(wrapper.text()).not.toContain('Stopping');
					expect(wrapper.findAll('[aria-label="Running"]')).toHaveLength(2);
					expect(wrapper.get('[aria-label="Waiting"]').isVisible()).toBe(true);
				} finally {
					wrapper.unmount();
				}
			},
		);

		it.each([
			{ action: 'allow-once', decision: { approved: true } },
			{ action: 'deny', decision: { approved: false } },
			{ action: 'always-allow', decision: { approved: true, scope: 'session' } },
		])(
			'shows one child approval at a time and forwards $action while the parent streams',
			async ({ action, decision }) => {
				const nextJob: AgentBackgroundJobDto = {
					...job,
					id: 'job-2',
					title: 'Other child',
					status: 'suspended',
					approval: {
						...approval,
						runId: 'background-job-job-2',
						toolCallId: 'gate-2',
						suspendPayload: {
							...approval.suspendPayload,
							args: { to: 'other@example.com' },
						},
					},
				};
				backgroundJobsMock.value = [{ ...job, status: 'suspended', approval }, nextJob];
				isStreamingMock.value = true;
				let finishResponse!: () => void;
				respondToApprovalMock.mockReturnValueOnce(
					new Promise<void>((resolve) => {
						finishResponse = resolve;
					}),
				);
				const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });

				expect(wrapper.findComponent({ name: 'ChatInputBase' }).exists()).toBe(false);
				expect(wrapper.findAll('[data-testid="agent-approval-card"]')).toHaveLength(1);
				expect(wrapper.get('[data-testid="agent-approval-task-title"]').text()).toBe(
					'Approval for Check escalations',
				);
				expect(wrapper.get('[data-test-id="approval-card-args"]').text()).toContain(
					'team@example.com',
				);

				await wrapper.get('[data-testid="agent-background-jobs"] button').trigger('click');

				expect(wrapper.text()).toContain('Other child');

				const button = wrapper.get(`[data-test-id="approval-card-${action}"]`);
				await button.trigger('click');

				expect(button.attributes('disabled')).toBeDefined();
				expect(respondToApprovalMock).toHaveBeenCalledExactlyOnceWith({
					runId: approval.runId,
					toolCallId: approval.toolCallId,
					resumeData: decision,
				});

				finishResponse();
				await flushPromises();

				expect(isStreamingMock.value).toBe(true);
				expect(stopGeneratingMock).not.toHaveBeenCalled();
				expect(sendMessageMock).not.toHaveBeenCalled();

				backgroundJobsMock.value = [job, nextJob];
				await nextTick();

				expect(wrapper.findAll('[data-testid="agent-approval-card"]')).toHaveLength(1);
				expect(wrapper.get('[data-testid="agent-approval-task-title"]').text()).toBe(
					'Approval for Other child',
				);
				expect(wrapper.get('[data-test-id="approval-card-args"]').text()).toContain(
					'other@example.com',
				);
				expect(wrapper.get('[data-test-id="approval-card-args"]').text()).not.toContain(
					'team@example.com',
				);
				expect(wrapper.findComponent({ name: 'ChatInputBase' }).exists()).toBe(false);

				await wrapper.get(`[data-test-id="approval-card-${action}"]`).trigger('click');

				expect(respondToApprovalMock).toHaveBeenNthCalledWith(2, {
					runId: 'background-job-job-2',
					toolCallId: 'gate-2',
					resumeData: decision,
				});

				backgroundJobsMock.value = [job];
				await nextTick();

				expect(wrapper.findComponent({ name: 'ChatInputBase' }).props('disabled')).toBe(false);

				wrapper.unmount();
			},
		);

		it.each(['active', 'hidden', 'switched', 'unmounted'] as const)(
			'shows approval errors only in the submitted chat: %s',
			async (state) => {
				backgroundJobsMock.value = [{ ...job, status: 'suspended', approval }];
				const response = createDeferredPromise<void>();
				respondToApprovalMock.mockReturnValueOnce(response.promise);
				const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });
				await wrapper.get('[data-testid="agent-background-jobs"] button').trigger('click');
				const button = wrapper.get('[data-test-id="approval-card-allow-once"]');
				await button.trigger('click');
				if (state === 'hidden') await wrapper.setProps({ visible: false });
				if (state === 'switched') await wrapper.setProps({ continueSessionId: 't2' });
				if (state === 'unmounted') wrapper.unmount();
				const error = new Error('Approval expired');
				response.reject(error);
				await flushPromises();
				if (state === 'active') {
					expect(showErrorMock).toHaveBeenCalledWith(
						error,
						'agents.chat.backgroundTasks.approvalError',
					);
					expect(button.attributes('disabled')).toBeUndefined();
				} else {
					expect(showErrorMock).not.toHaveBeenCalled();
				}
				if (state !== 'unmounted') wrapper.unmount();
			},
		);

		it.each(['trigger', 'trace'])(
			'moves focus from the %s to the composer on completion',
			async (target) => {
				backgroundJobsMock.value = [job];
				const wrapper = mountPanel(
					{ backgroundJobsActive: true, continueSessionId: 't1' },
					document.body,
				);
				try {
					const trigger = wrapper.get('[data-testid="agent-background-jobs"] button');
					await trigger.trigger('click');
					const focused =
						target === 'trigger'
							? trigger
							: wrapper.get('[data-testid="agent-background-jobs-trace"]');
					(focused.element as HTMLElement).focus();
					expect(document.activeElement).toBe(focused.element);
					backgroundJobsMock.value = [];
					await flushPromises();
					expect(document.activeElement).toBe(wrapper.get('textarea').element);
				} finally {
					wrapper.unmount();
				}
			},
		);

		it('keeps focus outside the card when jobs finish', async () => {
			backgroundJobsMock.value = [job];
			const wrapper = mountPanel(
				{ backgroundJobsActive: true, continueSessionId: 't1' },
				document.body,
			);
			const outside = document.createElement('button');
			document.body.append(outside);
			try {
				outside.focus();
				backgroundJobsMock.value = [];
				await flushPromises();
				expect(document.activeElement).toBe(outside);
			} finally {
				wrapper.unmount();
				outside.remove();
			}
		});

		it('keeps a new focus target chosen while the card is removed', async () => {
			backgroundJobsMock.value = [job];
			const wrapper = mountPanel(
				{ backgroundJobsActive: true, continueSessionId: 't1' },
				document.body,
			);
			const outside = document.createElement('button');
			document.body.append(outside);
			try {
				(
					wrapper.get('[data-testid="agent-background-jobs"] button').element as HTMLElement
				).focus();
				backgroundJobsMock.value = [];
				await nextTick();
				outside.focus();
				await flushPromises();
				expect(document.activeElement).toBe(outside);
			} finally {
				wrapper.unmount();
				outside.remove();
			}
		});

		it('does not focus the composer when the session changes', async () => {
			backgroundJobsMock.value = [job];
			const wrapper = mountPanel(
				{ backgroundJobsActive: true, continueSessionId: 't1' },
				document.body,
			);
			try {
				(
					wrapper.get('[data-testid="agent-background-jobs"] button').element as HTMLElement
				).focus();
				backgroundJobsMock.value = [];
				await wrapper.setProps({ continueSessionId: 't2' });
				await flushPromises();
				expect(document.activeElement).not.toBe(wrapper.get('textarea').element);
			} finally {
				wrapper.unmount();
			}
		});

		it('does not restore focus after the panel unmounts', async () => {
			backgroundJobsMock.value = [job];
			const wrapper = mountPanel(
				{ backgroundJobsActive: true, continueSessionId: 't1' },
				document.body,
			);
			(wrapper.get('[data-testid="agent-background-jobs"] button').element as HTMLElement).focus();
			backgroundJobsMock.value = [];
			await nextTick();
			wrapper.unmount();
			await flushPromises();
			expect(focusInputMock).not.toHaveBeenCalled();
		});

		it('keeps finished rows and expansion until the entire group finishes', async () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date('2026-09-09T10:00:31Z'));
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });
			expect(wrapper.find('[data-testid="agent-background-jobs"]').exists()).toBe(false);
			backgroundJobsMock.value = [job, { ...job, id: 'job-2', title: 'Check tickets' }];
			await flushPromises();
			const panel = wrapper.get('[data-testid="agent-background-jobs"]');
			const trigger = panel.get('button');
			expect(trigger.text()).toContain('Running 2 background tasks');
			expect(trigger.attributes('aria-expanded')).toBe('false');
			expect(panel.get('[data-testid="agent-background-jobs-timer"]').text()).toBe('0:31');
			await trigger.trigger('click');
			expect(trigger.attributes('aria-expanded')).toBe('true');
			expect(panel.findAll('li').map((li) => li.text())).toEqual([
				'Sub-agent — Check escalations',
				'Sub-agent — Check tickets',
			]);
			backgroundJobsMock.value = [
				{ ...job, status: 'completed' },
				{ ...job, id: 'job-2', title: 'Check tickets' },
			];
			await flushPromises();
			expect(trigger.text()).toContain('Running 1 background task');
			expect(panel.findAll('li').map((li) => li.text())).toEqual([
				'Sub-agent — Check escalations',
				'Sub-agent — Check tickets',
			]);
			expect(panel.get('[data-status="completed"]').attributes('aria-label')).toBe('Completed');
			expect(panel.findAll('[data-status="running"]')).toHaveLength(1);
			expect(trigger.attributes('aria-expanded')).toBe('true');
			expect(wrapper.findComponent({ name: 'ChatInputBase' }).props('disabled')).toBe(false);
			backgroundJobsMock.value = [];
			await flushPromises();
			expect(wrapper.find('[data-testid="agent-background-jobs"]').exists()).toBe(false);
			backgroundJobsMock.value = [job];
			await flushPromises();
			expect(
				wrapper.get('[data-testid="agent-background-jobs"] button').attributes('aria-expanded'),
			).toBe('false');
			expect(wrapper.get('[data-testid="agent-background-jobs"] button').text()).toContain(
				'Running 1 background task',
			);
			wrapper.unmount();
		});

		it.each([false, true])(
			'hides finished jobs while results await delivery (plan: %s)',
			async (hasPlan) => {
				vi.useFakeTimers();
				vi.setSystemTime(new Date('2026-09-09T10:00:30Z'));
				backgroundJobsMock.value = [job, { ...job, id: 'job-2' }];
				const wrapper = mountPanel({ backgroundJobsActive: true });
				const panel = wrapper.get('[data-testid="agent-background-jobs"]');
				const trigger = panel.get('button');
				await trigger.trigger('click');
				backgroundJobsMock.value = [
					{ ...job, status: 'completed', settledAt: '2026-09-09T10:00:31Z' },
					{ ...job, id: 'job-2', status: 'failed', settledAt: '2026-09-09T10:00:32Z' },
				];

				if (hasPlan)
					livePlan.value = planView({
						document: { title: 'Research', items: [planTask(1, 'done'), planTask(2, 'failed')] },
					});

				await flushPromises();

				expect(wrapper.find('[data-testid="agent-background-jobs"]').exists()).toBe(false);
				expect(wrapper.findComponent({ name: 'ChatInputBase' }).props('disabled')).toBe(false);
				expect(
					wrapper.getComponent({ name: 'AgentChatMessageList' }).props('preparingSummary'),
				).toBe(true);

				await vi.advanceTimersByTimeAsync(AGENT_SUMMARY_WAIT_TIMEOUT);

				const list = wrapper.getComponent({ name: 'AgentChatMessageList' });

				expect(list.props('preparingSummary')).toBe(false);
				expect(list.props('summaryMissing')).toBe(true);
				expect(vi.getTimerCount()).toBe(0);

				backgroundJobsMock.value = [];
				await flushPromises();

				expect(wrapper.find('[data-testid="agent-background-jobs"]').exists()).toBe(false);

				wrapper.unmount();
			},
		);

		it('shows waiting workflows and links to the current parent session trace', async () => {
			backgroundJobsMock.value = [
				job,
				{ ...job, id: 'job-2', kind: 'workflow', title: 'Forecast refresh' },
				{ ...job, id: 'job-3', kind: 'approval', title: 'Publish forecast' },
			];
			const wrapper = mountPanel({ backgroundJobsActive: true, continueSessionId: 't1' });
			expect(wrapper.find('[data-testid="agent-background-jobs-trace"]').exists()).toBe(false);
			const trigger = wrapper.get('[data-testid="agent-background-jobs"] button');
			await trigger.trigger('click');
			const workflow = wrapper.findAll('li')[1];
			expect(workflow.text()).toBe('Workflow — Forecast refresh');
			expect(wrapper.findAll('li')[2].text()).toBe('Approval for Publish forecast');
			expect(workflow.get('[role="img"]').attributes('aria-label')).toBe('Waiting');
			expect(workflow.findComponent({ name: 'N8nIcon' }).props()).toMatchObject({
				icon: 'circle',
			});
			const link = wrapper.get('[data-testid="agent-background-jobs-trace"]');
			expect(link.text()).toBe('View trace');
			expect(link.attributes('href')).toBe('/projects/p1/agents/a1/sessions/t1');
			expect(
				trigger.element.compareDocumentPosition(link.element) & Node.DOCUMENT_POSITION_FOLLOWING,
			).toBeTruthy();
			await link.trigger('click');
			await flushPromises();
			expect(wrapper.vm.$router.currentRoute.value).toMatchObject({
				name: AGENT_SESSION_DETAIL_VIEW,
				params: { projectId: 'p1', agentId: 'a1', threadId: 't1' },
			});
			await wrapper.setProps({ continueSessionId: 't2' });
			const newTrigger = wrapper.get('[data-testid="agent-background-jobs"] button');
			expect(newTrigger.attributes('aria-expanded')).toBe('false');
			await newTrigger.trigger('click');
			expect(wrapper.get('[data-testid="agent-background-jobs-trace"]').attributes('href')).toBe(
				'/projects/p1/agents/a1/sessions/t2',
			);
			wrapper.unmount();
		});

		it('keeps n8n Chat background controls without a trace link and stops through Stop all tasks', async () => {
			backgroundJobsMock.value = [job];
			const wrapper = mountPanel({
				backgroundJobsActive: true,
				continueSessionId: 't1',
				channel: 'n8n-chat',
			});
			const panel = wrapper.get('[data-testid="agent-background-jobs"]');
			await panel.get('button').trigger('click');

			// `/sessions/<threadId>` is the builder's session view, which needs
			// `agent:read` — a chat-only n8n Chat member only has `agent:execute`.
			expect(wrapper.find('[data-testid="agent-background-jobs-trace"]').exists()).toBe(false);

			await wrapper.get('[data-testid="agent-background-jobs-stop"]').trigger('click');

			expect(stopPlanMock).toHaveBeenCalledOnce();

			wrapper.unmount();
		});

		it.each([
			['completed', 'Completed', 'circle-check'],
			['failed', 'Failed', 'circle-x'],
			['cancelled', 'Canceled', 'circle-x'],
		] as const)('shows the %s status without a spinner', async (status, label, icon) => {
			backgroundJobsMock.value = [
				{ ...job, status },
				{ ...job, id: 'job-2' },
			];
			const wrapper = mountPanel({ backgroundJobsActive: true });
			await wrapper.get('[data-testid="agent-background-jobs"] button').trigger('click');
			const statusIcon = wrapper.get(`[data-status="${status}"]`);
			expect(statusIcon.attributes('aria-label')).toBe(label);
			expect(statusIcon.findComponent({ name: 'N8nIcon' }).props()).toMatchObject({
				icon,
			});
			wrapper.unmount();
		});

		it('advances the local timer through an hour and stops it after the panel hides', async () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date('2026-09-09T10:59:59Z'));
			const wrapper = mountPanel({ backgroundJobsActive: true });
			backgroundJobsMock.value = [
				{ ...job, status: 'completed' },
				{ ...job, id: 'job-2', startedAt: '2026-09-09T10:59:00.000Z' },
			];
			await flushPromises();
			expect(wrapper.get('[data-testid="agent-background-jobs-timer"]').text()).toBe('59:59');
			await vi.advanceTimersByTimeAsync(1000);
			expect(wrapper.get('[data-testid="agent-background-jobs-timer"]').text()).toBe('1:00:00');
			backgroundJobsMock.value = [];
			await flushPromises();
			expect(vi.getTimerCount()).toBe(0);
			wrapper.unmount();
		});

		it('does not show background tasks outside the active preview', () => {
			backgroundJobsMock.value = [job];
			const wrapper = mountPanel();
			expect(wrapper.find('[data-testid="agent-background-jobs"]').exists()).toBe(false);
			wrapper.unmount();
		});
	});

	it('refreshes history when the preview reopens', async () => {
		isStreamingMock.value = true;
		const wrapper = mountPanel({ visible: false });
		expect(refreshMock).not.toHaveBeenCalled();
		await wrapper.setProps({ visible: true });
		expect(refreshMock).toHaveBeenCalledTimes(1);
		await wrapper.setProps({ visible: false });
		expect(refreshMock).toHaveBeenCalledTimes(1);
		expect(stopGeneratingMock).not.toHaveBeenCalled();
		isStreamingMock.value = false;
		wrapper.unmount();
	});

	it('formats conversation markdown in message order with speaker labels', async function formatsConversation() {
		messagesMock.value = [
			{ id: 'user-1', role: 'user', content: '  Hello  ', status: 'success' },
			{ id: 'assistant-1', role: 'assistant', content: '\n**Welcome**\n', status: 'success' },
			{ id: 'assistant-2', role: 'assistant', content: ' \n ', status: 'success' },
			{ id: 'user-2', role: 'user', content: 'Next question', status: 'success' },
		];
		const wrapper = mountPanel();

		await expect(wrapper.vm.getConversationMarkdown()).resolves.toBe(
			'**User:**\n\nHello\n\n---\n\n**Agent:**\n\n**Welcome**\n\n---\n\n**User:**\n\nNext question',
		);
	});

	it('returns empty markdown without messages', async function formatsEmptyConversation() {
		const wrapper = mountPanel();

		await expect(wrapper.vm.getConversationMarkdown()).resolves.toBe('');
	});

	it('returns empty markdown when messages contain only whitespace', async function skipsBlankMessages() {
		messagesMock.value = [
			{ id: 'user-1', role: 'user', content: ' \n\t ', status: 'success' },
			{ id: 'assistant-1', role: 'assistant', content: '', status: 'success' },
		];
		const wrapper = mountPanel();

		await expect(wrapper.vm.getConversationMarkdown()).resolves.toBe('');
	});

	it('uses the live agent name in the normal chat placeholder', async () => {
		const wrapper = mountPanel();
		const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });

		expect(chatInput.props('placeholder')).toBe('Message Agent…');

		await wrapper.setProps({
			agentConfig: { ...defaultAgentConfig, name: 'Support Agent' },
		});

		expect(chatInput.props('placeholder')).toBe('Message Support Agent…');
	});

	it.each([
		['a missing config', null],
		['a blank agent name', { ...defaultAgentConfig, name: '   ' }],
	] satisfies Array<[string, AgentJsonConfig | null]>)(
		'uses the generic chat placeholder for %s',
		(_description, agentConfig) => {
			const wrapper = mountPanel({ agentConfig });
			const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });

			expect(chatInput.props('placeholder')).toBe('agents.chat.input.placeholder');
		},
	);

	it('emits the loaded history count with the session that produced it', () => {
		const wrapper = mountPanel({
			continueSessionId: 'session-1',
			agentConfig: null,
		});

		expect(onHistoryLoaded).toBeDefined();
		onHistoryLoaded?.(3);

		expect(wrapper.emitted('continue-loaded')).toEqual([[{ sessionId: 'session-1', count: 3 }]]);
	});

	it('forwards Fix with Assistant metadata from the message list', () => {
		messagesMock.value = [
			{ id: 'assistant-1', role: 'assistant', content: 'Failed', status: 'error' },
		];
		const fixEvent = {
			executionId: 'execution-1',
			failures: [
				{
					toolCallId: 'call-1',
					toolName: 'http_request',
					toolDisplayName: 'HTTP request',
					error: 'Request failed',
				},
			],
		};
		const wrapper = mountPanel();

		wrapper.findComponent({ name: 'AgentChatMessageList' }).vm.$emit('send-to-assistant', fixEvent);

		expect(wrapper.emitted('send-to-assistant')).toEqual([[fixEvent]]);
	});

	/**
	 * A non-approval interactive card (`chat_action`) — these put the chat
	 * input into cancel-and-steer mode. Approval cards keep ordinary input queued.
	 */
	function openInteractiveMessage(): ChatMessage {
		return {
			id: 'assistant-1',
			role: 'assistant',
			content: '',
			status: 'awaitingUser',
			interactive: {
				toolName: N8N_CHAT_ACTION_TOOL_NAME,
				toolCallId: 'tc-1',
				runId: 'run-1',
				input: {
					card: { components: [{ type: 'button', label: 'Pick Slack', value: 'slack' }] },
				},
			},
		};
	}

	it('awaits beforeSend before sending a chat message', async () => {
		const events: string[] = [];
		let resolveBeforeSend: () => void = () => {};
		const beforeSend = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					resolveBeforeSend = () => {
						events.push('beforeSend');
						resolve();
					};
				}),
		);
		sendMessageMock.mockImplementation(async () => {
			events.push('sendMessage');
		});

		const wrapper = mountPanel({ beforeSend });

		(
			wrapper.vm as unknown as { sendMessageFromOutside: (message: string) => void }
		).sendMessageFromOutside('update config');
		await flushPromises();

		expect(beforeSend).toHaveBeenCalledTimes(1);
		expect(sendMessageMock).not.toHaveBeenCalled();

		resolveBeforeSend();
		await flushPromises();

		expect(sendMessageMock).toHaveBeenCalledWith(
			'update config',
			undefined,
			expect.any(Function),
			undefined,
			undefined,
		);
		expect(events).toEqual(['beforeSend', 'sendMessage']);
	});

	describe('clientContext', () => {
		const send = (wrapper: ReturnType<typeof mountPanel>, text: string) =>
			(
				wrapper.vm as unknown as { sendMessageFromOutside: (message: string) => void }
			).sendMessageFromOutside(text);

		it('builds the client context after beforeSend and sends it with the message', async () => {
			const events: string[] = [];
			const beforeSend = vi.fn(() => {
				events.push('beforeSend');
			});
			const clientContext = vi.fn(() => {
				events.push('clientContext');
				return { timeZone: 'Europe/Helsinki' };
			});
			sendMessageMock.mockResolvedValue('sent');
			const wrapper = mountPanel({ beforeSend, clientContext });

			send(wrapper, 'hello');
			await flushPromises();

			expect(events).toEqual(['beforeSend', 'clientContext']);
			expect(sendMessageMock).toHaveBeenCalledWith(
				'hello',
				undefined,
				expect.any(Function),
				{
					timeZone: 'Europe/Helsinki',
				},
				undefined,
			);
			wrapper.unmount();
		});

		it('builds a fresh client context for each message', async () => {
			let count = 0;
			const clientContext = vi.fn(() => ({ count: ++count }));
			sendMessageMock.mockResolvedValue('sent');
			const wrapper = mountPanel({ clientContext });

			send(wrapper, 'first');
			await flushPromises();
			send(wrapper, 'second');
			await flushPromises();

			expect(sendMessageMock.mock.calls.map((call) => call[3])).toEqual([
				{ count: 1 },
				{ count: 2 },
			]);
			wrapper.unmount();
		});

		it('sends the client context of an outside message with that message only', async () => {
			const clientContext = vi.fn(() => ({ timeZone: 'Europe/Helsinki' }));
			sendMessageMock.mockResolvedValue('sent');
			const wrapper = mountPanel({ clientContext });
			const vm = wrapper.vm as unknown as {
				sendMessageFromOutside: (
					message: string,
					files?: File[],
					clientContext?: Record<string, unknown>,
				) => void;
			};

			vm.sendMessageFromOutside('first', [], { context: { workflowId: 'wf-1' } });
			await flushPromises();
			sendMessageMock.mock.lastCall?.[2]?.();
			vm.sendMessageFromOutside('second');
			await flushPromises();

			expect(sendMessageMock.mock.calls.map((call) => call[3])).toEqual([
				{ timeZone: 'Europe/Helsinki', context: { workflowId: 'wf-1' } },
				{ timeZone: 'Europe/Helsinki' },
			]);
			wrapper.unmount();
		});
	});

	it('retains an outside prompt during initial loading and consumes it only after acceptance', async () => {
		isLoadingHistoryMock.value = true;
		isStreamingMock.value = true;
		const response = Promise.withResolvers<'sent'>();
		sendMessageMock.mockReturnValueOnce(response.promise);
		const wrapper = mountPanel();
		const input = wrapper.findComponent({ name: 'ChatInputBase' });
		expect(input.props('showStopButton')).toBe(false);
		(
			wrapper.vm as unknown as { sendMessageFromOutside: (message: string) => void }
		).sendMessageFromOutside('Test this task');
		await flushPromises();
		expect(input.props('canSubmit')).toBe(false);
		expect(input.props('showStopButton')).toBe(false);
		expect(input.props('modelValue')).toBe('Test this task');
		expect(sendMessageMock).not.toHaveBeenCalled();
		expect(trackSubmittedMessageMock).not.toHaveBeenCalled();
		expect(wrapper.emitted('initial-consumed')).toBeUndefined();

		isLoadingHistoryMock.value = false;
		await flushPromises();
		expect(input.props('showStopButton')).toBe(false);
		expect(sendMessageMock).toHaveBeenCalledExactlyOnceWith(
			'Test this task',
			undefined,
			expect.any(Function),
			undefined,
			undefined,
		);
		expect(wrapper.emitted('initial-consumed')).toBeUndefined();
		expect(trackSubmittedMessageMock).not.toHaveBeenCalled();
		sendMessageMock.mock.lastCall?.[2]?.();
		response.resolve('sent');
		await flushPromises();
		expect(input.props('modelValue')).toBe('');
		expect(input.props('showStopButton')).toBe(true);
		expect(wrapper.emitted('initial-consumed')).toEqual([[]]);
		expect(trackSubmittedMessageMock).toHaveBeenCalledOnce();
		wrapper.unmount();
	});

	it('sends files queued with an outside message, surviving the blocked-on-history-load retry', async () => {
		isLoadingHistoryMock.value = true;
		const file = new File(['content'], 'notes.png', { type: 'image/png' });
		const wrapper = mountPanel();

		(
			wrapper.vm as unknown as {
				sendMessageFromOutside: (message: string, files?: File[]) => void;
			}
		).sendMessageFromOutside('Test this task', [file]);
		await flushPromises();
		expect(sendMessageMock).not.toHaveBeenCalled();

		isLoadingHistoryMock.value = false;
		await flushPromises();
		expect(sendMessageMock).toHaveBeenCalledExactlyOnceWith(
			'Test this task',
			[file],
			expect.any(Function),
			undefined,
			undefined,
		);
		wrapper.unmount();
	});

	it('sends an outside message that carries only files', async () => {
		const file = new File(['content'], 'notes.png', { type: 'image/png' });
		const wrapper = mountPanel();

		(
			wrapper.vm as unknown as {
				sendMessageFromOutside: (message: string, files?: File[]) => void;
			}
		).sendMessageFromOutside('', [file]);
		await flushPromises();

		expect(sendMessageMock).toHaveBeenCalledExactlyOnceWith(
			'',
			[file],
			expect.any(Function),
			undefined,
			undefined,
		);
		wrapper.unmount();
	});

	it('sends an outside message on the first call when inputDraft is controlled by the parent', async () => {
		const response = Promise.withResolvers<'sent'>();
		sendMessageMock.mockReturnValueOnce(response.promise);
		const wrapper = mountPanel({ inputDraft: '' });

		(
			wrapper.vm as unknown as { sendMessageFromOutside: (message: string) => void }
		).sendMessageFromOutside('Summarise the tickets that came in this morning');
		await flushPromises();

		expect(sendMessageMock).toHaveBeenCalledExactlyOnceWith(
			'Summarise the tickets that came in this morning',
			undefined,
			expect.any(Function),
			undefined,
			undefined,
		);
		sendMessageMock.mock.lastCall?.[2]?.();
		response.resolve('sent');
		await flushPromises();

		expect(wrapper.emitted('update:inputDraft')?.at(-1)).toEqual(['']);
		wrapper.unmount();
	});

	it('preserves a newer user draft typed while an outside message is awaiting acceptance', async () => {
		const response = Promise.withResolvers<'sent'>();
		sendMessageMock.mockReturnValueOnce(response.promise);
		messagesMock.value = [
			{
				id: 'existing-1',
				role: 'user',
				content: 'Earlier message',
			},
		];
		const wrapper = mountPanel({ inputDraft: '' });

		(
			wrapper.vm as unknown as { sendMessageFromOutside: (message: string) => void }
		).sendMessageFromOutside('Handed off prompt');
		await flushPromises();

		expect(sendMessageMock).toHaveBeenCalledExactlyOnceWith(
			'Handed off prompt',
			undefined,
			expect.any(Function),
			undefined,
			undefined,
		);
		const onAccepted = sendMessageMock.mock.lastCall?.[2];
		expect(onAccepted).toBeTypeOf('function');

		const draftEventsBeforeAccept = wrapper.emitted('update:inputDraft')?.length ?? 0;
		await wrapper.setProps({ inputDraft: 'User typed something new' });
		onAccepted?.();
		response.resolve('sent');
		await flushPromises();

		expect(wrapper.emitted('update:inputDraft')).toHaveLength(draftEventsBeforeAccept);
		expect(wrapper.emitted('update:inputDraft')).not.toContainEqual(['']);
		expect(wrapper.findComponent({ name: 'ChatInputBase' }).props('modelValue')).toBe(
			'User typed something new',
		);
		wrapper.unmount();
	});

	it('sends the task id of an outside message with that message only', async () => {
		sendMessageMock.mockResolvedValue('sent');
		const wrapper = mountPanel({ newSession: true });
		const panel = wrapper.vm as unknown as {
			sendMessageFromOutside: (
				message: string,
				files?: File[],
				clientContext?: Record<string, unknown>,
				scheduleTest?: { taskId: string },
			) => void;
		};

		panel.sendMessageFromOutside('Summarize', undefined, undefined, { taskId: 'task-1' });
		await flushPromises();
		sendMessageMock.mock.lastCall?.[2]?.();
		await flushPromises();
		panel.sendMessageFromOutside('Follow up');
		await flushPromises();

		expect(sendMessageMock).toHaveBeenNthCalledWith(
			1,
			'Summarize',
			undefined,
			expect.any(Function),
			undefined,
			{ taskId: 'task-1' },
		);
		expect(sendMessageMock).toHaveBeenNthCalledWith(
			2,
			'Follow up',
			undefined,
			expect.any(Function),
			undefined,
			undefined,
		);
		wrapper.unmount();
	});

	describe('schedule test sessions', () => {
		afterEach(() => localStorage.clear());

		it('locks the composer and offers a new test or a new chat', async () => {
			sessionTestTaskIdMock.value = 'task-1';
			const wrapper = mountPanel();
			const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });

			expect(chatInput.props('disabled')).toBe(true);
			expect(chatInput.props('placeholder')).toBe('');
			chatInput.vm.$emit('update:modelValue', 'Follow up');
			await nextTick();
			expect(chatInput.props('canSubmit')).toBe(false);

			await wrapper.get('[data-testid="agent-schedule-test-run-again"]').trigger('click');
			await wrapper.get('[data-testid="agent-schedule-test-chat"]').trigger('click');

			expect(wrapper.emitted('schedule-test-run-again')).toEqual([['task-1']]);
			expect(wrapper.emitted('schedule-test-chat')).toHaveLength(1);
			wrapper.unmount();
		});

		it('hides the notice across agents and schedules only for the user who dismissed it', async () => {
			const usersStore = useUsersStore();
			usersStore.currentUserId = 'user-1';
			sessionTestTaskIdMock.value = 'task-1';
			const wrapper = mountPanel();
			const notice = '[data-testid="agent-schedule-test-notice"]';

			await wrapper.get('[data-testid="agent-schedule-test-dismiss"]').trigger('click');

			expect(wrapper.find(notice).exists()).toBe(false);
			const chatInput = wrapper.getComponent({ name: 'ChatInputBase' });
			expect(chatInput.props('disabled')).toBe(true);
			expect(chatInput.props('placeholder')).toBe('');
			wrapper.unmount();

			sessionTestTaskIdMock.value = 'task-2';
			const otherAgent = mountPanel({ agentId: 'a2' });
			expect(otherAgent.find(notice).exists()).toBe(false);

			usersStore.currentUserId = 'user-2';
			await nextTick();
			expect(otherAgent.find(notice).exists()).toBe(true);
		});

		it('keeps Stop while the test runs', async () => {
			sessionTestTaskIdMock.value = 'task-1';
			isStreamingMock.value = true;
			const wrapper = mountPanel();
			const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });

			expect(chatInput.props('showStopButton')).toBe(true);
			chatInput.vm.$emit('stop');
			await flushPromises();

			expect(stopGeneratingMock).toHaveBeenCalledTimes(1);
			wrapper.unmount();
		});

		it('keeps Stop with leftover draft text, because the locked composer cannot clear it', async () => {
			sessionTestTaskIdMock.value = 'task-1';
			isStreamingMock.value = true;
			const wrapper = mountPanel({ inputDraft: 'Left over' });
			await nextTick();

			expect(wrapper.findComponent({ name: 'ChatInputBase' }).props('showStopButton')).toBe(true);
			wrapper.unmount();
		});

		it('keeps inline approvals', async () => {
			sessionTestTaskIdMock.value = 'task-1';
			messagesMock.value = [
				{
					...openInteractiveMessage(),
					interactive: {
						toolName: APPROVAL_TOOL_NAME,
						toolCallId: 'tc-1',
						runId: 'run-1',
						input: { type: 'approval', toolName: 'send_message', args: {} },
					},
				},
			];
			const wrapper = mountPanel({ continueSessionId: 't1' });
			await nextTick();

			expect(wrapper.find('[data-testid="agent-chat-approvals"]').exists()).toBe(true);
			wrapper.unmount();
		});

		it('offers no resend after a failed test, so the locked composer gets no text', async () => {
			sessionTestTaskIdMock.value = 'task-1';
			messagesMock.value = [
				{ id: 'user', role: 'user', content: 'Summarize the inbox' },
				{
					id: 'error',
					role: 'assistant',
					content: 'The model finished without returning an answer.',
					status: 'error',
				},
			];
			const wrapper = mountPanel();
			await flushPromises();
			const list = wrapper.findComponent({ name: 'AgentChatMessageList' });

			expect(list.props('retryMessageId')).toBeUndefined();
			list.vm.$emit('retry', 'user');
			await flushPromises();
			expect(sendMessageMock).not.toHaveBeenCalled();
			expect(wrapper.findComponent({ name: 'ChatInputBase' }).props('modelValue')).toBe('');
			wrapper.unmount();
		});

		it('disables Run again while Preview cannot open', async () => {
			sessionTestTaskIdMock.value = 'task-1';
			const issues: AgentConfigValidationIssue[] = [
				{ code: 'missing_required', path: 'model', capability: { kind: 'agent' } },
			];
			const wrapper = mountPanel({
				scheduleTestDisabledReason: 'Fix the agent first',
				scheduleTestValidationIssues: issues,
			});
			const runAgain = wrapper.get<HTMLButtonElement>(
				'[data-testid="agent-schedule-test-run-again"]',
			);

			expect(runAgain.element.disabled).toBe(true);
			// Focusable, so keyboard users reach the tooltip.
			expect(runAgain.element.hasAttribute('focusable-when-disabled')).toBe(true);
			const tooltip = wrapper
				.findComponent({ name: 'AgentScheduleTestNotice' })
				.findComponent({ name: 'AgentValidationTooltip' });
			expect(tooltip.props()).toMatchObject({
				disabled: false,
				fallback: 'Fix the agent first',
				action: 'preview',
				issues,
			});
			await runAgain.trigger('click');
			await wrapper.get('[data-testid="agent-schedule-test-chat"]').trigger('click');
			expect(wrapper.emitted('schedule-test-run-again')).toBeUndefined();
			expect(wrapper.emitted('schedule-test-chat')).toHaveLength(1);
			wrapper.unmount();
		});

		it('shows no notice in a normal session', () => {
			const wrapper = mountPanel();

			expect(wrapper.find('[data-testid="agent-schedule-test-notice"]').exists()).toBe(false);
			expect(wrapper.findComponent({ name: 'ChatInputBase' }).props('disabled')).toBe(false);
			wrapper.unmount();
		});
	});

	it('submits an outside message while the current stream runs', async () => {
		const response = Promise.withResolvers<'sent'>();
		sendMessageMock.mockReturnValueOnce(response.promise);
		isStreamingMock.value = true;
		const wrapper = mountPanel();
		const input = wrapper.findComponent({ name: 'ChatInputBase' });
		expect(input.props('showStopButton')).toBe(true);

		(
			wrapper.vm as unknown as { sendMessageFromOutside: (message: string) => void }
		).sendMessageFromOutside('Test these instructions');
		await flushPromises();

		expect(input.props('modelValue')).toBe('Test these instructions');
		expect(input.props('showStopButton')).toBe(false);
		expect(wrapper.emitted('initial-consumed')).toBeUndefined();

		expect(sendMessageMock).toHaveBeenCalledExactlyOnceWith(
			'Test these instructions',
			undefined,
			expect.any(Function),
			undefined,
			undefined,
		);
		sendMessageMock.mock.lastCall?.[2]?.();
		await nextTick();
		expect(input.props('showStopButton')).toBe(true);
		expect(wrapper.emitted('initial-consumed')).toEqual([[]]);
		wrapper.unmount();
		response.resolve('sent');
		await flushPromises();
	});

	it('does not consume a queued message when its session changes during send', async () => {
		const response = Promise.withResolvers<'sent'>();
		sendMessageMock.mockReturnValueOnce(response.promise);
		const wrapper = mountPanel({ continueSessionId: 'session-1' });

		(
			wrapper.vm as unknown as { sendMessageFromOutside: (message: string) => void }
		).sendMessageFromOutside('update config');
		await vi.waitFor(() => expect(sendMessageMock).toHaveBeenCalledOnce());
		await wrapper.setProps({ continueSessionId: 'session-2' });
		isStreamingMock.value = true;
		response.resolve('sent');
		await flushPromises();

		expect(wrapper.emitted('initial-consumed')).toBeUndefined();
		wrapper.unmount();
	});

	it.each([
		[
			'the session changes',
			async (wrapper: ReturnType<typeof mountPanel>) => {
				await wrapper.setProps({ continueSessionId: 'session-2' });
			},
		],
		['the panel unmounts', async (wrapper: ReturnType<typeof mountPanel>) => wrapper.unmount()],
	])('does not send a message after beforeSend resolves if %s', async (_condition, invalidate) => {
		const beforeSend = Promise.withResolvers<void>();
		const wrapper = mountPanel({
			continueSessionId: 'session-1',
			beforeSend: () => beforeSend.promise,
		});

		(
			wrapper.vm as unknown as { sendMessageFromOutside: (message: string) => void }
		).sendMessageFromOutside('update config');
		await flushPromises();
		await invalidate(wrapper);
		beforeSend.resolve();
		await flushPromises();

		expect(sendMessageMock).not.toHaveBeenCalled();
	});

	it('does not send a message if the session changes while preparing telemetry', async () => {
		const fingerprint = Promise.withResolvers<AgentConfigFingerprint>();
		vi.mocked(buildAgentConfigFingerprint).mockReturnValueOnce(fingerprint.promise);
		const wrapper = mountPanel({ continueSessionId: 'session-1' });

		(
			wrapper.vm as unknown as { sendMessageFromOutside: (message: string) => void }
		).sendMessageFromOutside('update config');
		await vi.waitFor(() => expect(buildAgentConfigFingerprint).toHaveBeenCalledOnce());
		await wrapper.setProps({ continueSessionId: 'session-2' });
		fingerprint.resolve({
			skills: [],
			tasks: [],
			triggers: [],
			memory: null,
			config_version: 'test-version',
		});
		await flushPromises();

		expect(sendMessageMock).not.toHaveBeenCalled();
	});

	it.each([
		{ state: 'streaming', busy: isStreamingMock },
		{ state: 'cancellation', busy: isCancellingMock },
	])('submits when $state starts during telemetry preparation', async ({ busy }) => {
		const fingerprint = Promise.withResolvers<AgentConfigFingerprint>();
		vi.mocked(buildAgentConfigFingerprint).mockReturnValueOnce(fingerprint.promise);
		const wrapper = mountPanel();
		const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });
		const draft = '  keep this draft  ';
		const file = new File(['notes'], 'notes.png', { type: 'image/png' });
		chatInput.vm.$emit('update:modelValue', draft);
		chatInput.vm.$emit('files-selected', [file]);
		chatInput.vm.$emit('submit');
		await vi.waitFor(() => expect(buildAgentConfigFingerprint).toHaveBeenCalledOnce());

		busy.value = true;
		fingerprint.resolve({
			skills: [],
			tasks: [],
			triggers: [],
			memory: null,
			config_version: 'test-version',
		});
		await flushPromises();
		expect(sendMessageMock).toHaveBeenCalledExactlyOnceWith(
			draft.trim(),
			[file],
			expect.any(Function),
			undefined,
			undefined,
		);
		sendMessageMock.mock.lastCall?.[2]?.();
		await nextTick();
		expect(chatInput.props('modelValue')).toBe('');
		wrapper.unmount();
	});

	it('submits while suspended-run cancellation is pending', async () => {
		isCancellingMock.value = true;
		const wrapper = mountPanel();

		(
			wrapper.vm as unknown as { sendMessageFromOutside: (message: string) => void }
		).sendMessageFromOutside('keep this draft');
		await flushPromises();

		const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });
		expect(chatInput.props('modelValue')).toBe('keep this draft');
		expect(chatInput.props('disabled')).toBe(false);
		expect(sendMessageMock).toHaveBeenCalledWith(
			'keep this draft',
			undefined,
			expect.any(Function),
			undefined,
			undefined,
		);
		wrapper.unmount();
	});

	it.each(['sent', 'busy'] as const)(
		'keeps edits and attachments while a submitted message is %s',
		async (outcome) => {
			const response = Promise.withResolvers<'sent' | 'busy'>();
			sendMessageMock.mockImplementationOnce(() => {
				isSubmittingMock.value = true;
				return response.promise;
			});
			const wrapper = mountPanel();
			const input = wrapper.findComponent({ name: 'ChatInputBase' });
			const file = new File(['notes'], 'notes.png', { type: 'image/png' });
			input.vm.$emit('update:modelValue', 'original draft');
			input.vm.$emit('files-selected', [file]);
			input.vm.$emit('submit');
			await flushPromises();
			expect(input.props('disabled')).toBe(false);
			expect(input.props('canSubmit')).toBe(false);
			input.vm.$emit('update:modelValue', 'edited draft');
			const nextFile = new File(['more'], 'more.png', { type: 'image/png' });
			input.vm.$emit('files-selected', [nextFile]);
			messagesMock.value = [
				{ id: 'snapshot', role: 'assistant', content: 'progress', status: 'streaming' },
			];
			if (outcome === 'sent') sendMessageMock.mock.lastCall?.[2]?.();
			isSubmittingMock.value = false;
			response.resolve(outcome);
			await flushPromises();
			expect(input.props('modelValue')).toBe('edited draft');
			input.vm.$emit('submit');
			await flushPromises();
			expect(sendMessageMock).toHaveBeenLastCalledWith(
				'edited draft',
				outcome === 'busy' ? [file, nextFile] : [nextFile],
				expect.any(Function),
				undefined,
				undefined,
			);
			wrapper.unmount();
		},
	);

	it('shows an open question card in place of the composer', async () => {
		messagesMock.value = [openInteractiveMessage()];

		const wrapper = mountPanel();
		await flushPromises();

		expect(wrapper.get('[data-testid="agent-chat-approvals"]').text()).toContain('Pick Slack');
		expect(wrapper.findComponent({ name: 'ChatInputBase' }).exists()).toBe(false);
		wrapper.unmount();
	});

	it('calls cancelAndSteer (not sendMessage) when the user submits while an interactive question is open', async () => {
		messagesMock.value = [openInteractiveMessage()];

		const wrapper = mountPanel();

		(
			wrapper.vm as unknown as { sendMessageFromOutside: (message: string) => void }
		).sendMessageFromOutside('go another direction');
		await flushPromises();

		expect(cancelAndSteerMock).toHaveBeenCalledWith('go another direction', expect.any(Function));
		expect(sendMessageMock).not.toHaveBeenCalled();
	});

	it('tracks a sent message to the n8n Chat channel on the normal send path, as a new thread', async () => {
		messagesMock.value = [];
		const response = Promise.withResolvers<'sent'>();
		sendMessageMock.mockReturnValueOnce(response.promise);
		const wrapper = mountPanel({ channel: 'n8n-chat', continueSessionId: 'thread-1' });

		(
			wrapper.vm as unknown as { sendMessageFromOutside: (message: string) => void }
		).sendMessageFromOutside('Hi there');
		await flushPromises();
		sendMessageMock.mock.lastCall?.[2]?.();
		response.resolve('sent');
		await flushPromises();

		expect(trackSentMessageToN8nChatAgentMock).toHaveBeenCalledWith({
			agentId: 'a1',
			threadId: 'thread-1',
			isNewThread: true,
		});
		// The preview chat metric counts only builder test messages.
		expect(trackSubmittedMessageMock).not.toHaveBeenCalled();
		expect(buildAgentConfigFingerprint).not.toHaveBeenCalled();
		wrapper.unmount();
	});

	it('tracks a sent message to the n8n Chat channel as not-new when the thread already had messages', async () => {
		messagesMock.value = [{ id: 'm1', role: 'user', content: 'hi', status: 'success' }];
		const response = Promise.withResolvers<'sent'>();
		sendMessageMock.mockReturnValueOnce(response.promise);
		const wrapper = mountPanel({ channel: 'n8n-chat', continueSessionId: 'thread-2' });

		(
			wrapper.vm as unknown as { sendMessageFromOutside: (message: string) => void }
		).sendMessageFromOutside('Hi again');
		await flushPromises();
		sendMessageMock.mock.lastCall?.[2]?.();
		response.resolve('sent');
		await flushPromises();

		expect(trackSentMessageToN8nChatAgentMock).toHaveBeenCalledWith({
			agentId: 'a1',
			threadId: 'thread-2',
			isNewThread: false,
		});
		wrapper.unmount();
	});

	it('tracks a sent message to the n8n Chat channel on the cancel-and-steer path', async () => {
		messagesMock.value = [openInteractiveMessage()];
		const wrapper = mountPanel({ channel: 'n8n-chat', continueSessionId: 'thread-3' });

		(
			wrapper.vm as unknown as { sendMessageFromOutside: (message: string) => void }
		).sendMessageFromOutside('go another direction');
		await flushPromises();
		// Simulate `cancelAndSteer` accepting the message, same as `sendMessage`'s callback.
		cancelAndSteerMock.mock.lastCall?.[1]?.();
		await flushPromises();

		expect(trackSentMessageToN8nChatAgentMock).toHaveBeenCalledWith({
			agentId: 'a1',
			threadId: 'thread-3',
			// An open interactive question means the thread already had messages.
			isNewThread: false,
		});
	});

	it('does not track a sent message when the channel is not n8n-chat', async () => {
		messagesMock.value = [];
		const response = Promise.withResolvers<'sent'>();
		sendMessageMock.mockReturnValueOnce(response.promise);
		const wrapper = mountPanel({ continueSessionId: 'thread-4' });

		(
			wrapper.vm as unknown as { sendMessageFromOutside: (message: string) => void }
		).sendMessageFromOutside('Hi there');
		await flushPromises();
		sendMessageMock.mock.lastCall?.[2]?.();
		response.resolve('sent');
		await flushPromises();

		expect(trackSentMessageToN8nChatAgentMock).not.toHaveBeenCalled();
		expect(trackSubmittedMessageMock).toHaveBeenCalledOnce();
		wrapper.unmount();
	});

	it('keeps a steering draft after a busy rejection without retrying it', async () => {
		messagesMock.value = [openInteractiveMessage()];
		cancelAndSteerMock.mockResolvedValueOnce('busy');
		const wrapper = mountPanel();
		(
			wrapper.vm as unknown as { sendMessageFromOutside: (message: string) => void }
		).sendMessageFromOutside('keep this direction');
		await flushPromises();
		expect(wrapper.emitted('initial-consumed')).toBeUndefined();
		isStreamingMock.value = true;
		await nextTick();
		isStreamingMock.value = false;
		await flushPromises();
		expect(cancelAndSteerMock).toHaveBeenCalledOnce();
		// The card hides the composer. The draft is there when the card closes.
		messagesMock.value[0].interactive!.resolvedAt = 1;
		await flushPromises();
		expect(wrapper.findComponent({ name: 'ChatInputBase' }).props('modelValue')).toBe(
			'keep this direction',
		);
		wrapper.unmount();
	});

	it.each([true, false])(
		'restores the Assistant composer after approval without changing an active field (outside focus: %s)',
		async (focusOutside) => {
			const wrapper = mountPanel({ autofocus: true }, document.body);
			const outside = document.createElement('input');
			document.body.append(outside);
			try {
				await flushPromises();
				messagesMock.value = [
					{
						...openInteractiveMessage(),
						interactive: {
							toolName: APPROVAL_TOOL_NAME,
							toolCallId: 'tc-1',
							runId: 'run-1',
							input: { type: 'approval', toolName: 'send_message', args: {} },
						},
					},
				];
				await flushPromises();
				expect(wrapper.findComponent({ name: 'ChatInputBase' }).exists()).toBe(false);
				if (focusOutside) {
					outside.focus();
				} else if (document.activeElement instanceof HTMLElement) {
					document.activeElement.blur();
				}
				focusInputMock.mockClear();
				messagesMock.value[0].interactive!.resolvedAt = 1;
				await flushPromises();
				expect(wrapper.find('[data-testid="agent-chat-approvals"]').exists()).toBe(false);
				if (focusOutside) {
					expect(document.activeElement).toBe(outside);
					expect(focusInputMock).not.toHaveBeenCalled();
				} else {
					expect(document.activeElement).toBe(wrapper.get('textarea').element);
					expect(focusInputMock).toHaveBeenCalled();
				}
			} finally {
				wrapper.unmount();
				outside.remove();
			}
		},
	);

	it.each([
		{ action: 'allow-once', decision: { approved: true } },
		{ action: 'deny', decision: { approved: false } },
		{ action: 'always-allow', decision: { approved: true, scope: 'session' } },
	])(
		'replaces the composer until $action resolves, then restores its draft and focus',
		async ({ action, decision }) => {
			const wrapper = mountPanel({}, document.body);
			try {
				const composer = wrapper.findComponent({ name: 'ChatInputBase' });
				composer.vm.$emit('update:modelValue', 'Keep this draft');
				const file = new File(['notes'], 'notes.png', { type: 'image/png' });
				composer.vm.$emit('files-selected', [file]);
				messagesMock.value = [
					{
						...openInteractiveMessage(),
						interactive: {
							toolName: APPROVAL_TOOL_NAME,
							toolCallId: 'tc-1',
							runId: 'run-1',
							input: {
								type: 'approval',
								toolName: 'send_message',
								args: {},
								supportsSessionApproval: true,
							},
						},
					},
				];
				await nextTick();
				const approvals = wrapper.get('[data-testid="agent-chat-approvals"]');

				expect(approvals.find('[data-testid="agent-approval-task-title"]').exists()).toBe(false);
				expect(wrapper.findComponent({ name: 'ChatInputBase' }).exists()).toBe(false);
				expect(document.activeElement).toBe(
					approvals.get('[role="toolbar"] button[tabindex="0"]').element,
				);
				await approvals.get(`[data-test-id="approval-card-${action}"]`).trigger('click');
				expect(resumeMock).toHaveBeenCalledExactlyOnceWith({
					runId: 'run-1',
					toolCallId: 'tc-1',
					resumeData: decision,
				});

				messagesMock.value[0].interactive!.resolvedAt = 1;
				await flushPromises();
				expect(wrapper.find('[data-testid="agent-chat-approvals"]').exists()).toBe(false);
				const restoredComposer = wrapper.findComponent({ name: 'ChatInputBase' });
				expect(restoredComposer.props('modelValue')).toBe('Keep this draft');
				expect(document.activeElement).toBe(restoredComposer.get('textarea').element);
				restoredComposer.vm.$emit('submit');
				await flushPromises();
				expect(sendMessageMock).toHaveBeenCalledWith(
					'Keep this draft',
					[file],
					expect.any(Function),
					undefined,
					undefined,
				);
			} finally {
				wrapper.unmount();
			}
		},
	);

	it('focuses the open approval card on request, and reports it as an approval', async () => {
		const wrapper = mountPanel({}, document.body);
		try {
			messagesMock.value = [
				{
					...openInteractiveMessage(),
					interactive: {
						toolName: APPROVAL_TOOL_NAME,
						toolCallId: 'tc-1',
						runId: 'run-1',
						input: { type: 'approval', toolName: 'send_message', args: {} },
					},
				},
			];
			await flushPromises();
			if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
			const vm = wrapper.vm as unknown as FocusVm;

			vm.focusOpenInteraction();

			expect(vm.isAwaitingUserApproval).toBe(true);
			expect(document.activeElement).toBe(
				wrapper.get('[data-testid="agent-chat-approvals"] button').element,
			);
		} finally {
			wrapper.unmount();
		}
	});

	it('keeps the open approval card and its options in one scroll viewport', async () => {
		messagesMock.value = [
			{
				...openInteractiveMessage(),
				interactive: {
					toolName: APPROVAL_TOOL_NAME,
					toolCallId: 'tc-1',
					runId: 'run-1',
					input: { type: 'approval', toolName: 'send_message', args: {} },
				},
			},
		];
		const wrapper = mountPanel();
		try {
			await flushPromises();
			// jsdom has no layout. The 60vh limit is the guard against a card taller than the panel.
			const viewport = wrapper.get('[data-reka-scroll-area-viewport]');
			expect(viewport.attributes('style')).toContain('max-height: 60vh');
			const approvals = viewport.get('[data-testid="agent-chat-approvals"]');
			expect(approvals.find('article').exists()).toBe(true);
			expect(approvals.find('[data-test-id="approval-card-allow-once"]').exists()).toBe(true);
			expect(approvals.find('[data-test-id="approval-card-deny"]').exists()).toBe(true);
		} finally {
			wrapper.unmount();
		}
	});

	it('focuses the open question card on request', async () => {
		const wrapper = mountPanel({}, document.body);
		try {
			messagesMock.value = [openInteractiveMessage()];
			await flushPromises();
			if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
			const vm = wrapper.vm as unknown as FocusVm;

			vm.focusOpenInteraction();

			expect(vm.isAwaitingUserApproval).toBe(false);
			expect(document.activeElement).toBe(
				wrapper.get('[data-testid="agent-chat-approvals"] button').element,
			);
		} finally {
			wrapper.unmount();
		}
	});

	it.each(['resolved', 'stale', 'previous turn'] as const)(
		'keeps the composer available for a %s approval',
		(state) => {
			messagesMock.value = [
				{
					...openInteractiveMessage(),
					status: 'success',
					interactive: {
						toolName: APPROVAL_TOOL_NAME,
						toolCallId: 'tc-1',
						runId: state === 'stale' ? undefined : 'run-1',
						resolvedAt: state === 'resolved' ? 1 : undefined,
						input: { type: 'approval', toolName: 'send_message', args: {} },
						resolvedValue: { approved: true },
					},
				},
			];
			if (state === 'previous turn') {
				messagesMock.value.push({
					id: 'assistant-2',
					role: 'assistant',
					content: 'Done',
					status: 'success',
				});
			}

			const wrapper = mountPanel();
			const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });

			expect(chatInput.props('disabled')).toBe(false);
			expect(chatInput.props('placeholder')).toBe('Message Agent…');
			expect(wrapper.find('[data-testid="agent-chat-approvals"]').exists()).toBe(false);
			wrapper.unmount();
		},
	);

	it('blocks sending while a budget stop card is showing', async () => {
		messagesMock.value = [
			{
				id: 'assistant-1',
				role: 'assistant',
				content: '',
				status: 'success',
				budgetNotices: [{ id: 'notice-1', code: 'budget.monthly' }],
			},
		];
		const increaseBudget = vi.fn().mockResolvedValue(true);
		const wrapper = mountPanel({ increaseBudget });
		const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });
		chatInput.vm.$emit('update:modelValue', 'keep going');
		await nextTick();

		expect(chatInput.props('canSubmit')).toBe(false);
		chatInput.vm.$emit('submit');
		await flushPromises();
		expect(sendMessageMock).not.toHaveBeenCalled();

		wrapper.getComponent({ name: 'AgentChatMessageList' }).vm.$emit('increase-budget', {
			field: 'monthlyBudgetUsd',
			amount: 50,
		});
		await flushPromises();
		expect(increaseBudget).toHaveBeenCalledWith({ field: 'monthlyBudgetUsd', amount: 50 });
		expect(messagesMock.value[0]?.budgetNotices).toEqual([]);
		expect(chatInput.props('canSubmit')).toBe(true);
	});

	it('keeps the stop card and the block when the budget increase save fails', async () => {
		messagesMock.value = [
			{
				id: 'assistant-1',
				role: 'assistant',
				content: '',
				status: 'success',
				budgetNotices: [{ id: 'notice-1', code: 'budget.monthly' }],
			},
		];
		const increaseBudget = vi.fn().mockResolvedValue(false);
		const wrapper = mountPanel({ increaseBudget });
		const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });
		chatInput.vm.$emit('update:modelValue', 'keep going');
		await nextTick();

		wrapper.getComponent({ name: 'AgentChatMessageList' }).vm.$emit('increase-budget', {
			field: 'monthlyBudgetUsd',
			amount: 50,
		});
		await flushPromises();
		expect(messagesMock.value[0]?.budgetNotices).toEqual([
			{ id: 'notice-1', code: 'budget.monthly' },
		]);
		expect(chatInput.props('canSubmit')).toBe(false);
	});

	it('does not clear the stop when the panel session changes during the save', async () => {
		messagesMock.value = [
			{
				id: 'assistant-1',
				role: 'assistant',
				content: '',
				status: 'success',
				budgetNotices: [{ id: 'notice-1', code: 'budget.monthly' }],
			},
		];
		const save = createDeferredPromise<boolean>();
		const wrapper = mountPanel({
			continueSessionId: 'session-a',
			increaseBudget: () => save.promise,
		});

		wrapper.getComponent({ name: 'AgentChatMessageList' }).vm.$emit('increase-budget', {
			field: 'monthlyBudgetUsd',
			amount: 50,
		});
		await flushPromises();
		await wrapper.setProps({ continueSessionId: 'session-b' });
		save.resolve(true);
		await flushPromises();

		expect(clearBudgetNoticesMock).not.toHaveBeenCalled();
		expect(messagesMock.value[0]?.budgetNotices).toEqual([
			{ id: 'notice-1', code: 'budget.monthly' },
		]);
		wrapper.unmount();
	});

	it('does not clear the stop when the panel unmounts during the save', async () => {
		messagesMock.value = [
			{
				id: 'assistant-1',
				role: 'assistant',
				content: '',
				status: 'success',
				budgetNotices: [{ id: 'notice-1', code: 'budget.session' }],
			},
		];
		const save = createDeferredPromise<boolean>();
		const wrapper = mountPanel({ increaseBudget: () => save.promise });

		wrapper.getComponent({ name: 'AgentChatMessageList' }).vm.$emit('increase-budget', {
			field: 'sessionCostCapUsd',
			amount: 10,
		});
		await flushPromises();
		wrapper.unmount();
		save.resolve(true);
		await flushPromises();

		expect(clearBudgetNoticesMock).not.toHaveBeenCalled();
		expect(messagesMock.value[0]?.budgetNotices).toEqual([
			{ id: 'notice-1', code: 'budget.session' },
		]);
	});

	it('clears only the matching stop via the exposed clearBudgetStops', async () => {
		messagesMock.value = [
			{
				id: 'assistant-1',
				role: 'assistant',
				content: '',
				status: 'success',
				budgetNotices: [
					{ id: 'notice-1', code: 'budget.session' },
					{ id: 'notice-2', code: 'budget.monthly' },
				],
			},
		];
		const wrapper = mountPanel();
		const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });
		chatInput.vm.$emit('update:modelValue', 'keep going');
		await nextTick();
		expect(chatInput.props('canSubmit')).toBe(false);

		(
			wrapper.vm as unknown as {
				clearBudgetStops: (fields: Array<'monthlyBudgetUsd' | 'sessionCostCapUsd'>) => void;
			}
		).clearBudgetStops(['sessionCostCapUsd']);
		await nextTick();

		expect(clearBudgetNoticesMock).toHaveBeenCalledExactlyOnceWith(new Set(['budget.session']));
		expect(messagesMock.value[0]?.budgetNotices).toEqual([
			{ id: 'notice-2', code: 'budget.monthly' },
		]);
		expect(chatInput.props('canSubmit')).toBe(false);
	});

	it('clears the monthly stop and its alert via the exposed clearBudgetStops', async () => {
		messagesMock.value = [
			{
				id: 'assistant-1',
				role: 'assistant',
				content: '',
				status: 'success',
				budgetNotices: [
					{ id: 'notice-1', code: 'budget.monthly' },
					{ id: 'notice-2', code: 'budget.alert' },
				],
			},
		];
		const wrapper = mountPanel();
		const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });
		chatInput.vm.$emit('update:modelValue', 'keep going');
		await nextTick();
		expect(chatInput.props('canSubmit')).toBe(false);

		(
			wrapper.vm as unknown as {
				clearBudgetStops: (fields: Array<'monthlyBudgetUsd' | 'sessionCostCapUsd'>) => void;
			}
		).clearBudgetStops(['monthlyBudgetUsd']);
		await nextTick();

		expect(clearBudgetNoticesMock).toHaveBeenCalledExactlyOnceWith(
			new Set(['budget.monthly', 'budget.alert']),
		);
		expect(messagesMock.value[0]?.budgetNotices).toEqual([]);
		expect(chatInput.props('canSubmit')).toBe(true);
	});

	it('offers the increase action only when an increaseBudget handler is provided', async () => {
		messagesMock.value = [
			{
				id: 'assistant-1',
				role: 'assistant',
				content: '',
				status: 'success',
				budgetNotices: [{ id: 'notice-1', code: 'budget.monthly' }],
			},
		];
		const readOnly = mountPanel();
		expect(readOnly.getComponent({ name: 'AgentChatMessageList' }).props('canIncreaseBudget')).toBe(
			false,
		);

		const editable = mountPanel({ increaseBudget: vi.fn().mockResolvedValue(true) });
		expect(editable.getComponent({ name: 'AgentChatMessageList' }).props('canIncreaseBudget')).toBe(
			true,
		);
	});

	it('still allows sending when only the budget alert card is showing', async () => {
		messagesMock.value = [
			{
				id: 'assistant-1',
				role: 'assistant',
				content: 'still going',
				status: 'success',
				budgetNotices: [{ id: 'notice-1', code: 'budget.alert' }],
			},
		];
		const wrapper = mountPanel();
		const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });
		chatInput.vm.$emit('update:modelValue', 'continue');
		await nextTick();

		expect(chatInput.props('canSubmit')).toBe(true);
	});

	it('does not block sending on a credits stop — the retry is the wallet re-check', async () => {
		messagesMock.value = [
			{
				id: 'assistant-1',
				role: 'assistant',
				content: '',
				status: 'success',
				budgetNotices: [{ id: 'notice-1', code: 'budget.credits' }],
			},
		];
		const wrapper = mountPanel();
		await flushPromises();
		const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });
		chatInput.vm.$emit('update:modelValue', 'keep going');
		await nextTick();

		expect(chatInput.props('canSubmit')).toBe(true);
		wrapper.unmount();
	});

	it('clears a stale credits stop once a new message is accepted', async () => {
		messagesMock.value = [
			{
				id: 'assistant-1',
				role: 'assistant',
				content: '',
				status: 'success',
				budgetNotices: [{ id: 'notice-1', code: 'budget.credits' }],
			},
		];
		sendMessageMock.mockResolvedValueOnce('sent');
		const wrapper = mountPanel();
		await flushPromises();
		const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });
		chatInput.vm.$emit('update:modelValue', 'keep going');
		chatInput.vm.$emit('submit');
		await flushPromises();

		sendMessageMock.mock.lastCall?.[2]?.();
		await nextTick();

		expect(clearBudgetNoticesMock).toHaveBeenCalledExactlyOnceWith(new Set(['budget.credits']));
		wrapper.unmount();
	});

	/**
	 * A workflow tool parked on a Wait node. It renders a card, but nobody is
	 * being asked anything — the workflow resumes it — so the input must be
	 * queued rather than routed into cancel-and-steer.
	 */
	function openWaitMessage(): ChatMessage {
		return {
			id: 'assistant-1',
			role: 'assistant',
			content: '',
			status: 'awaitingUser',
			toolCalls: [
				{ tool: 'approval_workflow', toolCallId: 'tc-1', runId: 'run-1', state: 'suspended' },
			],
			interactive: {
				toolName: WAIT_TOOL_NAME,
				toolCallId: 'tc-1',
				runId: 'run-1',
				input: {
					card: {
						title: 'Waiting on "Approval workflow"',
						components: [{ type: 'button', label: 'Stop waiting', value: 'cancel' }],
					},
				},
			},
		};
	}

	describe('isAwaitingUserAnswer', () => {
		type AwaitingVm = { isAwaitingUserAnswer: boolean };

		it('is false while a waiting card is open, because the workflow resumes the run', () => {
			messagesMock.value = [openWaitMessage()];

			const wrapper = mountPanel();

			expect((wrapper.vm as unknown as AwaitingVm).isAwaitingUserAnswer).toBe(false);
			wrapper.unmount();
		});

		it('is true while a card waits for the user to answer', () => {
			messagesMock.value = [
				{
					id: 'assistant-1',
					role: 'assistant',
					content: '',
					status: 'awaitingUser',
					interactive: {
						toolName: N8N_CHAT_ACTION_TOOL_NAME,
						toolCallId: 'tc-1',
						runId: 'run-1',
						input: {
							card: { components: [{ type: 'button', label: 'Pick Slack', value: 'slack' }] },
						},
					},
				},
			];

			const wrapper = mountPanel();

			expect((wrapper.vm as unknown as AwaitingVm).isAwaitingUserAnswer).toBe(true);
			wrapper.unmount();
		});

		it('is false when no card is open', () => {
			messagesMock.value = [];

			const wrapper = mountPanel();

			expect((wrapper.vm as unknown as AwaitingVm).isAwaitingUserAnswer).toBe(false);
			wrapper.unmount();
		});
	});

	it('allows queue submissions while a waiting card is open', () => {
		messagesMock.value = [openWaitMessage()];

		const wrapper = mountPanel();
		const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });

		expect(chatInput.props('disabled')).toBe(false);
		expect(chatInput.props('isStreaming')).toBe(false);
		expect(chatInput.props('showStopButton')).toBe(true);
		expect(chatInput.props('placeholder')).toBe('Message Agent…');
	});

	it('queues ordinary messages without steering a waiting card', async () => {
		messagesMock.value = [openWaitMessage()];

		const wrapper = mountPanel();

		(
			wrapper.vm as unknown as { sendMessageFromOutside: (message: string) => void }
		).sendMessageFromOutside('any news?');
		await flushPromises();

		expect(sendMessageMock).toHaveBeenCalledWith(
			'any news?',
			undefined,
			expect.any(Function),
			undefined,
			undefined,
		);
		expect(cancelAndSteerMock).not.toHaveBeenCalled();
	});

	// The workflow woke the run and the answer landed after the card. Nothing is
	// parked any more, so the input has to come back on its own — the user never
	// clicked the card and never will.
	it('frees the chat input once a turn lands after the waiting card', () => {
		messagesMock.value = [
			openWaitMessage(),
			{
				id: 'assistant-2',
				role: 'assistant',
				content: "Here's the result of the long wait test",
				status: 'success',
			},
		];

		const wrapper = mountPanel();
		const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });

		expect(chatInput.props('disabled')).toBe(false);
		expect(chatInput.props('placeholder')).toBe('Message Agent…');
	});

	// An abandoned card from an earlier turn is scrolled far out of view, so
	// blocking on it would wedge the chat with no way to see what it points at.
	it('does not let an abandoned card from an earlier turn hold the input', () => {
		messagesMock.value = [
			{ ...openWaitMessage(), id: 'assistant-old' },
			{ id: 'user-2', role: 'user', content: 'and now something else', status: 'success' },
			{
				id: 'assistant-2',
				role: 'assistant',
				content: 'Done.',
				status: 'success',
			},
		];

		const wrapper = mountPanel();
		const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });

		expect(chatInput.props('disabled')).toBe(false);
	});

	// Typing is a new message, not an answer: a waiting card is not a question,
	// so it must never be routed into cancel-and-steer.
	it('does not steer an earlier waiting card when the user types', async () => {
		messagesMock.value = [
			{ ...openWaitMessage(), id: 'assistant-old' },
			{ id: 'assistant-2', role: 'assistant', content: 'Done.', status: 'success' },
		];

		const wrapper = mountPanel();

		(
			wrapper.vm as unknown as { sendMessageFromOutside: (message: string) => void }
		).sendMessageFromOutside('something new');
		await flushPromises();

		expect(cancelAndSteerMock).not.toHaveBeenCalled();
		expect(sendMessageMock).toHaveBeenCalledWith(
			'something new',
			undefined,
			expect.any(Function),
			undefined,
			undefined,
		);
	});

	// An abandoned wait card earlier in the thread must not hide a real question
	// on the current turn: that question takes the place of the composer.
	it('shows a tail question behind an abandoned waiting card', async () => {
		messagesMock.value = [
			{ ...openWaitMessage(), id: 'assistant-old' },
			{
				...openInteractiveMessage(),
				id: 'assistant-2',
				toolCalls: [
					{ tool: 'chat_action', toolCallId: 'tc-2', runId: 'run-2', state: 'suspended' },
				],
				interactive: {
					toolName: N8N_CHAT_ACTION_TOOL_NAME,
					toolCallId: 'tc-2',
					runId: 'run-2',
					input: {
						card: { components: [{ type: 'button', label: 'Pick Slack', value: 'slack' }] },
					},
				},
			},
		];

		const wrapper = mountPanel();
		await flushPromises();

		expect(wrapper.get('[data-testid="agent-chat-approvals"]').text()).toContain('Pick Slack');
		expect(wrapper.findComponent({ name: 'ChatInputBase' }).exists()).toBe(false);

		(
			wrapper.vm as unknown as { sendMessageFromOutside: (message: string) => void }
		).sendMessageFromOutside('go another direction');
		await flushPromises();

		expect(cancelAndSteerMock).toHaveBeenCalledWith('go another direction', expect.any(Function));
		expect(sendMessageMock).not.toHaveBeenCalled();
	});

	// The run is parked and would restart from a context with the pending tool
	// call stripped out, so the model would call the same tool again.
	it('allows queue submissions for a suspension with no card', () => {
		messagesMock.value = [
			{
				id: 'assistant-1',
				role: 'assistant',
				content: '',
				toolCalls: [
					{ tool: 'external_action', toolCallId: 'tc-1', runId: 'run-1', state: 'suspended' },
				],
			},
		];

		const wrapper = mountPanel();
		const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });

		expect(chatInput.props('disabled')).toBe(false);
	});

	it('switches from Stop to Send for an attachment-only draft during a non-card suspension', async () => {
		messagesMock.value = [
			{
				id: 'assistant-1',
				role: 'assistant',
				content: '',
				toolCalls: [
					{
						tool: 'external_action',
						toolCallId: 'tc-1',
						runId: 'run-1',
						state: 'suspended',
					},
				],
			},
		];

		const wrapper = mountPanel();
		const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });

		expect(chatInput.props('isStreaming')).toBe(false);
		expect(chatInput.props('showStopButton')).toBe(true);
		const file = new File(['notes'], 'notes.png', { type: 'image/png' });
		chatInput.vm.$emit('files-selected', [file]);
		await nextTick();
		expect(chatInput.props('showStopButton')).toBe(false);
		expect(chatInput.props('canSubmit')).toBe(true);
		chatInput.vm.$emit('submit');
		await flushPromises();
		expect(sendMessageMock).toHaveBeenCalledWith(
			'',
			[file],
			expect.any(Function),
			undefined,
			undefined,
		);
		sendMessageMock.mock.lastCall?.[2]?.();
		await nextTick();
		expect(chatInput.props('showStopButton')).toBe(true);
	});

	it('shows stop while tool calls are in-flight even when the stream ended (desync)', () => {
		// Stream ended (isStreaming=false) but a tool call is still `running` —
		// the pulsing desync. Stop must stay visible so the user can clear it.
		isStreamingMock.value = false;
		messagesMock.value = [
			{
				id: 'assistant-1',
				role: 'assistant',
				content: '',
				toolCalls: [
					{
						tool: 'create_issue',
						toolCallId: 'tc-stuck',
						state: 'running',
					},
				],
			},
		];

		const wrapper = mountPanel();
		const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });

		expect(chatInput.props('isStreaming')).toBe(false);
		expect(chatInput.props('showStopButton')).toBe(true);
	});

	it('does not apply a build-specific character limit', () => {
		const wrapper = mountPanel();
		const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });

		expect(chatInput.props('maxLength')).toBe(undefined);
	});

	it('humanises runtime issue paths with generic localized labels', () => {
		fatalErrorMock.value = {
			missing: [
				'tools.0.workflow',
				'mcpServers.0.url',
				'subAgents.agents.0.agentId',
				'integrations.0.credentialId',
			],
		};

		const wrapper = mountPanel();

		expect(wrapper.text()).toContain('Check:');
		expect(wrapper.text()).toContain('Tool configuration');
		expect(wrapper.text()).toContain('MCP server');
		expect(wrapper.text()).toContain('Sub-agent');
		expect(wrapper.text()).toContain('integrations.0.credentialId');
	});

	describe('attachment capabilities', () => {
		it('shows the attach button from the prop even with an empty model', () => {
			const wrapper = mountPanel({
				agentConfig: { ...defaultAgentConfig, model: '' },
				attachmentCapabilities: { image: true, pdf: true, audio: false },
			});
			const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });

			expect(chatInput.props('showAttach')).toBe(true);
			expect(chatInput.props('acceptedMimeTypes')).toBe(
				`image/png,image/jpeg,image/gif,image/webp,application/pdf,${AGENT_CHAT_DATA_ATTACHMENT_ACCEPT}`,
			);
		});

		it('accepts only data files when every family in the prop is false', () => {
			const wrapper = mountPanel({
				agentConfig: { ...defaultAgentConfig, model: '' },
				attachmentCapabilities: { image: false, pdf: false, audio: false },
			});
			const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });

			expect(chatInput.props('showAttach')).toBe(true);
			expect(chatInput.props('acceptedMimeTypes')).toBe(AGENT_CHAT_DATA_ATTACHMENT_ACCEPT);
		});

		it('rejects a file whose type the capabilities do not accept, with a toast, and keeps a supported one', async () => {
			const wrapper = mountPanel({
				agentConfig: { ...defaultAgentConfig, model: '' },
				attachmentCapabilities: { image: true, pdf: false, audio: false },
			});
			const unsupported = new File(['%PDF'], 'report.pdf', { type: 'application/pdf' });
			const supported = new File(['img'], 'photo.png', { type: 'image/png' });

			(
				wrapper.vm as unknown as {
					sendMessageFromOutside: (message: string, files?: File[]) => void;
				}
			).sendMessageFromOutside('', [unsupported, supported]);
			await flushPromises();

			expect(showMessageMock).toHaveBeenCalledExactlyOnceWith({
				type: 'error',
				title: 'report.pdf is not a supported file type',
			});
			expect(sendMessageMock).toHaveBeenCalledExactlyOnceWith(
				'',
				[supported],
				expect.any(Function),
				undefined,
				undefined,
			);
		});

		it('shows a toast for a file that the composer rejects by type', async () => {
			const wrapper = mountPanel({
				agentConfig: { ...defaultAgentConfig, model: '' },
				acceptedMimeTypes: 'text/csv,.csv',
			});
			const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });
			const zip = new File(['zip'], 'archive.zip', { type: 'application/zip' });

			chatInput.vm.$emit('files-rejected', [zip]);
			await flushPromises();

			expect(showMessageMock).toHaveBeenCalledExactlyOnceWith({
				type: 'error',
				title: 'archive.zip is not a supported file type',
			});
		});

		it('uses the accepted types of the host instead of the capabilities', () => {
			const wrapper = mountPanel({
				agentConfig: { ...defaultAgentConfig, model: '' },
				attachmentCapabilities: { image: false, pdf: false, audio: false },
				acceptedMimeTypes: 'text/csv,.csv',
			});
			const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });

			expect(chatInput.props('showAttach')).toBe(true);
			expect(chatInput.props('acceptedMimeTypes')).toBe('text/csv,.csv');
		});

		it('hides the attach button when the host accepts no types', () => {
			const wrapper = mountPanel({
				agentConfig: { ...defaultAgentConfig, model: '' },
				attachmentCapabilities: { image: true, pdf: true, audio: false },
				acceptedMimeTypes: '',
			});
			const chatInput = wrapper.findComponent({ name: 'ChatInputBase' });

			expect(chatInput.props('showAttach')).toBe(false);
		});

		it('accepts a file by the accepted types of the host, and rejects other files', async () => {
			const wrapper = mountPanel({
				agentConfig: { ...defaultAgentConfig, model: '' },
				acceptedMimeTypes: 'text/csv,.csv',
			});
			// Some browsers report a CSV file as an Excel file.
			const csv = new File(['a,b'], 'data.csv', { type: 'application/vnd.ms-excel' });
			const zip = new File(['zip'], 'archive.zip', { type: 'application/zip' });

			(
				wrapper.vm as unknown as {
					sendMessageFromOutside: (message: string, files?: File[]) => void;
				}
			).sendMessageFromOutside('', [csv, zip]);
			await flushPromises();

			expect(showMessageMock).toHaveBeenCalledExactlyOnceWith({
				type: 'error',
				title: 'archive.zip is not a supported file type',
			});
			expect(sendMessageMock).toHaveBeenCalledExactlyOnceWith(
				'',
				[csv],
				expect.any(Function),
				undefined,
				undefined,
			);
		});
	});

	it('emits agent-unavailable when the stream reports the agent is no longer available', () => {
		const wrapper = mountPanel();

		onAgentUnavailable?.();

		expect(wrapper.emitted('agent-unavailable')).toHaveLength(1);
	});

	it('emits each stream event for the host', () => {
		const wrapper = mountPanel();
		const event: AgentSseEvent = { type: 'text-delta', id: 't1', delta: 'Hi' };

		onStreamEvent?.(event);

		expect(wrapper.emitted('stream-event')).toEqual([[event]]);
	});

	describe('host extension API', () => {
		type HostPanelVm = {
			sendMessageFromOutside: (
				message: string,
				files?: File[],
				clientContext?: Record<string, unknown>,
			) => void;
			isDirty: () => boolean;
			setDraft: (text: string) => void;
			openFilePicker: () => void;
			messages: ChatMessage[];
			isStreaming: boolean;
			isLoadingHistory: boolean;
		};
		const hostVm = (wrapper: ReturnType<typeof mountPanel>) => wrapper.vm as unknown as HostPanelVm;
		const composer = (wrapper: ReturnType<typeof mountPanel>) =>
			wrapper.findComponent({ name: 'ChatInputBase' });

		it('keeps the current composer behavior when the host sets no props', () => {
			const wrapper = mountPanel();
			const input = composer(wrapper);

			expect(input.props('placeholder')).toBe('Message Agent…');
			expect(wrapper.find('[data-test-id="chat-input-attach-button"]').exists()).toBe(true);
			expect(input.props('showAttach')).toBe(true);
			expect(input.props('acceptedMimeTypes')).toBe(
				`image/png,image/jpeg,image/gif,image/webp,application/pdf,${AGENT_CHAT_DATA_ATTACHMENT_ACCEPT}`,
			);
		});

		it('shows the empty state only after the history loads', async () => {
			isLoadingHistoryMock.value = true;
			const wrapper = mountPanel();

			expect(wrapper.find('[data-testid="empty-state-stub"]').exists()).toBe(false);

			isLoadingHistoryMock.value = false;
			await nextTick();

			expect(wrapper.find('[data-testid="empty-state-stub"]').exists()).toBe(true);
		});

		describe('slots', () => {
			it('replaces the default empty state with the empty-state slot', () => {
				const wrapper = mountPanel({}, undefined, {
					'empty-state': '<div data-testid="host-empty" />',
				});

				expect(wrapper.find('[data-testid="host-empty"]').exists()).toBe(true);
				expect(wrapper.find('[data-testid="empty-state-stub"]').exists()).toBe(false);
			});

			it('renders the inline-offers slot at the end of the transcript', () => {
				messagesMock.value = [{ id: 'm1', role: 'user', content: 'hi' } as ChatMessage];
				const wrapper = mountPanel({}, undefined, {
					'inline-offers': '<div data-testid="host-offer" />',
				});

				expect(
					wrapper.find('[data-testid="message-list-stub"] [data-testid="host-offer"]').exists(),
				).toBe(true);
			});

			it('shows the inline-offers slot instead of the empty state', () => {
				const wrapper = mountPanel({}, undefined, {
					'inline-offers': '<div data-testid="host-offer" />',
				});

				expect(wrapper.find('[data-testid="host-offer"]').exists()).toBe(true);
				expect(wrapper.find('[data-testid="empty-state-stub"]').exists()).toBe(false);
			});

			it('renders the above-input slot before the composer', () => {
				const wrapper = mountPanel({}, undefined, {
					'above-input': '<div data-testid="host-checklist" />',
				});

				const html = wrapper.html();
				expect(wrapper.find('[data-testid="host-checklist"]').exists()).toBe(true);
				expect(html.indexOf('host-checklist')).toBeLessThan(
					html.indexOf('data-testid="chat-input"'),
				);
			});

			it('renders the composer-header slot above the composer, outside its toolbar', () => {
				const wrapper = mountPanel({}, undefined, {
					'composer-header': '<div data-testid="host-mode-toggle" />',
				});

				const html = wrapper.html();
				expect(wrapper.find('[data-testid="host-mode-toggle"]').exists()).toBe(true);
				expect(
					wrapper.find('[data-testid="chat-input"] [data-testid="host-mode-toggle"]').exists(),
				).toBe(false);
				expect(html.indexOf('host-mode-toggle')).toBeLessThan(
					html.indexOf('data-testid="chat-input"'),
				);
			});

			it('shows the composer-replacement slot in place of the composer and keeps the draft', async () => {
				const showOffer = ref(false);
				const router = createRouter({
					history: createMemoryHistory(),
					routes: [{ path: '/', component: { template: '<div />' } }],
				});
				const wrapper = mount(
					defineComponent({
						setup: () => () =>
							h(
								AgentChatPanel,
								{
									projectId: 'p1',
									agentId: 'a1',
									agentConfig: defaultAgentConfig,
									agentStatus: 'draft',
									connectedTriggers: [],
								},
								showOffer.value
									? { 'composer-replacement': () => h('div', { 'data-testid': 'host-offer' }) }
									: {},
							),
					}),
					{ global: { plugins: [router, i18nInstance] } },
				);
				wrapper.findComponent({ name: 'ChatInputBase' }).vm.$emit('update:modelValue', 'My draft');

				showOffer.value = true;
				await nextTick();
				expect(wrapper.find('[data-testid="host-offer"]').exists()).toBe(true);
				expect(wrapper.findComponent({ name: 'ChatInputBase' }).exists()).toBe(false);

				showOffer.value = false;
				await nextTick();
				expect(wrapper.find('[data-testid="host-offer"]').exists()).toBe(false);
				expect(wrapper.findComponent({ name: 'ChatInputBase' }).props('modelValue')).toBe(
					'My draft',
				);
			});

			it('renders the composer-attachments slot without staged files', () => {
				const wrapper = mountPanel({}, undefined, {
					'composer-attachments': '<span data-testid="host-chip" />',
				});

				expect(wrapper.find('[data-testid="chat-input"] [data-testid="host-chip"]').exists()).toBe(
					true,
				);
			});

			it('renders the footer-start and input-footer slots', () => {
				const wrapper = mountPanel({}, undefined, {
					'footer-start': '<button data-testid="host-menu" />',
					'input-footer': '<div data-testid="host-footer" />',
				});

				expect(wrapper.find('[data-testid="chat-input"] [data-testid="host-menu"]').exists()).toBe(
					true,
				);
				expect(wrapper.find('[data-testid="host-footer"]').exists()).toBe(true);
			});

			it('disables the footer-start controls while a queued message moves back into the composer', async () => {
				queuedMessagesMock.value = [
					{
						id: '1',
						steeringExecutionId: null,
						message: 'original',
						createdAt: new Date().toISOString(),
					},
				];
				const removal = createDeferredPromise<string>();
				removeQueuedMessageMock.mockReturnValueOnce(removal.promise);
				const wrapper = mountPanel({}, undefined, {
					'footer-start': (props) =>
						h('button', { 'data-testid': 'host-menu', disabled: props.disabled }),
				});
				const hostMenu = () => wrapper.get('[data-testid="host-menu"]').element;

				expect(hostMenu()).toHaveProperty('disabled', false);

				await wrapper.get('[aria-label="generic.edit"]').trigger('click');
				await flushPromises();
				expect(hostMenu()).toHaveProperty('disabled', true);

				removal.resolve('removed');
				await flushPromises();
				expect(hostMenu()).toHaveProperty('disabled', false);
				wrapper.unmount();
			});
		});

		describe('props', () => {
			it('uses the host placeholder for the default composer state', () => {
				expect(composer(mountPanel({ placeholder: 'Ask anything' })).props('placeholder')).toBe(
					'Ask anything',
				);
			});

			it('forwards the preview ref while keeping the queue placeholder first', async () => {
				const preview = ref<string>();
				const wrapper = mountPanel({ placeholderPreview: preview });
				const input = composer(wrapper);
				expect(input.props('placeholderPreview')).toBe(preview);
				queuedMessagesMock.value = [
					{
						id: '1',
						steeringExecutionId: null,
						message: 'queued',
						createdAt: new Date().toISOString(),
					},
				];
				await nextTick();
				expect(input.props('placeholderPreview')).toBeUndefined();
				queuedMessagesMock.value = [];
				await nextTick();
				expect(input.props('placeholderPreview')).toBe(preview);
			});

			it('hides the attach button when the host turns it off', () => {
				const wrapper = mountPanel({ showAttachButton: false });

				expect(wrapper.find('[data-test-id="chat-input-attach-button"]').exists()).toBe(false);
			});

			it('disables the composer, its send and its footer controls while the host disables it', async () => {
				const wrapper = mountPanel({ disabled: true }, undefined, {
					'footer-start': (props) =>
						h('button', { 'data-testid': 'host-menu', disabled: props.disabled }),
				});
				hostVm(wrapper).setDraft('hello');
				await nextTick();
				const input = composer(wrapper);
				const hostMenu = () => wrapper.get('[data-testid="host-menu"]').element;

				expect(input.props('disabled')).toBe(true);
				expect(input.props('canSubmit')).toBe(false);
				expect(hostMenu()).toHaveProperty('disabled', true);

				await wrapper.setProps({ disabled: false });

				expect(input.props('disabled')).toBe(false);
				expect(input.props('canSubmit')).toBe(true);
				expect(hostMenu()).toHaveProperty('disabled', false);
				wrapper.unmount();
			});
		});

		describe('message-accepted', () => {
			it.each(['queued send', 'manual retry'] as const)(
				'notifies the host once when the %s is accepted after unmount',
				async (admittedRequest) => {
					const admissions: string[] = [];
					const beforeSend = (message: AgentChatSend) => {
						message.onAccepted(() => {
							admissions.push(message.fromQueuedMessage ? 'queued send' : 'manual retry');
						});
					};
					const response = Promise.withResolvers<'sent'>();
					if (admittedRequest === 'manual retry') sendMessageMock.mockResolvedValueOnce('busy');
					sendMessageMock.mockReturnValueOnce(response.promise);
					const wrapper = mountPanel({ beforeSend });

					hostVm(wrapper).sendMessageFromOutside('hello');
					await flushPromises();
					if (admittedRequest === 'manual retry') {
						composer(wrapper).vm.$emit('submit');
						await flushPromises();
					}
					expect(sendMessageMock).toHaveBeenCalledTimes(admittedRequest === 'queued send' ? 1 : 2);
					const accept = sendMessageMock.mock.lastCall?.[2];
					wrapper.unmount();
					expect(admissions).toEqual([]);
					accept();
					accept();
					response.resolve('sent');
					await flushPromises();

					expect(admissions).toEqual([admittedRequest]);
				},
			);

			it('emits the text and files once the server accepts a new message', async () => {
				const file = new File(['img'], 'photo.png', { type: 'image/png' });
				sendMessageMock.mockImplementationOnce(
					async (_text: string, _files: File[] | undefined, onAccepted: (id?: string) => void) => {
						onAccepted('queue-1');
						return 'sent';
					},
				);
				const wrapper = mountPanel();
				const input = composer(wrapper);

				input.vm.$emit('update:modelValue', 'hello');
				input.vm.$emit('files-selected', [file]);
				input.vm.$emit('submit');
				await flushPromises();

				expect(wrapper.emitted('message-accepted')).toEqual([[{ text: 'hello', files: [file] }]]);
			});

			it('does not emit when the server does not accept the message', async () => {
				sendMessageMock.mockResolvedValueOnce('busy');
				const wrapper = mountPanel();

				hostVm(wrapper).sendMessageFromOutside('hello');
				await flushPromises();

				expect(wrapper.emitted('message-accepted')).toBeUndefined();
			});
		});

		describe('draft-cleared', () => {
			it('emits when a host message that cancels an open question leaves the composer', async () => {
				messagesMock.value = [openInteractiveMessage()];
				const wrapper = mountPanel();

				hostVm(wrapper).sendMessageFromOutside('go another direction');
				await flushPromises();
				expect(wrapper.emitted('draft-cleared')).toBeUndefined();

				cancelAndSteerMock.mock.lastCall?.[1]?.();
				await flushPromises();

				expect(wrapper.emitted('draft-cleared')).toHaveLength(1);
			});
		});

		describe('message-sending', () => {
			it('emits each new message on send, also when the server does not accept it', async () => {
				sendMessageMock.mockResolvedValueOnce('busy');
				const wrapper = mountPanel();

				hostVm(wrapper).sendMessageFromOutside('hello', [], { attachments: [] });
				await flushPromises();

				expect(wrapper.emitted('message-sending')).toEqual([
					[{ text: 'hello', files: [], clientContext: { attachments: [] }, isFirstMessage: true }],
				]);
			});

			it('emits typed text that cancels an open question, without its files', async () => {
				messagesMock.value = [
					{ id: 'm1', role: 'user', content: 'hi' } as ChatMessage,
					openInteractiveMessage(),
				];
				const wrapper = mountPanel();

				hostVm(wrapper).sendMessageFromOutside('go another direction', [
					new File(['a'], 'a.png', { type: 'image/png' }),
				]);
				await flushPromises();

				expect(cancelAndSteerMock).toHaveBeenCalledOnce();
				expect(wrapper.emitted('message-sending')).toEqual([
					[{ text: 'go another direction', files: [], isFirstMessage: false }],
				]);
			});

			it('sends nothing, emits nothing and keeps the draft when beforeSend refuses the send', async () => {
				const beforeSend = vi.fn(() => {
					throw new Error('refused');
				});
				const wrapper = mountPanel({ beforeSend });
				hostVm(wrapper).setDraft('hello');
				await nextTick();

				composer(wrapper).vm.$emit('submit');
				await flushPromises();

				expect(beforeSend).toHaveBeenCalledOnce();
				expect(sendMessageMock).not.toHaveBeenCalled();
				expect(wrapper.emitted('message-sending')).toBeUndefined();
				expect(wrapper.emitted('draft-cleared')).toBeUndefined();
				expect(composer(wrapper).props('modelValue')).toBe('hello');
			});

			it('marks a message as not the first once the thread has a user message', async () => {
				messagesMock.value = [{ id: 'm1', role: 'user', content: 'hi' } as ChatMessage];
				sendMessageMock.mockResolvedValueOnce('sent');
				const wrapper = mountPanel();

				hostVm(wrapper).sendMessageFromOutside('again');
				await flushPromises();

				expect(wrapper.emitted('message-sending')?.[0]?.[0]).toMatchObject({
					isFirstMessage: false,
				});
			});
		});

		describe('exposed API', () => {
			it('sets the draft without sending it and reports it as dirty', async () => {
				const wrapper = mountPanel();
				expect(hostVm(wrapper).isDirty()).toBe(false);

				hostVm(wrapper).setDraft('draft text');
				await nextTick();

				expect(composer(wrapper).props('modelValue')).toBe('draft text');
				expect(hostVm(wrapper).isDirty()).toBe(true);
				expect(sendMessageMock).not.toHaveBeenCalled();
			});

			it('opens the composer file picker', () => {
				const wrapper = mountPanel();

				hostVm(wrapper).openFilePicker();

				expect(openFilePickerMock).toHaveBeenCalledOnce();
			});

			it('exposes the messages and the stream state', async () => {
				const message = { id: 'm1', role: 'user', content: 'hi' } as ChatMessage;
				const wrapper = mountPanel();
				expect(hostVm(wrapper).messages).toEqual([]);
				expect(hostVm(wrapper).isStreaming).toBe(false);
				expect(hostVm(wrapper).isLoadingHistory).toBe(false);

				messagesMock.value = [message];
				isStreamingMock.value = true;
				isLoadingHistoryMock.value = true;
				await nextTick();

				expect(hostVm(wrapper).messages).toEqual([message]);
				expect(isReadonly(hostVm(wrapper).messages)).toBe(true);
				expect(isReadonly(hostVm(wrapper).messages[0])).toBe(true);
				expect(hostVm(wrapper).isStreaming).toBe(true);
				expect(hostVm(wrapper).isLoadingHistory).toBe(true);
				// The next describe block does not reset these mocks.
				isStreamingMock.value = false;
				isLoadingHistoryMock.value = false;
			});
		});
	});

	describe('composer and message extensions', () => {
		type ComposerVm = {
			setDraft: (text: string) => void;
			isDirty: () => boolean;
			getInputElement: () => HTMLTextAreaElement | undefined;
			insertText: (text: string) => Promise<void>;
			addComposerAttachment: (
				chip: { id: string; label: string; icon?: string; hostRendered?: boolean },
				clientContextPatch?: Record<string, unknown>,
			) => void;
			removeComposerAttachment: (id: string) => void;
			sendMessageFromOutside: (message: string, files?: File[]) => void;
			sendHostMessage: (
				message: string,
				clientContext?: Record<string, unknown>,
			) => Promise<'sent' | 'busy' | 'rejected'>;
			composerAttachments: Array<{ chip: { id: string } }>;
		};
		const composerVm = (wrapper: ReturnType<typeof mountPanel>) =>
			wrapper.vm as unknown as ComposerVm;
		const composer = (wrapper: ReturnType<typeof mountPanel>) =>
			wrapper.findComponent({ name: 'ChatInputBase' });
		const acceptOnSend = () =>
			sendMessageMock.mockImplementationOnce(
				async (_text: string, _files: File[] | undefined, onAccepted: (id?: string) => void) => {
					onAccepted('queue-1');
					return 'sent';
				},
			);

		it('renders no composer chips or extension content by default', () => {
			const wrapper = mountPanel();

			expect(wrapper.find('[data-test-id="agent-chat-composer-chip"]').exists()).toBe(false);
			expect(wrapper.find('[data-testid="chat-input"]').html()).not.toContain('host-');
		});

		it('renders the composer-actions slot in the composer', () => {
			const wrapper = mountPanel({}, undefined, {
				'composer-actions': '<button data-testid="host-mention-button" />',
			});

			expect(
				wrapper.find('[data-testid="chat-input"] [data-testid="host-mention-button"]').exists(),
			).toBe(true);
		});

		it('passes the reply and its execution id to the message-actions slot', () => {
			messagesMock.value = [{ id: 'm1', role: 'user', content: 'hi' } as ChatMessage];
			const slot = vi.fn((props: Record<string, unknown>) =>
				h('button', { 'data-testid': 'host-thumbs', 'data-execution-id': props.executionId }),
			);
			const wrapper = mountPanel({}, undefined, { 'message-actions': slot });

			expect(slot).toHaveBeenCalledWith(
				expect.objectContaining({ message: { id: 'reply-1' }, executionId: 'exec-1' }),
			);
			expect(wrapper.find('[data-testid="host-thumbs"]').attributes('data-execution-id')).toBe(
				'exec-1',
			);
		});

		it('exposes the composer input element', () => {
			const wrapper = mountPanel();

			expect(composerVm(wrapper).getInputElement()).toBeInstanceOf(HTMLTextAreaElement);
		});

		it('inserts text at the caret and moves the caret after it', async () => {
			const wrapper = mountPanel({}, document.body);
			composerVm(wrapper).setDraft('Build a flow');
			await nextTick();
			const element = composerVm(wrapper).getInputElement();
			element?.setSelectionRange(6, 6);

			await composerVm(wrapper).insertText('@Slack ');

			expect(composer(wrapper).props('modelValue')).toBe('Build @Slack a flow');
			expect(element?.selectionStart).toBe(13);
			expect(sendMessageMock).not.toHaveBeenCalled();
		});

		it('replaces the selected text when it inserts text', async () => {
			const wrapper = mountPanel({}, document.body);
			composerVm(wrapper).setDraft('Use @wf now');
			await nextTick();
			composerVm(wrapper).getInputElement()?.setSelectionRange(4, 7);

			await composerVm(wrapper).insertText('@Invoices');

			expect(composer(wrapper).props('modelValue')).toBe('Use @Invoices now');
		});

		it('renders a staged chip and removes it from its remove button', async () => {
			const wrapper = mountPanel();

			composerVm(wrapper).addComposerAttachment({ id: 'wf-1', label: 'Invoices' });
			await nextTick();

			const chip = wrapper.find(
				'[data-testid="chat-input"] [data-test-id="agent-chat-composer-chip"]',
			);
			expect(chip.text()).toContain('Invoices');

			await chip.find('[data-test-id="attachment-remove"]').trigger('click');

			expect(wrapper.find('[data-test-id="agent-chat-composer-chip"]').exists()).toBe(false);
			expect(composerVm(wrapper).composerAttachments).toEqual([]);
			expect(wrapper.emitted('composer-attachment-removed')).toEqual([['wf-1']]);
		});

		it('shows chips as cards before the files in one group, except chips that the host draws', async () => {
			const wrapper = mountPanel({}, undefined, {
				'composer-attachments': '<span data-testid="host-chip" />',
			});
			const vm = composerVm(wrapper);
			vm.addComposerAttachment({ id: 'nodes-1', label: '2 nodes', hostRendered: true });
			vm.addComposerAttachment({ id: 'wf-1', label: 'Invoices' });
			composer(wrapper).vm.$emit('files-selected', [
				new File(['notes'], 'notes.txt', { type: 'text/plain' }),
			]);
			await flushPromises();

			const cards = wrapper.findAll('[data-testid="chat-input"] .n8n-attachment');
			expect(cards.map((card) => card.text())).toEqual([
				expect.stringContaining('Invoices'),
				expect.stringContaining('notes.txt'),
			]);
			expect(cards[0].element.parentElement?.parentElement).toBe(
				cards[1].element.parentElement?.parentElement,
			);
			expect(wrapper.find('[data-testid="host-chip"]').exists()).toBe(true);
		});

		it('blocks the send while a chip card plays its remove animation', async () => {
			const wrapper = mountPanel();
			composerVm(wrapper).addComposerAttachment({ id: 'wf-1', label: 'Invoices' });
			composer(wrapper).vm.$emit('update:modelValue', 'Use it');
			await nextTick();
			const card = wrapper.findComponent('[data-test-id="agent-chat-composer-chip"]') as VueWrapper;

			card.vm.$emit('remove-start');
			await nextTick();
			expect(composer(wrapper).props('canSubmit')).toBe(false);

			card.vm.$emit('remove-end');
			await nextTick();
			expect(composer(wrapper).props('canSubmit')).toBe(true);
		});

		it('focuses a chip card with Up when the draft is empty', async () => {
			const wrapper = mountPanel({}, document.body);
			try {
				composerVm(wrapper).addComposerAttachment({ id: 'wf-1', label: 'Invoices' });
				await flushPromises();
				const textbox = wrapper.get('textarea');
				textbox.element.focus();

				await textbox.trigger('keydown', { key: 'ArrowUp' });

				expect(document.activeElement).toBe(
					wrapper.get('[data-test-id="agent-chat-composer-chip"] .n8n-attachment').element,
				);
			} finally {
				wrapper.unmount();
			}
		});

		it('sends the merged clientContext patches with the next message and then clears the chips', async () => {
			acceptOnSend();
			const wrapper = mountPanel();
			const vm = composerVm(wrapper);
			vm.addComposerAttachment(
				{ id: 'wf-1', label: 'Invoices' },
				{ attachments: [{ type: 'workflow', id: 'wf-1' }] },
			);
			vm.addComposerAttachment(
				{ id: 'cred-1', label: 'Slack' },
				{ attachments: [{ type: 'credential', id: 'cred-1' }] },
			);

			vm.sendMessageFromOutside('use these');
			await flushPromises();
			await flushPromises();

			const clientContext = {
				attachments: [
					{ type: 'workflow', id: 'wf-1' },
					{ type: 'credential', id: 'cred-1' },
				],
			};
			expect(sendMessageMock).toHaveBeenCalledWith(
				'use these',
				undefined,
				expect.any(Function),
				clientContext,
				undefined,
			);
			expect(wrapper.emitted('message-accepted')).toEqual([
				[{ text: 'use these', files: [], clientContext }],
			]);
			expect(wrapper.find('[data-test-id="agent-chat-composer-chip"]').exists()).toBe(false);

			sendMessageMock.mockResolvedValueOnce('sent');
			vm.sendMessageFromOutside('next message');
			await flushPromises();
			expect(sendMessageMock).toHaveBeenLastCalledWith(
				'next message',
				undefined,
				expect.any(Function),
				undefined,
				undefined,
			);
		});

		it('merges the clientContext prop first and then the chip patches', async () => {
			acceptOnSend();
			const wrapper = mountPanel({
				clientContext: () => ({
					timeZone: 'Europe/Helsinki',
					mode: 'prop',
					attachments: [{ type: 'workflow', id: 'open-wf' }],
				}),
			});
			const vm = composerVm(wrapper);
			vm.addComposerAttachment(
				{ id: 'wf-1', label: 'Invoices' },
				{ attachments: [{ type: 'workflow', id: 'wf-1' }], mode: 'chip' },
			);
			vm.addComposerAttachment(
				{ id: 'cred-1', label: 'Slack' },
				{ attachments: [{ type: 'credential', id: 'cred-1' }] },
			);

			vm.sendMessageFromOutside('use these');
			await flushPromises();
			await flushPromises();

			const clientContext = {
				timeZone: 'Europe/Helsinki',
				mode: 'chip',
				attachments: [
					{ type: 'workflow', id: 'open-wf' },
					{ type: 'workflow', id: 'wf-1' },
					{ type: 'credential', id: 'cred-1' },
				],
			};
			expect(sendMessageMock).toHaveBeenCalledWith(
				'use these',
				undefined,
				expect.any(Function),
				clientContext,
				undefined,
			);
			expect(wrapper.emitted('message-accepted')).toEqual([
				[{ text: 'use these', files: [], clientContext }],
			]);
		});

		it('builds the client context from the text that it sends', async () => {
			acceptOnSend();
			const clientContext = vi.fn((message: { text: string }) => ({ sentText: message.text }));
			const wrapper = mountPanel({ clientContext });

			composerVm(wrapper).sendMessageFromOutside('Fix [@Orders](n8n-resource://workflow/1)');
			await flushPromises();
			await flushPromises();

			expect(clientContext).toHaveBeenCalledWith({
				text: 'Fix [@Orders](n8n-resource://workflow/1)',
			});
			expect(sendMessageMock).toHaveBeenCalledWith(
				'Fix [@Orders](n8n-resource://workflow/1)',
				undefined,
				expect.any(Function),
				{ sentText: 'Fix [@Orders](n8n-resource://workflow/1)' },
				undefined,
			);
		});

		describe('sendHostMessage', () => {
			it('sends past the composer, so the draft and the staged chips stay', async () => {
				acceptOnSend();
				const wrapper = mountPanel({ clientContext: () => ({ timeZone: 'Europe/Helsinki' }) });
				const vm = composerVm(wrapper);
				vm.setDraft('half-typed');
				vm.addComposerAttachment({ id: 'wf-1', label: 'Invoices' }, { workflowId: 'wf-1' });
				await nextTick();

				const result = await vm.sendHostMessage('fix it', { attachments: [{ id: 'wf-2' }] });
				await flushPromises();

				expect(result).toBe('sent');
				const clientContext = { timeZone: 'Europe/Helsinki', attachments: [{ id: 'wf-2' }] };
				expect(sendMessageMock).toHaveBeenCalledWith(
					'fix it',
					undefined,
					expect.any(Function),
					clientContext,
					undefined,
					// The text is not in the composer, so a busy notice does not say it is.
					false,
				);
				expect(wrapper.emitted('message-accepted')).toEqual([
					[{ text: 'fix it', files: [], clientContext }],
				]);
				expect(composer(wrapper).props('modelValue')).toBe('half-typed');
				expect(wrapper.emitted('draft-cleared')).toBeUndefined();
				expect(vm.composerAttachments.map(({ chip }) => chip.id)).toEqual(['wf-1']);
			});

			it('does not answer an open card', async () => {
				messagesMock.value = [openInteractiveMessage()];
				const wrapper = mountPanel();

				const result = await composerVm(wrapper).sendHostMessage('fix it');

				expect(result).toBe('busy');
				expect(sendMessageMock).not.toHaveBeenCalled();
				expect(cancelAndSteerMock).not.toHaveBeenCalled();
			});
		});

		it('replaces a chip with the same id and drops a removed chip from the next send', async () => {
			acceptOnSend();
			const wrapper = mountPanel();
			const vm = composerVm(wrapper);
			vm.addComposerAttachment({ id: 'wf-1', label: 'Old' }, { workflowId: 'old' });
			vm.addComposerAttachment({ id: 'wf-1', label: 'New' }, { workflowId: 'new' });
			vm.addComposerAttachment({ id: 'wf-2', label: 'Gone' }, { extra: true });
			vm.removeComposerAttachment('wf-2');
			await nextTick();

			expect(wrapper.findAll('[data-test-id="agent-chat-composer-chip"]')).toHaveLength(1);

			vm.sendMessageFromOutside('go');
			await flushPromises();
			await flushPromises();

			expect(sendMessageMock).toHaveBeenCalledWith(
				'go',
				undefined,
				expect.any(Function),
				{
					workflowId: 'new',
				},
				undefined,
			);
		});

		it('keeps the chips when the server does not accept the message', async () => {
			sendMessageMock.mockResolvedValueOnce('busy');
			const wrapper = mountPanel();
			const vm = composerVm(wrapper);
			vm.addComposerAttachment({ id: 'wf-1', label: 'Invoices' }, { workflowId: 'wf-1' });

			vm.sendMessageFromOutside('try');
			await flushPromises();
			await flushPromises();

			expect(wrapper.find('[data-test-id="agent-chat-composer-chip"]').exists()).toBe(true);
		});

		it('reports chips alone as dirty but does not enable send for them', async () => {
			const wrapper = mountPanel();

			composerVm(wrapper).addComposerAttachment({ id: 'wf-1', label: 'Invoices' }, { a: 1 });
			await nextTick();

			expect(composer(wrapper).props('canSubmit')).toBe(false);
			expect(composerVm(wrapper).isDirty()).toBe(true);

			composerVm(wrapper).removeComposerAttachment('wf-1');
			expect(composerVm(wrapper).isDirty()).toBe(false);
		});
	});

	describe('low Gateway credits card', () => {
		const managedAgentConfig: AgentJsonConfig = {
			...defaultAgentConfig,
			credential: AI_GATEWAY_MANAGED_TAG,
		};

		async function toggleStreaming() {
			isStreamingMock.value = true;
			await nextTick();
			isStreamingMock.value = false;
			await nextTick();
		}

		/** Sends a message that the server accepts. */
		async function sendAccepted(wrapper: ReturnType<typeof mountPanel>) {
			sendMessageMock.mockImplementationOnce(
				async (_text: string, _files: unknown, onAccepted?: () => void) => {
					onAccepted?.();
					return 'sent';
				},
			);
			(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('Hi');
			await flushPromises();
		}

		async function finishReply(wrapper: ReturnType<typeof mountPanel>) {
			await sendAccepted(wrapper);
			await toggleStreaming();
		}

		it('checks the balance after a reply in the builder chat for the open session', async () => {
			const wrapper = mountPanel({
				agentConfig: managedAgentConfig,
				continueSessionId: 'session-1',
			});

			await finishReply(wrapper);

			expect(checkLowBalanceAfterReplyMock).toHaveBeenCalledExactlyOnceWith({
				chatKey: 'session-1',
				usesGatewayCredits: true,
			});
			expect(lowBalanceChatKeyMock?.()).toBe('session-1');
		});

		it('does not check the balance when loading the history of a chat ends', async () => {
			mountPanel({ agentConfig: managedAgentConfig, continueSessionId: 'session-1' });

			// Loading the history turns streaming on and off without a reply.
			await toggleStreaming();

			expect(checkLowBalanceAfterReplyMock).not.toHaveBeenCalled();
		});

		it('does not check the balance after a send that the server did not accept', async () => {
			const wrapper = mountPanel({
				agentConfig: managedAgentConfig,
				continueSessionId: 'session-1',
			});
			sendMessageMock.mockResolvedValueOnce('busy');
			(wrapper.vm as unknown as PanelVm).sendMessageFromOutside('Hi');
			await flushPromises();

			await toggleStreaming();

			expect(checkLowBalanceAfterReplyMock).not.toHaveBeenCalled();
		});

		it('does not check the balance when the user opens another chat during the reply', async () => {
			const wrapper = mountPanel({
				agentConfig: managedAgentConfig,
				continueSessionId: 'session-1',
			});
			isStreamingMock.value = true;
			await sendAccepted(wrapper);

			await wrapper.setProps({ continueSessionId: 'session-2' });
			isStreamingMock.value = false;
			await nextTick();

			expect(checkLowBalanceAfterReplyMock).not.toHaveBeenCalled();
		});

		it('checks the balance again after the reply of a queued message', async () => {
			const wrapper = mountPanel({
				agentConfig: managedAgentConfig,
				continueSessionId: 'session-1',
			});
			isStreamingMock.value = true;
			await sendAccepted(wrapper);
			// The server queues the message behind the reply that is streaming.
			queuedMessagesMock.value = [
				{
					id: 'queue-1',
					message: 'Hi',
					attachments: [],
					steeringExecutionId: null,
					createdAt: new Date().toISOString(),
				},
			];
			isStreamingMock.value = false;
			await nextTick();
			expect(checkLowBalanceAfterReplyMock).toHaveBeenCalledTimes(1);

			// The queued message runs.
			queuedMessagesMock.value = [];
			await toggleStreaming();

			expect(checkLowBalanceAfterReplyMock).toHaveBeenCalledTimes(2);
		});

		it('checks the balance after the first reply of a new chat', async () => {
			const wrapper = mountPanel({ agentConfig: managedAgentConfig });
			isStreamingMock.value = true;
			await sendAccepted(wrapper);

			// The first message creates the session.
			await wrapper.setProps({ continueSessionId: 'session-new' });
			isStreamingMock.value = false;
			await nextTick();

			expect(checkLowBalanceAfterReplyMock).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ chatKey: 'session-new' }),
			);
		});

		it('tells the check that a model with its own credential does not use Gateway credits', async () => {
			const wrapper = mountPanel({ agentConfig: { ...defaultAgentConfig, credential: 'cred-1' } });

			await finishReply(wrapper);

			expect(checkLowBalanceAfterReplyMock).toHaveBeenCalledWith(
				expect.objectContaining({ usesGatewayCredits: false }),
			);
		});

		it.each(['system', 'n8n-chat'] as const)(
			'does not check the balance or show the card in the %s channel',
			async (channel) => {
				lowBalanceNudgeMock.value = { level: 'low', balance: 0.2, runsLeft: 0 };
				messagesMock.value = [
					{ id: 'assistant-1', role: 'assistant', content: 'Done', status: 'success' },
				];
				const wrapper = mountPanel({ agentConfig: managedAgentConfig, channel });

				await finishReply(wrapper);

				expect(checkLowBalanceAfterReplyMock).not.toHaveBeenCalled();
				expect(wrapper.find('[data-testid="low-balance-chat-card"]').exists()).toBe(false);
			},
		);

		it('shows the card at the end of the last reply and keeps it while the next reply streams', async () => {
			messagesMock.value = [
				{ id: 'assistant-1', role: 'assistant', content: 'Done', status: 'success' },
			];
			lowBalanceNudgeMock.value = { level: 'low', balance: 0.2, runsLeft: 0 };
			const wrapper = mountPanel({ agentConfig: managedAgentConfig });
			await nextTick();
			expect(wrapper.find('[data-testid="low-balance-chat-card"]').exists()).toBe(true);

			isStreamingMock.value = true;
			await nextTick();

			expect(wrapper.find('[data-testid="low-balance-chat-card"]').exists()).toBe(true);
		});
	});
});

describe('AgentTestDock stream lifecycle', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		messagesMock.value = [];
		isStreamingMock.value = true;
		isCancellingMock.value = false;
		fatalErrorMock.value = null;
		lowBalanceNudgeMock.value = undefined;
	});

	function mountPreviewDock() {
		return mount(
			defineComponent({
				setup() {
					const open = ref(true);
					const sessionId = ref('session-1');
					return () =>
						open.value
							? h(AgentTestDock, {
									isOpen: true,
									sessionTitle: 'Session',
									sessionOptions: [],
									hasSession: true,
									initialized: true,
									projectId: 'p1',
									agentId: 'a1',
									agent: null,
									localConfig: defaultAgentConfig,
									connectedTriggers: [],
									effectiveSessionId: sessionId.value,
									onClose: () => (open.value = false),
									onNewSession: () => (sessionId.value = 'session-2'),
								})
							: null;
				},
			}),
			{ global: { plugins: [i18nInstance] } },
		);
	}

	it('sends dock messages through the real chat path', async () => {
		queuedMessagesMock.value = [];
		sendMessageMock.mockResolvedValue('sent');
		const wrapper = mountPreviewDock();
		try {
			const composer = wrapper.findComponent({ name: 'ChatInputBase' });
			expect(wrapper.find('[data-testid="chat-message-queue"]').exists()).toBe(false);
			composer.vm.$emit('update:modelValue', 'Message from the dock');
			await nextTick();
			composer.vm.$emit('submit');
			await flushPromises();
			expect(sendMessageMock).toHaveBeenCalledWith(
				'Message from the dock',
				undefined,
				expect.any(Function),
				undefined,
				undefined,
			);
		} finally {
			wrapper.unmount();
		}
	});

	it('keeps draft text but removes references to discarded images on a session switch', async () => {
		const wrapper = mountPreviewDock();
		const composer = wrapper.getComponent({ name: 'ChatInputBase' });
		composer.vm.$emit('files-selected', [new File(['shot'], 'shot.png', { type: 'image/png' })]);
		composer.vm.$emit('update:modelValue', 'Check [Image 1] and explain [Image 2]');
		await nextTick();
		expect(wrapper.find('.n8n-attachment').exists()).toBe(true);

		await wrapper.get('[data-testid="agent-preview-new-chat-btn"]').trigger('click');
		await flushPromises();

		expect(wrapper.find('.n8n-attachment').exists()).toBe(false);
		expect(wrapper.get('textarea').element.value).toBe('Check and explain [Image 2]');
		wrapper.unmount();
	});

	it('detaches an in-flight stream when the preview starts a new session', async () => {
		const wrapper = mountPreviewDock();

		await wrapper.get('[data-testid="agent-preview-new-chat-btn"]').trigger('click');
		await flushPromises();

		expect(detachStreamMock).toHaveBeenCalledOnce();
		expect(stopGeneratingMock).not.toHaveBeenCalled();
		isStreamingMock.value = false;
		wrapper.unmount();
	});

	it('detaches an in-flight stream when the preview unmounts', async () => {
		const wrapper = mountPreviewDock();

		wrapper.unmount();
		await flushPromises();

		expect(detachStreamMock).toHaveBeenCalledOnce();
		expect(stopGeneratingMock).not.toHaveBeenCalled();
	});
});
