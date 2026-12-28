<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useAgentsN8nChatVariantC } from '../composables/useAgentsN8nChatVariantC';
import { missingRequiredFieldIssues } from '../utils/validationIssues';
import { N8nIcon, N8nItemGroup, N8nTabs, N8nText } from '@n8n/design-system';
import { formatStorageSize } from '@n8n/utils/number/bytes';
import { useI18n } from '@n8n/i18n';
import type {
	AgentConfigValidationIssue,
	AgentFileDto,
	AgentKnowledgeCollectionDto,
	KnowledgeFileContentDto,
} from '@n8n/api-types';

import type { AgentBuilderMainTab } from '../composables/useAgentBuilderMainTabs';
import { useAgentTelemetry } from '../composables/useAgentTelemetry';
import { useAgentTriggerRedesignFlag } from '../composables/useAgentTriggerRedesignFlag';
import { useAgentsModelComparisonFlag } from '../composables/useAgentsModelComparisonFlag';
import { useAgentCapabilitiesSubSectionsFlag } from '../composables/useAgentCapabilitiesSubSectionsFlag';
import type { SetupTask } from './AgentSetupTasks/agentSetupTasks.registry';
import type {
	AgentJsonConfig,
	AgentJsonVectorStoreConfig,
	AgentResource,
	AgentSkill,
	AgentScheduleTestItem,
	AgentScheduleTestTargets,
	AgentTaskTestRequest,
} from '../types';
import { getAgentTasks } from '../composables/useAgentApi';
import type { ToolOpenTarget, ToolPickerMode } from './AgentCapabilitiesSection.types';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useIsCollectionsEnabled } from '@/features/shared/knowledge/useCollectionsAvailability';
import { useAgentApprovalDestinationsEnabled } from '@/features/agents/composables/useAgentApprovalDestinationsEnabled';
import { hitlConfigurationUpdates } from '../utils/hitlConfiguration';
import {
	IMPROVE_DEMO_QUERY_PARAM,
	parseImproveDemo,
} from '@/features/agents/utils/improve-landing';
import type { AgentHitlContext } from './agent-hitl.types';
import { useTypeAvailability } from '@n8n/frontend-module-type-availability-policies';
import AgentSessionsListView from '../views/AgentSessionsListView.vue';
import AgentAdvancedPanel from './AgentAdvancedPanel.vue';
import AgentHitlPanel from './AgentHitlPanel.vue';
import AgentCapabilitiesSection from './AgentCapabilitiesSection.vue';
import AgentTriggersSection from './AgentTriggersSection.vue';
import { provideAgentPersonalisation } from '../channels/agentPersonalisation';
import AgentIdentityHeader from './AgentIdentityHeader.vue';
import AgentInfoPanel from './AgentInfoPanel.vue';
import AgentFilesPanel from './AgentFilesPanel.vue';
import AgentKnowledgeCollectionsPanel from './AgentKnowledgeCollectionsPanel.vue';
import AgentKnowledgeStorageNotice from './AgentKnowledgeStorageNotice.vue';
import type { KnowledgeStorageSummary } from '@/features/shared/knowledge/knowledgeStorage';
import AgentMemoryEntriesPanel from './AgentMemoryEntriesPanel.vue';
import AgentVectorStoresPanel from './AgentVectorStoresPanel.vue';
import AgentMcpPanel from './AgentMcpPanel.vue';
import AgentTraceCollectionPanel from './AgentTraceCollectionPanel.vue';
import AgentMemoryPanel from './AgentMemoryPanel.vue';
import AgentGuardrailsSection from './AgentGuardrailsSection.vue';
import AgentSubAgentsPanel from './AgentSubAgentsPanel.vue';
import AgentBuilderTabPanel from './AgentBuilderTabPanel.vue';
import AgentPanel from './AgentPanel.vue';
import AgentEvalsSection from './AgentEvalsSection.vue';
import AgentImproveSection from './AgentImproveSection.vue';
import AgentImproveSettingsPanel from './improve/AgentImproveSettingsPanel.vue';
import AgentTestButton from './AgentTestButton.vue';
import AgentSkillsSection from './AgentSkillsSection.vue';
import type { KnowledgeFileSummary } from '@/features/agents/utils/knowledgeFile';

