<script setup lang="ts">
import { computed, provide, ref, watch } from 'vue';
import { AGENT_PANEL_FRAMELESS_KEY } from './agentBuilderInjectionKeys';
import { useAgentsN8nChatVariantC } from '../composables/useAgentsN8nChatVariantC';
import { missingRequiredFieldIssues } from '../utils/validationIssues';
import {
	N8nButton,
	N8nCard,
	N8nIcon,
	N8nMarkdownEditor,
	N8nTabs,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import type {
	AgentConfigValidationIssue,
	AgentFileDto,
	KnowledgeFileContentDto,
} from '@n8n/api-types';

import { useTestButtonPrimaryColorExperiment } from '@/experiments/testButtonPrimaryColor/useTestButtonPrimaryColorExperiment';
import type { AgentBuilderMainTab } from '../composables/useAgentBuilderMainTabs';
import { useAgentTelemetry } from '../composables/useAgentTelemetry';
import { useAgentTriggerRedesignFlag } from '../composables/useAgentTriggerRedesignFlag';
import { useAgentCapabilitiesSubSectionsFlag } from '../composables/useAgentCapabilitiesSubSectionsFlag';
import type { SetupTask, SetupTaskId } from './AgentSetupTasks/agentSetupTasks.registry';
import type {
	AgentJsonConfig,
	AgentJsonVectorStoreConfig,
	AgentResource,
	AgentSkill,
} from '../types';
import type { ToolOpenTarget, ToolPickerMode } from './AgentCapabilitiesSection.types';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUIStore } from '@/app/stores/ui.store';
import { CREDENTIAL_EDIT_MODAL_KEY } from '@/features/credentials/credentials.constants';
import { useIsCollectionsEnabled } from '@/features/shared/knowledge/useIsCollectionsEnabled';
import { useAgentApprovalDestinationsEnabled } from '@/features/agents/composables/useAgentApprovalDestinationsEnabled';
import { hitlConfigurationUpdates } from '../utils/hitlConfiguration';
import type { AgentHitlContext } from './agent-hitl.types';
import { useTypeAvailability } from '@n8n/frontend-module-type-availability-policies';
import AgentSessionsListView from '../views/AgentSessionsListView.vue';
import AgentAdvancedPanel from './AgentAdvancedPanel.vue';
import AgentHitlPanel from './AgentHitlPanel.vue';
import AgentCapabilitiesSection from './AgentCapabilitiesSection.vue';
import AgentTriggersSection from './AgentTriggersSection.vue';
import AgentWebSearchSection from './AgentWebSearchSection.vue';
import { provideAgentPersonalisation } from '../channels/agentPersonalisation';
import AgentIdentityHeader from './AgentIdentityHeader.vue';
import AgentInfoPanel from './AgentInfoPanel.vue';
import AgentFilesPanel from './AgentFilesPanel.vue';
import AgentKnowledgeCollectionsPanel from './AgentKnowledgeCollectionsPanel.vue';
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
import AgentTestButton from './AgentTestButton.vue';
import AgentModal from './modals/AgentModal.vue';
import AgentSetupTasks from './AgentSetupTasks/AgentSetupTasks.vue';
import AgentSkillsSection from './AgentSkillsSection.vue';
import type { KnowledgeFileSummary } from '@/features/agents/utils/knowledgeFile';

