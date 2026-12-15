<script setup lang="ts">
import type { WorkflowExecutionBlockCause, WorkflowExecutionBlockCounts } from '@n8n/api-types';
import { N8nButton, N8nCallout } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import { EXECUTION_BLOCK_CAUSE_COPY } from './wontExecute';

const { count, causes, causeCounts } = defineProps<{
	count: number;
	causes: WorkflowExecutionBlockCause[];
	/** The listed workflows that each selected cause matches. */
	causeCounts?: WorkflowExecutionBlockCounts;
}>();

const emit = defineEmits<{ clear: [] }>();

const i18n = useI18n();

// A selected cause that no listed workflow matches is left out, so the callout does not blame it.
// Counts that do not give a value for each selected cause come from an older request, so they
// are ignored. If the counts leave out every cause, the callout names all of them.
const listedCauses = computed(() => {
	if (!causeCounts || causes.some((cause) => causeCounts[cause] === undefined)) return causes;

	const listed = causes.filter((cause) => causeCounts[cause] !== 0);
	return listed.length > 0 ? listed : causes;
});

const title = computed(() =>
	i18n.baseText('typeAvailabilityPolicies.wontExecute.callout.title', {
		adjustToNumber: count,
		interpolate: {
			count: String(count),
			reasons: listedCauses.value
				.map((cause) => i18n.baseText(EXECUTION_BLOCK_CAUSE_COPY[cause].reason))
				.join(', '),
		},
	}),
);
</script>

<template>
	<N8nCallout theme="warning" data-test-id="wont-execute-callout">
		<div :class="$style.text">
			<strong>{{ title }}</strong>
			<span v-for="cause in listedCauses" :key="cause">
				{{ i18n.baseText(EXECUTION_BLOCK_CAUSE_COPY[cause].fix) }}
			</span>
			<span>{{ i18n.baseText('typeAvailabilityPolicies.wontExecute.callout.stays') }}</span>
		</div>
		<template #trailingContent>
			<N8nButton
				variant="ghost"
				size="small"
				data-test-id="wont-execute-callout-clear"
				@click="emit('clear')"
			>
				{{ i18n.baseText('typeAvailabilityPolicies.wontExecute.callout.clear') }}
			</N8nButton>
		</template>
	</N8nCallout>
</template>

<style module lang="scss">
.text {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}
</style>
