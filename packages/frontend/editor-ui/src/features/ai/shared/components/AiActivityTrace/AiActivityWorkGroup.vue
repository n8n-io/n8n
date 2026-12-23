<script setup lang="ts">
import { N8nAiActivityStepGroup } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';
import { formatThinkingDuration } from './useThinkingLabel';

const props = defineProps<{
	/** How long the agent worked. Without it, the label shows no time. */
	durationSec?: number;
}>();

const i18n = useI18n();

const label = computed(() =>
	props.durationSec === undefined
		? i18n.baseText('ai.activity.worked')
		: i18n.baseText('ai.activity.workedFor', {
				interpolate: { duration: formatThinkingDuration(props.durationSec) },
			}),
);
</script>

<template>
	<N8nAiActivityStepGroup
		:label="label"
		size="medium"
		rail="hidden"
		data-test-id="ai-activity-work-group"
	>
		<div :class="$style.content">
			<slot />
		</div>
	</N8nAiActivityStepGroup>
</template>

<style module lang="scss">
.content {
	display: flex;
	flex-direction: column;
	gap: var(--n8n-ai-activity-step--gap, 0);
	min-width: 0;
}
</style>
