<script setup lang="ts">
import {
	N8N_CHAT_INTEGRATION_TYPE,
	type AgentCallerWorkflow,
	type AgentConfigValidationIssue,
	type AgentJsonTaskConfig,
} from '@n8n/api-types';
import {
	N8nBadge,
	N8nButton,
	N8nHoverCard,
	N8nIcon,
	N8nListbox,
	N8nListboxItem,
	N8nScrollArea,
	N8nSwitch,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useAgentsN8nChatVariantC } from '../composables/useAgentsN8nChatVariantC';
import AgentChatChip from './AgentChatChip.vue';
import AgentSuggestedIcons, { type AgentSuggestedIconItem } from './AgentSuggestedIcons.vue';
import { useAgentTasks, type AgentTaskRow } from '../composables/useAgentTasks';
import { useAgentWorkflowCallers } from '../composables/useAgentWorkflowCallers';
import { formatScheduleInterval } from '@/features/agents/utils/scheduleBuilder';
import AgentTriggerListItem from './AgentTriggerListItem.vue';
import type { AgentTriggerListItemAlert } from './AgentTriggerListItem.types';
import type { AgentTriggerChannelItem } from './AgentTriggersList.types';
import type { AgentScheduleTestTargets, AgentTaskTestRequest } from '../types';

const props = withDefaults(
	defineProps<{
		channels: AgentTriggerChannelItem[];
		projectId: string;
		agentId: string;
		agentName?: string;
		disabled?: boolean;
		removingChannel?: boolean;
		taskRefs?: AgentJsonTaskConfig[];
		isPublished?: boolean;
		isRunnable?: boolean;
		/** n8n Chat variant C: the published version includes Chat. */
		chatLive?: boolean;
		/** n8n Chat variant C: the builder's Publish button can run now. */
		publishReady?: boolean;
		/** n8n Chat variant C: "Add Chat" is in flight. */
		addingChat?: boolean;
		reloadKey?: number;
		agentUnsaved?: boolean;
		ensureAgentPersisted?: () => Promise<void>;
		validationIssues?: AgentConfigValidationIssue[];
		previewDisabledReason?: string;
	}>(),
	{
		disabled: false,
		removingChannel: false,
		taskRefs: () => [],
		isPublished: false,
		isRunnable: false,
		chatLive: false,
		publishReady: true,
		validationIssues: () => [],
		ensureAgentPersisted: undefined,
	},
);

const emit = defineEmits<{
	'open-channel': [payload: { type: string; connected: boolean }];
	'add-channel': [];
	'add-chat': [];
	'publish-agent': [];
	'toggle-channel': [payload: { type: string; enabled: boolean }];
	'toggle-task': [payload: { id: string; enabled: boolean }];
	'tasks-changed': [];
	'preview-task': [request: AgentTaskTestRequest];
	'update:test-targets': [targets: AgentScheduleTestTargets];
	'open-task': [task: AgentTaskRow];
}>();

const i18n = useI18n();
const { isVariantC } = useAgentsN8nChatVariantC();
const rootStore = useRootStore();

const { taskRows, taskErrorMessage, removingTaskId, toggleTask, reloadTasks } = useAgentTasks({
	projectId: () => props.projectId,
	agentId: () => props.agentId,
	taskRefs: () => props.taskRefs,
	validationIssues: () => props.validationIssues,
	disabled: () => props.disabled,
	isPublished: () => props.isPublished,
	isRunnable: () => props.isRunnable,
	reloadKey: () => props.reloadKey,
	agentUnsaved: () => props.agentUnsaved,
	previewDisabledReason: () => props.previewDisabledReason,
	getEnsureAgentPersisted: () => props.ensureAgentPersisted,
	onToggle: (payload) => emit('toggle-task', payload),
	onChanged: () => emit('tasks-changed'),
	onPreview: (request) => emit('preview-task', request),
	onTestTargetsChange: (targets) => emit('update:test-targets', targets),
});

