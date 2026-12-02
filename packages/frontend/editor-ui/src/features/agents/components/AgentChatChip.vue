<script setup lang="ts">
import type { AgentConfigValidationIssue } from '@n8n/api-types';
import { N8nButton, N8nIcon, N8nPopover, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, onBeforeUnmount, ref, useId } from 'vue';

import { useAgentPermissions } from '../composables/useAgentPermissions';
import { useTalkToAgent } from '../composables/useTalkToAgent';
import { hasBlockingIssues } from '../utils/validationIssues';
import AgentChipButton from './AgentChipButton.vue';
import AgentValidationTooltip from './AgentValidationTooltip.vue';

/**
 * The Chat channel chip of the agent builder in n8n Chat variant C. Hovering it shows what
 * Chat does for the agent and the next step: add Chat, publish, or talk to the agent on
 * its own page. Clicking the chip opens the Chat settings, as for every other channel.
 */
const props = withDefaults(
	defineProps<{
		agentId: string;
		label: string;
		connected: boolean;
		/** The published version serves Chat, so the chat page can open. */
		chatLive: boolean;
		disabled?: boolean;
		/** Same issues that block the Publish button; they explain a disabled "Talk to agent". */
		validationIssues?: AgentConfigValidationIssue[];
		/**
		 * Whether the builder's Publish button can run now. False without publish permission,
		 * while saving or while validation is pending; "Publish agent" is disabled then.
		 */
		publishReady?: boolean;
		projectId: string;
		busy?: boolean;
		/** Off: renders the `trigger` slot alone, with no popover. */
		enabled?: boolean;
	}>(),
	{ enabled: true, publishReady: true },
);

const emit = defineEmits<{
	open: [];
	add: [];
	publish: [];
}>();

const i18n = useI18n();
const { agentChatHref, isTalkToAgentEnabled } = useTalkToAgent();
const hintId = useId();

const state = computed<'suggested' | 'added' | 'live'>(() => {
	if (!props.connected) return 'suggested';
	return props.chatLive ? 'live' : 'added';
});

const isPublishBlocked = computed(() => hasBlockingIssues(props.validationIssues ?? []));
// "Talk to agent" is a link only while the page can open (Instance AI available) and the
// user may execute the agent, as the chat page lists only those.
const { canExecute } = useAgentPermissions(() => props.projectId);
const canTalk = computed(() => isTalkToAgentEnabled.value && canExecute.value);

const content = computed(() => {
	switch (state.value) {
		case 'suggested':
			return {
				title: i18n.baseText('agents.chatChip.suggested.title'),
				body: i18n.baseText('agents.chatChip.suggested.body'),
			};
		case 'added':
			return {
				title: i18n.baseText('agents.chatChip.added.title'),
				body: i18n.baseText('agents.chatChip.added.body'),
			};
		default:
			return {
				title: i18n.baseText('agents.chatChip.live.title'),
				body: i18n.baseText('agents.chatChip.live.body'),
			};
	}
});

// Opens on hover or focus and stays open while the pointer or focus is on the chip or the popover.
const HOVER_CLOSE_DELAY_MS = 150;
const open = ref(false);
let closeTimer: ReturnType<typeof setTimeout> | undefined;

function keepOpen() {
	clearTimeout(closeTimer);
	if (!props.disabled) open.value = true;
}

// The popover is teleported, so it is a separate tree from the chip: keep a ref to it.
const triggerRef = ref<HTMLElement>();
const contentRef = ref<HTMLElement>();

function isInside(element: HTMLElement | undefined, node: EventTarget | null) {
	return node instanceof Node && !!element?.contains(node);
}

function scheduleClose() {
	clearTimeout(closeTimer);
	// A pointer leaving does not close it while keyboard focus is on the chip or in the popover.
	const focused = document.activeElement;
	if (isInside(contentRef.value, focused) || isInside(triggerRef.value, focused)) return;
	closeTimer = setTimeout(() => (open.value = false), HOVER_CLOSE_DELAY_MS);
}

function closeNow() {
	clearTimeout(closeTimer);
	open.value = false;
}

// Focus moving between the chip and the popover keeps it open; moving elsewhere closes it.
function onFocusOut(event: FocusEvent) {
	const next = event.relatedTarget;
	if (isInside(triggerRef.value, next) || isInside(contentRef.value, next)) return;
	// Focus lost with no target (a click on text, a button turning to loading) while hovered.
	if (!next && (triggerRef.value?.matches(':hover') || contentRef.value?.matches(':hover'))) return;
	scheduleClose();
}

const FOCUSABLE = 'a[href], button:not(:disabled), [tabindex]:not([tabindex="-1"])';

// The popover is teleported out of the tab order, so Tab from the chip moves into it.
function onTriggerTab(event: KeyboardEvent) {
	if (!open.value || event.shiftKey) return;
	const first = contentRef.value?.querySelector<HTMLElement>(FOCUSABLE);
	if (!first) return;
	event.preventDefault();
	first.focus();
}

