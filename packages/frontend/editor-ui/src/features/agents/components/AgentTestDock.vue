<script setup lang="ts">
import type { AgentChatMode, AgentConfigValidationIssue } from '@n8n/api-types';
import { N8nIconButton, N8nTooltip, TOOLTIP_DELAY_MS } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';
import { useStorage } from '@vueuse/core';

import KeyboardShortcutTooltip from '@/app/components/KeyboardShortcutTooltip.vue';
import { useKeybindings } from '@/app/composables/useKeybindings';
import ChatHistoryDropdownTrigger from '@/features/ai/shared/components/ChatHistoryDropdownTrigger.vue';

import { useAgentSessionLangSmithExport } from '../composables/useAgentSessionLangSmithExport';
import {
	useAgentTelemetry,
	type AgentPreviewNewChatSource,
} from '../composables/useAgentTelemetry';

import type {
	AgentContinueLoadedEvent,
	AgentUsageUpdate,
	AgentSendToAssistantEvent,
	AgentJsonConfig,
	AgentPreviewPrompt,
	AgentResource,
} from '../types';
import type { BudgetAmountField } from '../utils/budget-config';
import AgentTestChatPage from './AgentTestChatPage.vue';
import AgentTestMoreMenu from './AgentTestMoreMenu.vue';
import AgentSessionHistoryDropdown from './AgentSessionHistoryDropdown.vue';
import AgentSessionFilesDropdown from './AgentSessionFilesDropdown.vue';
import { useAgentSandboxFilesFlag } from '../composables/useAgentSandboxFilesFlag';
import { useAgentSessionFiles } from '../composables/useAgentSessionFiles';

interface SessionOption {
	id: string;
	title: string;
	disabled?: boolean;
	label?: string;
	updatedAt?: string;
}

const enum PreviewLayout {
	Docked = 'docked',
	Fullpage = 'fullpage',
}

const props = withDefaults(
	defineProps<{
		sessionTitle: string;
		sessionOptions: SessionOption[];
		hasSession: boolean;
		initialized: boolean;
		projectId: string;
		agentId: string;
		agent: AgentResource | null;
		localConfig: AgentJsonConfig | null;
		connectedTriggers: string[];
		isOpen: boolean;
		overlay?: boolean;
		placeholder?: string;
		effectiveSessionId?: string;
		newSession?: boolean;
		initialPrompt?: AgentPreviewPrompt;
		showTestScenarios?: boolean;
		scheduleTestDisabledReason?: string;
		scheduleTestValidationIssues?: AgentConfigValidationIssue[];
		scheduleTestRunning?: boolean;
		canSendToAssistant?: boolean;
		dismissedFixToolCallIds?: string[];
		canDeleteSession?: boolean;
		beforeSend?: () => Promise<void> | void;
		beforeGenerate?: () => Promise<void> | void;
		isDeletingSession?: boolean;
		budgetCards?: boolean;
		/** Persists a raised budget cap. Omitted when the agent is read-only. */
		increaseBudget?: (payload: { field: BudgetAmountField; amount: number }) => Promise<boolean>;
		/** Safe-testing execution mode (`'test'` or `'live'`). Omitted when safe testing is off. */
		chatMode?: AgentChatMode;
		/** Thumbs up and down under the last reply. */
		feedback?: boolean;
	}>(),
	{
		newSession: false,
		showTestScenarios: false,
		overlay: false,
		canDeleteSession: false,
		isDeletingSession: false,
		dismissedFixToolCallIds: () => [],
		budgetCards: false,
		increaseBudget: undefined,
		chatMode: undefined,
	},
);

const emit = defineEmits<{
	'view-trace': [];
	'new-session': [];
	'delete-session': [sessionId: string];
	'session-select': [sessionId: string];
	close: [];
	'continue-loaded': [event: AgentContinueLoadedEvent];
	'usage-updated': [event: AgentUsageUpdate];
	'session-created': [sessionId: string];
	'open-build': [];
	'send-to-assistant': [event?: AgentSendToAssistantEvent];
	'initial-consumed': [];
	'schedule-test-run-again': [taskId: string];
	'schedule-test-chat': [];
	'message-sent': [];
	'first-user-message': [text: string | undefined];
}>();