const {
	workflowCallers,
	inaccessibleWorkflowCallersCount,
	workflowCallersErrorMessage,
	workflowCallerHref,
} = useAgentWorkflowCallers({
	projectId: () => props.projectId,
	agentId: () => props.agentId,
	reloadKey: () => props.reloadKey,
	agentUnsaved: () => props.agentUnsaved,
});

/** More callers than this stack into one row, with the full list in a hover card. */
const WORKFLOW_CALLERS_STACK_THRESHOLD = 3;

const isWorkflowCallersListOpen = ref(false);
const isWorkflowCallersListFocused = ref(false);
const isWorkflowCallersListHovered = ref(false);
/** Focus on the trigger after the list closes would open the hover card again. **/
const suppressWorkflowCallersReopen = ref(false);
const workflowCallersTrigger = useTemplateRef<HTMLButtonElement>('workflowCallersTrigger');
const workflowCallersList = useTemplateRef<HTMLElement>('workflowCallersList');

/**
 * The hover card closes when the trigger loses focus or the pointer leaves.
 * Keep it open during keyboard navigation or while the pointer is over the list.
 */
function onWorkflowCallersListOpenChange(open: boolean) {
	if (!open && (isWorkflowCallersListFocused.value || isWorkflowCallersListHovered.value)) return;
	if (open && suppressWorkflowCallersReopen.value) return;
	isWorkflowCallersListOpen.value = open;
}

/** Up and Down on the trigger move focus into the list, at the first or the last workflow. */
async function focusWorkflowCallersList(edge: 'first' | 'last') {
	isWorkflowCallersListOpen.value = true;
	await nextTick();
	const listbox = workflowCallersList.value?.querySelector<HTMLElement>('[role="listbox"]');
	if (!listbox) return;
	/** Set here, not on focusin: hover on a row also moves focus to it. **/
	isWorkflowCallersListFocused.value = true;
	listbox.focus();
	if (edge === 'last') {
		listbox.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
	}
}

function onWorkflowCallersListFocusOut(event: FocusEvent) {
	const next = event.relatedTarget;
	if (next instanceof Node && workflowCallersList.value?.contains(next)) return;
	isWorkflowCallersListFocused.value = false;
	// A click on the scrollbar or padding can move focus to the page.
	const focusIsOnPage = !(next instanceof Element) || next === document.body;
	if (focusIsOnPage && isWorkflowCallersListHovered.value) return;
	isWorkflowCallersListOpen.value = false;
}

/** Closes the list. Focus goes back to the trigger when it was in the list. */
function closeWorkflowCallersList() {
	const hadFocus = workflowCallersList.value?.contains(document.activeElement);
	isWorkflowCallersListFocused.value = false;
	isWorkflowCallersListOpen.value = false;
	if (!hadFocus) return;
	suppressWorkflowCallersReopen.value = true;
	workflowCallersTrigger.value?.focus();
}

/** Esc closes the list also when focus is not in it, for example while the pointer is over the list. **/
watch(isWorkflowCallersListOpen, (open, _previous, onCleanup) => {
	if (!open) return;
	const onKeydown = (event: KeyboardEvent) => {
		if (event.key !== 'Escape') return;
		closeWorkflowCallersList();
	};
	document.addEventListener('keydown', onKeydown);
	onCleanup(() => document.removeEventListener('keydown', onKeydown));
});

/**
 * A click on the link opens the workflow natively. Enter, Space and clicks
 * outside the link open it here. The list keeps no selected value.
 */
function onWorkflowCallerSelect(event: Event, workflowCaller: AgentCallerWorkflow) {
	event.preventDefault();
	const detail: unknown = event instanceof CustomEvent ? event.detail : undefined;
	const original =
		detail && typeof detail === 'object' && 'originalEvent' in detail
			? detail.originalEvent
			: undefined;
	const onLink =
		original instanceof Event &&
		original.target instanceof Element &&
		original.target.closest('a') !== null;
	if (!onLink) window.open(workflowCallerHref(workflowCaller), '_blank', 'noopener');
	closeWorkflowCallersList();
}

const stackWorkflowCallers = computed(
	() => workflowCallers.value.length > WORKFLOW_CALLERS_STACK_THRESHOLD,
);

