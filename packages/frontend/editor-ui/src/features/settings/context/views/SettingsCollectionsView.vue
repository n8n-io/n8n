<script lang="ts" setup>
import type { KnowledgeCollectionDto } from '@n8n/api-types';
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from '@n8n/i18n';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nEmptyState,
	N8nLink,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nText,
} from '@n8n/design-system';
import { INSTANCE_AI_SETTINGS_VIEW } from '@n8n/frontend-constants/instance-ai';
import { useSettingsStore } from '@n8n/stores/settings.store';

import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { VIEWS } from '@n8n/frontend-constants/views';
import { canManageInstanceAi } from '@/features/ai/instanceAi/instanceAiPermissions';
import CollectionModal from '@/features/shared/knowledge/CollectionModal.vue';
import CollectionsTable from '@/features/settings/context/components/CollectionsTable.vue';
import DeleteCollectionDialog from '@/features/settings/context/components/DeleteCollectionDialog.vue';
import { useCollectionsStore } from '@/features/shared/knowledge/collections.store';
import { useCollectionPermissions } from '@/features/shared/knowledge/useCollectionPermissions';
import { useIsKnowledgeSandboxConfigured } from '@/features/shared/knowledge/useIsKnowledgeSandboxConfigured';

const SANDBOX_DOCS_URL = 'https://docs.n8n.io/deploy/host-n8n/configure-n8n/set-up-n8n-assistant';

const i18n = useI18n();
const router = useRouter();
const documentTitle = useDocumentTitle();
const collectionsStore = useCollectionsStore();
const settingsStore = useSettingsStore();
const { showError } = useToast();
const { canCreate } = useCollectionPermissions();
const sandboxConfigured = useIsKnowledgeSandboxConfigured();

// The Assistant settings page holds the sandbox setup, and only an Assistant admin can open it.
const canSetUpSandbox = computed(
	() => settingsStore.isModuleActive('instance-ai') === true && canManageInstanceAi(),
);

const modalOpen = ref(false);
/** The collection the dialog edits. None means the dialog creates one. */
const editingCollection = ref<KnowledgeCollectionDto | null>(null);
const deletingCollection = ref<KnowledgeCollectionDto | null>(null);
const loadFailed = ref(false);
const { next: nextLoad } = useLatestFetch();

// A failed load also reports zero collections, so the empty state must not stand in for it.
const showEmptyState = computed(
	() => !collectionsStore.loading && !loadFailed.value && collectionsStore.count === 0,
);

async function load() {
	const isLatest = nextLoad();
	try {
		await collectionsStore.fetchCollections();
		if (isLatest()) {
			loadFailed.value = false;
		}
	} catch (error) {
		// A newer load owns the page now, so this one reports nothing.
		if (!isLatest()) {
			return;
		}

		loadFailed.value = true;
		showError(error, i18n.baseText('settings.context.collections.error.load'));
	}
}

// The edited collection stays set while the dialog closes, so its header does not change.
function openCreateModal() {
	editingCollection.value = null;
	modalOpen.value = true;
}

function openEditModal(collection: KnowledgeCollectionDto) {
	editingCollection.value = collection;
	modalOpen.value = true;
}

async function openCollection(collection: KnowledgeCollectionDto) {
	await router.push({
		name: VIEWS.KNOWLEDGE_COLLECTION,
		params: { projectId: collection.homeProject.id, collectionId: collection.id },
	});
}

async function onCreated(collection: KnowledgeCollectionDto) {
	modalOpen.value = false;
	await openCollection(collection);
}

function openDeleteDialog(collection: KnowledgeCollectionDto) {
	deletingCollection.value = collection;
}

function closeDeleteDialog() {
	deletingCollection.value = null;
}

async function onDeleted() {
	closeDeleteDialog();
	await load();
}

async function goBack() {
	await router.push({ name: VIEWS.SETTINGS_CONTEXT });
}

async function openSandboxSettings() {
	await router.push({ name: INSTANCE_AI_SETTINGS_VIEW });
}

onMounted(async () => {
	documentTitle.set(i18n.baseText('settings.context.collections.title'));
	if (sandboxConfigured.value) {
		await load();
	}
});
</script>

<template>
	<N8nSettingsLayout
		:class="$style.layout"
		full-width
		show-back
		:back-label="i18n.baseText('settings.context.collections.back')"
		data-test-id="settings-collections"
		@back="goBack"
	>
		<N8nSettingsPageHeader
			:title="i18n.baseText('settings.context.collections.title')"
			:description="i18n.baseText('settings.context.collections.description')"
			:show-docs-link="false"
		/>

		<N8nEmptyState
			v-if="!sandboxConfigured"
			:icon="{ type: 'icon', value: 'triangle-alert' }"
			:heading="i18n.baseText('settings.context.collections.sandboxOff.title')"
			:description="i18n.baseText('settings.context.collections.sandboxOff.description')"
			:button-text="
				canSetUpSandbox ? i18n.baseText('settings.context.collections.sandboxOff.setUp') : undefined
			"
			data-test-id="collections-sandbox-off"
			@click:button="openSandboxSettings"
		>
			<template v-if="!canSetUpSandbox" #additionalContent>
				<div :class="$style.sandboxHelp">
					<N8nText color="text-light">
						{{ i18n.baseText('settings.context.collections.sandboxOff.askAdmin') }}
					</N8nText>
					<N8nLink :to="SANDBOX_DOCS_URL" new-window data-test-id="collections-sandbox-docs-link">
						{{ i18n.baseText('settings.context.collections.sandboxOff.docs') }}
					</N8nLink>
				</div>
			</template>
		</N8nEmptyState>

		<div v-else-if="canCreate" :class="$style.toolbar">
			<N8nButton
				:label="i18n.baseText('settings.context.collections.actions.create')"
				data-test-id="collections-create-button"
				@click="openCreateModal"
			/>
		</div>

		<CollectionsTable
			v-if="sandboxConfigured"
			:collections="collectionsStore.collections"
			:loading="collectionsStore.loading"
			:show-empty="showEmptyState"
			@open="openCollection"
			@edit="openEditModal"
			@delete="openDeleteDialog"
		>
			<template #empty>
				<div :class="$style.empty" data-test-id="collections-empty-state">
					<N8nText tag="h2" step="md" bold>
						{{ i18n.baseText('settings.context.collections.empty.title') }}
					</N8nText>
					<N8nText color="text-light">
						{{ i18n.baseText('settings.context.collections.empty.description') }}
					</N8nText>
					<N8nButton
						v-if="canCreate"
						:label="i18n.baseText('settings.context.collections.actions.create')"
						data-test-id="collections-empty-create-button"
						@click="openCreateModal"
					/>
				</div>
			</template>
		</CollectionsTable>

		<CollectionModal
			v-model:open="modalOpen"
			:collection="editingCollection"
			@saved="load"
			@created="onCreated"
		/>
		<DeleteCollectionDialog
			v-if="deletingCollection"
			:collection="deletingCollection"
			@close="closeDeleteDialog"
			@deleted="onDeleted"
		/>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
/* The same frame as the Preferences and Skills pages: the settings shell insets the page, and
   the header is pulled to the left edge of the content. */
.layout {
	padding: 0;

	header {
		margin-inline: 0 auto;
		max-width: none;

		> p {
			display: block;
			max-width: 45rem;
		}
	}
}

.toolbar {
	display: flex;
	justify-content: flex-end;
	width: 100%;
}

.sandboxHelp {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--3xs);
}

.empty {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--xs);
	padding: var(--spacing--2xl) var(--spacing--md);
	text-align: center;
}
</style>