const props = defineProps<{
	activeMainTab: AgentBuilderMainTab['value'];
	mainTabOptions: AgentBuilderMainTab[];
	localConfig: AgentJsonConfig | null;
	agent: AgentResource | null;
	projectId: string;
	agentId: string;
	agentFiles: AgentFileDto[];
	agentFilesLoading: boolean;
	agentFilesUploading: boolean;
	agentCollections: AgentKnowledgeCollectionDto[];
	agentCollectionsLoading: boolean;
	/** The storage of the agent across its files and collections. */
	knowledgeStorage: KnowledgeStorageSummary;
	knowledgeBaseEnabled: boolean;
	deletingAgentFileId?: string | null;
	loadAgentFileContent: (file: KnowledgeFileSummary) => Promise<KnowledgeFileContentDto>;
	appliedSkills: Array<{ id: string; skill: AgentSkill; enabled?: boolean }>;
	connectedTriggers: string[];
	canEditAgent: boolean;
	/** `agent:execute`, which a project viewer holds without holding update. */
	canExecuteAgent?: boolean;
	agentAvailableInMcp?: boolean;
	executionsDescription: string;
	generatingEvalCases?: boolean;
	tasksReloadKey?: number;
	artifactMode?: boolean;
	isPreviewOpen?: boolean;
	preventScroll?: boolean;
	embeddedAiBuilding?: boolean;
	/** No agent row exists yet, so agent-scoped endpoints would 404. */
	agentUnsaved?: boolean;
	ensureAgentPersisted?: () => Promise<void>;
	configValidationIssues?: AgentConfigValidationIssue[];
	/** Whether the header's Publish button can run now; the Chat chip's "Publish agent" follows it. */
	publishReady?: boolean;
	previewDisabledReason?: string;
	/** n8n Chat's saved description, forwarded to the channel modal. */
	savedDescription?: string;
	/** Persists n8n Chat's description, forwarded to the channel modal. */
	saveDescription?: (description: string) => Promise<void>;
}>();

const childrenDisabled = computed(() => !props.canEditAgent);

// Variant C: the validation result is dropped on unsaved edits and for new agents, so until the
// server answers, name the missing required fields to explain the Chat chip's blocked Publish.
const { isVariantC } = useAgentsN8nChatVariantC();
const triggersValidationIssues = computed<AgentConfigValidationIssue[]>(() => {
	const issues = props.configValidationIssues ?? [];
	if (!isVariantC.value || issues.length > 0 || !props.localConfig) return issues;
	return missingRequiredFieldIssues(props.localConfig);
});
provideAgentPersonalisation(
	() => props.localConfig?.personalisation ?? props.agent?.config?.personalisation,
);
const isKnowledgeAdvancedExpanded = ref(false);
const isMemoryViewAll = ref(false);
const isCollectionsEnabled = useIsCollectionsEnabled();
// Near the limit the agent still adds what fits, so only a used-up limit blocks adding.
const storageAddDisabledReason = computed(() =>
	props.knowledgeStorage.usedBytes < props.knowledgeStorage.limitBytes
		? undefined
		: i18n.baseText('agents.builder.storage.addDisabled'),
);
// The full memory list replaces the Knowledge cards.
const showCollectionsPanel = computed(() => isCollectionsEnabled.value && !isMemoryViewAll.value);

watch(
	() => !!props.localConfig?.vectorStores?.length,
	(configured) => {
		if (configured) isKnowledgeAdvancedExpanded.value = true;
	},
	{ immediate: true },
);

const settingsStore = useSettingsStore();
const approvalDestinationsEnabled = useAgentApprovalDestinationsEnabled();
const isMcpAvailable = computed(
	() => settingsStore.isModuleActive('mcp') && !!settingsStore.moduleSettings.mcp?.mcpAccessEnabled,
);
// The setting is stored on the agent row, so it needs a saved agent.
const isTraceCollectionAvailable = computed(
	() => !!settingsStore.moduleSettings.agents?.traceCollectionAllowed && !props.agentUnsaved,
);

// The full memory list replaces the Knowledge cards, so leaving the tab must close it.
watch(
	() => props.activeMainTab,
	() => {
		isMemoryViewAll.value = false;
	},
);

useTypeAvailability(() => props.projectId);