/**
 * How users reach the agent leads when the channel has a mention model. Else the
 * credential name says which account the channel uses.
 */
function channelTitle(channel: AgentTriggerChannelItem) {
	if (isN8nChat(channel)) {
		const agentName = props.agentName?.trim();
		return agentName
			? i18n.baseText('agents.builder.triggers.channel.newChatWith', {
					interpolate: { agent: agentName },
				})
			: i18n.baseText('agents.builder.triggers.channel.newChatThread');
	}
	return (
		channel.mentionLabel ??
		channel.credentialName ??
		i18n.baseText('agents.builder.triggers.channel.newSession')
	);
}

function isN8nChat(channel: AgentTriggerChannelItem) {
	return channel.type === N8N_CHAT_INTEGRATION_TYPE;
}

/**
 * Placeholder hints of the most used channels, until usage data replaces them.
 */
const suggestedChannels = computed<AgentSuggestedIconItem[]>(() => [
	{ label: i18n.baseText('agents.builder.triggers.suggestions.slack'), icon: 'slack' },
	{ label: i18n.baseText('agents.builder.triggers.suggestions.telegram'), icon: 'telegram' },
	{ label: i18n.baseText('agents.builder.triggers.suggestions.discord'), icon: 'discord' },
]);

/**
 * The channel list is empty when no channel besides n8n Chat is configured,
 * so the hints name the channels users connect most often.
 */
const showChannelSuggestions = computed(() =>
	props.channels.every((channel) => isN8nChat(channel)),
);

function channelSource(channel: AgentTriggerChannelItem) {
	return i18n.baseText('agents.builder.triggers.channel.source', {
		interpolate: { channel: channel.label },
	});
}

/** A disconnected channel shows no alert. Errors come before warnings. */
function channelAlert(channel: AgentTriggerChannelItem): AgentTriggerListItemAlert | undefined {
	if (!channel.connected) return undefined;
	if (channel.invalidReasons.length > 0) {
		return {
			level: 'error',
			reasons: channel.invalidReasons,
			icon: channel.invalidIcon,
		};
	}
	if (channel.warningReasons.length > 0) {
		return { level: 'warning', reasons: channel.warningReasons };
	}
	return undefined;
}

function taskAlert(task: AgentTaskRow): AgentTriggerListItemAlert | undefined {
	return task.enabled && task.invalid
		? { level: 'error', reasons: task.invalidReasons }
		: undefined;
}

function workflowCallerDescription(workflowCaller: AgentCallerWorkflow) {
	return workflowCaller.published
		? undefined
		: i18n.baseText('agents.builder.triggers.workflow.unpublished');
}

const DEFAULT_SCHEDULE_NAME = 'New schedule';

function scheduleTitle(task: AgentTaskRow) {
	const trimmedName = task.name.trim();
	const defaultName = i18n.baseText('agents.builder.tasks.defaultName');
	if (trimmedName && trimmedName !== defaultName && trimmedName !== DEFAULT_SCHEDULE_NAME) {
		return trimmedName;
	}
	return formatScheduleInterval(task.cronExpression, i18n) ?? task.name;
}

/**
 * Names the timezone the cron runs in, so the time in the title is not read in
 * the viewer's zone. Tasks without a timezone run on the instance timezone.
 */
function scheduleSource(task: AgentTaskRow) {
	return i18n.baseText('agents.builder.triggers.schedule.sourceWithTimezone', {
		interpolate: { timezone: task.timezone ?? rootStore.timezone },
	});
}

defineExpose({ reloadTasks });
</script>