const i18n = useI18n();
const usageUpdates = ref<Record<string, AgentUsageUpdate>>({});

function onUsageUpdated(update: AgentUsageUpdate) {
	if (update.sessionId !== props.effectiveSessionId) return;
	const previous = usageUpdates.value[update.executionId];
	usageUpdates.value[update.executionId] = {
		...update,
		usage: update.usage ?? previous?.usage,
	};
	emit('usage-updated', usageUpdates.value[update.executionId]);
}

const agentTelemetry = useAgentTelemetry();
const dock = useTemplateRef<HTMLElement>('dock');
const {
	isEnabled: isLangSmithExportEnabled,
	isExporting,
	sendSession,
} = useAgentSessionLangSmithExport();
const previewChatPage = useTemplateRef<InstanceType<typeof AgentTestChatPage>>('previewChatPage');
const isStreaming = ref(false);
const sessionFilesFlag = useAgentSandboxFilesFlag();
const showSessionFiles = computed(
	() => sessionFilesFlag.value && props.hasSession && Boolean(props.effectiveSessionId),
);
const sessionFiles = useAgentSessionFiles({
	projectId: () => props.projectId,
	agentId: () => props.agentId,
	channel: 'chat',
	threadId: () => props.effectiveSessionId,
	enabled: showSessionFiles,
	isNewSession: () => props.newSession,
	isStreaming,
});
const storedLayout = useStorage<string>('N8N_AGENT_PREVIEW_LAYOUT', PreviewLayout.Docked);
const layout = computed<PreviewLayout>(() =>
	!props.overlay && storedLayout.value === PreviewLayout.Fullpage
		? PreviewLayout.Fullpage
		: PreviewLayout.Docked,
);

function requestActiveSessionDeletion() {
	if (
		!props.canDeleteSession ||
		!props.hasSession ||
		!props.effectiveSessionId ||
		props.isDeletingSession
	)
		return;
	emit('delete-session', props.effectiveSessionId);
}

function viewTrace() {
	if (!props.hasSession || !props.effectiveSessionId) return;
	/** Dock the chat so it does not cover the session view after navigation. */
	storedLayout.value = PreviewLayout.Docked;
	emit('view-trace');
}

function exportSession() {
	if (!props.hasSession || !props.effectiveSessionId) return;
	void sendSession({
		projectId: props.projectId,
		agentId: props.agentId,
		threadId: props.effectiveSessionId,
	});
}

function createNewSession(source: Exclude<AgentPreviewNewChatSource, 'standalone'>) {
	agentTelemetry.trackClickedNewTestChat({ agentId: props.agentId, source });
	emit('new-session');
}

function close() {
	emit('close');
}

async function getConversationMarkdown(): Promise<string> {
	return (await previewChatPage.value?.getConversationMarkdown()) ?? '';
}

function clearBudgetStops(fields: BudgetAmountField[]) {
	previewChatPage.value?.clearBudgetStops(fields);
}

function toggleFullWidth() {
	if (props.overlay) return;
	storedLayout.value =
		layout.value === PreviewLayout.Fullpage ? PreviewLayout.Docked : PreviewLayout.Fullpage;
}

watch(
	[() => props.isOpen, () => props.initialized, () => props.effectiveSessionId],
	async function focusPreviewInput([isOpen, initialized, sessionId]) {
		if (!isOpen || !initialized || !sessionId) return;

		await nextTick();
		/** preventScroll makes sure that the content doesn't jump when transitioning */
		previewChatPage.value?.focusInput({ preventScroll: true });
	},
	{ flush: 'post' },
);

/** Handle the escape shortcut locally instead of useKeybindings so it also works while inputs have focus. */
function handleEscapeKey(event: KeyboardEvent) {
	if (event.defaultPrevented || event.isComposing || event.key !== 'Escape') {
		return;
	}

	if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) {
		return;
	}

	if (
		!props.isOpen ||
		dock.value?.contains(event.target as Node) !== true ||
		(event.target instanceof Element && event.target.closest('[role="dialog"]') !== null)
	) {
		return;
	}

	event.preventDefault();
	event.stopPropagation();
	close();
}