const emit = defineEmits<{
	'update:activeMainTab': [tab: AgentBuilderMainTab['value']];
	'update:config': [updates: Partial<AgentJsonConfig>, meta?: { source: 'auto' }];
	/** A budget settings modal saved — the view clears matching budget stops once the save persists. */
	'update:budget-config': [updates: Partial<AgentJsonConfig>];
	'draft:config': [];
	'open-tool': [target: ToolOpenTarget];
	'open-skill': [id: string];
	'add-tool': [mode: ToolPickerMode];
	'add-skill': [];
	'remove-tool': [index: number];
	'remove-skill': [id: string];
	'upload-files': [files: File[]];
	'delete-file': [file: AgentFileDto];
	'set-collection-membership': [collectionId: string, added: boolean];
	'reload-collections': [];
	'add-vector-store': [];
	'edit-vector-store': [vectorStore: AgentJsonVectorStoreConfig];
	'remove-vector-store': [vectorStore: AgentJsonVectorStoreConfig];
	'update:connected-triggers': [triggers: string[]];
	'trigger-added': [payload: { triggerType: string; triggers: string[] }];
	'trigger-removed': [payload: { triggerType: string; triggers: string[] }];
	'toggle-task': [payload: { id: string; enabled: boolean }];
	'toggle-mcp-access': [enabled: boolean];
	'update:collect-traces': [enabled: boolean];
	'tasks-changed': [];
	'preview-task': [request: AgentTaskTestRequest];
	'agent-changed': [];
	'generate-eval-cases': [];
	'open-preview': [source: 'primary' | 'icon'];
	'close-preview': [];
	'publish-agent': [];
}>();

const i18n = useI18n();
const agentTelemetry = useAgentTelemetry();

/**
 * Write access to the agent's human-review configurations for the guardrail
 * modal, so an empty approval picker can add a reviewer. Mirrors the context
 * the Human-review panel builds for itself.
 */
const guardrailApprovalContext: AgentHitlContext = {
	get agentId() {
		return props.agentUnsaved ? undefined : props.agentId;
	},
	get isPublished() {
		return Boolean(props.agent?.activeVersionId);
	},
	getConfig: () => props.localConfig,
	getCustomToolName: (id) =>
		props.agent?.tools && Object.hasOwn(props.agent.tools, id)
			? props.agent.tools[id]?.descriptor.name
			: undefined,
	saveConfiguration: (configuration) => {
		emit('update:config', hitlConfigurationUpdates(props.localConfig, configuration));
	},
	ensureAgentPersisted: () => props.ensureAgentPersisted?.() ?? Promise.resolve(),
};

const isTriggerRedesignEnabled = useAgentTriggerRedesignFlag();
const isImproveEnabled = useAgentsModelComparisonFlag();
const route = useRoute();
/** The Improve design demo, from the URL. An embedded builder does not read the URL. */
const isImproveDemo = computed(
	() => !props.artifactMode && parseImproveDemo(route.query[IMPROVE_DEMO_QUERY_PARAM]) !== null,
);
const isCapabilitiesSubSectionsEnabled = useAgentCapabilitiesSubSectionsFlag();

// The saved schedules the Test agent button lists in its menu. The column loads them itself, so the
// header menu is complete on any tab. The triggers section only reports a removal in progress.
const rootStore = useRootStore();
const scheduleTestItems = ref<AgentScheduleTestItem[]>([]);
const scheduleRemoving = ref(false);
// A task change is being applied, so the list may still hold a schedule that is gone.
const scheduleRefreshing = ref(false);
const scheduleTestTargets = computed<AgentScheduleTestTargets>(() => ({
	schedules: scheduleTestItems.value,
	removing: scheduleRemoving.value || scheduleRefreshing.value,
}));

// Each load takes a number. Only the newest load may apply its answer.
let scheduleLoadGeneration = 0;

async function loadScheduleTestItems() {
	const generation = ++scheduleLoadGeneration;
	const projectId = props.projectId;
	const agentId = props.agentId;
	if (props.agentUnsaved) {
		scheduleTestItems.value = [];
		scheduleRefreshing.value = false;
		return;
	}
	try {
		const tasks = await getAgentTasks(rootStore.restApiContext, projectId, agentId);
		if (generation !== scheduleLoadGeneration) return;
		scheduleTestItems.value = tasks.map(({ id, name, objective }) => ({ id, name, objective }));
	} catch {
		if (generation !== scheduleLoadGeneration) return;
		// A list that could not be refreshed may hold schedules that are gone. The triggers
		// section shows the load error.
		scheduleTestItems.value = [];
	}
	scheduleRefreshing.value = false;
}

watch(
	() => [props.projectId, props.agentId],
	() => {
		scheduleTestItems.value = [];
		scheduleRemoving.value = false;
		scheduleRefreshing.value = false;
	},
);

