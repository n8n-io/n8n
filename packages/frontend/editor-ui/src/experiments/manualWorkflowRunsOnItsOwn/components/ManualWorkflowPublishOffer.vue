<!-- Experiment cleanup (P-GROX-1970 manual workflow runs on its own) -->
<!-- The Publish card after the Assistant made a manual workflow ready to run on its own. -->
<script setup lang="ts">
import { N8nButton, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import InstanceAiOfferCard from '@/features/ai/instanceAi/components/InstanceAiOfferCard.vue';

defineProps<{
	workflowName: string;
	publishing: boolean;
}>();

defineEmits<{
	publish: [];
}>();

const i18n = useI18n();
</script>

<template>
	<InstanceAiOfferCard
		icon="clock"
		:title="i18n.baseText('experiments.manualWorkflowRunsOnItsOwn.publish.title')"
		data-test-id="manual-workflow-publish-offer"
	>
		<N8nText step="sm" color="text-base">
			{{
				i18n.baseText('experiments.manualWorkflowRunsOnItsOwn.publish.description', {
					interpolate: { name: workflowName },
				})
			}}
		</N8nText>
		<template #actions>
			<N8nButton
				variant="solid"
				size="medium"
				:loading="publishing"
				data-test-id="manual-workflow-publish-offer-publish"
				data-attr="manual-workflow-publish-offer-publish"
				@click="$emit('publish')"
			>
				{{ i18n.baseText('experiments.manualWorkflowRunsOnItsOwn.publish.action') }}
			</N8nButton>
		</template>
	</InstanceAiOfferCard>
</template>
