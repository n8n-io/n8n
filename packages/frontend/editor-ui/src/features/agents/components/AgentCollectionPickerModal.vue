<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import type { KnowledgeCollectionDto } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import type { CollectionPickerCollection, CollectionPickerOptions } from '@n8n/frontend-module-sdk';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';

import { useUIStore } from '@/app/stores/ui.store';
import AgentCollectionPicker, { type AgentCollectionPickerRow } from './AgentCollectionPicker.vue';

/**
 * The collection picker of the agent builder, opened through the `collectionPicker` capability
 * for a target that is not an agent. The target owns its collections: the modal lists them with
 * `listCollections` and changes them with `onAttach` and `onDetach`.
 *
 * Custom MCP servers read collection files without a sandbox, so this target never disables a
 * collection for a missing sandbox, unlike an agent.
 */
const props = defineProps<{
	modalName: string;
	data: CollectionPickerOptions;
}>();

const i18n = useI18n();
const router = useRouter();
const uiStore = useUIStore();
const { showError } = useToast();

const collections = ref<CollectionPickerCollection[]>([]);
const loading = ref(false);
/** The state that a running add or remove asks for, by collection id. */
const pending = ref(new Map<string, boolean>());

const open = computed({
	get: () => uiStore.modalsById[props.modalName]?.open === true,
	set: (value: boolean) => {
		if (!value) uiStore.closeModal(props.modalName);
	},
});

async function load() {
	loading.value = true;
	try {
		collections.value = await props.data.listCollections();
	} catch (error) {
		// A closed picker shows no error for a request that it no longer needs.
		if (open.value) showError(error, i18n.baseText('settings.context.collections.error.load'));
	} finally {
		loading.value = false;
	}
}

watch(
	open,
	(isOpen) => {
		if (!isOpen) return;
		pending.value = new Map();
		void load();
	},
	{ immediate: true },
);

const rows = computed<AgentCollectionPickerRow[]>(() => {
	const attachedIds = new Set(props.data.getAttachedCollectionIds());
	return collections.value.map(({ id, name, description, fileCount }) => ({
		id,
		name,
		description,
		fileCount,
		attached: pending.value.get(id) ?? attachedIds.has(id),
		busy: pending.value.has(id),
	}));
});

/** The row shows the new state at once. A failed request puts the previous state back. */
async function onToggle(collectionId: string, added: boolean) {
	if (pending.value.has(collectionId)) return;
	pending.value = new Map(pending.value).set(collectionId, added);
	try {
		await (added ? props.data.onAttach(collectionId) : props.data.onDetach(collectionId));
	} finally {
		const next = new Map(pending.value);
		next.delete(collectionId);
		pending.value = next;
	}
}

/** As in the agent builder: the new collection opens in a new tab, so the user can add files. */
async function onCreated(collection: KnowledgeCollectionDto) {
	const { href } = router.resolve({
		name: VIEWS.KNOWLEDGE_COLLECTION,
		params: { collectionProjectId: props.data.projectId, collectionId: collection.id },
	});
	window.open(href, '_blank', 'noopener');
	await load();
	await onToggle(collection.id, true);
}
</script>

<template>
	<AgentCollectionPicker
		v-model:open="open"
		:project-id="data.projectId"
		:collections="rows"
		:loading="loading && collections.length === 0"
		@toggle="onToggle"
		@created="onCreated"
	/>
</template>