watch(
	() => [props.projectId, props.agentId, props.agentUnsaved, props.tasksReloadKey],
	loadScheduleTestItems,
	{ immediate: true },
);

// The section reports a removal ending, but not when it unmounts first, for example on a tab
// switch during the delete. Clear the flag then, and reload what the delete left behind.
function onTriggersSectionUnmounted() {
	if (!scheduleRemoving.value) return;
	scheduleRemoving.value = false;
	scheduleRefreshing.value = true;
	void loadScheduleTestItems();
}

function onTasksChanged() {
	scheduleRefreshing.value = true;
	void loadScheduleTestItems();
	emit('tasks-changed');
}

const agentInfoPanel = ref<InstanceType<typeof AgentInfoPanel>>();
const agentTriggersSection = ref<InstanceType<typeof AgentTriggersSection>>();

function onMainTabSelect(tab: AgentBuilderMainTab['value']) {
	// The telemetry event has no name for the flagged Evals and Improve tabs yet.
	if (tab !== 'evals' && tab !== 'improve') {
		agentTelemetry.trackClickedAgentsTab({
			agentId: props.agentId,
			name: tab === 'agent' ? 'build' : tab,
		});
	}
	emit('update:activeMainTab', tab);
}

function onSetupTaskAction(task: SetupTask) {
	if (task.id === 'publish-agent') {
		emit('publish-agent');
		return;
	}

	if (task.action.target.kind === 'tool') {
		emit('add-tool', 'tools');
		return;
	}

	if (task.action.target.kind === 'channel') {
		agentTriggersSection.value?.openChannelModal();
		return;
	}

	if (task.action.path === 'instructions') {
		agentInfoPanel.value?.focusInstructions();
		return;
	}

	if (task.action.path === 'model') {
		agentInfoPanel.value?.focusModel();
	}
}

defineExpose({ onSetupTaskAction });
</script>

