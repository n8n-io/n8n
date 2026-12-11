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

const shortLabel = computed(() =>
	i18n.baseText('agents.testRun.sentStatus.short', {
		interpolate: { count: props.sentCount },
	}),
);
</script>

<template>
	<!-- The live region stays mounted, so screen readers announce the first count too. -->
	<span role="status" :class="$style.region" data-testid="agent-test-chat-sent-status-region">
		<N8nTooltip v-if="props.sentCount > 0" as-child placement="bottom" :content="label">
			<N8nText
				tag="span"
				size="small"
				color="text-light"
				:class="$style.status"
				data-testid="agent-test-chat-sent-status"
			>
				<N8nIcon icon="check" size="xsmall" aria-hidden="true" />
				<span aria-hidden="true">{{ shortLabel }}</span>
				<span :class="$style.srOnly" data-testid="agent-test-chat-sent-status-label">{{
					label
				}}</span>
			</N8nText>
		</N8nTooltip>
	</span>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/utils';

.region {
	display: inline-flex;
}

.status {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	padding-inline: var(--spacing--4xs);
	white-space: nowrap;
}

.srOnly {
	@include utils.utils-sr-only;
}
</style>