<template>
	<div :class="$style.container">
		<ul :class="$style.list" data-testid="agent-triggers-list">
			<li v-for="channel in props.channels" :key="channel.type" :class="$style.channelRow">
				<AgentChatChip
					:enabled="isVariantC && channel.type === N8N_CHAT_INTEGRATION_TYPE"
					:agent-id="props.agentId"
					:label="channel.label"
					:connected="channel.connected"
					:project-id="props.projectId"
					:chat-live="props.chatLive"
					:publish-ready="props.publishReady"
					:disabled="props.disabled || props.removingChannel"
					:validation-issues="props.validationIssues"
					:busy="props.addingChat"
					@add="emit('add-chat')"
					@publish="emit('publish-agent')"
				>
					<template #trigger="{ state }">
						<AgentTriggerListItem
							:icon="channel.icon"
							:title="channelTitle(channel)"
							:source="channelSource(channel)"
							:alert="channelAlert(channel)"
							:disabled="props.disabled || props.removingChannel"
							:class="{ [$style.deactivated]: !channel.connected }"
							:aria-description="
								channel.connected
									? undefined
									: i18n.baseText('agents.builder.capabilities.deactivated')
							"
							data-testid="agent-triggers-channel"
							@click="emit('open-channel', { type: channel.type, connected: channel.connected })"
						>
							<template #status>
								<N8nBadge v-if="state === 'suggested'" variant="filled" size="xxsmall">
									{{ i18n.baseText('agents.chatChip.suggested.tag') }}
								</N8nBadge>
								<span
									v-else-if="state === 'live'"
									role="img"
									:aria-label="i18n.baseText('agents.chatChip.live.label')"
									:class="$style.liveDot"
									data-testid="agent-triggers-chat-live"
								/>
							</template>
							<!-- Keeps room for the switch, which sits outside the chip trigger -->
							<template v-if="isN8nChat(channel)" #end>
								<span :class="$style.switchSpace" aria-hidden="true" />
							</template>
						</AgentTriggerListItem>
					</template>
				</AgentChatChip>
				<!-- Outside the chip trigger, so focus and hover on the switch do not open the chip popover -->
				<div v-if="isN8nChat(channel)" :class="$style.channelSwitch">
					<N8nSwitch
						:model-value="channel.connected"
						:disabled="props.disabled || props.removingChannel"
						:aria-label="
							i18n.baseText(
								channel.connected
									? 'agents.channels.n8nChat.makeUnavailable'
									: 'agents.channels.n8nChat.makeAvailable',
							)
						"
						data-testid="agent-triggers-channel-toggle"
						@update:model-value="emit('toggle-channel', { type: channel.type, enabled: $event })"
					/>
				</div>
			</li>

			<li v-for="task in taskRows" :key="task.id">
				<AgentTriggerListItem
					icon="clock"
					:title="scheduleTitle(task)"
					:source="scheduleSource(task)"
					:alert="taskAlert(task)"
					:disabled="props.disabled || removingTaskId === task.id"
					:class="{ [$style.deactivated]: !task.enabled }"
					data-testid="agent-triggers-schedule"
					@click="emit('open-task', task)"
				>
					<template #end>
						<N8nSwitch
							:model-value="task.enabled"
							:disabled="props.disabled || removingTaskId !== null"
							:aria-label="
								i18n.baseText(
									task.enabled
										? 'agents.builder.contextMenu.deactivate'
										: 'agents.builder.contextMenu.activate',
								)
							"
							data-testid="agent-triggers-schedule-toggle"
							@update:model-value="toggleTask(task, $event)"
						/>
					</template>
				</AgentTriggerListItem>
			</li>

			<li v-if="taskErrorMessage" :class="$style.message">
				<N8nText size="small" :class="$style.error">{{ taskErrorMessage }}</N8nText>
			</li>

			<li v-if="stackWorkflowCallers" :class="$style.stackRow">
				<AgentTriggerListItem
					as="div"
					icon="workflow"
					:source="i18n.baseText('agents.builder.triggers.workflow.source')"
				>
					<template #title>
						<N8nText :class="$style.stackLabel" size="medium" bold color="text-dark">
							{{ i18n.baseText('agents.builder.triggers.workflow.from') }}
						</N8nText>
						<N8nHoverCard
							:open="isWorkflowCallersListOpen"
							:open-delay="200"
							:close-delay="100"
							side="bottom"
							align="start"
							max-width="48rem"
							@update:open="onWorkflowCallersListOpenChange"
						>
							<template #trigger>
								<!-- Raw button: an inline text trigger in the row title does not fit N8nButton sizing -->
								<button
									ref="workflowCallersTrigger"
									type="button"
									:class="$style.stackTrigger"
									aria-haspopup="listbox"
									:aria-expanded="isWorkflowCallersListOpen"
									data-testid="agent-triggers-workflow-stack"
									@click="isWorkflowCallersListOpen = true"
									@blur="suppressWorkflowCallersReopen = false"
									@pointerenter="suppressWorkflowCallersReopen = false"
									@keydown.down.prevent="focusWorkflowCallersList('first')"
									@keydown.up.prevent="focusWorkflowCallersList('last')"
								>
									<N8nText size="medium" bold color="text-dark">
										{{
											i18n.baseText('agents.builder.triggers.workflow.count', {
												adjustToNumber: workflowCallers.length,
												interpolate: { count: String(workflowCallers.length) },
											})
										}}
									</N8nText>
								</button>
							</template>
							<template #content>
								<div
									ref="workflowCallersList"
									data-testid="agent-triggers-workflow-stack-list"
									@pointerenter="isWorkflowCallersListHovered = true"
									@pointerleave="isWorkflowCallersListHovered = false"
									@vue:unmounted="isWorkflowCallersListHovered = false"
									@focusout="onWorkflowCallersListFocusOut"
									@keydown.tab.capture.stop="closeWorkflowCallersList"
								>
									<N8nScrollArea max-height="15rem">
										<N8nListbox
											:class="$style.stackList"
											:label="i18n.baseText('agents.builder.triggers.workflow.from')"
										>
											<N8nListboxItem
												v-for="workflowCaller in workflowCallers"
												:key="workflowCaller.workflowId"
												:value="workflowCaller.workflowId"
												:class="[
													$style.workflowRow,
													{ [$style.deactivated]: !workflowCaller.published },
												]"
												:aria-description="workflowCallerDescription(workflowCaller)"
												data-testid="agent-triggers-workflow"
												@select="onWorkflowCallerSelect($event, workflowCaller)"
											>
												<template #leading>
													<N8nIcon icon="workflow" :size="16" />
												</template>
												<!-- A real link, so pointer users can Cmd/Ctrl-click or middle-click. Keyboard opens it through select. -->
												<a
													:href="workflowCallerHref(workflowCaller)"
													target="_blank"
													rel="noopener"
													tabindex="-1"
													:class="$style.workflowLink"
												>
													<N8nText size="medium" bold color="text-dark">
														{{ workflowCaller.workflowName }}
													</N8nText>
												</a>
												<template #trailing>
													<N8nIcon
														icon="square-arrow-out-up-right"
														:size="14"
														:class="$style.openIcon"
														aria-hidden="true"
													/>
												</template>
											</N8nListboxItem>
										</N8nListbox>
									</N8nScrollArea>
								</div>
							</template>
						</N8nHoverCard>
					</template>
				</AgentTriggerListItem>
			</li>

			<template v-else>
				<li
					v-for="workflowCaller in workflowCallers"
					:key="workflowCaller.workflowId"
					:class="$style.workflowRow"
				>
					<AgentTriggerListItem
						icon="workflow"
						:title="
							i18n.baseText('agents.builder.triggers.workflow.title', {
								interpolate: { workflow: workflowCaller.workflowName },
							})
						"
						:source="i18n.baseText('agents.builder.triggers.workflow.source')"
						:class="{ [$style.deactivated]: !workflowCaller.published }"
						:aria-description="workflowCallerDescription(workflowCaller)"
						as="a"
						:href="workflowCallerHref(workflowCaller)"
						target="_blank"
						rel="noopener"
						data-testid="agent-triggers-workflow"
					>
						<template #end>
							<N8nIcon
								icon="square-arrow-out-up-right"
								:size="14"
								:class="$style.openIcon"
								aria-hidden="true"
								data-testid="agent-triggers-workflow-open-icon"
							/>
						</template>
					</AgentTriggerListItem>
				</li>
			</template>

			<li
				v-if="inaccessibleWorkflowCallersCount > 0"
				:class="$style.message"
				data-testid="agent-triggers-workflow-inaccessible"
			>
				<N8nText size="small" color="text-light">
					{{
						i18n.baseText('agents.builder.triggers.workflow.inaccessible', {
							adjustToNumber: inaccessibleWorkflowCallersCount,
							interpolate: { count: String(inaccessibleWorkflowCallersCount) },
						})
					}}
				</N8nText>
			</li>

			<li v-if="workflowCallersErrorMessage" :class="$style.message">
				<N8nText size="small" :class="$style.error">{{ workflowCallersErrorMessage }}</N8nText>
			</li>
		</ul>

		<div :class="$style.addRow">
			<N8nButton
				:class="$style.addButton"
				variant="ghost"
				size="medium"
				:disabled="props.disabled"
				data-testid="agent-triggers-add-trigger"
				@click="emit('add-channel')"
			>
				<template #icon>
					<N8nIcon icon="plus" :size="16" />
				</template>
				{{ i18n.baseText('agents.builder.triggers.add') }}
			</N8nButton>
			<AgentSuggestedIcons
				v-if="showChannelSuggestions"
				:items="suggestedChannels"
				test-id="agent-triggers-suggested-channels"
			/>
		</div>
	</div>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/_focus.scss' as focus;