const props = defineProps<{
	activeMainTab: AgentBuilderMainTab['value'];
	canvasMode?: boolean;
	canvasShell?: boolean;
	canvasSection?: string;
	mainTabOptions: AgentBuilderMainTab[];
	localConfig: AgentJsonConfig | null;
	agent: AgentResource | null;
	projectId: string;
	agentId: string;
	agentFiles: AgentFileDto[];
	agentFilesLoading: boolean;
	agentFilesUploading: boolean;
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
	tasks?: Array<SetupTask<SetupTaskId>>;
	artifactMode?: boolean;
	chatFirst?: boolean;
	isPreviewOpen?: boolean;
	hidePreviewButton?: boolean;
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

const visibleTab = computed(() =>
	props.canvasMode
		? props.canvasSection === 'settings' ||
			props.canvasSection === 'model' ||
			props.canvasSection === 'sub-agents'
			? 'settings'
			: props.canvasSection === 'knowledge'
				? 'knowledge'
				: 'agent'
		: props.activeMainTab,
);
provide(
	AGENT_PANEL_FRAMELESS_KEY,
	computed(() => Boolean(props.canvasMode)),
);
function showSection(section: string) {
	return !props.canvasMode || props.canvasSection === section;
}
const sectionTitle = computed(() => {
	const titles: Record<string, string> = {
		instructions: i18n.baseText('agents.builder.visualization.instructions'),
		'provider-tools': i18n.baseText('agents.builder.visualization.tools'),
		settings: i18n.baseText('agents.builder.visualization.settings'),
		model: i18n.baseText('agents.builder.visualization.model'),
		knowledge: i18n.baseText('agents.builder.visualization.knowledge'),
		memory: i18n.baseText('agents.builder.visualization.memory'),
		invocation: i18n.baseText('agents.builder.visualization.invocation'),
		'sub-agents': i18n.baseText('agents.builder.visualization.subAgents'),
		guardrails: i18n.baseText('agents.builder.visualization.guardrails'),
		approvals: i18n.baseText('agents.builder.visualization.approvals'),
	};
	return titles[props.canvasSection ?? ''] ?? '';
});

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
// Collections link to a saved agent, and the full memory list replaces the Knowledge cards.
const showCollectionsPanel = computed(
	() => isCollectionsEnabled.value && !props.agentUnsaved && !isMemoryViewAll.value,
);

watch(
	() => !!props.localConfig?.vectorStores?.length,
	(configured) => {
		if (configured) isKnowledgeAdvancedExpanded.value = true;
	},
	{ immediate: true },
);

const settingsStore = useSettingsStore();
const uiStore = useUIStore();
const credentialModalOpen = computed(() =>
	Boolean(uiStore.modalsById[CREDENTIAL_EDIT_MODAL_KEY]?.open),
);
const CANVAS_DRAFT_SECTIONS = new Set([
	'instructions',
	'model',
	'settings',
	'provider-tools',
	'memory',
]);
const isCanvasDraftSection = computed(() =>
	Boolean(
		props.canvasMode && props.canvasSection && CANVAS_DRAFT_SECTIONS.has(props.canvasSection),
	),
);
const pendingModalUpdates = ref<Partial<AgentJsonConfig>>({});
const pendingMcpAccess = ref<boolean | undefined>(undefined);
const pendingCollectTraces = ref<boolean | undefined>(undefined);

watch(
	() => [props.canvasMode, props.canvasSection] as const,
	() => {
		pendingModalUpdates.value = {};
		pendingMcpAccess.value = undefined;
		pendingCollectTraces.value = undefined;
	},
);

const effectiveConfig = computed<AgentJsonConfig | null>(() => {
	if (!props.localConfig) return null;
	if (!isCanvasDraftSection.value || Object.keys(pendingModalUpdates.value).length === 0) {
		return props.localConfig;
	}
	return {
		...props.localConfig,
		...pendingModalUpdates.value,
	};
});

function onConfigUpdate(updates: Partial<AgentJsonConfig>, meta?: { source: 'auto' }) {
	if (isCanvasDraftSection.value) {
		if (meta?.source === 'auto') {
			emit('update:config', updates, meta);
			return;
		}
		pendingModalUpdates.value = {
			...pendingModalUpdates.value,
			...updates,
		};
		return;
	}
	emit('update:config', updates, meta);
}

function onToggleMcpAccess(enabled: boolean) {
	if (isCanvasDraftSection.value) {
		pendingMcpAccess.value = enabled;
		return;
	}
	emit('toggle-mcp-access', enabled);
}

function onUpdateCollectTraces(enabled: boolean) {
	if (isCanvasDraftSection.value) {
		pendingCollectTraces.value = enabled;
		return;
	}
	emit('update:collect-traces', enabled);
}

function saveCanvasModal() {
	if (Object.keys(pendingModalUpdates.value).length > 0) {
		emit('update:config', pendingModalUpdates.value);
	}
	if (
		pendingMcpAccess.value !== undefined &&
		pendingMcpAccess.value !== (props.agentAvailableInMcp ?? false)
	) {
		emit('toggle-mcp-access', pendingMcpAccess.value);
	}
	if (
		pendingCollectTraces.value !== undefined &&
		pendingCollectTraces.value !== (props.agent?.collectTraces ?? false)
	) {
		emit('update:collect-traces', pendingCollectTraces.value);
	}
	pendingModalUpdates.value = {};
	pendingMcpAccess.value = undefined;
	pendingCollectTraces.value = undefined;
	emit('close-section');
}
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
	'close-section': [];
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
	'delete-file': [file: AgentFileDto, options?: { confirmed: boolean }];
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
	'preview-task': [instructions: string];
	'agent-changed': [];
	'generate-eval-cases': [];
	'open-preview': [source: 'primary' | 'icon'];
	'close-preview': [];
	'publish-agent': [];
	'setup-task-action': [task: SetupTask];
}>();

