<script setup lang="ts">
// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
/**
 * Wraps a workflow card. When the unpublished workflows reminder modal showed the workflow, a
 * subtle strip above the card gives its status and the same action as the modal.
 */
import { N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { defineAsyncComponent } from 'vue';

import type { WorkflowResource } from '@/Interface';
import { useUnpublishedWorkflowsReminderCardWorkflow } from '@/experiments/unpublishedWorkflowsReminder/composables/useUnpublishedWorkflowsReminderCardWorkflow';
import { UNPUBLISHED_WORKFLOWS_REMINDER_STATUS_KEYS } from '@/experiments/unpublishedWorkflowsReminder/unpublishedWorkflowsReminder.utils';

// The button with the hand-off loads only for the workflows that the modal showed.
const UnpublishedWorkflowsReminderCardAction = defineAsyncComponent(
	async () =>
		await import(
			'@/experiments/unpublishedWorkflowsReminder/components/UnpublishedWorkflowsReminderCardAction.vue'
		),
);

const props = defineProps<{
	workflow: WorkflowResource;
	readOnly?: boolean;
}>();

const i18n = useI18n();
const reminderWorkflow = useUnpublishedWorkflowsReminderCardWorkflow(
	() => props.workflow,
	() => props.readOnly,
);
</script>

<template>
	<div
		:class="reminderWorkflow ? $style.highlight : undefined"
		:data-test-id="reminderWorkflow ? 'unpublished-workflows-reminder-card-highlight' : undefined"
	>
		<div v-if="reminderWorkflow" :class="$style.strip">
			<N8nText step="xs" color="text-dark">
				{{ i18n.baseText(UNPUBLISHED_WORKFLOWS_REMINDER_STATUS_KEYS[reminderWorkflow.status]) }}
			</N8nText>
			<UnpublishedWorkflowsReminderCardAction :workflow="reminderWorkflow" />
		</div>
		<slot />
	</div>
</template>

<style module lang="scss">
/* A subtle brand tint. No semantic token has this shade or flips it for the dark theme,
   so the frame sets its own color for each theme. */
.highlight {
	--reminder--frame-color: var(--color--pink-150);

	margin-bottom: var(--spacing--2xs);
	border-radius: var(--radius--xs);
	background: var(--reminder--frame-color);
}

[data-theme='dark'] .highlight {
	--reminder--frame-color: var(--color--pink-900);
}

@media (prefers-color-scheme: dark) {
	body:not([data-theme]) .highlight {
		--reminder--frame-color: var(--color--pink-900);
	}
}

.strip {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--3xs) var(--spacing--3xs) var(--spacing--3xs) var(--spacing--sm);
}

/* The list gives each card an `!important` bottom margin. In the frame, the frame has it.
   The pink card border is the 1px pink edge of the design, so the frame has no border. */
.highlight :global(.card) {
	margin-bottom: 0 !important;
	border-color: var(--reminder--frame-color);
}
</style>