// Tab past the last (or Shift+Tab before the first) popover button would strand focus at the end
// of the document, since the popover is teleported: close it and return to the chip instead.
function onContentTab(event: KeyboardEvent) {
	const items = [...(contentRef.value?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
	const edge = event.shiftKey ? items[0] : items.at(-1);
	if (document.activeElement !== edge) return;
	event.preventDefault();
	onContentEscape();
}

// Escape from inside the popover closes it and returns focus to the chip.
function onContentEscape() {
	// Focus first: focusing the chip opens the popover again, which closing then undoes.
	triggerRef.value?.querySelector<HTMLElement>('button, a[href]')?.focus();
	closeNow();
}

// Escape and outside clicks arrive here (Reka UI). Opening stays with hover and focus.
function onOpenChange(value: boolean) {
	if (!value) closeNow();
}

onBeforeUnmount(() => clearTimeout(closeTimer));
</script>

<template>
	<div :class="$style.root">
		<slot v-if="!props.enabled" name="trigger" />
		<N8nPopover
			v-else
			:open="open"
			side="bottom"
			align="start"
			show-arrow
			:enable-scrolling="false"
			suppress-auto-focus
			width="calc(var(--spacing--5xl) + var(--spacing--3xl))"
			@update:open="onOpenChange"
		>
			<template #trigger>
				<span
					ref="triggerRef"
					:class="[$style.trigger, { [$style.fill]: $slots.trigger }]"
					@mouseenter="keepOpen"
					@mouseleave="scheduleClose"
					@focusin="keepOpen"
					@focusout="onFocusOut"
					@keydown.esc="closeNow"
					@keydown.tab="onTriggerTab"
				>
					<!-- The trigger redesign list swaps the chip for its own row. -->
					<slot name="trigger" :state="state">
						<AgentChipButton
							icon="message-circle"
							:deactivated="state === 'suggested'"
							:disabled="props.disabled"
							data-test-id="agent-chat-chip"
							@click="emit('open')"
						>
							{{ props.label }}
							<N8nText v-if="state === 'suggested'" tag="span" step="3xs" color="text-base">
								{{ i18n.baseText('agents.chatChip.suggested.tag') }}
							</N8nText>
							<span
								v-else-if="state === 'live'"
								role="img"
								:aria-label="i18n.baseText('agents.chatChip.live.label')"
								:class="$style.liveDot"
								data-test-id="agent-chat-chip-live"
							/>
						</AgentChipButton>
					</slot>
				</span>
			</template>
			<template #content>
				<div
					ref="contentRef"
					:class="$style.hint"
					data-test-id="agent-chat-chip-popover"
					@mouseenter="keepOpen"
					@mouseleave="scheduleClose"
					@focusin="keepOpen"
					@focusout="onFocusOut"
					@keydown.esc.stop="onContentEscape"
					@keydown.tab="onContentTab"
				>
					<div :class="$style.title">
						<N8nIcon icon="message-circle" size="small" />
						<N8nText bold step="sm" color="text-dark">{{ content.title }}</N8nText>
					</div>
					<N8nText step="2xs" color="text-base">{{ content.body }}</N8nText>

					<N8nButton
						v-if="state === 'suggested'"
						size="small"
						variant="outline"
						:label="i18n.baseText('agents.chatChip.suggested.action')"
						:loading="props.busy"
						data-test-id="agent-chat-chip-add"
						@click="emit('add')"
					/>
					<N8nButton
						v-else-if="state === 'live' && canTalk"
						size="small"
						variant="solid"
						icon="external-link"
						icon-position="right"
						:href="agentChatHref(props.agentId)"
						target="_blank"
						:label="i18n.baseText('agents.channels.n8nChat.talkToAgent')"
						data-test-id="agent-chat-chip-talk"
						@click="closeNow"
					/>
					<template v-else-if="state === 'added'">
						<!-- Not live yet: validation blocks publishing, so there is nothing to open. -->
						<template v-if="isPublishBlocked">
							<AgentValidationTooltip
								v-if="canTalk"
								:disabled="false"
								:fallback="i18n.baseText('agents.publish.button.invalidConfigTooltip')"
								action="publish"
								:issues="props.validationIssues"
							>
								<N8nButton
									size="small"
									variant="outline"
									disabled
									focusable-when-disabled
									icon="external-link"
									icon-position="right"
									:aria-describedby="hintId"
									:label="i18n.baseText('agents.channels.n8nChat.talkToAgent')"
									data-test-id="agent-chat-chip-talk"
								/>
							</AgentValidationTooltip>
							<span v-if="canTalk" :id="hintId" :class="$style.srOnly">
								{{ i18n.baseText('agents.publish.button.invalidConfigTooltip') }}
							</span>
						</template>
						<template v-else-if="!props.publishReady">
							<N8nTooltip as-child :content="i18n.baseText('agents.chatChip.publishUnavailable')">
								<N8nButton
									size="small"
									variant="solid"
									disabled
									focusable-when-disabled
									:aria-describedby="hintId"
									:label="i18n.baseText('agents.chatChip.added.publish')"
									data-test-id="agent-chat-chip-publish"
								/>
							</N8nTooltip>
							<span :id="hintId" :class="$style.srOnly">
								{{ i18n.baseText('agents.chatChip.publishUnavailable') }}
							</span>
						</template>
						<N8nButton
							v-else
							size="small"
							variant="solid"
							:label="i18n.baseText('agents.chatChip.added.publish')"
							data-test-id="agent-chat-chip-publish"
							@click="
								closeNow();
								emit('publish');
							"
						/>
					</template>
				</div>
			</template>
		</N8nPopover>
	</div>
</template>

<style lang="scss" module>
.root {
	display: contents;
}

.trigger {
	display: inline-flex;
}

// A caller-provided trigger (the trigger list row) fills its row.
.fill {
	display: flex;
	flex: 1 1 auto;
	min-inline-size: 0;
}

.liveDot {
	display: inline-block;
	inline-size: var(--spacing--3xs);
	block-size: var(--spacing--3xs);
	margin-inline-start: var(--spacing--4xs);
	border-radius: 50%;
	background-color: var(--color--success);
}

.hint {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--2xs);
	padding: var(--spacing--sm);
}

.title {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
}

// Read by screen readers only (linked with aria-describedby).
.srOnly {
	position: absolute;
	inline-size: 1px;
	block-size: 1px;
	overflow: hidden;
	clip-path: inset(50%);
	white-space: nowrap;
}
</style>
