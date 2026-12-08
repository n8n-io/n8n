<script setup lang="ts">
import { N8nIcon, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

/** A short status in the test chat header, after held actions ran in the real apps. */
const props = defineProps<{
	/** Actions of this chat that ran in the real apps. */
	sentCount: number;
}>();

const i18n = useI18n();

const label = computed(() =>
	i18n.baseText('agents.testRun.sentStatus.label', {
		adjustToNumber: props.sentCount,
		interpolate: { count: props.sentCount },
	}),
);
</script>

<template>
	<N8nTooltip v-if="props.sentCount > 0" as-child placement="bottom" :content="label">
		<N8nText
			tag="span"
			size="small"
			color="text-light"
			:class="$style.status"
			:aria-label="label"
			aria-live="polite"
			data-testid="agent-test-chat-sent-status"
		>
			<N8nIcon icon="check" size="xsmall" aria-hidden="true" />
			{{
				i18n.baseText('agents.testRun.sentStatus.short', {
					interpolate: { count: props.sentCount },
				})
			}}
		</N8nText>
	</N8nTooltip>
</template>

<style module>
.status {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	padding-inline: var(--spacing--4xs);
	white-space: nowrap;
}
</style>