<template>
	<section
		:class="[
			$style.editorColumn,
			{
				[$style.embeddedAiBuilding]: props.embeddedAiBuilding,
			},
		]"
		:aria-label="i18n.baseText('agents.builder.editorColumn.ariaLabel')"
		data-testid="agent-builder-editor-column"
	>
		<div :class="[$style.panelArea, { [$style.preventScroll]: props.preventScroll }]">
			<div :class="$style.identityHeaderRow" data-testid="agent-builder-identity-header">
				<div :class="$style.identityHeader">
					<AgentIdentityHeader
						:class="$style.identityContent"
						:config="localConfig"
						:disabled="childrenDisabled"
						@update:config="emit('update:config', $event)"
					/>
					<div :class="$style.identityActions" data-testid="agent-identity-actions">
						<AgentTestButton
							:disabled-reason="props.previewDisabledReason"
							:is-runnable="props.agent?.isRunnable === true"
							:is-preview-open="props.isPreviewOpen"
							:validation-issues="props.configValidationIssues ?? []"
							:variant="props.artifactMode ? 'outline' : 'solid'"
							:schedules="scheduleTestTargets.schedules"
							:schedules-disabled="childrenDisabled || scheduleTestTargets.removing"
							test-id="agent-header-preview-btn"
							@open-preview="emit('open-preview', 'primary')"
							@test-schedule="emit('preview-task', $event)"
							@close-preview="emit('close-preview')"
						/>
					</div>
				</div>
			</div>
			<div :class="$style.tabsRow" data-testid="agent-tabs-row">
				<div :class="$style.tabsRule" data-testid="agent-tabs-rule">
					<N8nTabs
						:model-value="activeMainTab"
						:options="mainTabOptions"
						:class="$style.mainTabs"
						show-border
						data-testid="agent-header-tabs"
						@update:model-value="onMainTabSelect"
					/>
				</div>
			</div>
			<div :class="$style.panelAreaContainer">
				<AgentBuilderTabPanel v-if="activeMainTab === 'agent'" data-testid="agent-tab-content">
					<template v-if="!isTriggerRedesignEnabled">
						<AgentInfoPanel
							ref="agentInfoPanel"
							:config="localConfig"
							:disabled="childrenDisabled"
							:project-id="projectId"
							@update:config="(changes, meta) => emit('update:config', changes, meta)"
							@draft:config="emit('draft:config')"
						/>

						<AgentPanel
							v-if="!isCapabilitiesSubSectionsEnabled"
							:header="i18n.baseText('agents.builder.skills.title')"
							:description="i18n.baseText('agents.builder.skills.description')"
							data-testid="agent-skills-panel"
						>
							<AgentSkillsSection
								:skills="appliedSkills"
								:disabled="childrenDisabled"
								:show-label="false"
								:validation-issues="configValidationIssues ?? []"
								:outdated-skill-ids="agent?.outdatedSkillIds ?? []"
								:tools="localConfig?.tools ?? []"
								row-variant="chipRow"
								@open-skill="emit('open-skill', $event)"
								@add-skill="emit('add-skill')"
								@remove-skill="emit('remove-skill', $event)"
							/>
						</AgentPanel>
					</template>

					<AgentPanel
						:header="i18n.baseText('agents.builder.triggers.title')"
						:description="i18n.baseText('agents.builder.triggers.description')"
						data-testid="agent-triggers-panel"
					>
						<template v-if="!isTriggerRedesignEnabled" #header-actions>
							<AgentTestButton
								:disabled-reason="props.previewDisabledReason"
								icon-only
								:is-runnable="props.agent?.isRunnable === true"
								:is-preview-open="false"
								:validation-issues="props.configValidationIssues ?? []"
								:variant="props.artifactMode ? 'outline' : 'solid'"
								:schedules="scheduleTestTargets.schedules"
								:schedules-disabled="childrenDisabled || scheduleTestTargets.removing"
								test-id="agent-triggers-preview-chat-button"
								@open-preview="emit('open-preview', 'icon')"
								@test-schedule="emit('preview-task', $event)"
								@close-preview="emit('close-preview')"
							/>
						</template>
						<AgentTriggersSection
							:preview-disabled-reason="props.previewDisabledReason"
							ref="agentTriggersSection"
							:key="`${projectId}:${agentId}`"
							:connected-triggers="connectedTriggers"
							:disabled="childrenDisabled"
							:agent-id="agentId"
							:agent-name="localConfig?.name"
							:project-id="projectId"
							:is-published="Boolean(agent?.activeVersionId)"
							:active-version-id="agent?.activeVersionId ?? null"
							:publish-ready="props.publishReady"
							:is-runnable="props.agent?.isRunnable === true"
							:validation-issues="triggersValidationIssues"
							:simple-channel-setup="artifactMode"
							:agent-unsaved="agentUnsaved"
							:ensure-agent-persisted="ensureAgentPersisted"
							:saved-description="savedDescription"
							:save-description="saveDescription"
							:task-refs="localConfig?.tasks ?? []"
							:reload-key="tasksReloadKey"
							@update:connected-triggers="emit('update:connected-triggers', $event)"
							@trigger-added="emit('trigger-added', $event)"
							@trigger-removed="emit('trigger-removed', $event)"
							@agent-changed="emit('agent-changed')"
							@publish-agent="emit('publish-agent')"
							@toggle-task="emit('toggle-task', $event)"
							@tasks-changed="onTasksChanged"
							@preview-task="emit('preview-task', $event)"
							@update:test-targets="scheduleRemoving = $event.removing"
							@vue:unmounted="onTriggersSectionUnmounted"
						/>
					</AgentPanel>

					<template v-if="isTriggerRedesignEnabled">
						<AgentInfoPanel
							ref="agentInfoPanel"
							:config="localConfig"
							:disabled="childrenDisabled"
							:project-id="projectId"
							@update:config="(changes, meta) => emit('update:config', changes, meta)"
							@draft:config="emit('draft:config')"
						/>

						<AgentPanel
							v-if="!isCapabilitiesSubSectionsEnabled"
							:header="i18n.baseText('agents.builder.skills.title')"
							:description="i18n.baseText('agents.builder.skills.description')"
							data-testid="agent-skills-panel"
						>
							<AgentSkillsSection
								:skills="appliedSkills"
								:disabled="childrenDisabled"
								:show-label="false"
								:validation-issues="configValidationIssues ?? []"
								:outdated-skill-ids="agent?.outdatedSkillIds ?? []"
								:tools="localConfig?.tools ?? []"
								row-variant="chipRow"
								@open-skill="emit('open-skill', $event)"
								@add-skill="emit('add-skill')"
								@remove-skill="emit('remove-skill', $event)"
							/>
						</AgentPanel>
					</template>

					<AgentPanel
						:header="i18n.baseText('agents.builder.capabilities.title')"
						:description="i18n.baseText('agents.builder.capabilities.description')"
						:header-visibility="isCapabilitiesSubSectionsEnabled ? 'visually-hidden' : 'visible'"
						data-testid="agent-capabilities-panel"
					>
						<AgentCapabilitiesSection
							supports-activation
							:config="localConfig"
							:tools="localConfig?.tools ?? []"
							:custom-tools="agent?.tools ?? {}"
							:skills="appliedSkills"
							:outdated-skill-ids="agent?.outdatedSkillIds ?? []"
							:disabled="childrenDisabled"
							:project-id="projectId"
							:agent-id="agentId"
							:is-published="Boolean(agent?.activeVersionId)"
							:validation-issues="configValidationIssues ?? []"
							:agent-unsaved="agentUnsaved"
							:sections="
								isCapabilitiesSubSectionsEnabled
									? ['tools', 'subAgents', 'skills', 'tasks']
									: ['tools', 'subAgents', 'tasks']
							"
							:row-variant="isCapabilitiesSubSectionsEnabled ? 'subSection' : 'chipRow'"
							@open-tool="emit('open-tool', $event)"
							@open-skill="emit('open-skill', $event)"
							@add-skill="emit('add-skill')"
							@remove-skill="emit('remove-skill', $event)"
							@add-tool="emit('add-tool', $event)"
							@update:config="emit('update:config', $event)"
							@remove-tool="emit('remove-tool', $event)"
						/>
					</AgentPanel>

					<AgentPanel
						:header="i18n.baseText('agents.builder.guardrails.title')"
						header-visibility="visually-hidden"
						data-testid="agent-guardrails-panel"
					>
						<AgentGuardrailsSection
							:config="localConfig"
							:tools="localConfig?.tools ?? []"
							:project-id="projectId"
							:agent-id="agentId"
							:disabled="childrenDisabled"
							:validation-issues="configValidationIssues ?? []"
							:tool-guardrails-enabled="approvalDestinationsEnabled"
							:approval-context="approvalDestinationsEnabled ? guardrailApprovalContext : undefined"
							@update:config="emit('update:config', $event)"
							@update:budget-config="emit('update:budget-config', $event)"
						>
							<template v-if="approvalDestinationsEnabled" #approval>
								<AgentHitlPanel
									:agent-id="agentId"
									:agent-unsaved="agentUnsaved"
									:is-published="Boolean(agent?.activeVersionId)"
									:ensure-agent-persisted="ensureAgentPersisted"
									:config="localConfig"
									:custom-tools="agent?.tools"
									:project-id="projectId"
									:disabled="childrenDisabled"
									@agent-changed="emit('agent-changed')"
									@update:config="emit('update:config', $event)"
								/>
							</template>
						</AgentGuardrailsSection>
					</AgentPanel>

					<AgentMemoryPanel
						v-if="canEditAgent"
						:config="localConfig"
						:disabled="childrenDisabled"
						data-testid="agent-memory-panel"
						@update:config="emit('update:config', $event)"
					/>
				</AgentBuilderTabPanel>

				<AgentBuilderTabPanel
					v-else-if="activeMainTab === 'knowledge'"
					data-testid="agent-knowledge-tab-content"
				>
					<AgentKnowledgeStorageNotice
						v-if="(knowledgeBaseEnabled || showCollectionsPanel) && !isMemoryViewAll"
						v-bind="knowledgeStorage"
						:files-only="!isCollectionsEnabled"
					/>
					<AgentPanel
						v-if="knowledgeBaseEnabled && !isMemoryViewAll"
						:header="i18n.baseText('agents.builder.files.title')"
						:description="i18n.baseText('agents.builder.files.titleTooltip')"
					>
						<template #header-actions>
							<N8nText color="text-light" data-testid="agent-files-used">
								{{ formatStorageSize(knowledgeStorage.ownBytes) }}
							</N8nText>
						</template>
						<AgentFilesPanel
							:agent-id="agentId"
							:files="agentFiles"
							:load-file-content="loadAgentFileContent"
							:disabled="childrenDisabled"
							:loading="agentFilesLoading"
							:uploading="agentFilesUploading"
							:upload-disabled-reason="storageAddDisabledReason"
							:deleting-file-id="deletingAgentFileId"
							data-testid="agent-files-card"
							@upload-files="emit('upload-files', $event)"
							@delete-file="(file) => emit('delete-file', file)"
						/>
					</AgentPanel>
					<AgentKnowledgeCollectionsPanel
						v-if="showCollectionsPanel"
						:project-id="projectId"
						:agent-id="agentId"
						:agent-name="localConfig?.name"
						:collections="agentCollections"
						:loading="agentCollectionsLoading"
						:disabled="childrenDisabled"
						:add-disabled-reason="storageAddDisabledReason"
						:available-bytes="knowledgeStorage.availableBytes"
						:limit-bytes="knowledgeStorage.limitBytes"
						:used-bytes="knowledgeStorage.collectionsBytes"
						@set-membership="
							(collectionId, added) => emit('set-collection-membership', collectionId, added)
						"
						@reload="emit('reload-collections')"
					/>
					<AgentMemoryEntriesPanel
						v-if="!agentUnsaved"
						v-model:show-all="isMemoryViewAll"
						:project-id="projectId"
						:agent-id="agentId"
						:disabled="childrenDisabled"
					/>
					<AgentPanel
						v-if="!isMemoryViewAll"
						:header="i18n.baseText('agents.builder.knowledge.advanced.title')"
					>
						<template #header="{ headerId }">
							<button
								:id="headerId"
								type="button"
								:class="$style.advancedTrigger"
								:aria-expanded="isKnowledgeAdvancedExpanded"
								data-testid="agent-knowledge-advanced-trigger"
								@click="isKnowledgeAdvancedExpanded = !isKnowledgeAdvancedExpanded"
							>
								<N8nText tag="span" bold data-testid="agent-knowledge-tab-content-advanced">
									{{ i18n.baseText('agents.builder.knowledge.advanced.title') }}
								</N8nText>
								<N8nIcon
									:icon="isKnowledgeAdvancedExpanded ? 'chevron-up' : 'chevron-down'"
									size="medium"
									color="text-light"
									aria-hidden="true"
									data-testid="agent-knowledge-advanced-chevron"
								/>
							</button>
						</template>
						<div
							v-if="isKnowledgeAdvancedExpanded"
							:class="$style.advancedContent"
							data-testid="agent-knowledge-advanced-content"
						>
							<AgentVectorStoresPanel
								:vector-stores="localConfig?.vectorStores ?? []"
								:disabled="childrenDisabled"
								data-testid="agent-vector-stores-card"
								@connect="emit('add-vector-store')"
								@edit="emit('edit-vector-store', $event)"
								@remove="emit('remove-vector-store', $event)"
							/>
						</div>
					</AgentPanel>
				</AgentBuilderTabPanel>

				<AgentBuilderTabPanel
					v-else-if="activeMainTab === 'sessions'"
					data-testid="agent-sessions-tab-content"
				>
					<AgentSessionsListView
						:embedded="true"
						:project-id="projectId"
						:agent-id="agentId"
						:manage-store-lifecycle="false"
						data-testid="agent-executions-panel"
					/>
				</AgentBuilderTabPanel>

				<AgentBuilderTabPanel
					v-else-if="activeMainTab === 'improve'"
					data-testid="agent-improve-tab-content"
				>
					<AgentImproveSection
						:project-id="projectId"
						:agent-id="agentId"
						:config="localConfig"
						:can-run="canExecuteAgent ?? false"
						:can-edit="canEditAgent"
						:embedded="artifactMode"
						@update:config="emit('update:config', $event)"
					/>
				</AgentBuilderTabPanel>

				<AgentBuilderTabPanel
					v-else-if="activeMainTab === 'settings'"
					data-testid="agent-settings-tab-content"
				>
					<div :class="$style.settingsCards">
						<AgentSubAgentsPanel
							:config="localConfig"
							:disabled="childrenDisabled"
							:project-id="projectId"
							:agent-id="agentId"
							@update:config="emit('update:config', $event)"
						/>
						<N8nItemGroup
							v-if="isMcpAvailable || isTraceCollectionAvailable"
							data-testid="agent-settings-card"
						>
							<AgentMcpPanel
								v-if="isMcpAvailable"
								:available-in-mcp="agentAvailableInMcp ?? false"
								:disabled="childrenDisabled"
								data-testid="agent-mcp-panel"
								@toggle-mcp-access="emit('toggle-mcp-access', $event)"
							/>
							<AgentTraceCollectionPanel
								v-if="isTraceCollectionAvailable"
								:project-id="projectId"
								:agent-id="agentId"
								:collect-traces="agent?.collectTraces ?? false"
								:disabled="childrenDisabled"
								data-testid="agent-trace-collection-card"
								@update:collect-traces="emit('update:collect-traces', $event)"
							/>
						</N8nItemGroup>
						<AgentImproveSettingsPanel
							v-if="isImproveEnabled"
							:project-id="projectId"
							:agent-id="agentId"
							:disabled="childrenDisabled"
							:demo="isImproveDemo"
						/>
						<AgentAdvancedPanel
							:config="localConfig"
							:disabled="childrenDisabled"
							:project-id="projectId"
							@update:config="emit('update:config', $event)"
						/>
					</div>
				</AgentBuilderTabPanel>

				<AgentBuilderTabPanel
					v-else-if="activeMainTab === 'evals'"
					data-testid="agent-evals-tab-content"
				>
					<AgentEvalsSection
						:project-id="projectId"
						:agent-id="agentId"
						:agent-unsaved="agentUnsaved"
						:disabled="childrenDisabled"
						:can-run="canExecuteAgent"
						:generating="generatingEvalCases"
						@generate="emit('generate-eval-cases')"
					/>
				</AgentBuilderTabPanel>
			</div>
		</div>
	</section>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/_focus.scss' as focus;
