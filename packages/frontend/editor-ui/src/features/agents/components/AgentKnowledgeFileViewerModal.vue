<script setup lang="ts">
import type { KnowledgeFileViewerOptions } from '@n8n/frontend-module-sdk';
import { computed, ref } from 'vue';

import { useUIStore } from '@/app/stores/ui.store';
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

/** The viewer closes after the delete. A failed delete keeps it open; the module shows the error. */
async function onDelete() {
	const { onDelete: deleteFile } = props.data;
	if (!deleteFile || deleting.value) return;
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
