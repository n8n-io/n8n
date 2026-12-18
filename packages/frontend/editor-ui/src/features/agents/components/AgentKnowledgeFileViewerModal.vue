<script setup lang="ts">
import type { KnowledgeFileViewerOptions } from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { computed, ref } from 'vue';

import { MODAL_CONFIRM } from '@/app/constants';
import { useUIStore } from '@/app/stores/ui.store';
import { useAgentConfirmationModal } from '@/features/agents/composables/useAgentConfirmationModal';
import AgentKnowledgeFileModal from './AgentKnowledgeFileModal.vue';

/**
 * The knowledge file viewer, opened through the `knowledgeFileViewer` capability for a file that
 * a module owns. The module loads the text and deletes the file through the callbacks of `data`.
 */
const props = defineProps<{
	modalName: string;
	data: KnowledgeFileViewerOptions;
}>();

const uiStore = useUIStore();
const i18n = useI18n();
const { openAgentConfirmationModal } = useAgentConfirmationModal();
const deleting = ref(false);

const open = computed({
	get: () => uiStore.modalsById[props.modalName]?.open === true,
	set: (value: boolean) => {
		if (!value) uiStore.closeModal(props.modalName);
	},
});

async function loadContent() {
	return await props.data.loadContent();
}

/**
 * Asks for the confirmation, as the hosts of agent files and collection files do, then lets the
 * module delete. The viewer closes after the delete. A failed delete keeps it open; the module
 * shows the error.
 */
async function onDelete() {
	const { onDelete: deleteFile, file } = props.data;
	if (!deleteFile || deleting.value) return;
	const confirmation = await openAgentConfirmationModal({
		title: i18n.baseText('agents.builder.files.deleteModal.title', {
			interpolate: { name: file.fileName },
		}),
		description: i18n.baseText('mcpServers.files.deleteModal.description', {
			interpolate: { name: file.fileName },
		}),
		confirmButtonText: i18n.baseText('agents.builder.files.deleteModal.button.delete'),
		cancelButtonText: i18n.baseText('generic.cancel'),
	});
	if (confirmation !== MODAL_CONFIRM) return;
	deleting.value = true;
	try {
		if (await deleteFile()) open.value = false;
	} finally {
		deleting.value = false;
	}
}
</script>

<template>
	<AgentKnowledgeFileModal
		v-model:open="open"
		:file="data.file"
		:load-content="loadContent"
		:source="data.source"
		:can-delete="data.onDelete !== undefined"
		:deleting="deleting"
		@delete="onDelete"
	/>
</template>
