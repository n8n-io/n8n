<script lang="ts" setup>
import { computed, inject } from 'vue';
import { useI18n } from '@n8n/i18n';
import { N8nButton, N8nIcon, N8nText } from '@n8n/design-system';
import { SESSION_TIMELINE_FIX_ERRORS_KEY } from '@/features/agents/components/agentChatInjectionKeys';
import { formatTimelineTime } from '@/features/agents/utils/timeline-time';
import {
	executionErrorLabel,
	executionErrorMessage,
} from '@/features/agents/session-timeline.utils';

import type { TimelineItem } from '@/features/agents/session-timeline.types';

const props = defineProps<{
	item: TimelineItem;
	selected: boolean;
}>();

const i18n = useI18n();
const time = computed(() => formatTimelineTime(props.item.timestamp));

const fixErrors = inject(SESSION_TIMELINE_FIX_ERRORS_KEY, undefined);
const showFixButton = computed(
	() =>
		(fixErrors?.isAvailable.value ?? false) &&
		props.item.executionStatus !== 'interrupted' &&
		!props.item.guardrailCode,
);
</script>

<template>
	<div :class="[$style.row, showFixButton && $style.withAction]">
		<span :class="$style.iconContainer">
			<N8nIcon icon="circle-alert" color="danger" size="medium" />
		</span>
		<div :class="$style.body">
			<N8nText step="xs" bold color="danger">
				{{ executionErrorLabel(item, i18n) }}: {{ executionErrorMessage(item, i18n) }}
			</N8nText>
			<N8nButton
				v-if="showFixButton"
				variant="outline"
				size="small"
				icon="sparkles"
				:label="i18n.baseText('agents.builder.preview.fixWithAssistant')"
				data-test-id="timeline-execution-error-fix"
				data-attr="timeline-execution-error-fix"
				@click="fixErrors?.fixErrors()"
			/>
		</div>
		<N8nText step="xs" color="text-light" bold :class="$style.timestamp">{{ time }}</N8nText>
	</div>
</template>

<style module lang="scss">
.row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--2xs);
	margin-inline: var(--spacing--2xs);
	padding-inline: var(--spacing--2xs);
	padding-inline-end: var(--spacing--2xs);
}
.body {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--2xs);
	min-width: 0;
}
.withAction {
	align-items: flex-start;
}
.iconContainer {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: var(--height--2xs);
	height: var(--height--2xs);
	flex-shrink: 0;
	border-radius: var(--radius);
}
.timestamp {
	margin-inline-start: auto;
	text-align: right;
	font-variant-numeric: tabular-nums;
}
</style>