@use '@n8n/design-system/css/mixins/mixins' as scrollbar-mixins;

.advancedTrigger {
	display: flex;
	align-items: center;
	justify-content: space-between;
	border: 1px solid transparent;
	margin: calc(var(--spacing--2xs) * -1);
	padding: 0 var(--spacing--2xs);
	height: var(--height--lg);
	outline: none;
	background: transparent;
	color: inherit;
	cursor: pointer;
	text-align: left;
	border-radius: var(--radius--lg);

	&:hover {
		background-color: var(--background--hover);
	}

	&:focus-visible {
		background-color: var(--background--hover);
		@include focus.focus-ring-with-border;
	}
}

.advancedContent {
	display: flex;
	flex-direction: column;
	width: 100%;
}

.embeddedAiBuilding {
	--agent-panel-header-opacity: 0.5;
	--agent-row-label-opacity: 0.5;
}

.editorColumn {
	display: flex;
	flex-direction: column;
	background-color: light-dark(var(--background--surface), var(--background));
	min-height: 0;
	min-width: 0;
	container: agent-editor / inline-size;
}

.panelArea {
	--agent-builder-content-max-width: 56rem;
	--agent-builder-content-padding-inline: var(--spacing--2xl);

	position: relative;
	flex: 1;
	min-height: 0;
	display: flex;
	flex-direction: column;
	overflow-x: hidden;
	overflow-y: auto;
	scrollbar-gutter: stable;
	@include scrollbar-mixins.hoverable-scroll-bar;
}

