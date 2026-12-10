<script setup lang="ts">
import type { McpServerCollectionCandidate, McpServerToolResponse } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { N8nButton, N8nIcon } from '@n8n/design-system';
import { VIEWS } from '@n8n/frontend-constants/views';
import {
	capabilities,
	capabilityRegistry,
	type SlotCollectionConnectionItem,
	type SlotToolConnectionItem,
} from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

import { addCollections } from '../mcp-servers.api';
import McpServerAddModal from './McpServerAddModal.vue';

// "Add collection": the shared knowledge collections of the project. Each "Add" saves one
// collection at once, so the builder adds several before closing the modal. The copy and the
// layout follow the collection picker of the agent builder, so both read the same.
const props = defineProps<{
	projectId: string;
	serverId: string;
	candidates: McpServerCollectionCandidate[];
	loading: boolean;
	/**
	 * Removes the collection from the server, for Remove on an added row. Resolves `true` when
	 * the remove succeeded. The row stays added until then.
	 */
	removeCollection: (collectionId: string) => Promise<boolean>;
}>();

const emit = defineEmits<{
	added: [collection: McpServerToolResponse];
}>();

const open = defineModel<boolean>('open', { required: true });

const i18n = useI18n();
const toast = useToast();
const rootStore = useRootStore();
const router = useRouter();

const addedIds = ref(new Set<string>());
const addingIds = ref(new Set<string>());
const removingIds = ref(new Set<string>());
const searchQuery = ref('');

watch(open, (isOpen) => {
	if (!isOpen) return;
	addedIds.value = new Set();
	searchQuery.value = '';
});

/** The Project tab shows the name of the project, as in the agent builder. */
const categoryLabels = computed(() => {
	const project = capabilityRegistry.tryUse(capabilities.projectContext)?.currentProject();
	if (!project) return undefined;
	const personal = i18n.baseText('projects.menu.personal');
	return { project: project.type === 'personal' ? personal : (project.name ?? personal) };
});

const items = computed<SlotCollectionConnectionItem[]>(() =>
	props.candidates.map((candidate) => {
		const added =
			candidate.reason === 'already_added' || addedIds.value.has(candidate.collectionId);
		const adding = addingIds.value.has(candidate.collectionId);
		const removing = removingIds.value.has(candidate.collectionId);
		return {
			id: `collection:${candidate.collectionId}`,
			kind: 'collection',
			collectionId: candidate.collectionId,
			title: candidate.name,
			description: candidate.description ?? undefined,
			category: 'project',
			status: adding || removing ? 'connecting' : added ? 'connected' : 'none',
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

/** The row stays added and busy until the remove succeeds, so a quick Add cannot race it. */
async function onRemove(item: SlotToolConnectionItem) {
	if (item.kind !== 'collection' || removingIds.value.has(item.collectionId)) return;
	const { collectionId } = item;
	removingIds.value = new Set(removingIds.value).add(collectionId);
	try {
		if (await props.removeCollection(collectionId)) {
			const next = new Set(addedIds.value);
			next.delete(collectionId);
			addedIds.value = next;
		}
	} finally {
		const next = new Set(removingIds.value);
		next.delete(collectionId);
		removingIds.value = next;
	}
}

/** A new tab keeps the server page open, as in the agent builder. */
function openManageCollections() {
	const { href } = router.resolve({ name: VIEWS.SETTINGS_CONTEXT_COLLECTIONS });
	window.open(href, '_blank', 'noopener');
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
		:title="i18n.baseText('agents.builder.collections.picker.title')"
		:items="items"
		:categories="['all', 'project']"
		:category-labels="categoryLabels"
		hide-empty-categories
		:search-placeholder="i18n.baseText('agents.builder.collections.picker.search')"
		:empty-message="i18n.baseText('agents.builder.collections.picker.empty')"
		:no-results-message="
			i18n.baseText('agents.builder.collections.picker.noResults', {
				interpolate: { query: searchQuery.trim() },
			})
		"
		:loading="loading"
		keep-item-order
		show-footer
		:show-cancel="false"
		:connect-label="() => i18n.baseText('agents.builder.collections.add')"
		:connect-aria-label="connectAriaLabel"
		:connected-label="() => i18n.baseText('mcpServers.picker.reason.already_added')"
		data-test-id="mcp-collection-picker"
		@select="onSelect"
		@remove="onRemove"
		@search="searchQuery = $event"
	>
		<template #footerLeft>
			<N8nButton
				variant="ghost"
				data-test-id="mcp-collection-picker-manage"
				@click="openManageCollections"
			>
				<template #icon><N8nIcon icon="settings" :size="16" /></template>
				{{ i18n.baseText('agents.builder.collections.picker.manage') }}
			</N8nButton>
		</template>
	</McpServerAddModal>
</template>
