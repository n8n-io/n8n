<script setup lang="ts">
import { N8nCallout, N8nIconButton, N8nLink } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useUsersStore } from '@n8n/stores/users.store';
import { useLocalStorage } from '@vueuse/core';
import { computed, watch } from 'vue';

import { LOCAL_STORAGE_SELF_HEALING_EXECUTIONS_PROMPT_DISMISSED } from '@/app/constants';
import { deriveHomeProject } from '@/app/stores/workflowDocument.store';
import { useSelfHealingEntry } from '@/features/shared/selfHealing/useSelfHealingEntry';
import { useSelfHealingStatus } from '@/features/shared/selfHealing/useSelfHealingStatus';
import type { IWorkflowDb } from '@/Interface';

const props = defineProps<{ workflow: IWorkflowDb }>();

const i18n = useI18n();
const usersStore = useUsersStore();
const { canConfigure, getConfigurationLocation, getNewConfigurationLocation, trackEntry } =
	useSelfHealingEntry();
const { fetchWorkflowStatuses, getWorkflowStatus } = useSelfHealingStatus();

const isDismissed = useLocalStorage(
	() => LOCAL_STORAGE_SELF_HEALING_EXECUTIONS_PROMPT_DISMISSED(usersStore.currentUserId ?? ''),
	false,
	{ writeDefaults: false },
);

const project = computed(() => deriveHomeProject(props.workflow));
const status = computed(() => getWorkflowStatus(props.workflow.id));
// A configuration cannot select an archived workflow.
const canShow = computed(
	() => !isDismissed.value && !props.workflow.isArchived && canConfigure(project.value),
);
// The status is undefined until it loads, so the prompt does not flash for a covered workflow.
const isVisible = computed(
	() =>
		canShow.value &&
		status.value !== undefined &&
		!status.value.covered &&
		status.value.openFixCount === 0,
);

// Request the status only when the prompt can show.
watch(
	() => (canShow.value ? props.workflow.id : undefined),
	(id) => {
		if (id) void fetchWorkflowStatuses([id]);
	},
	{ immediate: true },
);

// A paused configuration already selects this workflow, so the link opens it instead of a duplicate.
const configurationId = computed(() => status.value?.configurationId ?? null);
const setupLocation = computed(() =>
	configurationId.value
		? getConfigurationLocation(project.value, configurationId.value)
		: getNewConfigurationLocation(project.value, {
				scope: 'selected',
				workflowIds: [props.workflow.id],
			}),
);

function onSetUpClick() {
	trackEntry({
		source: 'execution_preview_sidebar',
		action: configurationId.value ? 'edit_configuration' : 'create_configuration',
		projectId: project.value?.id,
		workflowId: props.workflow.id,
		configurationId: configurationId.value ?? undefined,
	});
}
</script>

<template>
	<N8nCallout
		v-if="isVisible"
		theme="secondary"
		icon="shield-check"
		:class="$style.prompt"
		data-test-id="executions-self-healing-prompt"
	>
		{{ i18n.baseText('executionsList.selfHealing.setupPrompt.text') }}
		<N8nLink
			v-if="setupLocation"
			:to="setupLocation"
			size="small"
			data-test-id="executions-self-healing-prompt-link"
			data-attr="executions-self-healing-prompt-link"
			@click="onSetUpClick"
		>
			{{ i18n.baseText('executionsList.selfHealing.setupPrompt.link') }}
		</N8nLink>
		<template #trailingContent>
			<N8nIconButton
				icon="x"
				variant="ghost"
				size="small"
				:aria-label="i18n.baseText('generic.dismiss')"
				:title="i18n.baseText('generic.dismiss')"
				data-test-id="executions-self-healing-prompt-dismiss"
				@click="isDismissed = true"
			/>
		</template>
	</N8nCallout>
</template>

<style lang="scss" module>
.prompt {
	margin-block-start: var(--spacing--sm);
	margin-inline-end: var(--spacing--md);
}
</style>
