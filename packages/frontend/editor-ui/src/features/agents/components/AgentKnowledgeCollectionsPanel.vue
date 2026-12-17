<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import type { AgentKnowledgeCollectionDto, KnowledgeCollectionDto } from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';

import { VIEWS } from '@n8n/frontend-constants/views';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import CollectionsSandboxCallout from '@/features/shared/knowledge/CollectionsSandboxCallout.vue';
import { fetchProjectCollections } from '@/features/shared/knowledge/collections.api';
import { useIsKnowledgeSandboxConfigured } from '@/features/shared/knowledge/useIsKnowledgeSandboxConfigured';
import {
	addAgentKnowledgeCollection,
	listAgentKnowledgeCollections,
	removeAgentKnowledgeCollection,
} from '@/features/agents/composables/useAgentApi';
import { useAgentTelemetry } from '@/features/agents/composables/useAgentTelemetry';
import AgentChipRow from './AgentChipRow.vue';
import AgentCollectionPicker, { type AgentCollectionPickerRow } from './AgentCollectionPicker.vue';
import AgentPanel from './AgentPanel.vue';
import AgentRemovableChip from './AgentRemovableChip.vue';

const props = defineProps<{
	projectId: string;
	agentId: string;
	agentName?: string;
	/** The agent has no database row yet, so the agent routes answer 404. */
	agentUnsaved?: boolean;
	ensureAgentPersisted?: () => Promise<void>;
	disabled?: boolean;
}>();

const i18n = useI18n();
const router = useRouter();
const rootStore = useRootStore();
const { showError, showMessage } = useToast();
const projectsStore = useProjectsStore();
const agentTelemetry = useAgentTelemetry();
const sandboxConfigured = useIsKnowledgeSandboxConfigured();

const collections = ref<AgentKnowledgeCollectionDto[]>([]);
const loading = ref(false);
const pickerOpen = ref(false);
const projectHint = computed(() =>
	props.agentName
		? i18n.baseText('agents.builder.collections.create.projectHint', {
				interpolate: { name: props.agentName },
			})
		: undefined,
);

// Agents search collections in the sandbox, so without one an added collection would do nothing.
const addDisabledReason = computed(() =>
	sandboxConfigured.value ? undefined : i18n.baseText('settings.context.collections.needsSandbox'),
);

const collectionsUsedByAgent = computed(() =>
	collections.value.filter(({ usedByAgent }) => usedByAgent),
);
const pickerRows = computed<AgentCollectionPickerRow[]>(() =>
	collections.value.map(({ id, name, description, fileCount, usedByAgent }) => ({
		id,
		name,
		description,
		fileCount,
		attached: usedByAgent,
	})),
);

/**
 * Collections of the current agent with an add or remove request that is still running. An agent
 * switch makes a new set, so a request from an earlier visit cannot change the current one.
 */
let busyIds = new Set<string>();
const { next: nextRead } = useLatestFetch();

/** The agent route answers 404 for a new agent, so the project route lists its collections. */
async function readCollections(
	projectId: string,
	agentId: string,
): Promise<AgentKnowledgeCollectionDto[]> {
	return props.agentUnsaved
		? await fetchProjectCollections(rootStore.restApiContext, projectId)
		: await listAgentKnowledgeCollections(rootStore.restApiContext, projectId, agentId);
}

/**
 * A read that returns while a request runs is dropped, because the server can answer before it
 * applies the request. The last request to finish reads the list again.
 */
async function load() {
	const { projectId, agentId } = props;
	const isLatest = nextRead();
	loading.value = true;
	try {
		const list = await readCollections(projectId, agentId);
		if (isLatest() && busyIds.size === 0) {
			collections.value = list;
		}
	} catch (error) {
		if (isLatest()) {
			showError(error, i18n.baseText('settings.context.collections.error.load'));
		}
	} finally {
		if (isLatest()) {
			loading.value = false;
		}
	}
}

// Not on agentUnsaved: the first add saves the agent while it runs, and a reset would drop it.
watch(
	() => [props.projectId, props.agentId],
	() => {
		collections.value = [];
		busyIds = new Set();
		void load();
	},
	{ immediate: true },
);

function setUsedByAgent(collectionId: string, usedByAgent: boolean) {
	collections.value = collections.value.map((collection) =>
		collection.id === collectionId ? { ...collection, usedByAgent } : collection,
	);
}

/**
 * The change shows at once, and a failed request puts the previous state back. A second click
 * on the same collection waits for the first request, as the skill picker does. The first add
 * saves a new agent, as the first file upload does.
 */
async function setMembership(collectionId: string, added: boolean) {
	if (busyIds.has(collectionId)) {
		return;
	}
	const { projectId, agentId } = props;
	const busy = busyIds;
	const isStale = () => busy !== busyIds;
	busy.add(collectionId);
	setUsedByAgent(collectionId, added);
	try {
		if (props.agentUnsaved) {
			await props.ensureAgentPersisted?.();
		}
		const request = added ? addAgentKnowledgeCollection : removeAgentKnowledgeCollection;
		await request(rootStore.restApiContext, projectId, agentId, collectionId);
	} catch (error) {
		if (isStale()) {
			return;
		}
		setUsedByAgent(collectionId, !added);
		showError(
			error,
			i18n.baseText(
				added ? 'agents.builder.collections.addError' : 'agents.builder.collections.removeError',
			),
		);
	} finally {
		// After an agent switch, the watch already read the new agent's list.
		if (!isStale()) {
			busy.delete(collectionId);
			if (busy.size === 0) {
				void load();
			}
		}
	}
}

function openPicker() {
	pickerOpen.value = true;
	// Another tab can change the collections or the user's projects, so the picker reads them again.
	void projectsStore.getMyProjects();
	void load();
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
}

function onCollectionCreated(collection: KnowledgeCollectionDto) {
	openCollection(collection.id);
	if (sandboxConfigured.value) {
		void setMembership(collection.id, true);
		return;
	}
	// Without the add, nothing reads the list again, so the open picker would miss the new collection.
	void load();
	showMessage({
		type: 'info',
		title: i18n.baseText('agents.builder.collections.createdNotAdded.title'),
		message: i18n.baseText('agents.builder.collections.createdNotAdded.message'),
	});
}
</script>

<template>
	<AgentPanel
		:header="i18n.baseText('agents.builder.collections.title')"
		:description="i18n.baseText('agents.builder.collections.description')"
		data-testid="agent-collections-panel"
	>
		<AgentChipRow
			:label="i18n.baseText('agents.builder.collections.label')"
			:item-count="collectionsUsedByAgent.length"
			:add-label="i18n.baseText('agents.builder.collections.add')"
			add-button-test-id="agent-collections-add"
			:disabled="props.disabled"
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

		<AgentCollectionPicker
			v-model:open="pickerOpen"
			:project-id="props.projectId"
			:collections="pickerRows"
			:loading="loading && collections.length === 0"
			:add-disabled-reason="addDisabledReason"
			:project-hint="projectHint"
			:telemetry-source="{ source: 'agent', agentId: props.agentId }"
			@toggle="setMembership"
			@create="onPickerCreate"
			@created="onCollectionCreated"
		>
			<template v-if="!sandboxConfigured" #headerNotice>
				<div :class="$style.sandboxNotice">
					<CollectionsSandboxCallout />
				</div>
			</template>
		</AgentCollectionPicker>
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
</style>
