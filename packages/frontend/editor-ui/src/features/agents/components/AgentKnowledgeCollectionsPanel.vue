<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import type { AgentKnowledgeCollectionDto, KnowledgeCollectionDto } from '@n8n/api-types';
import { N8nButton, N8nEmptyState, N8nIcon, N8nText } from '@n8n/design-system';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { formatMbOrGb, formatStorageSize } from '@n8n/utils/number/bytes';

import { VIEWS } from '@n8n/frontend-constants/views';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import CollectionModal from '@/features/shared/knowledge/CollectionModal.vue';
import CollectionsSandboxCallout from '@/features/shared/knowledge/CollectionsSandboxCallout.vue';
import { useCollectionPermissions } from '@/features/shared/knowledge/useCollectionPermissions';
import { useIsKnowledgeSandboxConfigured } from '@/features/shared/knowledge/useIsKnowledgeSandboxConfigured';
import ToolsConnectionModal from '@/features/shared/toolsConnection/ToolsConnectionModal.vue';
import type {
	CollectionConnectionItem,
	ToolConnectionItem,
} from '@/features/shared/toolsConnection/types';
import { useAgentTelemetry } from '@/features/agents/composables/useAgentTelemetry';
import { useAgentProjectBreadcrumb } from '@/features/agents/composables/useAgentProjectBreadcrumb';
import AgentChipRow from './AgentChipRow.vue';
import AgentPanel from './AgentPanel.vue';
import AgentRemovableChip from './AgentRemovableChip.vue';
import AgentModal from './modals/AgentModal.vue';

const props = defineProps<{
	projectId: string;
	agentId: string;
	agentName?: string;
	/** The collections of the agent, from the host. */
	collections: AgentKnowledgeCollectionDto[];
	loading?: boolean;
	disabled?: boolean;
	/** Disables the add button and shows this reason in its tooltip. */
	addDisabledReason?: string;
	/** The storage that the agent has left. Without it, the picker does not check the sizes. */
	availableBytes?: number;
	limitBytes?: number;
	/** The storage that the collections of the agent use, shown in the header. */
	usedBytes?: number;
}>();

const emit = defineEmits<{
	'set-membership': [collectionId: string, added: boolean];
	reload: [];
}>();

const i18n = useI18n();
const router = useRouter();
const { showMessage } = useToast();
const projectsStore = useProjectsStore();
const agentTelemetry = useAgentTelemetry();
const { canCreateIn } = useCollectionPermissions();
const sandboxConfigured = useIsKnowledgeSandboxConfigured();
const { projectName } = useAgentProjectBreadcrumb(computed(() => props.projectId));

const pickerOpen = ref(false);
const searchQuery = ref('');
const createOpen = ref(false);

