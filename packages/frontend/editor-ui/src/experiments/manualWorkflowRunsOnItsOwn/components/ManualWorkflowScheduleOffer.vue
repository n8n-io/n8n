<!-- Experiment cleanup (P-GROX-1970 manual workflow runs on its own) -->
<!-- The Assistant offer to put a manual workflow that works on a schedule. -->
<script setup lang="ts">
import { N8nButton, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import InstanceAiOfferCard from '@/features/ai/instanceAi/components/InstanceAiOfferCard.vue';

defineProps<{
	workflowName: string;
}>();

defineEmits<{
	schedule: [];
	dismiss: [];
}>();

const i18n = useI18n();
</script>

<template>
	<InstanceAiOfferCard
		icon="clock"
		:title="i18n.baseText('experiments.manualWorkflowRunsOnItsOwn.assistant.title')"
		data-test-id="manual-workflow-schedule-offer"
	>
		<N8nText step="sm" color="text-base">
			{{
				i18n.baseText('experiments.manualWorkflowRunsOnItsOwn.assistant.description', {
					interpolate: { name: workflowName },
				})
			}}
		</N8nText>
		<template #actions>
			<N8nButton
				variant="ghost"
				size="medium"
				data-test-id="manual-workflow-schedule-offer-keep-manual"
				data-attr="manual-workflow-schedule-offer-keep-manual"
				@click="$emit('dismiss')"
			>
				{{ i18n.baseText('experiments.manualWorkflowRunsOnItsOwn.assistant.keepManual') }}
			</N8nButton>
			<N8nButton
				variant="solid"
				size="medium"
				icon="clock"
				data-test-id="manual-workflow-schedule-offer-schedule"
				data-attr="manual-workflow-schedule-offer-schedule"
				@click="$emit('schedule')"
			>
				{{ i18n.baseText('experiments.manualWorkflowRunsOnItsOwn.assistant.schedule') }}
			</N8nButton>
		</template>
	</InstanceAiOfferCard>
</template>