.container {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--4xs);
}

.list {
	list-style: none;
	align-self: stretch;
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	/** Pulls item padding out, so the icons line up with the section edge and the add button. */
	margin-inline: calc(-1 * var(--spacing--xs));
	/** Eats into the gap for Panel so list sits better **/
	margin-block-start: calc(-1 * var(--spacing--2xs));
}

/** A load error line, aligned with the row content. */
.message {
	display: flex;
	align-items: center;
	height: var(--height--md);
	padding: 0 var(--spacing--xs);
}

/** Matches the labelled add button of AgentChipRow */
.addRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	margin-left: calc(-1 * var(--spacing--xs));
}

.addButton {
	--button--color: var(--text-color--subtler);

	&:hover {
		--button--color: var(--text-color);
		background-color: transparent;
	}
}

.channelRow {
	position: relative;
	display: flex;
}

/** Same size as the switch, so the row text stops before it. */
.switchSpace {
	display: block;
	inline-size: var(--spacing--xl);
}

/** Sits over the end of the row, at the place of the end slot. */
.channelSwitch {
	position: absolute;
	inset-block: 0;
	inset-inline-end: var(--spacing--xs);
	display: flex;
	align-items: center;
}

.deactivated {
	--trigger-list-item--opacity: 0.5;
}