const i18n = useI18n();
const agentTelemetry = useAgentTelemetry();
const testButtonPrimaryColorExperiment = useTestButtonPrimaryColorExperiment();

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

// AGENT-1437 scopes the treatment to the standalone agent page. The same
// component also renders inside the Assistant artifact builder, which must
// keep the existing outlined button.
const showPrimaryColorTestButton = computed(
	() => !props.artifactMode && testButtonPrimaryColorExperiment.isEnabled.value,
);
const isTriggerRedesignEnabled = useAgentTriggerRedesignFlag();
const isCapabilitiesSubSectionsEnabled = useAgentCapabilitiesSubSectionsFlag();

const agentInfoPanel = ref<InstanceType<typeof AgentInfoPanel>>();
const agentTriggersSection = ref<InstanceType<typeof AgentTriggersSection>>();

function onMainTabSelect(tab: AgentBuilderMainTab['value']) {
	if (tab !== 'evals') {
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

function onModalInstructionsInput(instructions: string) {
	if (childrenDisabled.value) return;
	if (isCanvasDraftSection.value) {
		pendingModalUpdates.value = { ...pendingModalUpdates.value, instructions };
		return;
	}
	emit('draft:config');
	emit('update:config', { instructions });
}

defineExpose({ onSetupTaskAction });
</script>

<template>
	<component
		:is="canvasMode ? AgentModal : 'section'"
		v-bind="
			canvasMode
				? {
						open: Boolean(canvasSection),
						title: sectionTitle,
						showFooter: true,
						showCancel: true,
						cancelLabel:
							isCanvasDraftSection && !childrenDisabled
								? undefined
								: isCanvasDraftSection
									? i18n.baseText('generic.close')
									: i18n.baseText('generic.done'),
						bodyScrollable: canvasSection !== 'instructions',
						trapFocus: !credentialModalOpen,
						disableOutsidePointerEvents: !credentialModalOpen,
					}
				: {}
		"
		@update:open="!$event && emit('close-section')"
		:class="
			!canvasMode && [
				$style.editorColumn,
				{
					[$style.embeddedAiBuilding]: props.embeddedAiBuilding,
					[$style.chatFirst]: props.chatFirst,
				},
			]
		"
		:aria-label="canvasMode ? sectionTitle : i18n.baseText('agents.builder.editorColumn.ariaLabel')"
		data-testid="agent-builder-editor-column"
	>
		<N8nMarkdownEditor
			v-if="canvasMode && canvasSection === 'instructions'"
			:model-value="effectiveConfig?.instructions ?? ''"
			:readonly="childrenDisabled"
			:show-toolbar="childrenDisabled ? 'never' : 'always'"
			:editor-props="{ attributes: { 'aria-label': sectionTitle } }"
			:placeholder="i18n.baseText('agents.builder.agent.instructions.placeholder')"
			variant="ghost"
			:container-class="$style.instructionsModalEditor"
			max-height="min(60dvh, calc(var(--height--5xl) * 5))"
			data-testid="agent-instructions-modal-editor"
			@update:model-value="onModalInstructionsInput"
		/>
		<div
			v-else
			:class="[
				$style.panelArea,
				{ [$style.preventScroll]: props.preventScroll, [$style.canvasPanel]: canvasMode },
			]"
		>
			<div
				v-if="!canvasMode && !canvasShell"
				:class="$style.identityHeaderRow"
				data-testid="agent-builder-identity-header"
			>
				<div :class="$style.identityHeader">
					<AgentIdentityHeader
						:class="$style.identityContent"
						:config="localConfig"
						:disabled="childrenDisabled"
						@update:config="emit('update:config', $event)"
					/>
					<div :class="$style.identityActions" data-testid="agent-identity-actions">
						<AgentSetupTasks
							v-if="tasks && tasks.length > 0"
							:agent-id="agentId"
							:tasks="tasks"
							@action="emit('setup-task-action', $event)"
						/>
						<AgentTestButton
							v-if="!props.hidePreviewButton && !isTriggerRedesignEnabled"
							:disabled-reason="props.previewDisabledReason"
							:is-runnable="props.agent?.isRunnable === true"
							:is-preview-open="props.isPreviewOpen"
							:validation-issues="props.configValidationIssues ?? []"
							:variant="showPrimaryColorTestButton ? 'solid' : 'outline'"
							test-id="agent-header-preview-btn"
							@open-preview="emit('open-preview', 'primary')"
							@close-preview="emit('close-preview')"
						/>
					</div>
				</div>
			</div>
			<div v-if="!canvasMode && !canvasShell" :class="$style.tabsRow" data-testid="agent-tabs-row">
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
				<AgentBuilderTabPanel v-if="visibleTab === 'agent'" data-testid="agent-tab-content">
					<template v-if="!isTriggerRedesignEnabled">
						<AgentInfoPanel
							v-if="showSection('instructions')"
							ref="agentInfoPanel"
							:show-model="!canvasMode"
							:immediate-updates="canvasMode"
							:config="localConfig"
							:disabled="childrenDisabled"
							:project-id="projectId"
							@update:config="(changes, meta) => emit('update:config', changes, meta)"
							@draft:config="emit('draft:config')"
						/>

						<AgentPanel
							v-if="!isCapabilitiesSubSectionsEnabled && showSection('skills')"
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
						v-if="showSection('invocation')"
						:header="i18n.baseText('agents.builder.triggers.title')"
						:description="i18n.baseText('agents.builder.triggers.description')"
						:hide-header="canvasMode"
						data-testid="agent-triggers-panel"
					>
						<template v-if="!canvasMode" #header-actions>
							<AgentTestButton
								:disabled-reason="props.previewDisabledReason"
								:icon-only="!isTriggerRedesignEnabled"
								:is-runnable="props.agent?.isRunnable === true"
								:is-preview-open="isTriggerRedesignEnabled && props.isPreviewOpen"
								:validation-issues="props.configValidationIssues ?? []"
								test-id="agent-triggers-preview-chat-button"
								@open-preview="emit('open-preview', 'icon')"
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
							@tasks-changed="emit('tasks-changed')"
							@preview-task="emit('preview-task', $event)"
						/>
					</AgentPanel>

					<template v-if="isTriggerRedesignEnabled">
						<AgentInfoPanel
							v-if="showSection('instructions')"
							ref="agentInfoPanel"
							:show-model="!canvasMode"
							:immediate-updates="canvasMode"
							:config="localConfig"
							:disabled="childrenDisabled"
							:project-id="projectId"
							@update:config="(changes, meta) => emit('update:config', changes, meta)"
							@draft:config="emit('draft:config')"
						/>

						<AgentPanel
							v-if="!isCapabilitiesSubSectionsEnabled && showSection('skills')"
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
						v-if="showSection('tools')"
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

					<AgentWebSearchSection
						v-if="canvasMode && showSection('provider-tools')"
						:config="effectiveConfig"
						:disabled="childrenDisabled"
						:project-id="projectId"
						@update:config="onConfigUpdate"
					/>

					<AgentPanel
						v-if="showSection('guardrails')"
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
							<template v-if="approvalDestinationsEnabled && !canvasMode" #approval>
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

					<AgentHitlPanel
						v-if="canvasMode && showSection('approvals') && approvalDestinationsEnabled"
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

					<AgentMemoryPanel
						v-if="(canEditAgent || canvasMode) && showSection('memory')"
						:config="effectiveConfig"
						:disabled="childrenDisabled"
						:hide-header="canvasMode"
						data-testid="agent-memory-panel"
						@update:config="onConfigUpdate"
					/>
				</AgentBuilderTabPanel>

				<AgentBuilderTabPanel
					v-else-if="visibleTab === 'knowledge'"
					data-testid="agent-knowledge-tab-content"
				>
					<AgentPanel
						v-if="knowledgeBaseEnabled && !isMemoryViewAll"
						:header="i18n.baseText('agents.builder.files.title')"
						:description="i18n.baseText('agents.builder.files.titleTooltip')"
					>
						<AgentFilesPanel
							:agent-id="agentId"
							:files="agentFiles"
							:load-file-content="loadAgentFileContent"
							:disabled="childrenDisabled"
							:loading="agentFilesLoading"
							:uploading="agentFilesUploading"
							:deleting-file-id="deletingAgentFileId"
							data-testid="agent-files-card"
							@upload-files="emit('upload-files', $event)"
							@delete-file="(file, options) => emit('delete-file', file, options)"
						/>
					</AgentPanel>
					<AgentKnowledgeCollectionsPanel
						v-if="showCollectionsPanel"
						:project-id="projectId"
						:agent-id="agentId"
						:agent-name="localConfig?.name"
						:disabled="childrenDisabled"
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
					v-else-if="visibleTab === 'sessions'"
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
					v-else-if="visibleTab === 'settings'"
					data-testid="agent-settings-tab-content"
				>
					<div :class="$style.settingsCards">
						<AgentInfoPanel
							v-if="canvasMode && !showSection('sub-agents')"
							:config="effectiveConfig"
							:project-id="projectId"
							:disabled="childrenDisabled"
							:show-instructions="false"
							@update:config="(changes, meta) => onConfigUpdate(changes, meta)"
						/>
						<AgentSubAgentsPanel
							v-if="showSection('settings') || showSection('sub-agents')"
							:config="effectiveConfig"
							:disabled="childrenDisabled"
							:project-id="projectId"
							:agent-id="agentId"
							:hide-header="canvasMode && canvasSection === 'sub-agents'"
							@update:config="onConfigUpdate"
						/>
						<component
							:is="canvasMode ? 'div' : N8nCard"
							v-if="isMcpAvailable && showSection('settings')"
							:class="!canvasMode && $style.settingsCard"
							data-testid="agent-settings-card"
						>
							<AgentMcpPanel
								:available-in-mcp="pendingMcpAccess ?? agentAvailableInMcp ?? false"
								:disabled="childrenDisabled"
								data-testid="agent-mcp-panel"
								@toggle-mcp-access="onToggleMcpAccess"
							/>
						</component>
						<component
							:is="canvasMode ? 'div' : N8nCard"
							v-if="isTraceCollectionAvailable && showSection('settings')"
							:class="!canvasMode && $style.settingsCard"
							data-testid="agent-trace-collection-card"
						>
							<AgentTraceCollectionPanel
								:project-id="projectId"
								:agent-id="agentId"
								:collect-traces="pendingCollectTraces ?? agent?.collectTraces ?? false"
								:disabled="childrenDisabled"
								@update:collect-traces="onUpdateCollectTraces"
							/>
						</component>
						<AgentAdvancedPanel
							:immediate-updates="canvasMode"
							v-if="showSection('settings')"
							:config="effectiveConfig"
							:disabled="childrenDisabled"
							:project-id="projectId"
							@update:config="onConfigUpdate"
						/>
					</div>
				</AgentBuilderTabPanel>

				<AgentBuilderTabPanel
					v-else-if="visibleTab === 'evals'"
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
		<template v-if="canvasMode && isCanvasDraftSection && !childrenDisabled" #footerActions>
			<N8nButton
				variant="solid"
				size="medium"
				data-testid="agent-canvas-modal-save"
				@click="saveCanvasModal"
			>
				{{ i18n.baseText('generic.save') }}
			</N8nButton>
		</template>
	</component>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/_focus.scss' as focus;
@use '@n8n/design-system/css/mixins/mixins' as scrollbar-mixins;

.canvasPanel .panelAreaContainer {
	padding: 0;
}
.canvasPanel {
	overflow: visible;
}
.instructionsModalEditor {
	--n8n--markdown-editor--background-color: light-dark(
		var(--background--surface),
		var(--background--subtle)
	);
}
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
	overflow: auto;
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

.settingsCard.settingsCard {
	--card--padding: var(--spacing--sm);

	align-items: stretch;
	background-color: var(--background--surface);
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
}

.chatFirst .identityContent {
	flex-direction: column;
	text-align: center;
	gap: var(--spacing--xs);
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

.setupTasks {
	padding-inline: var(--agent-builder-content-padding-inline);
	padding-block-end: var(--spacing--lg);
	max-width: var(--agent-builder-content-max-width);
	margin: 0 auto;
	width: 100%;
}
</style>