// A container query does not resolve a custom property.
// 40rem is two 16rem steps plus one 8rem step.
@container agent-editor (max-width: 40rem) {
	.panelArea {
		--agent-builder-content-padding-inline: var(--spacing--sm);
	}
}

.preventScroll {
	overflow: hidden;
}

.panelAreaContainer {
	position: relative;
	display: flex;
	flex-direction: column;
	flex: 1;
	min-height: 0;
	box-sizing: border-box;
	max-width: var(--agent-builder-content-max-width);
	width: 100%;
	padding: var(--spacing--lg) var(--agent-builder-content-padding-inline);
	margin: 0 auto;
}

.settingsCards {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
	width: 100%;
}

.identityHeaderRow {
	flex-shrink: 0;
	display: flex;
	align-items: center;
	width: 100%;
}

.identityHeader {
	display: flex;
	align-items: center;
	gap: var(--spacing--sm);
	flex-wrap: wrap;
	box-sizing: border-box;
	width: 100%;
	max-width: var(--agent-builder-content-max-width);
	margin: 0 auto;
	padding: var(--spacing--2xl) var(--agent-builder-content-padding-inline) var(--spacing--xl);
}

.identityContent {
	flex-basis: var(--spacing--5xl);
}

.identityActions {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: var(--spacing--sm);
	margin-inline-start: auto;
}

.tabsRow {
	flex-shrink: 0;
	display: flex;
	align-items: center;
	width: 100%;
}

.tabsRule {
	box-sizing: border-box;
	width: 100%;
	max-width: var(--agent-builder-content-max-width);
	margin: 0 auto;
	padding: 0 var(--agent-builder-content-padding-inline);
}

.mainTabs {
	width: 100%;
}
</style>
