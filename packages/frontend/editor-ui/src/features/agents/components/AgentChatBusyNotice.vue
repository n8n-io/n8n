<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useIntervalFn } from '@vueuse/core';
import { N8nButton, N8nCallout, N8nIcon, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { AGENT_CHAT_ERROR_CODES } from '@n8n/api-types';
import { TIME } from '@/app/constants/durations';
import type { AgentServerBusyNotice } from '@/features/agents/composables/useAgentChatStream';

const props = defineProps<{ notice: AgentServerBusyNotice }>();
const emit = defineEmits<{ dismiss: [] }>();

const locale = useI18n();
const now = ref(Date.now());
/** When the current rejection came. What a screen reader reads is set at this time. */
const rejectedAt = ref(now.value);
const { pause, resume } = useIntervalFn(() => {
	now.value = Date.now();
	if (secondsLeft.value === 0) pause();
}, TIME.SECOND);

// A new busy rejection while the notice shows: count down again.
watch(
	() => props.notice.retryAt,
	() => {
		now.value = Date.now();
		rejectedAt.value = now.value;
		resume();
	},
);

const secondsUntilRetry = (at: number) =>
	Math.max(0, Math.ceil((props.notice.retryAt - at) / TIME.SECOND));

const secondsLeft = computed(() => secondsUntilRetry(now.value));

const titleKey = computed<BaseTextKey>(() => {
	if (props.notice.code === AGENT_CHAT_ERROR_CODES.lowMemory) return 'agents.chat.busy.lowMemory';
	if (props.notice.code === AGENT_CHAT_ERROR_CODES.queueFull) return 'agents.chat.busy.queueFull';
	return 'agents.chat.busy.mainBusy';
});

function detailFor(seconds: number): string {
	const retry =
		seconds > 0
			? locale.baseText('agents.chat.busy.retryIn', { interpolate: { seconds: String(seconds) } })
			: locale.baseText('agents.chat.busy.retryNow');
	return props.notice.draftKept
		? `${locale.baseText('agents.chat.busy.draftKept')} ${retry}`
		: retry;
}

const detail = computed(() => detailFor(secondsLeft.value));

// The callout is an alert region, so a screen reader would read each change of
// the countdown. It reads this text instead, which changes only with a new rejection.
const announcement = computed(() => detailFor(secondsUntilRetry(rejectedAt.value)));
</script>

<template>
	<N8nCallout theme="warning" slim data-test-id="agent-chat-busy-notice">
		<div :class="$style.body">
			<N8nText bold color="text-dark">{{ locale.baseText(titleKey) }}</N8nText>
			<N8nText
				size="small"
				color="text-base"
				:class="$style.countdown"
				aria-hidden="true"
				data-test-id="agent-chat-busy-notice-detail"
				>{{ detail }}</N8nText
			>
			<span :class="$style.announcement" data-test-id="agent-chat-busy-notice-announcement">{{
				announcement
			}}</span>
		</div>
		<template #trailingContent>
			<N8nTooltip :content="locale.baseText('agents.chat.warning.dismiss')" placement="top">
				<N8nButton
					icon-only
					variant="ghost"
					size="xsmall"
					:aria-label="locale.baseText('agents.chat.warning.dismiss')"
					data-test-id="agent-chat-busy-notice-dismiss"
					@click="emit('dismiss')"
				>
					<template #icon><N8nIcon icon="x" size="xsmall" aria-hidden="true" /></template>
				</N8nButton>
			</N8nTooltip>
		</template>
	</N8nCallout>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/utils';

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	flex: 1;
	min-width: 0;
}

.countdown {
	// Each digit keeps one width, so the text does not move each second.
	font-variant-numeric: tabular-nums;
}

.announcement {
	@include utils.utils-sr-only;
}
</style>
