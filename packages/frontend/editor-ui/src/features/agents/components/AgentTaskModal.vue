<script setup lang="ts">
import {
	AGENT_TASK_NAME_MAX_LENGTH,
	type AgentConfigValidationIssue,
	type AgentTaskDto,
} from '@n8n/api-types';
import { N8nButton, N8nIcon } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, ref } from 'vue';

import { useUIStore } from '@/app/stores/ui.store';
import type { AgentTaskTestRequest } from '../types';
import AgentTaskForm from './AgentTaskForm.vue';
import AgentTestButton from './AgentTestButton.vue';
import AgentModal from './modals/AgentModal.vue';

export type AgentTaskModalData = {
	projectId: string;
	agentId: string;
	ensureAgentPersisted?: () => Promise<void>;
	task?: AgentTaskDto | null;
	isPublished: boolean;
	isRunnable?: boolean;
	validationIssues?: AgentConfigValidationIssue[];
	getPreviewDisabledReason?: () => string | undefined;
	taskState?: {
		enabled: boolean;
	};
	onPreview?: (request: AgentTaskTestRequest) => void;
	onSaved: () => void;
};

const props = defineProps<{
	modalName: string;
	data: AgentTaskModalData;
}>();

const i18n = useI18n();
const uiStore = useUIStore();
const modalOpen = computed(() => uiStore.modalsById[props.modalName]?.open === true);

const formRef = ref<InstanceType<typeof AgentTaskForm>>();
const name = ref('');
const isEditing = computed(() => Boolean(props.data.task));

function closeModal() {
	uiStore.closeModal(props.modalName);
}

/** A schedule that is not saved yet has no task to test, and one that is changing is not a stable target. */
const previewDisabledReason = computed(() => {
	if (!props.data.task) return i18n.baseText('agents.builder.tasks.test.saveFirst');
	if (formRef.value?.saving || formRef.value?.deleting) {
		return i18n.baseText('agents.builder.tasks.test.busy');
	}
	return props.data.getPreviewDisabledReason?.();
});

/**
 * Tests the saved schedule. Saving only changes the agent's draft, so edits in the form are
 * saved first and the test runs the saved result. A failed save keeps the modal open.
 */
async function onPreview() {
	let task = props.data.task;
	if (!task || !props.data.onPreview || previewDisabledReason.value) return;

	if (formRef.value?.isDirty) {
		const saved = await formRef.value.save();
		if (!saved) return;
		props.data.onSaved();
		task = saved;
	}

	closeModal();
	props.data.onPreview({
		objective: task.objective.trim(),
		taskId: task.id,
		source: 'schedule_modal',
	});
}

async function onDelete() {
	if (!(await formRef.value?.remove())) return;
	props.data.onSaved();
	closeModal();
}

async function onSave() {
	if (!(await formRef.value?.save())) return;
	props.data.onSaved();
	closeModal();
}
</script>

<template>
	<AgentModal
		:open="modalOpen"
		:title="name"
		:title-placeholder="i18n.baseText('agents.builder.tasks.name.placeholder')"
		:title-max-length="AGENT_TASK_NAME_MAX_LENGTH"
		:title-error="formRef?.visibleNameError ?? ''"
		:busy="formRef?.saving || formRef?.deleting"
		editable-title
		data-testid="agent-task-modal"
		@update:open="!$event && closeModal()"
		@update:title="name = $event"
	>
		<AgentTaskForm
			ref="formRef"
			v-model:name="name"
			:project-id="data.projectId"
			:agent-id="data.agentId"
			:task="data.task ?? null"
			:is-published="data.isPublished"
			:enabled="data.taskState?.enabled ?? true"
			:ensure-agent-persisted="data.ensureAgentPersisted"
		/>

		<template v-if="isEditing" #footerLeft>
			<N8nButton
				variant="ghost"
				:loading="formRef?.deleting"
				data-testid="agent-task-delete"
				@click="onDelete"
			>
				<template #icon><N8nIcon icon="trash-2" :size="16" /></template>
				{{ i18n.baseText('agents.builder.tasks.delete') }}
			</N8nButton>
		</template>
		<template #footerBeforeCancel>
			<AgentTestButton
				:disabled-reason="previewDisabledReason"
				:is-runnable="data.isRunnable === true"
				:validation-issues="data.validationIssues ?? []"
				variant="ghost"
				test-id="agent-task-preview"
				@open-preview="onPreview"
			/>
		</template>
		<template #footerActions>
			<N8nButton
				variant="solid"
				:disabled="formRef?.saving"
				:loading="formRef?.saving"
				data-testid="agent-task-save"
				@click="onSave"
			>
				{{ i18n.baseText('generic.save') }}
			</N8nButton>
		</template>
	</AgentModal>
</template>