useKeybindings({
	'ctrl+shift+;': {
		allowInInputs: true,
		disabled: () => !props.isOpen,
		run: () => createNewSession('shortcut'),
	},
});

defineExpose({ clearBudgetStops });
</script>

<template>
	<aside
		ref="dock"
		:class="[
			$style.dock,
			{
				[$style.open]: props.isOpen,
				[$style.overlay]: props.overlay,
			},
		]"
		:aria-label="i18n.baseText('agents.builder.preview.button')"
		:aria-hidden="!props.isOpen"
		:inert="!props.isOpen"
		@keydown="handleEscapeKey"
		:data-preview-layout="layout"
		data-testid="agent-preview-dock"
	>
		<div :class="[$style.dockInner, { [$style.fullpage]: layout === PreviewLayout.Fullpage }]">
			<header :class="$style.header" data-testid="agent-preview-dock-header">
				<div :class="$style.sessionHistory">
					<AgentSessionHistoryDropdown
						:session-options="props.sessionOptions"
						:can-delete-session="props.canDeleteSession"
						:is-deleting-session="props.isDeletingSession"
						@select="emit('session-select', $event)"
						@delete="emit('delete-session', $event)"
					>
						<template #trigger>
							<ChatHistoryDropdownTrigger
								:title="props.hasSession ? props.sessionTitle : undefined"
								data-testid="agent-preview-history-trigger"
							/>
						</template>
					</AgentSessionHistoryDropdown>
				</div>
				<div :class="$style.actions">
					<slot name="header-actions" />
					<N8nTooltip
						v-if="props.hasSession && props.effectiveSessionId"
						:content="i18n.baseText('agents.builder.preview.viewSession')"
						placement="bottom"
						:show-after="TOOLTIP_DELAY_MS"
						data-testid="agent-preview-view-session-tooltip"
					>
						<N8nIconButton
							icon="list-tree"
							variant="ghost"
							size="small"
							icon-size="large"
							:aria-label="i18n.baseText('agents.builder.preview.viewSession')"
							data-testid="agent-preview-view-session-btn"
							@click="viewTrace"
						/>
					</N8nTooltip>

					<KeyboardShortcutTooltip
						placement="bottom"
						:label="i18n.baseText('agents.builder.chat.newChat.label')"
						:shortcut="{ metaKey: true, shiftKey: true, keys: [';'] }"
					>
						<N8nIconButton
							icon="message-circle-plus"
							variant="ghost"
							size="small"
							icon-size="large"
							:aria-label="i18n.baseText('agents.builder.chat.newChat.label')"
							data-testid="agent-preview-new-chat-btn"
							@click="createNewSession('test-panel')"
						/>
					</KeyboardShortcutTooltip>

					<AgentSessionFilesDropdown
						v-if="showSessionFiles && sessionFiles.files.value.length > 0"
						:files="sessionFiles.files.value"
						:file-href="sessionFiles.fileHref"
					/>

					<AgentTestMoreMenu
						:project-id="props.projectId"
						:agent-id="props.agentId"
						:effective-session-id="props.effectiveSessionId"
						:has-session="props.hasSession"
						:can-delete-session="props.canDeleteSession"
						:is-deleting-session="props.isDeletingSession"
						:is-full-width="layout === PreviewLayout.Fullpage"
						:hide-layout-toggle="props.overlay"
						:is-lang-smith-export-enabled="isLangSmithExportEnabled"
						:is-exporting="isExporting"
						:get-conversation-markdown="getConversationMarkdown"
						:usage-updates="usageUpdates"
						@toggle-full-width="toggleFullWidth"
						@export-session="exportSession"
						@delete-session="requestActiveSessionDeletion"
					/>
					<KeyboardShortcutTooltip
						placement="bottom"
						:label="i18n.baseText('agents.builder.preview.close.ariaLabel')"
						:shortcut="{ metaKey: false, shiftKey: false, keys: ['esc'] }"
					>
						<N8nIconButton
							icon="x"
							variant="ghost"
							size="small"
							icon-size="large"
							:aria-label="i18n.baseText('agents.builder.preview.close.ariaLabel')"
							data-testid="agent-preview-close-btn"
							@click="close"
						/>
					</KeyboardShortcutTooltip>
				</div>
			</header>

			<AgentTestChatPage
				ref="previewChatPage"
				:visible="props.isOpen"
				:placeholder="props.placeholder"
				:initialized="props.initialized"
				:project-id="props.projectId"
				:agent-id="props.agentId"
				:agent="props.agent"
				:local-config="props.localConfig"
				:connected-triggers="props.connectedTriggers"
				:effective-session-id="props.effectiveSessionId"
				:new-session="props.newSession"
				:initial-prompt="props.initialPrompt"
				:show-test-scenarios="props.showTestScenarios"
				:schedule-test-disabled-reason="props.scheduleTestDisabledReason"
				:schedule-test-validation-issues="props.scheduleTestValidationIssues"
				:schedule-test-running="props.scheduleTestRunning"
				:can-send-to-assistant="props.canSendToAssistant"
				:dismissed-fix-tool-call-ids="props.dismissedFixToolCallIds"
				:before-send="props.beforeSend"
				:before-generate="props.beforeGenerate"
				:budget-cards="props.budgetCards"
				:increase-budget="props.increaseBudget"
				:chat-mode="props.chatMode"
				:feedback="props.feedback"
				@continue-loaded="emit('continue-loaded', $event)"
				@usage-updated="onUsageUpdated"
				@session-created="emit('session-created', $event)"
				@open-build="emit('open-build')"
				@send-to-assistant="emit('send-to-assistant', $event)"
				@initial-consumed="emit('initial-consumed')"
				@schedule-test-run-again="emit('schedule-test-run-again', $event)"
				@schedule-test-chat="emit('schedule-test-chat')"
				@message-sent="emit('message-sent')"
				@new-session="emit('new-session')"
				@first-user-message="emit('first-user-message', $event)"
				@update:streaming="isStreaming = $event"
			>
				<template v-if="$slots['empty-state']" #empty-state="emptyStateProps">
					<slot name="empty-state" v-bind="emptyStateProps" />
				</template>
				<template v-if="$slots['after-reply']" #after-reply="replyProps">
					<slot name="after-reply" v-bind="replyProps" />
				</template>
				<template v-if="$slots['above-input']" #above-input>
					<slot name="above-input" />
				</template>
				<template v-if="$slots['composer-header']" #composer-header>
					<slot name="composer-header" />
				</template>
				<template v-if="$slots['composer-footer']" #composer-footer>
					<slot name="composer-footer" />
				</template>
			</AgentTestChatPage>
		</div>
	</aside>
