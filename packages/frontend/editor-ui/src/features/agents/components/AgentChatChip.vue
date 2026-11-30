<script setup lang="ts">
import type { AgentConfigValidationIssue } from '@n8n/api-types';
import { N8nButton, N8nIcon, N8nPopover, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, onBeforeUnmount, ref } from 'vue';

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
		busy?: boolean;
		/** Off: renders the `trigger` slot alone, with no popover. */
		enabled?: boolean;
	}>(),
	{ enabled: true },
);

const emit = defineEmits<{
	open: [];
	add: [];
	publish: [];
}>();

const i18n = useI18n();
const { openAgentChat } = useTalkToAgent();

const state = computed<'suggested' | 'added' | 'live'>(() => {
	if (!props.connected) return 'suggested';
	return props.chatLive ? 'live' : 'added';
});

const isPublishBlocked = computed(() => hasBlockingIssues(props.validationIssues ?? []));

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

// Opens on hover and stays open while the pointer is on the chip or the popover.
const HOVER_CLOSE_DELAY_MS = 150;
const open = ref(false);
let closeTimer: ReturnType<typeof setTimeout> | undefined;

function keepOpen() {
	clearTimeout(closeTimer);
	if (!props.disabled) open.value = true;
}

function scheduleClose() {
	clearTimeout(closeTimer);
	closeTimer = setTimeout(() => (open.value = false), HOVER_CLOSE_DELAY_MS);
}

onBeforeUnmount(() => clearTimeout(closeTimer));

function onTalk() {
	open.value = false;
	openAgentChat(props.agentId);
}

function onAdd() {
	emit('add');
}

function onPublish() {
	open.value = false;
	emit('publish');
}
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
		>
			<template #trigger>
				<span
					:class="$style.trigger"
					@mouseenter="keepOpen"
					@mouseleave="scheduleClose"
					@focusin="keepOpen"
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
							<span v-if="state === 'suggested'" :class="$style.suggested">
								{{ i18n.baseText('agents.chatChip.suggested.tag') }}
							</span>
							<span
								v-else-if="state === 'live'"
								:class="$style.liveDot"
								data-test-id="agent-chat-chip-live"
							/>
						</AgentChipButton>
					</slot>
				</span>
			</template>
			<template #content>
				<div
					:class="$style.hint"
					data-test-id="agent-chat-chip-popover"
					@mouseenter="keepOpen"
					@mouseleave="scheduleClose"
				>
					<div :class="$style.title">
						<N8nIcon icon="message-circle" size="small" />
						<N8nText bold size="medium" color="text-dark">{{ content.title }}</N8nText>
					</div>
					<N8nText size="small" color="text-base">{{ content.body }}</N8nText>

					<N8nButton
						v-if="state === 'suggested'"
						size="small"
						variant="outline"
						:label="i18n.baseText('agents.chatChip.suggested.action')"
						:loading="props.busy"
						data-test-id="agent-chat-chip-add"
						@click="onAdd"
					/>
					<template v-else-if="state === 'live'">
						<N8nButton
							size="small"
							variant="solid"
							icon="external-link"
							icon-position="right"
							:label="i18n.baseText('agents.channels.n8nChat.talkToAgent')"
							data-test-id="agent-chat-chip-talk"
							@click="onTalk"
						/>
					</template>
					<template v-else>
						<AgentValidationTooltip
							v-if="isPublishBlocked"
							:disabled="false"
							:fallback="i18n.baseText('agents.publish.button.invalidConfigTooltip')"
							action="publish"
							:issues="props.validationIssues"
						>
							<span :class="$style.disabledWrapper" tabindex="0">
								<N8nButton
									size="small"
									variant="outline"
									disabled
									icon="external-link"
									icon-position="right"
									:label="i18n.baseText('agents.channels.n8nChat.talkToAgent')"
									data-test-id="agent-chat-chip-talk"
								/>
							</span>
						</AgentValidationTooltip>
						<N8nButton
							v-else
							size="small"
							variant="solid"
							:label="i18n.baseText('agents.chatChip.added.publish')"
							data-test-id="agent-chat-chip-publish"
							@click="onPublish"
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

.suggested {
	margin-inline-start: var(--spacing--4xs);
	font-size: var(--font-size--3xs);
	color: var(--text-color--subtle);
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

.disabledWrapper {
	display: inline-flex;
}
</style>