const canCreateInAgentProject = computed(() => canCreateIn(props.projectId));
// With no collections, the empty state offers the create button instead.
const pickerCreateAction = computed(() =>
	canCreateInAgentProject.value && props.collections.length > 0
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
const projectHint = computed(() =>
	props.agentName
		? i18n.baseText('agents.builder.collections.create.projectHint', {
				interpolate: { name: props.agentName },
			})
		: undefined,
);

// Agents search collections in the sandbox, so without one an added collection would do nothing.
const sandboxDisabledReason = computed(() =>
	sandboxConfigured.value ? undefined : i18n.baseText('settings.context.collections.needsSandbox'),
);

const collectionsUsedByAgent = computed(() =>
	props.collections.filter(({ usedByAgent }) => usedByAgent),
);

// A collection that the agent uses already counts in its total, so only new ones are checked.
function notEnoughStorageReason({ usedByAgent, totalSizeBytes }: AgentKnowledgeCollectionDto) {
	const { availableBytes, limitBytes } = props;
	if (usedByAgent || availableBytes === undefined || limitBytes === undefined) return undefined;
	if (totalSizeBytes <= availableBytes) return undefined;
	return i18n.baseText('agents.builder.storage.collectionDoesNotFit', {
		interpolate: {
			needed: formatStorageSize(totalSizeBytes, { roundUp: true }),
			left: formatStorageSize(availableBytes),
			limit: formatMbOrGb(limitBytes),
		},
	});
}

const pickerItems = computed<CollectionConnectionItem[]>(() =>
	props.collections.map((collection) => ({
		id: `collection:${collection.id}`,
		kind: 'collection',
		collectionId: collection.id,
		title: collection.name,
		description: collection.description,
		status: 'none',
		attached: collection.usedByAgent,
		addDisabledReason: sandboxDisabledReason.value ?? notEnoughStorageReason(collection),
		summary: `${i18n.baseText('settings.context.collections.fileCount', {
			interpolate: { count: collection.fileCount },
			adjustToNumber: collection.fileCount,
		})} · ${formatStorageSize(collection.totalSizeBytes)}`,
	})),
);

function setMembership(collectionId: string, added: boolean) {
	emit('set-membership', collectionId, added);
}

function connectLabel() {
	return i18n.baseText('agents.builder.collections.add');
}

function connectAriaLabel(item: ToolConnectionItem) {
	return i18n.baseText('agents.builder.collections.addAriaLabel', {
		interpolate: { name: item.title },
	});
}

function onPickerToggle(item: ToolConnectionItem, added: boolean) {
	if (item.kind === 'collection') {
		setMembership(item.collectionId, added);
	}
}

function openPicker() {
	searchQuery.value = '';
	pickerOpen.value = true;
	// Another tab can change the collections or the user's projects, so the picker reads them again.
	void projectsStore.getMyProjects();
	emit('reload');
}

/** A new tab keeps the agent open. */
function openCollection(collectionId: string) {
	const { href } = router.resolve({
		name: VIEWS.KNOWLEDGE_COLLECTION,
		params: { collectionProjectId: props.projectId, collectionId },
	});
	window.open(href, '_blank', 'noopener');
}

function onPickerCreate() {
	agentTelemetry.trackStartedCreatingKnowledgeCollection({
		source: 'agent',
		agentId: props.agentId,
	});
	createOpen.value = true;
}

function onCollectionCreated(collection: KnowledgeCollectionDto) {
	createOpen.value = false;
	openCollection(collection.id);
	if (sandboxConfigured.value) {
		setMembership(collection.id, true);
		return;
	}
	// Without the add, nothing reads the list again, so the open picker would miss the new collection.
	emit('reload');
	showMessage({
		type: 'info',
		title: i18n.baseText('agents.builder.collections.createdNotAdded.title'),
		message: i18n.baseText('agents.builder.collections.createdNotAdded.message'),
	});
}

function openManageCollections() {
	const { href } = router.resolve({ name: VIEWS.SETTINGS_CONTEXT_COLLECTIONS });
	window.open(href, '_blank', 'noopener');
}
</script>

<template>
	<AgentPanel
		:header="i18n.baseText('agents.builder.collections.title')"
		:description="i18n.baseText('agents.builder.collections.description')"
		data-testid="agent-collections-panel"
	>
		<template v-if="props.usedBytes !== undefined" #header-actions>
			<N8nText color="text-light" data-testid="agent-collections-used">
				{{ formatStorageSize(props.usedBytes) }}
			</N8nText>
		</template>
		<AgentChipRow
			:label="i18n.baseText('agents.builder.collections.label')"
			:item-count="collectionsUsedByAgent.length"
			:add-label="i18n.baseText('agents.builder.collections.add')"
			add-button-test-id="agent-collections-add"
			:disabled="props.disabled"
			:add-disabled-reason="props.addDisabledReason"
			@add="openPicker"
		>
			<div
				v-for="collection in collectionsUsedByAgent"
				:key="collection.id"
				:class="$style.chipGroup"
			>
				<AgentRemovableChip
					icon="book-open"
					:name="collection.name"
					:meta="formatStorageSize(collection.totalSizeBytes)"
					:action-label="i18n.baseText('agents.builder.collections.remove')"
					:action-aria-label="
						i18n.baseText('agents.pillField.remove', { interpolate: { name: collection.name } })
					"
					:disabled="props.disabled"
					:class="$style.chip"
					test-id="agent-collections-chip"
					@open="openCollection(collection.id)"
					@remove="setMembership(collection.id, false)"
				/>
			</div>
		</AgentChipRow>

		<AgentModal
			:open="pickerOpen"
			:title="i18n.baseText('agents.builder.collections.picker.title')"
			:show-cancel="false"
			size="fit"
			data-testid="agent-collections-picker"
			@update:open="pickerOpen = $event"
		>
			<template v-if="!sandboxConfigured" #headerNotice>
				<div :class="$style.sandboxNotice">
					<CollectionsSandboxCallout />
				</div>
			</template>
			<div :class="$style.picker">
				<ToolsConnectionModal
					:open="pickerOpen"
					:items="pickerItems"
					:categories="['all']"
					:loading="loading && collections.length === 0"
					:search-placeholder="i18n.baseText('agents.builder.collections.picker.search')"
					:create-action="pickerCreateAction"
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
					@create="onPickerCreate"
					@connect="onPickerToggle($event, true)"
					@disconnect="onPickerToggle($event, false)"
				>
					<template #empty>
						<N8nEmptyState
							:icon="{ type: 'icon', value: 'library-big' }"
							:heading="i18n.baseText('agents.builder.collections.picker.empty.heading')"
							:description="i18n.baseText('agents.builder.collections.picker.empty.description')"
							:button-text="
								canCreateInAgentProject
									? i18n.baseText('agents.builder.collections.picker.create')
									: undefined
							"
							data-testid="agent-collections-picker-empty"
							@click:button="onPickerCreate"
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
			:project-id="props.projectId"
			:project-hint="projectHint"
			:telemetry-source="{ source: 'agent', agentId: props.agentId }"
			stacked
			@created="onCollectionCreated"
		/>
	</AgentPanel>
</template>

<style module lang="scss">
.chipGroup {
	display: inline-flex;
	min-width: 0;
	/** Truncates the chip to stop long names **/
	max-width: min(var(--spacing--5xl), 100%);

	> .chip {
		width: 100%;
	}
}

.sandboxNotice {
	contain: inline-size;
}

.picker {
	width: min(calc(52rem - var(--spacing--lg) * 2), calc(100dvw - var(--spacing--lg) * 5));
	height: 100%;
}
</style>
