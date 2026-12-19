<script setup lang="ts">
import { toRef } from 'vue';
import { N8nText, N8nTooltip } from '@n8n/design-system';
// Experiment cleanup (169_clarify_publishing): restore `useI18n` from '@n8n/i18n' and `const i18n = useI18n();`
import { useClarifyPublishingI18n } from '@/experiments/clarifyPublishing/composables/useClarifyPublishingI18n';
// EOF Experiment cleanup
import WorkflowVersionStatusIndicator from './WorkflowVersionStatusIndicator.vue';
import type { N8nTooltipProps } from '@n8n/design-system';
import type { WorkflowHistoryVersionStatus } from '../types';
import { usePublishedByDetails } from './usePublishedByDetails';

defineSlots<{
	default: () => unknown;
}>();

const props = withDefaults(
	defineProps<{
		label: string;
		publishInfo?: {
			publishedAt: string;
			publishedBy: string | null;
		};
		secondaryText?: string;
		status?: WorkflowHistoryVersionStatus;
		placement?: N8nTooltipProps['placement'];
		offset?: number;
	}>(),
	{
		publishInfo: undefined,
		secondaryText: undefined,
		status: 'default',
		placement: 'left',
		offset: 8,
	},
);

// Experiment cleanup (169_clarify_publishing)
const i18n = useClarifyPublishingI18n();
// EOF Experiment cleanup

const publishedByDetails = usePublishedByDetails(toRef(props, 'publishInfo'));
</script>

<template>
	<N8nTooltip
		:placement="props.placement"
		:show-after="300"
		:offset="props.offset"
		:content-class="$style.tooltipContent"
	>
		<template #content>
			<div :class="$style.tooltipContentTitle">
				<WorkflowVersionStatusIndicator :status="props.status" />
				<N8nText size="small" :bold="true">
					{{ props.label }}
					<template v-if="props.status === 'published'">
						({{ i18n.baseText('workflows.published') }})
					</template>
				</N8nText>
			</div>
			<N8nText size="small" :class="$style.tooltipSecondaryText">
				{{ props.secondaryText ?? publishedByDetails }}
			</N8nText>
		</template>
		<slot />
	</N8nTooltip>
</template>

<style module lang="scss">
.tooltipContentTitle {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
}

.tooltipSecondaryText {
	color: var(--color--text--tint-2);
	display: block;
	// This padding is to align the secondary text with the title text (to cover for the status dot space)
	padding-left: calc(var(--spacing--3xs) + var(--spacing--2xs));
}

.tooltipContent {
	max-width: 320px;
}
</style>