.stackLabel {
	flex-shrink: 0;
}

/**
 * The row text clips overflow to truncate long titles, which also clips the focus ring.
 * The stacked title is short, so it can overflow while the count has focus.
 */
.stackRow :has(> .stackTrigger:focus-visible) {
	overflow: visible;
}

.stackTrigger {
	flex-shrink: 0;
	padding: 0;
	border: none;
	border-radius: var(--radius);
	background: transparent;
	cursor: pointer;
	text-decoration: underline dotted;
	text-underline-offset: 2px;

	&:focus-visible {
		@include focus.focus-ring;
	}
}

.stackList {
	padding: var(--spacing--4xs);

	--n8n-listbox--gap: var(--spacing--5xs);

	.deactivated {
		opacity: 0.5;
	}
}

.workflowLink {
	min-width: 0;
	color: inherit;
	text-decoration: none;
}

/** Shows that the row opens in a new tab. Hidden until hover or keyboard focus. */
.workflowRow {
	--trigger-list-item--end-width: var(--spacing--sm);
}

.openIcon {
	color: var(--text-color--subtler);
	opacity: 0;

	.workflowRow:hover &,
	.workflowRow:focus-within &,
	.workflowRow[data-highlighted] & {
		opacity: 1;
	}
}

.liveDot {
	align-self: center;
	inline-size: var(--spacing--3xs);
	block-size: var(--spacing--3xs);
	border-radius: 50%;
	background-color: var(--color--success);
}

.error {
	color: var(--color--danger);
}
</style>
