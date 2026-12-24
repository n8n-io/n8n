// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import { computed, type MaybeRefOrGetter, toValue } from 'vue';

import type { WorkflowResource } from '@/Interface';
import { useUnpublishedWorkflowsReminderStore } from '@/experiments/unpublishedWorkflowsReminder/stores/unpublishedWorkflowsReminder.store';

/** The reminder for a workflow card: set when the modal showed the workflow. It stays until the workflow is published. */
export function useUnpublishedWorkflowsReminderCardWorkflow(
	workflow: MaybeRefOrGetter<WorkflowResource>,
	readOnly: MaybeRefOrGetter<boolean | undefined>,
) {
	const store = useUnpublishedWorkflowsReminderStore();

	return computed(() => {
		const data = toValue(workflow);
		// A user who cannot edit the workflow cannot publish or fix it either.
		if (toValue(readOnly) || data.readOnly || data.activeVersionId || data.isArchived)
			return undefined;
		const shown = store.getShownWorkflow(data.id);
		return shown ? { ...shown, name: data.name } : undefined;
	});
}
// EOF Experiment cleanup
