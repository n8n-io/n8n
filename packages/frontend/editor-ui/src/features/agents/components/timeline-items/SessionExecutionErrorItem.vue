<script lang="ts" setup>
import { computed } from 'vue';
import { useI18n } from '@n8n/i18n';
import { N8nIcon, N8nText } from '@n8n/design-system';
import { formatTimelineTime } from '@/features/agents/utils/timeline-time';
import {
	executionErrorLabel,
	executionErrorMessage,
} from '@/features/agents/session-timeline.utils';
import { parseModelGuardrailStop } from '@/features/agents/utils/guardrail-stop';
import AgentChatGuardrailStopCallout from '@/features/agents/components/AgentChatGuardrailStopCallout.vue';

import type { TimelineItem } from '@/features/agents/session-timeline.types';
import SessionFixWithAssistantButton from './SessionFixWithAssistantButton.vue';

const props = defineProps<{
	item: TimelineItem;
	selected: boolean;
}>();

const i18n = useI18n();
const time = computed(() => formatTimelineTime(props.item.timestamp));
const modelStop = computed(() =>
	props.item.guardrailCode ? parseModelGuardrailStop(props.item.guardrailCode) : undefined,
);
</script>

<template>
	<div :class="$style.row">
		<AgentChatGuardrailStopCallout v-if="modelStop" :stop="modelStop" :class="$style.callout" />
		<template v-else>
			<span :class="$style.iconContainer">
				<N8nIcon icon="circle-alert" color="danger" size="medium" />
			</span>
			<div :class="$style.body">
				<N8nText step="xs" bold color="danger">
					{{ executionErrorLabel(item, i18n) }}: {{ executionErrorMessage(item, i18n) }}
				</N8nText>
				<SessionFixWithAssistantButton
					v-if="item.executionStatus !== 'interrupted' && !item.guardrailCode"
					:class="$style.fixButton"
					data-test-id="timeline-execution-error-fix"
					data-attr="timeline-execution-error-fix"
				/>
			</div>
		</template>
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
.row:has(.fixButton) {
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
.callout {
	flex: 1;
	min-width: 0;
}
.timestamp {
	margin-inline-start: auto;
	text-align: right;
	font-variant-numeric: tabular-nums;
}
</style>
