<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import type { KnowledgeCollectionDto } from '@n8n/api-types';
import { N8nButton, N8nEmptyState, N8nIcon } from '@n8n/design-system';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';

import type { KnowledgeCollectionTelemetrySource } from '@/features/agents/composables/useAgentTelemetry';
import CollectionModal from '@/features/shared/knowledge/CollectionModal.vue';
import { useCollectionPermissions } from '@/features/shared/knowledge/useCollectionPermissions';
import ToolsConnectionModal from '@/features/shared/toolsConnection/ToolsConnectionModal.vue';
import type {
	CollectionConnectionItem,
	ToolConnectionItem,
} from '@/features/shared/toolsConnection/types';
import { useAgentProjectBreadcrumb } from '@/features/agents/composables/useAgentProjectBreadcrumb';
import AgentModal from './modals/AgentModal.vue';

/** One row of the picker. The caller owns the data and the add and remove requests. */
export interface AgentCollectionPickerRow {
	id: string;
	name: string;
	description: string | null;
	fileCount: number;
	attached: boolean;
	/** An add or a remove of this row is running. */
	busy?: boolean;
}

/**
 * The collection picker of the agent builder: search, add and remove, create a collection in the
 * project, and a link to the collection settings. Agents and other targets (through the
 * `collectionPicker` capability) use the same picker.
 */
const props = defineProps<{
	projectId: string;
	collections: AgentCollectionPickerRow[];
	loading: boolean;
	/** Set when no collection can be added, for example an agent without a sandbox. */
	addDisabledReason?: string;
	/** The note under the project field of the create modal. */
	projectHint?: string;
	telemetrySource?: KnowledgeCollectionTelemetrySource;
}>();

const emit = defineEmits<{
	create: [];
	toggle: [collectionId: string, added: boolean];
	created: [collection: KnowledgeCollectionDto];
}>();

const open = defineModel<boolean>('open', { required: true });

const i18n = useI18n();
const router = useRouter();
const { canCreateIn } = useCollectionPermissions();
const { projectName } = useAgentProjectBreadcrumb(computed(() => props.projectId));

const searchQuery = ref('');
const createOpen = ref(false);

watch(open, (isOpen) => {
	if (isOpen) searchQuery.value = '';
});

const canCreate = computed(() => canCreateIn(props.projectId));
// With no collections, the empty state offers the create button instead.
const createAction = computed(() =>
	canCreate.value && props.collections.length > 0
		? {
				label: i18n.baseText('agents.builder.collections.picker.create'),
				description: projectName.value
					? i18n.baseText('agents.builder.collections.picker.create.description', {
							interpolate: { project: projectName.value },
						})
					: undefined,
				testId: 'agent-collections-picker-create',
			}
		: undefined,
);

const items = computed<CollectionConnectionItem[]>(() =>
	props.collections.map((collection) => ({
		id: `collection:${collection.id}`,
		kind: 'collection',
		collectionId: collection.id,
		title: collection.name,
		description: collection.description ?? '',
		status: collection.busy ? 'connecting' : 'none',
		attached: collection.attached,
		addDisabledReason: props.addDisabledReason,
		summary: i18n.baseText('settings.context.collections.fileCount', {
			interpolate: { count: collection.fileCount },
			adjustToNumber: collection.fileCount,
		}),
	})),
);

function connectLabel() {
	return i18n.baseText('agents.builder.collections.add');
}

function connectAriaLabel(item: ToolConnectionItem) {
	return i18n.baseText('agents.builder.collections.addAriaLabel', {
		interpolate: { name: item.title },
	});
}

function onToggle(item: ToolConnectionItem, added: boolean) {
	if (item.kind === 'collection') emit('toggle', item.collectionId, added);
}

function openCreate() {
	emit('create');
	createOpen.value = true;
}

function onCreated(collection: KnowledgeCollectionDto) {
	createOpen.value = false;
	emit('created', collection);
}

/** A new tab keeps the current page open. */
function openManageCollections() {
	const { href } = router.resolve({ name: VIEWS.SETTINGS_CONTEXT_COLLECTIONS });
	window.open(href, '_blank', 'noopener');
}
</script>

<template>
	<AgentModal
		:open="open"
		:title="i18n.baseText('agents.builder.collections.picker.title')"
		:show-cancel="false"
		size="fit"
		data-testid="agent-collections-picker"
		@update:open="open = $event"
	>
		<template v-if="$slots.headerNotice" #headerNotice>
			<slot name="headerNotice" />
		</template>
		<div :class="$style.picker">
			<ToolsConnectionModal
				:open="open"
				:items="items"
				:categories="['all']"
				:loading="loading"
				:search-placeholder="i18n.baseText('agents.builder.collections.picker.search')"
				:create-action="createAction"
				:no-results-message="
					i18n.baseText('agents.builder.collections.picker.noResults', {
						interpolate: { query: searchQuery.trim() },
					})
				"
				:connect-label="connectLabel"
				:connect-aria-label="connectAriaLabel"
				embedded
				show-connect-actions
				iconless-rows
				persistent-scrollbar
				@update:search-query="searchQuery = $event"
				@create="openCreate"
				@connect="onToggle($event, true)"
				@disconnect="onToggle($event, false)"
			>
				<template #empty>
					<N8nEmptyState
						:icon="{ type: 'icon', value: 'library-big' }"
						:heading="i18n.baseText('agents.builder.collections.picker.empty.heading')"
						:description="i18n.baseText('agents.builder.collections.picker.empty.description')"
						:button-text="
							canCreate ? i18n.baseText('agents.builder.collections.picker.create') : undefined
						"
						data-testid="agent-collections-picker-empty"
						@click:button="openCreate"
					/>
				</template>
			</ToolsConnectionModal>
		</div>

		<template #footerLeft>
			<N8nButton
				variant="ghost"
				data-testid="agent-collections-picker-manage"
				@click="openManageCollections"
			>
				<template #icon><N8nIcon icon="settings" :size="16" /></template>
				{{ i18n.baseText('agents.builder.collections.picker.manage') }}
			</N8nButton>
		</template>
	</AgentModal>

	<CollectionModal
		v-model:open="createOpen"
		:project-id="projectId"
		:project-hint="projectHint"
		:telemetry-source="telemetrySource"
		stacked
		@created="onCreated"
	/>
</template>

<style module lang="scss">
.picker {
	width: min(calc(52rem - var(--spacing--lg) * 2), calc(100dvw - var(--spacing--lg) * 5));
	height: 100%;
}
</style>
