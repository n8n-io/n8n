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
	N8nEnterpriseReadinessBadge,
	N8nPreviewBadge,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nSwitch,
	N8nText,
} from '@n8n/design-system';
import { useSettingsStore } from '@n8n/stores/settings.store';

import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { VIEWS } from '@n8n/frontend-constants/views';
import CollectionModal from '@/features/shared/knowledge/CollectionModal.vue';
import CollectionsSandboxCallout from '@/features/shared/knowledge/CollectionsSandboxCallout.vue';
import CollectionsTable from '@/features/settings/context/components/CollectionsTable.vue';
import DeleteCollectionDialog from '@/features/settings/context/components/DeleteCollectionDialog.vue';
import MoveCollectionDialog from '@/features/settings/context/components/MoveCollectionDialog.vue';
import { useAgentTelemetry } from '@/features/agents/composables/useAgentTelemetry';
import { useCollectionsStore } from '@/features/shared/knowledge/collections.store';
import { useCollectionPermissions } from '@/features/shared/knowledge/useCollectionPermissions';
import {
	canManageCollections,
	useCollectionsAvailability,
} from '@/features/shared/knowledge/useCollectionsAvailability';
import { useIsKnowledgeSandboxConfigured } from '@/features/shared/knowledge/useIsKnowledgeSandboxConfigured';

const i18n = useI18n();
const router = useRouter();
const documentTitle = useDocumentTitle();
const collectionsStore = useCollectionsStore();
const { showError } = useToast();
const { canCreate } = useCollectionPermissions();
const sandboxConfigured = useIsKnowledgeSandboxConfigured();
const agentTelemetry = useAgentTelemetry();
const settingsStore = useSettingsStore();
const availability = useCollectionsAvailability();

const canManage = canManageCollections();
const collectionsOn = computed(() => availability.value === 'enabled');
const switchOn = computed(
	() => settingsStore.moduleSettings.knowledge?.collectionsSwitchEnabled === true,
);
const managedByEnv = computed(
	() => settingsStore.moduleSettings.knowledge?.collectionsManagedByEnv === true,
);
const isSavingSwitch = ref(false);

const modalOpen = ref(false);
/** The collection the dialog edits. None means the dialog creates one. */
const editingCollection = ref<KnowledgeCollectionDto | null>(null);
const deletingCollection = ref<KnowledgeCollectionDto | null>(null);
const movingCollection = ref<KnowledgeCollectionDto | null>(null);
const loadFailed = ref(false);
const { next: nextLoad } = useLatestFetch();

// A failed load also reports zero collections, so the empty state must not stand in for it.
const showEmptyState = computed(
	() => !collectionsStore.loading && !loadFailed.value && collectionsStore.count === 0,
);

/** Returns whether the list loaded. */
async function load(): Promise<boolean> {
	const isLatest = nextLoad();
	try {
		await collectionsStore.fetchCollections();
		if (isLatest()) {
			loadFailed.value = false;
		}
		return true;
	} catch (error) {
		// A newer load owns the page now, so this one reports nothing.
		if (!isLatest()) {
			return false;
		}

		loadFailed.value = true;
		showError(error, i18n.baseText('settings.context.collections.error.load'));
		return false;
	}
}

// The edited collection stays set while the dialog closes, so its header does not change.
function openCreateModal() {
	agentTelemetry.trackStartedCreatingKnowledgeCollection({ source: 'settings' });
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
		params: { collectionProjectId: collection.homeProject.id, collectionId: collection.id },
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

function openMoveDialog(collection: KnowledgeCollectionDto) {
	movingCollection.value = collection;
}

function closeMoveDialog() {
	movingCollection.value = null;
}

async function onCollectionsEnabledChange(enabled: boolean) {
	isSavingSwitch.value = true;
	try {
		await collectionsStore.setCollectionsEnabled(enabled);
		agentTelemetry.trackToggledKnowledgeCollections({ state: enabled });
		if (collectionsOn.value) {
			await load();
		}
	} catch (error) {
		showError(error, i18n.baseText('settings.context.collections.enable.error'));
	} finally {
		isSavingSwitch.value = false;
	}
}

async function goBack() {
	await router.push({ name: VIEWS.SETTINGS_CONTEXT });
}

onMounted(async () => {
	documentTitle.set(i18n.baseText('settings.context.collections.title'));
	// Only the first load of the page counts as a view, not a reload after a save.
	if (collectionsOn.value && (await load())) {
		agentTelemetry.trackViewedKnowledgeCollections({ collectionCount: collectionsStore.count });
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
		>
			<template #titleTrailing>
				<N8nPreviewBadge size="xsmall" data-test-id="collections-preview-badge" />
				<N8nEnterpriseReadinessBadge
					v-if="settingsStore.isEnterprisePlan"
					size="xsmall"
					data-test-id="collections-enterprise-readiness-badge"
				/>
				<span v-if="canManage" :class="$style.switch">
					<N8nText v-if="managedByEnv" size="small" color="text-light">
						{{ i18n.baseText('settings.context.collections.enable.managedByEnv') }}
					</N8nText>
					<N8nSwitch
						size="small"
						:model-value="switchOn"
						:disabled="isSavingSwitch || managedByEnv"
						:aria-label="i18n.baseText('settings.context.collections.title')"
						data-test-id="collections-enable-toggle"
						@update:model-value="onCollectionsEnabledChange"
					/>
				</span>
			</template>
		</N8nSettingsPageHeader>

		<N8nEmptyState
			v-if="!collectionsOn"
			:icon="{ type: 'icon', value: 'brain' }"
			:heading="i18n.baseText('settings.context.collections.off.title')"
			:description="i18n.baseText('settings.context.collections.off.description')"
			data-test-id="collections-off-state"
		/>
		<template v-else>
			<CollectionsSandboxCallout v-if="!sandboxConfigured" />

			<div v-if="canCreate" :class="$style.toolbar">
				<N8nButton
					:label="i18n.baseText('settings.context.collections.actions.create')"
					data-test-id="collections-create-button"
					@click="openCreateModal"
				/>
			</div>

			<CollectionsTable
				:collections="collectionsStore.collections"
				:loading="collectionsStore.loading"
				:show-empty="showEmptyState"
				@open="openCollection"
				@edit="openEditModal"
				@move="openMoveDialog"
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
		</template>

		<CollectionModal
			v-model:open="modalOpen"
			:collection="editingCollection"
			:telemetry-source="{ source: 'settings' }"
			@saved="load"
			@created="onCreated"
		/>
		<DeleteCollectionDialog
			v-if="deletingCollection"
			:collection="deletingCollection"
			@close="closeDeleteDialog"
			@deleted="onDeleted"
		/>
		<!-- The store puts the moved collection in the list, so the page needs no reload. -->
		<MoveCollectionDialog
			v-if="movingCollection"
			:collection="movingCollection"
			@close="closeMoveDialog"
			@moved="closeMoveDialog"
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

.switch {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--2xs);
	margin-inline-start: auto;
}

.toolbar {
	display: flex;
	justify-content: flex-end;
	width: 100%;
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
