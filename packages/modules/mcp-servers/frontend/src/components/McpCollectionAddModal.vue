<script setup lang="ts">
import type { McpServerCollectionCandidate, McpServerToolResponse } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import type {
	SlotCollectionConnectionItem,
	SlotToolConnectionItem,
} from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, watch } from 'vue';

import { addCollections } from '../mcp-servers.api';
import McpServerAddModal from './McpServerAddModal.vue';

// "Add collection": the shared knowledge collections of the project. Each "Add" saves one
// collection at once, so the builder adds several before closing the modal.
const props = defineProps<{
	projectId: string;
	serverId: string;
	candidates: McpServerCollectionCandidate[];
	loading: boolean;
}>();

const emit = defineEmits<{
	added: [collection: McpServerToolResponse];
	/** Remove on an added row. The parent removes the collection and updates `candidates`. */
	remove: [collectionId: string];
}>();

const open = defineModel<boolean>('open', { required: true });

const i18n = useI18n();
const toast = useToast();
const rootStore = useRootStore();

const addedIds = ref(new Set<string>());
const addingIds = ref(new Set<string>());

watch(open, (isOpen) => {
	if (isOpen) addedIds.value = new Set();
});

const items = computed<SlotCollectionConnectionItem[]>(() =>
	props.candidates.map((candidate) => {
		const added =
			candidate.reason === 'already_added' || addedIds.value.has(candidate.collectionId);
		const adding = addingIds.value.has(candidate.collectionId);
		return {
			id: `collection:${candidate.collectionId}`,
			kind: 'collection',
			collectionId: candidate.collectionId,
			title: candidate.name,
			description: candidate.description ?? undefined,
			category: 'project',
			status: added ? 'connected' : adding ? 'connecting' : 'none',
			attached: added || adding,
			summary: i18n.baseText('mcpServers.files.fileCount', {
				interpolate: { count: candidate.fileCount },
				adjustToNumber: candidate.fileCount,
			}),
		};
	}),
);

async function onSelect(item: SlotToolConnectionItem) {
	if (item.kind !== 'collection' || item.attached) return;
	const { collectionId } = item;
	addingIds.value = new Set(addingIds.value).add(collectionId);
	try {
		const [added] = await addCollections(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			[collectionId],
		);
		addedIds.value = new Set(addedIds.value).add(collectionId);
		if (added) emit('added', added);
	} catch (error) {
		toast.showError(error, i18n.baseText('mcpServers.files.addError'));
	} finally {
		const next = new Set(addingIds.value);
		next.delete(collectionId);
		addingIds.value = next;
	}
}

function onRemove(item: SlotToolConnectionItem) {
	if (item.kind !== 'collection') return;
	// A collection added in this opening stays marked until the parent reports the removal.
	const next = new Set(addedIds.value);
	next.delete(item.collectionId);
	addedIds.value = next;
	emit('remove', item.collectionId);
}

function connectAriaLabel(item: SlotToolConnectionItem): string {
	return i18n.baseText('mcpServers.files.picker.addAriaLabel', {
		interpolate: { name: item.title },
	});
}
</script>

<template>
	<McpServerAddModal
		v-model:open="open"
		step="select"
		:title="i18n.baseText('mcpServers.files.add')"
		:items="items"
		:categories="['all']"
		:search-placeholder="i18n.baseText('mcpServers.files.picker.search')"
		:empty-message="i18n.baseText('mcpServers.files.picker.empty')"
		:no-results-message="i18n.baseText('mcpServers.files.picker.noResults')"
		:loading="loading"
		keep-item-order
		:connect-label="() => i18n.baseText('mcpServers.files.picker.add')"
		:connect-aria-label="connectAriaLabel"
		:connected-label="() => i18n.baseText('mcpServers.picker.reason.already_added')"
		data-test-id="mcp-collection-picker"
		@select="onSelect"
		@remove="onRemove"
	/>
</template>