</template>

<style lang="scss" module>
.dock {
	position: absolute;
	top: 0;
	right: 0;
	bottom: 0;
	width: var(--agent-preview-chat-column-width, 30rem);
	max-width: 100%;
	min-width: 0;
	min-height: 0;
	z-index: 1;
	pointer-events: none;

	&:has(.fullpage) {
		width: 100%;
	}
}

.dockInner {
	display: flex;
	flex-direction: column;
	width: var(--agent-preview-chat-column-width, 30rem);
	height: 100%;
	overflow: hidden;
	background-color: var(--background--surface);
	border-left: var(--border);
	pointer-events: none;
	transform: translateX(100%);
	transition: transform var(--duration--snappy) var(--easing--ease-out);
	will-change: transform;

	.open & {
		pointer-events: auto;
		transform: translateX(0);
	}

	@media (prefers-reduced-motion: reduce) {
		transition: none;
		will-change: auto;
	}
}

.fullpage {
	width: 100%;
	border-left: 0;
}

.overlay {
	width: 100%;

	.dockInner {
		width: 100%;
		border-left: 0;
		transform: translateX(-100%);
	}

	&.open .dockInner {
		transform: translateX(0);
	}
}

.header {
	padding: var(--spacing--2xs) var(--spacing--xs);
	flex-shrink: 0;
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.sessionHistory {
	min-width: 0;
}

.actions {
	margin-inline-start: auto;
	min-width: max-content;
	flex: 0 0 auto;
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
}
</style>
