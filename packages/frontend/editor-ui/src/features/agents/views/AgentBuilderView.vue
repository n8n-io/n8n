<script setup lang="ts">
import { useAgentVisualizationActivity } from '@/features/agents/composables/useAgentVisualizationActivity';
import { useAgentApprovalDestinationsEnabled } from '@/features/agents/composables/useAgentApprovalDestinationsEnabled';
import { toToolIconSource } from '../utils/toolIconSource';
import AgentVisualization from '../components/AgentVisualization.vue';
import type { AgentVisualizationNode } from '../components/AgentVisualization.types';
import AgentInfoPanel from '../components/AgentInfoPanel.vue';
import AgentChannelModal, { type ChannelView } from '../components/AgentChannelModal.vue';
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import AgentApprovalDestinationMenu from '../components/AgentApprovalDestinationMenu.vue';
import AgentHitlConfigurationModal from '../components/AgentHitlConfigurationModal.vue';
import type { AgentHitlContext } from '../components/agent-hitl.types';
import type { ApprovalDestination } from '../utils/approvalDestination';
import { hitlConfigurationUpdates, updateReviewRoute } from '../utils/hitlConfiguration';
import { buildAgentVisualization } from '../components/agentVisualization';
import { hasAgentUnpublishedChanges } from '../utils/agentPublication';
import AgentFolderDialog, { type AgentFolderAction } from '../components/AgentFolderDialog.vue';
import { useAgentPromptInspiration } from '../composables/useAgentPromptInspiration';
import { useAgentSetupHeaderExperiment } from '@/experiments/agentSetupHeader/useAgentSetupHeaderExperiment';
import { useAgentBuilderFullWidthAiPanelExperiment } from '@/experiments/agentBuilderFullWidthAiPanel/useAgentBuilderFullWidthAiPanelExperiment';
import { useAgentBuilderExperimentStore } from '@/experiments/agentBuilder/stores/agentBuilder.store';
import { useAgentsInvocationStepExperiment } from '@/experiments/agentsInvocationStep/useAgentsInvocationStepExperiment';
import {
	ref,
	computed,
	watch,
	nextTick,
	onBeforeUnmount,
	inject,
	provide,
	useTemplateRef,
} from 'vue';
import {
	StorageSerializers,
	useElementSize,
	useEventListener,
	useLocalStorage,
	useStorage,
} from '@vueuse/core';
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router';
import {
	N8nCanvasPill,
	N8nSegmentControl,
	N8nIcon,
	N8nIconButton,
	N8nResizeWrapper,
	N8nButton,
	N8nSpinner,
	type ActionDropdownItem,
	type ResizeData,
} from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import {
	N8N_CHAT_INTEGRATION_TYPE,
	addMissingAgentPersonalisation,
	type AgentFileDto,
	type AgentHitlConfiguration,
	type AgentTaskDto,
	isDraftIntegration,
	type AgentSkillAvailability,
	type InstanceAiHandoffContext,
	type PushMessage,
	type PushPayload,
} from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { TELEMETRY_EVENT, type InferTelemetryProps } from '@n8n/telemetry';
import { ResponseError } from '@n8n/rest-api-client';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useAgentProjectBreadcrumb } from '@/features/agents/composables/useAgentProjectBreadcrumb';
import { useAgentAttentionFlags } from '@/features/agents/composables/useAgentAttentionFlags';
import { useDeviceSupport } from '@n8n/composables/useDeviceSupport';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { usePushConnectionStore } from '@/app/stores/pushConnection.store';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { useKeybindings } from '@/app/composables/useKeybindings';
import KeyboardShortcutTooltip from '@/app/components/KeyboardShortcutTooltip.vue';
import { MODAL_CONFIRM } from '@/app/constants';
import { AGENT_EXTERNAL_UPDATE_NOTICE_DURATION, TIME } from '@/app/constants/durations';
import { copyAgentConfig } from '../utils/agentSectionEditor.utils';
import { buildAgentTestHref } from '../utils/agentTestUrl';
import {
	getAgent,
	getAgentTasks,
	createAgent,
	moveAgent,
	createAgentTask,
	deleteAgent,
	deleteAgentTask,
	disconnectIntegration,
	updateAgentSkill,
} from '../composables/useAgentApi';
import { useAgentKnowledge } from '../composables/useAgentKnowledge';
import { useAgentIntegrationsCatalog } from '../composables/useAgentIntegrationsCatalog';
import { useN8nChatChannel } from '../channels/n8nChat/useN8nChatChannel';
import type {
	AgentResource,
	AgentCreationResource,
	AgentContinueLoadedEvent,
	AgentSendToAssistantEvent,
	AgentJsonConfig,
	AgentJsonVectorStoreConfig,
	AgentSkill,
} from '../types';
import { useAgentBuilderTelemetry } from '../composables/useAgentBuilderTelemetry';
import { useAgentTestScenariosExperiment } from '@/experiments/agentTestScenarios/useAgentTestScenariosExperiment';
import { useAgentsN8nChatFlag } from '../composables/useAgentsN8nChatFlag';
import { useAgentsN8nChatVariantC } from '../composables/useAgentsN8nChatVariantC';
import { useAgentTelemetry } from '../composables/useAgentTelemetry';
import { useAgentArchive } from '../composables/useAgentArchive';
import { useAgentConfirmationModal } from '../composables/useAgentConfirmationModal';
import { useAgentConfig } from '../composables/useAgentConfig';
import { useAgentConfigValidation } from '../composables/useAgentConfigValidation';
import { useAgentPermissions } from '../composables/useAgentPermissions';
import { useAgentSessionsStore } from '../agentSessions.store';
import { useAgentEvalsStore } from '../agentEvals.store';
import { useAgentBuilderSession } from '../composables/useAgentBuilderSession';
import type { AgentExecutionThread } from '../composables/useAgentThreadsApi';
import {
	useAgentConfigAutosave,
	isPersistedSave,
	type AutosaveResult,
} from '../composables/useAgentConfigAutosave';
import { useAgentBuilderMainTabs } from '../composables/useAgentBuilderMainTabs';
import { useProjectAgentsList } from '../composables/useProjectAgentsList';
import { useAgentCapabilitiesActions } from '../composables/useAgentCapabilitiesActions';
import { useAgentSetupTasks } from '../components/AgentSetupTasks/useAgentSetupTasks';
import {
	removeProjectAgentFromListCache,
	upsertProjectAgentsListCache,
} from '../composables/useProjectAgentsList';
import type { AgentTestHandoffParams } from '@/features/ai/instanceAi/composables/useInstanceAiAgentTestHandoff';
import {
	AGENT_BUILDER_VIEW,
	AGENT_MIN_PANEL_WIDTH,
	AGENT_MAX_PANEL_WIDTH,
	AGENT_DEFAULT_PANEL_WIDTH,
	AGENT_DEFAULT_PANEL_WIDTH_RATIO,
	AGENT_PREVIEW_VIEW,
	AGENT_SESSION_DETAIL_VIEW,
	AGENT_JSON_IMPORT_MODAL_KEY,
	AGENT_DESCRIPTION_MODAL_KEY,
	AGENT_UNPUBLISHED_WORKFLOWS_MODAL_KEY,
	AGENT_VECTOR_STORES_MODAL_KEY,
	AGENT_TASK_MODAL_KEY,
	AGENT_SUB_AGENTS_MODAL_KEY,
	ASSISTANT_THREAD_PARAM,
	CONTINUE_SESSION_ID_PARAM,
	NEW_SESSION_PARAM,
	OPEN_PREVIEW_PARAM,
	PENDING_AGENT_ID_STATE,
	PENDING_AGENT_STARTER_STATE,
	PENDING_ASSISTANT_HANDOFF_STATE,
} from '../constants';
import { unsavedAgentIds } from '../composables/useCreateAgent';
import { getDebounceTime } from '@n8n/composables/useDebounce';
import { isRecord } from '@n8n/utils/is-record';
import {
	agentsEventBus,
	type AgentUpdatedEvent,
	type AgentCredentialHelpRequest,
	type AgentWorkflowPublishHelpRequest,
} from '../agents.eventBus';
import { AGENTS_MODALS } from '../modals';
import {
	AGENT_TEMPLATES,
	AGENT_TEMPLATE_SUGGESTIONS_VERSION,
	applyAgentTemplate,
	isAgentConfigBlank,
	isAgentStarter,
	type AgentStarter,
	type AgentTemplate,
} from '../agentTemplates';
import {
	AGENT_CONFIG_WRITE_KEY,
	AGENT_BUILDER_STANDALONE_KEY,
	AGENT_SESSION_ASSISTANT_KEY,
	OPEN_AGENT_PREVIEW_KEY,
	type AgentConfigWrite,
} from '../components/agentBuilderInjectionKeys';
import AgentBuilderChatMode from '../components/AgentBuilderChatMode.vue';
import AgentBuilderChatDisclaimer from '../components/AgentBuilderChatDisclaimer.vue';
import {
	useAgentBuilderLayout,
	AGENT_CONFIG_MIN_WIDTH,
	type AgentBuilderLayout,
} from '../composables/useAgentBuilderLayout';
import AgentBuilderHeader from '../components/AgentBuilderHeader.vue';
import AgentCollaborationBanner from '../components/AgentCollaborationBanner.vue';
import AgentBuilderEditorColumn from '../components/AgentBuilderEditorColumn.vue';
import AgentBuilderIntro from '../components/AgentBuilderIntro.vue';
import AgentAssistantPanelEmptyState from '@/experiments/agentBuilderFullWidthAiPanel/components/AgentAssistantPanelEmptyState.vue';
import type { SetupTask } from '../components/AgentSetupTasks/agentSetupTasks.registry';
import AgentTestHeader from '../components/AgentTestHeader.vue';
import AgentTestChatPage from '../components/AgentTestChatPage.vue';
import AgentTestDock from '../components/AgentTestDock.vue';
import AgentHeldActionsTray from '../components/chatMode/AgentHeldActionsTray.vue';
import AgentTestChatSentStatus from '@/features/agents/components/chatMode/AgentTestChatSentStatus.vue';
import AgentRunHeldActionsModal from '../components/chatMode/AgentRunHeldActionsModal.vue';
import AgentTestRunEmptyState from '../components/chatMode/AgentTestRunEmptyState.vue';
import { extractHeldActions } from '../components/chatMode/heldActions';
import { useAgentHeldActions } from '../components/chatMode/useAgentHeldActions';
import { useAgentSafeTestingFlag } from '../composables/useAgentSafeTestingFlag';
import AgentVersionHistoryPanel from '../components/VersionHistory/AgentVersionHistoryPanel.vue';
import {
	buildInstanceAiAgentPreviewHandoffContext,
	stashPendingFirstMessage,
	buildInstanceAiCredentialHandoffContext,
	buildInstanceAiCredentialQuestion,
	type InstanceAiThreadLaunch,
	type PendingComposerDraft,
	type PendingFirstMessage,
} from '@/features/ai/instanceAi/composables/useInstanceAiHandoff';
import { USER_TYPED_MESSAGE } from '@/features/ai/instanceAi/prefills';
import {
	useInstanceAiAvailable,
	useInstanceAiReady,
} from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';
import { INSTANCE_AI_VIEW } from '@/features/ai/instanceAi/constants';
import InstanceAiChatPanel from '@/features/ai/instanceAi/embed/InstanceAiChatPanel.vue';
import type { persistPendingAgent } from '@/features/ai/instanceAi/instanceAi.memory.api';
import type { InstanceAiEmbedSubject } from '@/features/ai/instanceAi/embed/instanceAiEmbed.types';
import AgentBuildingIndicator from '@/features/ai/instanceAi/components/AgentBuildingIndicator.vue';
import { useMcp, useMCPStore } from '@n8n/frontend-module-mcp';
import { useAgentCollaborationStore } from '../stores/agentCollaboration.store';
import { useActivityDetection } from '@/app/composables/useActivityDetection';
import { buildAgentChangeRequestPrompt } from '../utils/agent-change-request';
import {
	buildAgentFixWithAssistantPrompt,
	buildPublishWorkflowPrompt,
} from '../utils/fix-with-assistant';
import { useFixWithAssistantCalloutDismissal } from '../composables/useFixWithAssistantCalloutDismissal';
import {
	increasedBudgetConfig,
	raisedBudgetCaps,
	type BudgetAmountField,
} from '../utils/budget-config';
import { hasBlockingIssues, unpublishedWorkflowTools } from '../utils/validationIssues';
import { resolveAgentValidationIssueMessageKey } from '../utils/agentValidationIssueMessages';
import { isNotFoundError } from '../utils/errors';

const props = withDefaults(
	defineProps<{
		artifactMode?: boolean;
		/** Independent layout choices for the standalone builder. */
		builderLayout?: AgentBuilderLayout;
		artifactProjectId?: string;
		artifactAgentId?: string;
		/** Preview session to restore when this agent opens as an Instance AI artifact. */
		artifactPreviewSessionId?: string;
		/** Controls the preview chat when the builder is inside Instance AI. */
		artifactPreviewOpen?: boolean;
		/** Render the test chat over the host Assistant column. */
		artifactPreviewChatTarget?: HTMLElement | null;
		/** True while the AI is actively building/mutating this agent in artifact mode — disables editing/publishing without hiding content. */
		artifactEditingLocked?: boolean;
		/** True when no agent row exists behind `artifactAgentId` yet — the builder
		 *  renders a local default config and creates the agent on the first edit. */
		artifactAgentPending?: boolean;
		/**
		 * Host-owned persistence for a pending artifact: creates (or adopts) the
		 * agent under the already-minted id AND durably binds it to the host's
		 * surface, resolving only once both are done. Supplied instead of the plain
		 * strict create, so the acknowledgement the builder acts on includes the
		 * binding — a reload can then never re-enter pending mode on an agent that
		 * already exists.
		 */
		artifactPersistAgent?: (
			request: Parameters<typeof persistPendingAgent>[2],
		) => Promise<AgentCreationResource>;
	}>(),
	{
		artifactMode: false,
		artifactProjectId: undefined,
		artifactAgentId: undefined,
		artifactPreviewSessionId: undefined,
		artifactPreviewOpen: undefined,
		artifactPreviewChatTarget: undefined,
		artifactEditingLocked: false,
		artifactAgentPending: false,
		artifactPersistAgent: undefined,
	},
);

const emit = defineEmits<{
	'preview-open-change': [open: boolean];
	/** The agent name was successfully saved. */
	'name-saved': [name: string];
	'assistant-handoff': [params: AgentTestHandoffParams];
}>();

const route = useRoute();
const router = useRouter();
const locale = useI18n();
const rootStore = useRootStore();
const pushConnectionStore = usePushConnectionStore();
const projectsStore = useProjectsStore();
const telemetry = useTelemetry();
// Variant C does not add Chat to new agents: the builder suggests it ("Chat · Suggested") instead.
const { isVariantC: isAgentsN8nChatVariantC } = useAgentsN8nChatVariantC();
const isN8nChatFlagOn = useAgentsN8nChatFlag();
const isAgentsN8nChatFlag = computed(() => isN8nChatFlagOn.value && !isAgentsN8nChatVariantC.value);
const { shouldShow: showTestScenariosEmptyState } = useAgentTestScenariosExperiment();
const { trackClickedTraceDetailsFromTestPanel } = useAgentTelemetry();
const instanceAiAvailable = useInstanceAiAvailable();
const instanceAiReady = useInstanceAiReady();
const sessionsStore = useAgentSessionsStore();
const agentEvalsStore = useAgentEvalsStore();
const credentialsStore = useCredentialsStore();
const settingsStore = useSettingsStore();
const uiStore = useUIStore();
const nodeTypesStore = useNodeTypesStore();
const favoritesStore = useFavoritesStore();
const mcpStore = useMCPStore();
const mcp = useMcp();
const agentCollaborationStore = useAgentCollaborationStore();
useActivityDetection(agentCollaborationStore);
const { isCtrlKeyPressed } = useDeviceSupport();

const AGENT_BUILDER_EDITOR_MIN_WIDTH = 480;

// Gates the Knowledge Base files table (upload, list, sandbox fetch/warmup) on
// the backend: Daytona sandbox env vars (N8N_AGENTS_AI_SANDBOX_ENABLED +
// PROVIDER=daytona) OR AI Assistant proxy availability. The Knowledge tab and
// vector store management are always available regardless of this flag.
const isKnowledgeBaseEnabled = computed(() => settingsStore.isAgentsKnowledgeBaseFeatureEnabled);
const documentTitle = useDocumentTitle();
const { showError, showMessage } = useToast();
const { openAgentConfirmationModal } = useAgentConfirmationModal();
const { archive, unarchive } = useAgentArchive();

// Artifact mode reuses this route shell inside Instance AI. It still relies on
// singleton agent session/credential stores, so only one builder shell should
// be mounted at a time.
const isArtifactMode = computed(() => props.artifactMode);
const isStandalonePreview = computed(function isStandalonePreview() {
	return !isArtifactMode.value && route.name === AGENT_PREVIEW_VIEW;
});
const projectId = computed(
	() =>
		(isArtifactMode.value ? props.artifactProjectId : undefined) ??
		(route.params.projectId as string) ??
		projectsStore.personalProject?.id ??
		'',
);
const agentId = computed(
	() =>
		(isArtifactMode.value ? props.artifactAgentId : undefined) ?? (route.params.agentId as string),
);
function historyMarksAgentPending(targetAgentId: string): boolean {
	return (history.state as Record<string, unknown>)[PENDING_AGENT_ID_STATE] === targetAgentId;
}
function readPendingAgentIdFromHistory(): string | null {
	const pendingAgentId = (history.state as Record<string, unknown>)[PENDING_AGENT_ID_STATE];
	if (typeof pendingAgentId === 'string') return pendingAgentId;
	// A fresh history entry for the same URL (e.g. the Settings back link) has
	// no marker, so fall back to the ids this tab minted and has not saved yet.
	return unsavedAgentIds.has(agentId.value) ? agentId.value : null;
}
function readPendingStarterFromHistory(): AgentStarter | null {
	const starter = (history.state as Record<string, unknown>)[PENDING_AGENT_STARTER_STATE];
	return isAgentStarter(starter) ? starter : null;
}
function readPendingAssistantHandoffFromHistory() {
	const state: unknown = history.state;
	if (!isRecord(state)) return null;
	const handoff = state[PENDING_ASSISTANT_HANDOFF_STATE];
	if (!isRecord(handoff)) return null;
	const { threadId, text } = handoff;
	if (typeof threadId !== 'string' || !threadId) return null;
	if (typeof text !== 'string' || !text.trim()) return null;
	return { threadId, text };
}
const pendingAssistantHandoff = ref(readPendingAssistantHandoffFromHistory());
function clearPendingAssistantHandoff() {
	const routerHistory = router.options.history;
	// Clear the entry before the handoff can start another navigation.
	routerHistory.replace(routerHistory.location, { [PENDING_ASSISTANT_HANDOFF_STATE]: null });
	pendingAssistantHandoff.value = null;
}
const routePendingAgentId = ref(readPendingAgentIdFromHistory());
const routePendingStarter = ref<AgentStarter | null>(readPendingStarterFromHistory());
const pendingStarterMessage = ref<PendingFirstMessage | null>(null);
let starterReady: ReturnType<typeof createDeferredPromise> | undefined;
let starterSettled = false;
let starterInFlight = false;
const isRouteAgentPending = computed(() => {
	if (isArtifactMode.value) return false;
	return routePendingAgentId.value === agentId.value;
});
function currentStarter(): AgentStarter | null {
	if (!isRouteAgentPending.value) return null;
	return routePendingStarter.value;
}
function armStarterGate() {
	starterReady?.resolve(undefined);
	starterSettled = false;
	starterInFlight = false;
	pendingStarterMessage.value = null;
	if (!currentStarter()) {
		starterReady = undefined;
		starterSettled = true;
		return;
	}
	starterReady = createDeferredPromise();
}
function settleStarter() {
	if (starterSettled) return;
	starterSettled = true;
	starterReady?.resolve(undefined);
}
function clearPendingStarterFromHistory() {
	const historyState = history.state as Record<string, unknown>;
	if (PENDING_AGENT_STARTER_STATE in historyState) {
		const { [PENDING_AGENT_STARTER_STATE]: _starter, ...state } = historyState;
		history.replaceState(state, '');
	}
	routePendingStarter.value = null;
}
armStarterGate();
const isAgentPending = computed(() => props.artifactAgentPending || isRouteAgentPending.value);
const previewOpenStorageKey = computed(function getPreviewOpenStorageKey() {
	return `N8N_AGENT_PREVIEW_OPEN:${projectId.value}:${agentId.value}`;
});
const persistedPreviewOpen = useStorage(previewOpenStorageKey, false);
const resizedPreviewDockWidth = ref<number>();
const previewDockWidth = computed({
	get: () => resizedPreviewDockWidth.value ?? defaultPanelWidth.value,
	set: (width: number) => {
		resizedPreviewDockWidth.value = width;
	},
});
const isPreviewDockResizing = ref(false);
const isAiPanelResizing = ref(false);
const builderHost = useTemplateRef<HTMLElement>('builderHost');
const { width: builderHostWidth } = useElementSize(
	computed(() => builderHost.value?.parentElement),
);
const builderContainer = useTemplateRef<HTMLElement>('builderContainer');
const { width: builderContainerWidth } = useElementSize(builderContainer, undefined, {
	box: 'border-box',
});
provide(AGENT_BUILDER_STANDALONE_KEY, !isArtifactMode.value);
const chatLayoutEnabled = computed(
	() => !isArtifactMode.value && !isStandalonePreview.value && instanceAiReady.value,
);
// This branch uses the shared Build/Test chat for the standalone canvas.
const canvasBuilder = computed(
	() => !isArtifactMode.value && !isStandalonePreview.value && !props.builderLayout,
);
const builderLayout = computed<AgentBuilderLayout>(
	() => props.builderLayout ?? { chatWidth: 'wide', testChat: 'inline' },
);
const visualizationChatClosed = ref(false);
const wideChat = computed(
	() => chatLayoutEnabled.value && builderLayout.value.chatWidth === 'wide',
);
const inlineTestChat = computed(
	() => chatLayoutEnabled.value && builderLayout.value.testChat === 'inline',
);
const {
	compact: compactLayout,
	chatWidth: wideChatWidth,
	defaultChatWidth,
	resizeChat,
} = useAgentBuilderLayout(
	builderContainerWidth,
	builderHostWidth,
	canvasBuilder.value
		? { defaultConfigRatio: 0.5, storageKey: 'N8N_AGENT_BUILDER_CANVAS_CONFIG_RATIO' }
		: undefined,
);
const compactChatLayout = computed(
	() => chatLayoutEnabled.value && (wideChat.value || inlineTestChat.value) && compactLayout.value,
);
const showConfiguration = ref(false);
const mobileNavigation = useTemplateRef<HTMLElement>('mobileNavigation');
watch(showConfiguration, async (visible) => {
	if (!visible || !compactChatLayout.value) return;
	await nextTick();
	mobileNavigation.value?.querySelector('button')?.focus();
});
function closeBuilderChat() {
	if (canvasBuilder.value) {
		previewRequest++;
		visualizationChatClosed.value = true;
		return;
	}
	if (compactChatLayout.value) {
		showConfiguration.value = true;
	} else {
		isAiPanelOpen.value = false;
		setAiPanelFullWidth(false);
	}
}
function closeTestChat() {
	if (canvasBuilder.value) {
		previewRequest++;
		visualizationChatClosed.value = true;
		return;
	}
	if (isVisualizing.value) {
		closePreviewDock();
		return;
	}
	if (compactChatLayout.value && inlineTestChat.value) {
		showConfiguration.value = true;
	} else {
		closePreviewDock();
	}
}
const hasSentBuilderMessage = useLocalStorage(
	computed(() => `N8N_AGENT_BUILDER_CHAT_STARTED:${projectId.value}:${agentId.value}`),
	false,
);
const chatMode = computed(() => (isPreviewDockOpen.value ? 'test' : 'build'));
let previewRequest = 0;
async function setChatMode(mode: 'build' | 'test') {
	if (mode === 'test') return await onOpenPreview();
	if (chatModeBusy.value) return false;
	if (!isArtifactMode.value && instanceAiReady.value) isAiPanelOpen.value = true;
	closePreviewDock();
	return true;
}
const openParentAgentChatPreview = inject<
	((agentId: string, projectId: string) => boolean) | undefined
>('openAgentChatPreview', undefined);
if (!isArtifactMode.value) {
	provide('openAgentChatPreview', (targetAgentId: string, targetProjectId: string): boolean => {
		if (targetAgentId === agentId.value && targetProjectId === projectId.value) {
			void setChatMode('test');
		} else if (openParentAgentChatPreview) {
			return openParentAgentChatPreview(targetAgentId, targetProjectId);
		} else {
			void router.push(buildAgentTestHref(targetProjectId, targetAgentId));
		}
		return true;
	});
}
const defaultPanelWidth = computed(() => {
	if (builderContainerWidth.value === 0) return AGENT_DEFAULT_PANEL_WIDTH;
	return clampPanelWidth(builderContainerWidth.value * AGENT_DEFAULT_PANEL_WIDTH_RATIO);
});
const isPreviewDockOpen = computed(function isPreviewDockOpen() {
	return !isStandalonePreview.value && persistedPreviewOpen.value;
});
const taskPreviewPrompt = ref<string>();
const isPreviewActive = computed(function isPreviewActive() {
	return isStandalonePreview.value || isPreviewDockOpen.value;
});

// Embedded n8n Assistant panel (left dock, mirrors the preview dock on the right).
// Open editable unpublished agents with the assistant on each visit.
// Other agents use their saved panel preference, like the preview dock.
// null = no preference yet, so the default is derived instead of stored.
const aiPanelOpenStorageKey = computed(function getAiPanelOpenStorageKey() {
	return `N8N_AGENT_AI_PANEL_OPEN:${projectId.value}:${agentId.value}`;
});
const storedAiPanelOpen = useLocalStorage<boolean | null>(aiPanelOpenStorageKey, null, {
	serializer: StorageSerializers.boolean,
	writeDefaults: false,
	flush: 'sync',
});
const aiPanelOpenForVisit = ref<boolean | null>(null);
// The pending-agent default is decided once, when the agent opens. Persisting
// the agent later (a real edit, or the assistant finishing a build) flips
// `isRouteAgentPending` to false, which must not close the panel out from
// under the user — so the default is snapshotted per agent instead of reread live.
const openedForPendingAgent = ref(isRouteAgentPending.value);
/** A starter template was applied; latches the intro closed even if a config
 * refetch momentarily restores a blank config. No chip is shown for this. */
const templateApplied = ref(false);
watch([projectId, agentId], () => {
	visualizationChatClosed.value = false;
	taskPreviewPrompt.value = undefined;
	showConfiguration.value = false;
	aiPanelOpenForVisit.value = null;
});
watch(agentId, () => {
	// An in-place agentId change (e.g. "New agent" from the switcher) reuses this
	// component instance, so `history.state` — just updated by that navigation —
	// must be re-read here, before `isRouteAgentPending` (read below, and by the
	// `initialize()` watcher) reflects the new agent instead of the mounted one.
	routePendingAgentId.value = readPendingAgentIdFromHistory();
	routePendingStarter.value = readPendingStarterFromHistory();
	pendingAssistantHandoff.value = readPendingAssistantHandoffFromHistory();
	openedForPendingAgent.value = isRouteAgentPending.value;
	templateApplied.value = false;
	armStarterGate();
});
const isAiPanelOpen = computed({
	get: () =>
		aiPanelOpenForVisit.value ??
		storedAiPanelOpen.value ??
		(openedForPendingAgent.value && instanceAiReady.value),
	set: (value: boolean) => {
		aiPanelOpenForVisit.value = null;
		storedAiPanelOpen.value = value;
	},
});
const showAiPanel = computed(
	() =>
		!isArtifactMode.value &&
		!isStandalonePreview.value &&
		instanceAiReady.value &&
		(canvasBuilder.value ? !visualizationChatClosed.value : chatPanelLayout.value.showAssistant),
);
const aiThreadId = computed(() =>
	typeof route.query[ASSISTANT_THREAD_PARAM] === 'string'
		? route.query[ASSISTANT_THREAD_PARAM]
		: undefined,
);
function onAiThreadIdChange(threadId: string) {
	const message = pendingStarterMessage.value;
	if (message) {
		stashPendingFirstMessage(threadId, message);
		pendingStarterMessage.value = null;
		clearPendingStarterFromHistory();
	}
	void router.replace({ query: { ...route.query, [ASSISTANT_THREAD_PARAM]: threadId } });
}
/** True while the embedded assistant is actively mutating this agent. */
const embeddedAiBuilding = ref(false);
const embeddedAiWorking = ref(false);
const chatModeBusy = computed(
	() => !isArtifactMode.value && (embeddedAiWorking.value || embeddedAiBuilding.value),
);
const aiPanelRef = useTemplateRef<InstanceType<typeof InstanceAiChatPanel>>('aiPanelRef');
// The standalone preview route doesn't render the AI dock (`showAiPanel`
// requires the builder route), so a hand-off requested from there has nowhere
// to land yet. Queue it and apply it once the panel actually mounts — closing
// the preview navigates back to the builder, which renders the panel.
const queuedAiHandoff = ref<{
	context?: InstanceAiHandoffContext;
	initialDraft?: PendingComposerDraft;
	onAccepted?: () => void;
	resolve: (accepted: boolean) => void;
} | null>(null);
function cancelQueuedAiHandoff() {
	const queued = queuedAiHandoff.value;
	queuedAiHandoff.value = null;
	queued?.resolve(false);
}
function applyAssistantPanelRequest(
	panel: InstanceType<typeof InstanceAiChatPanel>,
	context: InstanceAiHandoffContext | undefined,
	initialDraft?: PendingComposerDraft,
): boolean {
	if (context) return panel.handoff(context, initialDraft);
	if (!initialDraft) return false;
	return panel.setPrefill(initialDraft, { preserveDirty: true });
}
watch([projectId, agentId], cancelQueuedAiHandoff);
watch(aiPanelRef, (panel) => {
	if (!panel || !queuedAiHandoff.value) return;
	const { context, initialDraft, onAccepted, resolve } = queuedAiHandoff.value;
	queuedAiHandoff.value = null;
	const handed = applyAssistantPanelRequest(panel, context, initialDraft);
	if (handed) {
		showConfiguration.value = false;
		onAccepted?.();
	}
	resolve(handed);
});

async function handoffToAssistantPanel(
	context: InstanceAiHandoffContext | undefined,
	initialDraft?: PendingComposerDraft,
	onAccepted?: () => void,
): Promise<boolean> {
	if (isArtifactMode.value || !instanceAiReady.value) return false;
	const targetAgentId = agentId.value;
	const targetProjectId = projectId.value;
	isAiPanelOpen.value = true;
	await nextTick();
	if (disposed || agentId.value !== targetAgentId || projectId.value !== targetProjectId)
		return false;
	if (aiPanelRef.value) {
		if (!applyAssistantPanelRequest(aiPanelRef.value, context, initialDraft)) return false;
		showConfiguration.value = false;
		onAccepted?.();
		if (isPreviewActive.value) closePreviewDock();
	} else {
		cancelQueuedAiHandoff();
		return await new Promise<boolean>((resolve) => {
			queuedAiHandoff.value = { context, initialDraft, onAccepted, resolve };
			closePreviewDock();
		});
	}
	return true;
}

function closeAgentModals() {
	for (const { key } of AGENTS_MODALS) {
		if (uiStore.modalsById[key]?.open) uiStore.closeModal(key);
	}
}

function onCredentialHelpRequested(request: AgentCredentialHelpRequest) {
	if (
		isArtifactMode.value ||
		request.projectId !== projectId.value ||
		request.agentId !== agentId.value
	) {
		return;
	}
	request.handle = async () => {
		return await handoffToAssistantPanel(
			buildInstanceAiCredentialHandoffContext(request.credential),
			{
				text: buildInstanceAiCredentialQuestion(request.credential),
				prefillType: 'handoff_credential_setup',
			},
			closeAgentModals,
		);
	};
}
agentsEventBus.on('credentialHelpRequested', onCredentialHelpRequested);

function onWorkflowPublishHelpRequested(request: AgentWorkflowPublishHelpRequest) {
	if (
		isArtifactMode.value ||
		request.projectId !== projectId.value ||
		request.agentId !== agentId.value
	) {
		return;
	}
	request.handle = async () => {
		return await handoffToAssistantPanel(
			undefined,
			{
				text: buildPublishWorkflowPrompt(request.workflow, locale),
				prefillType: 'handoff_agent_change_request',
			},
			() => {
				request.onAccepted?.();
				closeAgentModals();
			},
		);
	};
}
agentsEventBus.on('workflowPublishHelpRequested', onWorkflowPublishHelpRequested);
const savedAiPanelWidth = useStorage<number | null>('N8N_AGENT_AI_PANEL_WIDTH', null, undefined, {
	serializer: StorageSerializers.number,
	writeDefaults: false,
});

const aiPanelWidth = computed({
	get: () => savedAiPanelWidth.value ?? defaultPanelWidth.value,
	set: (width: number) => {
		savedAiPanelWidth.value = width;
	},
});
type SidePanel = 'assistant' | 'preview';
const preferredSidePanel = ref<SidePanel>('assistant');

function bothSidePanelsFit() {
	if (builderContainerWidth.value === 0) return true;
	return builderContainerWidth.value >= AGENT_BUILDER_EDITOR_MIN_WIDTH + AGENT_MIN_PANEL_WIDTH * 2;
}

function clampPanelWidth(width: number, maxWidth = AGENT_MAX_PANEL_WIDTH) {
	return Math.min(maxWidth, Math.max(width, AGENT_MIN_PANEL_WIDTH));
}

const chatPanelLayout = computed(() => {
	const containerWidth = builderContainerWidth.value;
	const sharedWidth =
		wideChat.value || compactChatLayout.value
			? wideChatWidth.value
			: clampPanelWidth(
					aiPanelWidth.value,
					Math.max(AGENT_MIN_PANEL_WIDTH, containerWidth - AGENT_BUILDER_EDITOR_MIN_WIDTH),
				);
	const preview = inlineTestChat.value
		? sharedWidth
		: clampPanelWidth(
				previewDockWidth.value,
				Math.max(
					AGENT_MIN_PANEL_WIDTH,
					containerWidth - AGENT_CONFIG_MIN_WIDTH - AGENT_MIN_PANEL_WIDTH,
				),
			);
	const resizeOffset =
		wideChat.value && !inlineTestChat.value && isPreviewDockOpen.value ? preview : 0;
	return {
		ai:
			inlineTestChat.value || !isPreviewDockOpen.value
				? sharedWidth
				: Math.max(AGENT_MIN_PANEL_WIDTH, sharedWidth - preview),
		preview,
		resizeOffset,
		maxWidth: wideChat.value
			? Math.max(AGENT_MIN_PANEL_WIDTH, containerWidth - resizeOffset - AGENT_CONFIG_MIN_WIDTH)
			: AGENT_MAX_PANEL_WIDTH,
		defaultWidth: wideChat.value ? defaultChatWidth.value - resizeOffset : defaultPanelWidth.value,
		showAssistant:
			inlineTestChat.value ||
			(wideChat.value
				? !isPreviewDockOpen.value ||
					containerWidth >= AGENT_CONFIG_MIN_WIDTH + AGENT_MIN_PANEL_WIDTH * 2
				: isAiPanelOpen.value),
	};
});
const renderedSidePanelWidths = computed(function getRenderedSidePanelWidths() {
	if (wideChat.value || compactChatLayout.value || inlineTestChat.value)
		return chatPanelLayout.value;
	const containerWidth = builderContainerWidth.value;
	const bothPanelsOpen = showAiPanel.value && isPreviewDockOpen.value;
	const availableSidePanelWidth =
		containerWidth === 0
			? Infinity
			: Math.max(AGENT_MIN_PANEL_WIDTH, containerWidth - AGENT_BUILDER_EDITOR_MIN_WIDTH);
	const openPanelMaxWidth = bothPanelsOpen
		? AGENT_MAX_PANEL_WIDTH
		: Math.min(AGENT_MAX_PANEL_WIDTH, availableSidePanelWidth);
	const desiredAiWidth = clampPanelWidth(
		aiPanelWidth.value,
		showAiPanel.value ? openPanelMaxWidth : AGENT_MAX_PANEL_WIDTH,
	);
	const desiredPreviewWidth = clampPanelWidth(
		previewDockWidth.value,
		isPreviewDockOpen.value ? openPanelMaxWidth : AGENT_MAX_PANEL_WIDTH,
	);

	if (!bothPanelsOpen || !bothSidePanelsFit()) {
		return { ai: desiredAiWidth, preview: desiredPreviewWidth };
	}

	if (desiredAiWidth + desiredPreviewWidth <= availableSidePanelWidth) {
		return { ai: desiredAiWidth, preview: desiredPreviewWidth };
	}

	const availableExtraWidth = availableSidePanelWidth - AGENT_MIN_PANEL_WIDTH * 2;
	const desiredAiExtraWidth = desiredAiWidth - AGENT_MIN_PANEL_WIDTH;
	const desiredPreviewExtraWidth = desiredPreviewWidth - AGENT_MIN_PANEL_WIDTH;
	const desiredExtraWidth = desiredAiExtraWidth + desiredPreviewExtraWidth;
	const renderedAiWidth =
		AGENT_MIN_PANEL_WIDTH + availableExtraWidth * (desiredAiExtraWidth / desiredExtraWidth);

	return {
		ai: renderedAiWidth,
		preview: availableSidePanelWidth - renderedAiWidth,
	};
});

function keepPreferredSidePanel() {
	if (
		canvasBuilder.value ||
		inlineTestChat.value ||
		wideChat.value ||
		!showAiPanel.value ||
		!isPreviewDockOpen.value ||
		bothSidePanelsFit()
	)
		return;
	if (preferredSidePanel.value === 'preview') {
		isAiPanelOpen.value = false;
		return;
	}
	closePreviewDock();
}

watch(
	showAiPanel,
	(open, wasOpen) => {
		if (open && !wasOpen) preferredSidePanel.value = 'assistant';
	},
	{ flush: 'sync' },
);
watch(
	isPreviewDockOpen,
	(open, wasOpen) => {
		if (open && !wasOpen) preferredSidePanel.value = 'preview';
	},
	{ flush: 'sync' },
);
watch(
	[builderContainerWidth, showAiPanel, isPreviewDockOpen, aiPanelWidth, previewDockWidth],
	keepPreferredSidePanel,
	{ flush: 'post' },
);

function onAiPanelResize({ width }: { width: number }) {
	if (wideChat.value) {
		resizeChat(width + chatPanelLayout.value.resizeOffset);
		return;
	}
	preferredSidePanel.value = 'assistant';
	aiPanelWidth.value = width;
}
function toggleAiPanel() {
	if (canvasBuilder.value && instanceAiReady.value) {
		visualizationChatClosed.value = !visualizationChatClosed.value;
		if (visualizationChatClosed.value) previewRequest++;
		return;
	}
	if (compactChatLayout.value) {
		showConfiguration.value = !showConfiguration.value;
		return;
	}
	if (inlineTestChat.value || wideChat.value) {
		showConfiguration.value = false;
		closePreviewDock();
		return;
	}
	// Setup isn't finished — send the user to the assistant, where onboarding
	// takes over, instead of opening a panel no model can answer in.
	if (!instanceAiReady.value) {
		void router.push({ name: INSTANCE_AI_VIEW });
		return;
	}
	const opening = !isAiPanelOpen.value;
	if (opening) {
		telemetry.track('Instance AI opened from editor', {
			source: 'agent_builder_page',
			agent_id: agentId.value,
			workflow_id: null,
			execution_id: null,
		});
	}
	isAiPanelOpen.value = opening;
	if (!opening) setAiPanelFullWidth(false);
}

const agentBuilderHref = computed(function getAgentBuilderHref() {
	return router.resolve({
		name: AGENT_BUILDER_VIEW,
		params: { projectId: projectId.value, agentId: agentId.value },
		query: { [CONTINUE_SESSION_ID_PARAM]: effectiveSessionId.value },
	}).href;
});
const isFavorite = computed(() => favoritesStore.isFavorite(agentId.value, 'agent'));

const {
	canUpdate: canEditAgent,
	canDelete: canDeleteAgent,
	canExecute: hasExecuteScope,
} = useAgentPermissions(projectId);
const isAgentArchived = computed(() => agent.value?.isArchived === true);
// The backend rejects runs for an archived agent.
const canExecuteAgent = computed(() => hasExecuteScope.value && !isAgentArchived.value);
// True while an eval suggestion is being applied, see `runConfigWrite`.
const configWriteInFlight = ref(false);
// True while writes from this tab must not reach the backend: the AI is
// mutating this agent (artifact build lock or the embedded assistant), an eval
// suggestion is being applied to the saved config, another client holds the
// collaboration write lock (multi-tab / multi-user), or the agent is archived.
// Every write path — the editor, the header actions, and the autosave loops —
// keys off this.
const isEditingLocked = computed(
	() =>
		props.artifactEditingLocked ||
		embeddedAiBuilding.value ||
		configWriteInFlight.value ||
		agentCollaborationStore.shouldBeReadOnly ||
		isAgentArchived.value,
);
// Combines permission with the lock: while locked, editing is disabled even
// for a user who otherwise has permission — mirrors the workflow artifact's
// read-only lock during a build.
const effectiveCanEditAgent = computed(() => canEditAgent.value && !isEditingLocked.value);
const canDeletePreviewSession = computed(() => canEditAgent.value);

// The intro is for a first build only: a new agent, still blank, editable, and
// no template applied yet. A successful apply makes the config non-blank, so
// the intro cannot come back after a reload either.
const showAgentIntro = computed(
	() =>
		openedForPendingAgent.value &&
		effectiveCanEditAgent.value &&
		!templateApplied.value &&
		localConfig.value !== null &&
		isAgentConfigBlank(localConfig.value),
);

const isVersionHistoryOpen = ref(false);
const versionHistoryTab = ref('versions');

watch(
	isPreviewDockOpen,
	(open) => {
		emit('preview-open-change', open);
	},
	{ immediate: true },
);

watch(
	() => props.artifactPreviewOpen,
	(open) => {
		if (!isArtifactMode.value || open === undefined) return;
		persistedPreviewOpen.value = open;
	},
	{ immediate: true },
);

// Assigned once `effectiveSessionId` exists. Clicks happen after setup.
let trackAcceptedFixHandoff: (
	sessionId: string,
	agentId: string,
	toolCallIds: string[],
) => void = () => {};

async function onSendPreviewToAssistant(event?: AgentSendToAssistantEvent) {
	const threadId = effectiveSessionId.value;
	if (!threadId || !agentId.value || !projectId.value) return;
	const targetAgentId = agentId.value;
	const acceptFixHandoff = () => {
		if (!event || !('failures' in event) || event.failures.length === 0) return;
		trackAcceptedFixHandoff(
			threadId,
			targetAgentId,
			event.failures.map((failure) => failure.toolCallId),
		);
	};
	const session = currentSession.value;
	const sessionTitle = session?.title?.trim() || currentSessionTitle.value || undefined;
	const sessionNumber = session?.sessionNumber;

	const params: AgentTestHandoffParams = {
		projectId: projectId.value,
		agentId: agentId.value,
		threadId,
		agentName: agentName.value || undefined,
		agentIcon: localConfig.value?.personalisation?.icon,
		sessionTitle,
		...(!event
			? {}
			: 'failures' in event
				? {
						executionId: event.executionId,
						initialDraft: {
							text: buildAgentFixWithAssistantPrompt(
								{
									projectId: projectId.value,
									agentId: agentId.value,
									agentName: agentName.value || undefined,
									threadId,
									sessionTitle,
									...(sessionNumber !== undefined ? { sessionNumber } : {}),
									executionId: event.executionId,
									failures: event.failures,
								},
								locale,
							),
							prefillType: 'handoff_agent_change_request',
						},
					}
				: {
						initialDraft: {
							text: buildAgentChangeRequestPrompt(event.changeRequest, locale),
							prefillType: 'handoff_agent_change_request',
						},
					}),
	};

	if (isArtifactMode.value) {
		// The host closes the dock — only it knows whether the hand-off went
		// through (it refuses one while its composer holds a draft).
		emit('assistant-handoff', { ...params, onAccepted: acceptFixHandoff });
		return;
	}

	const context = buildInstanceAiAgentPreviewHandoffContext(params);
	if (!(await handoffToAssistantPanel(context, params.initialDraft, acceptFixHandoff))) return;

	telemetry.track(TELEMETRY_EVENT.AGENTS.INSTANCE_AI_OPENED_FROM_AGENT_PREVIEW, {
		agent_id: params.agentId,
		preview_thread_id: params.threadId,
		...(params.executionId ? { preview_execution_id: params.executionId } : {}),
	});
}

/**
 * Gate for the main body render. Stays false while `initialize()` is running so
 * we don't:
 *   - flash the home screen for users who arrive with a `?prompt=…` query that
 *     will immediately transition them to the build chat, and
 *   - render the preview chat before the route/config/session state has settled.
 */
const initialized = ref(false);
const previewSessionsLoaded = ref(false);
let disposed = false;
let latestSessionsFetchRequestId = 0;
/**
 * No agent row exists behind `agentId` yet. The id was minted by whoever opened
 * this artifact, so the config edits below can create the agent under it at the
 * moment the user first configures something — and until then nothing is
 * persisted. Cleared by `ensureAgentPersisted`.
 */
const isUnsaved = ref(false);
/** Queues `agentUpdated` bus events that land mid-initialize for replay (see `onExternalAgentUpdated`). */
const pendingExternalRefresh = ref(false);
/** The queued event's `source`, consumed by `onAgentUpdateRefreshed` once the replay resolves. */
let pendingExternalRefreshSource: string | undefined;
const agentName = ref('');
const agent = ref<AgentResource | null>(null);
/** Scopes the embedded n8n Assistant panel to this agent's thread history. */
const instanceAiEmbedSubject = computed<InstanceAiEmbedSubject>(() => ({
	type: 'agent',
	id: agentId.value,
	projectId: projectId.value,
	name: agent.value?.name,
	// The attachment's `pending` is a `true`-only literal (absent means "not pending").
	...((isRouteAgentPending.value || isUnsaved.value) && { pending: true as const }),
}));
const instanceAiEmbedLaunch = computed<InstanceAiThreadLaunch>(() => ({
	source: 'agent_builder_page',
	origin: 'internal',
	sourceContext: { agentId: agentId.value },
}));
watch(agentName, (name) => {
	documentTitle.set(name || locale.baseText('agents.heading'));
});
watch(
	[initialized, pendingAssistantHandoff],
	async ([isInitialized, pending]) => {
		if (!isInitialized || !pending) return;
		clearPendingAssistantHandoff();
		if (!canEditAgent.value) return;
		await handoffToAssistantPanel(
			buildInstanceAiAgentPreviewHandoffContext({
				agentId: agentId.value,
				threadId: pending.threadId,
				agentName: agentName.value || undefined,
			}),
			{ text: pending.text, prefillType: 'handoff_agent_change_request' },
		);
	},
	{ immediate: true },
);
const {
	activeChatSessionId,
	continueSessionId,
	effectiveSessionId,
	currentSession,
	previewThreads,
	currentSessionHasMessages,
	currentSessionTitle,
	currentSessionIsEphemeral,
	currentSessionIsLocallyMinted,
	sessionMenu,
	isDeletingSession,
	setSessionInUrl,
	clearContinueSessionParam,
	waitForSessionInUrl,
	onSessionPick: selectSession,
	onNewChat,
	markSessionCreated,
	deleteSession,
} = useAgentBuilderSession({
	routeBacked: computed(() => !isArtifactMode.value),
	projectId,
	agentId,
});
watch(
	effectiveSessionId,
	() => {
		previewRequest++;
	},
	{ flush: 'sync' },
);
function onSessionPick(sessionId: string) {
	previewRequest++;
	selectSession(sessionId);
}

const { dismissedToolCallIds: dismissedFixToolCallIds, trackAcceptedFixHandoff: trackFixHandoff } =
	useFixWithAssistantCalloutDismissal(effectiveSessionId);
trackAcceptedFixHandoff = trackFixHandoff;
const previewSessionsLoading = computed(
	() => sessionsStore.loading || sessionsStore.previewLoading,
);
const previewSessionReady = computed(
	() => currentSessionIsLocallyMinted.value || currentSession.value?.canContinueInPreview === true,
);

// Config
const {
	config,
	configHash,
	fetchConfig,
	updateConfig,
	acceptCreation,
	repoint: repointConfig,
} = useAgentConfig();
const {
	validation: configValidation,
	repoint: repointConfigValidation,
	invalidate: invalidateConfigValidation,
	refresh: refreshConfigValidation,
} = useAgentConfigValidation();
const localConfig = ref<AgentJsonConfig | null>(null);
const isVisualizing = ref(canvasBuilder.value);
const visualizationSection = ref<string>();
const visualizationChatVisible = computed(
	() => showAiPanel.value || (isPreviewDockOpen.value && !visualizationChatClosed.value),
);
const visualizationChatWidth = computed(() =>
	compactLayout.value ? builderHostWidth.value : wideChatWidth.value,
);
const visualizationTasks = ref<AgentTaskDto[]>([]);
const { list: visualizationAgents } = useProjectAgentsList(projectId);
const approvalDestinationsEnabled = useAgentApprovalDestinationsEnabled();
const visualizationRoot = computed(() =>
	localConfig.value
		? buildAgentVisualization(
				localConfig.value,
				agent.value,
				agentFiles.value,
				appliedSkills.value,
				(key) => locale.baseText(key),
				{
					node: (name, version) => {
						const nodeType = nodeTypesStore.getNodeType(name, version);
						const source = nodeType ? toToolIconSource(nodeType) : undefined;
						return source?.type === 'avatar' ? undefined : source;
					},
					channels: withN8nChat(integrationsCatalog.value ?? []),
					tasks: visualizationTasks.value,
					agentNames: new Map(
						(visualizationAgents.value ?? []).map((item) => [item.id, item.name]),
					),
					approvalDestinationsEnabled: approvalDestinationsEnabled.value,
				},
			)
		: null,
);
const {
	running: visualizationRunning,
	activeNodeIds: visualizationActiveNodeIds,
	failedNodeIds: visualizationFailedNodeIds,
	onEvent: onVisualizationEvent,
	setStreaming: onVisualizationStreaming,
	reset: resetVisualizationActivity,
} = useAgentVisualizationActivity(visualizationRoot, effectiveSessionId);
watch(agentId, () => {
	resetVisualizationActivity();
	isVisualizing.value = canvasBuilder.value;
	visualizationSection.value = undefined;
});
let configEditRevision = 0;
function markConfigDraftEdited() {
	configEditRevision += 1;
}
const agentsInvocationStepExperiment = useAgentsInvocationStepExperiment();
const connectedTriggers = ref<string[]>([]);
const isPublishReady = ref(false);
const setupChecklistContext = computed(() => {
	const connectedChannelIds = (localConfig.value?.integrations ?? [])
		.filter((integration) => !isDraftIntegration(integration))
		.map((integration) => integration.type);

	const enabledScheduleCount = (localConfig.value?.tasks ?? []).filter(
		(task) => task.enabled,
	).length;

	return {
		config: {
			loaded: initialized.value && localConfig.value !== null,
			isRunnable: agent.value?.isRunnable === true,
			model: localConfig.value?.model ?? '',
			instructions: localConfig.value?.instructions ?? '',
			toolCount:
				(localConfig.value?.tools?.length ?? 0) +
				(localConfig.value?.mcpServers?.length ?? 0) +
				(localConfig.value?.subAgents?.agents?.length ?? 0),
			scheduleCount: enabledScheduleCount,
		},
		channels: {
			loaded: initialized.value && localConfig.value !== null,
			ids: connectedChannelIds,
		},
		publication: {
			loaded: initialized.value,
			canPublish:
				initialized.value &&
				!isUnsaved.value &&
				effectiveCanEditAgent.value &&
				isPublishReady.value,
			activeVersionId: agent.value?.activeVersionId ?? null,
		},
		sessions: {
			loaded: initialized.value && previewSessionsLoaded.value,
			count: sessionsStore.previewThreads.length,
		},
		showTriggerStep: agentsInvocationStepExperiment.isEnabled.value,
	};
});
const { tasks: setupTasks, isVisible: isSetupChecklistVisible } =
	useAgentSetupTasks(setupChecklistContext);
const { isEnabled: isSetupHeaderEnabled } = useAgentSetupHeaderExperiment();
const areSetupTasksVisible = computed(
	() =>
		isSetupChecklistVisible.value &&
		!agent.value?.activeVersionId &&
		!isUnsaved.value &&
		!props.artifactEditingLocked &&
		!embeddedAiBuilding.value,
);
const builderHeader = useTemplateRef<{
	publishAgent: () => Promise<void> | undefined;
	focusVisualize: () => void;
}>('builderHeader');
const editorColumn = useTemplateRef<{ onSetupTaskAction: (task: SetupTask) => void }>(
	'editorColumn',
);

watch(isVisualizing, async (visible) => {
	if (visible) return;
	await nextTick();
	builderHeader.value?.focusVisualize();
});

async function onSetupTaskAction(task: SetupTask) {
	if (task.action.path === 'preview') {
		await onOpenPreview();
		return;
	}

	if (activeMainTab.value !== 'agent') {
		activeMainTab.value = 'agent';
		await nextTick();
	}

	editorColumn.value?.onSetupTaskAction(task);
}

function onSetupTaskPublishAgent() {
	void builderHeader.value?.publishAgent();
}
/** Bumped when the config changes outside the local editor (modal flows, version revert) so the Tasks panel reloads. */
const tasksReloadKey = ref(0);
watch(
	[agentId, projectId, () => localConfig.value?.tasks, tasksReloadKey, isUnsaved, isVisualizing],
	async ([currentAgentId, currentProjectId, tasks, , unsaved], _, onCleanup) => {
		let stale = false;
		onCleanup(() => {
			stale = true;
		});
		visualizationTasks.value = [];
		if (!isVisualizing.value || unsaved || !tasks?.length) return;
		try {
			const bodies = await getAgentTasks(
				rootStore.restApiContext,
				currentProjectId,
				currentAgentId,
			);
			if (!stale) visualizationTasks.value = bodies;
		} catch {
			// Keep saved references available when schedule metadata cannot load.
		}
	},
);
const versionHistoryPanel = useTemplateRef<{ refresh: () => Promise<void> }>('versionHistoryPanel');
const previewChatPage = useTemplateRef<InstanceType<typeof AgentTestChatPage>>('previewChatPage');
const isSafeTestingEnabled = useAgentSafeTestingFlag();
const panelChatMode = computed<'test' | undefined>(() =>
	isSafeTestingEnabled.value ? 'test' : undefined,
);
const heldActionsState = useAgentHeldActions({
	projectId,
	agentId,
	sessionId: effectiveSessionId,
});

const previewDock = useTemplateRef<InstanceType<typeof AgentTestDock>>('previewDock');
const executionsCount = computed(() => sessionsStore.threads.length);
const { count: sessionErrorCount } = useAgentAttentionFlags(projectId, agentId);
const { activeMainTab, mainTabOptions, executionsDescription } = useAgentBuilderMainTabs({
	executionsCount,
	failedSessionCount: sessionErrorCount,
	routeBacked: computed(() => !isArtifactMode.value),
});

watch(
	[canvasBuilder, activeMainTab, agentId],
	([enabled, tab], previous) => {
		if (!enabled) {
			if (previous?.[0]) {
				isVisualizing.value = false;
				visualizationSection.value = undefined;
			}
			return;
		}
		isVisualizing.value = tab !== 'sessions' && tab !== 'evals';
		visualizationSection.value = tab === 'settings' || tab === 'knowledge' ? tab : undefined;
	},
	{ immediate: true },
);

const { catalog: integrationsCatalog, ensureLoaded: ensureIntegrationsCatalog } =
	useAgentIntegrationsCatalog();
// Without n8n Chat in the known trigger types, the baseline drops its chip.
const { withN8nChat } = useN8nChatChannel();

const builderTelemetry = useAgentBuilderTelemetry({
	agentId,
	projectId,
	agent,
	localConfig,
});

// Make sure each agent reports its own opening, also when the user switches agents on the knowledge tab.
// `immediate` also reports a page that opens on the knowledge tab from its URL.
watch(
	[activeMainTab, agentId],
	([tab, currentAgentId], previous) => {
		const [previousTab, previousAgentId] = previous ?? [];
		const isNewOpening = previousTab !== 'knowledge' || previousAgentId !== currentAgentId;

		if (tab === 'knowledge' && isNewOpening) {
			builderTelemetry.trackOpenedKnowledgeTab();
		}
	},
	{ immediate: true },
);

/**
 * The backend owns runnable validation so the chat entry point either opens
 * Preview or stays in the builder.
 */
const isBuilt = computed(() => agent.value?.isRunnable === true);
const canOpenPreview = computed(
	() => isBuilt.value && (isArtifactMode.value || canExecuteAgent.value) && !chatModeBusy.value,
);
const previewDisabledReason = computed(() => {
	if (isArtifactMode.value) return undefined;
	if (isAgentArchived.value) return locale.baseText('agents.builder.chatMode.archived');
	if (!canExecuteAgent.value) return locale.baseText('agents.builder.chatMode.noPermission');
	if (chatModeBusy.value) return locale.baseText('agents.builder.chatMode.building');
	return undefined;
});
const testModeDisabledReason = computed(
	() =>
		previewDisabledReason.value ??
		(!isBuilt.value ? locale.baseText('agents.builder.preview.disabledTooltip') : undefined),
);
const testValidationIssues = computed(() =>
	!isBuilt.value && !chatModeBusy.value && canExecuteAgent.value
		? (configValidation.value?.issues ?? [])
		: [],
);
const { isEnabled: isFullWidthAiPanelEnabled } = useAgentBuilderFullWidthAiPanelExperiment();
const aiPanelFullWidthRequested = ref(openedForPendingAgent.value);
const isAiPanelFullWidth = computed(
	() =>
		isFullWidthAiPanelEnabled.value &&
		aiPanelFullWidthRequested.value &&
		showAiPanel.value &&
		!compactChatLayout.value,
);
function setAiPanelFullWidth(value: boolean) {
	aiPanelFullWidthRequested.value = value;
}
watch(embeddedAiBuilding, (building, wasBuilding) => {
	if (wasBuilding && !building) setAiPanelFullWidth(false);
});
watch([isAiPanelFullWidth, isPreviewDockOpen, isVersionHistoryOpen], ([fullWidth]) => {
	if (!fullWidth) return;
	if (isPreviewDockOpen.value) closePreviewDock();
	isVersionHistoryOpen.value = false;
});
const isAiDockAnimated = computed(
	() =>
		initialized.value &&
		isFullWidthAiPanelEnabled.value &&
		!isAiPanelResizing.value &&
		!isPreviewDockResizing.value,
);
defineExpose({ setChatMode });

const showBuilderLoading = computed(() => !initialized.value);

watch(
	config,
	(c) => {
		if (c) {
			localConfig.value = copyAgentConfig(c);
			syncAgentIdentityFromConfig(c);
		}
	},
	{ immediate: true },
);

function syncAgentIdentityFromConfig(c: AgentJsonConfig) {
	agentName.value = c.name;
	favoritesStore.renameFavorite(agentId.value, 'agent', c.name);
	if (!agent.value) return;
	agent.value = {
		...agent.value,
		name: c.name,
	};
}

const { projectName, projectIcon } = useAgentProjectBreadcrumb(projectId);

// A fetch/mutation captures its target agent + project at call time. By the
// time an awaited call resolves the user may have switched to a different agent
// or project, and applying the result would clobber the new selection's state.
// Callers use this guard to drop such stale results.
function isStaleAgentTarget(targetProjectId: string, targetAgentId: string): boolean {
	return disposed || projectId.value !== targetProjectId || agentId.value !== targetAgentId;
}

// Drafts cases from the agent's own config. The generated dataset isn't
// rendered yet, so the toast is the only confirmation the user gets that the
// work landed.
async function onGenerateEvalCases() {
	const targetProjectId = projectId.value;
	const targetAgentId = agentId.value;
	if (!targetProjectId || !targetAgentId || isUnsaved.value) return;

	try {
		const { cases } = await agentEvalsStore.generateDraftCases(targetProjectId, targetAgentId);
		if (isStaleAgentTarget(targetProjectId, targetAgentId)) return;
		showMessage({
			title: locale.baseText('agents.builder.agentEvals.generated', {
				adjustToNumber: cases.length,
				interpolate: { count: String(cases.length) },
			}),
			type: 'success',
		});
	} catch (error) {
		if (isStaleAgentTarget(targetProjectId, targetAgentId)) return;
		showError(error, locale.baseText('agents.builder.agentEvals.generateError'));
	}
}

async function fetchAgent(
	targetProjectId: string = projectId.value,
	targetAgentId: string = agentId.value,
	/** Already-fetched resource to apply instead of re-reading it (see `probePendingAgentRow`). */
	preloaded?: AgentResource,
) {
	const data =
		preloaded ?? (await getAgent(rootStore.restApiContext, targetProjectId, targetAgentId));
	if (isStaleAgentTarget(targetProjectId, targetAgentId)) return;
	agent.value = data;
	agentName.value = data.name;
	upsertProjectAgentsListCache(targetProjectId, data);
}

const {
	agentFiles,
	agentFilesLoading,
	agentFilesUploading,
	deletingAgentFileId,
	fetchAgentFiles,
	uploadFiles: onUploadAgentFiles,
	deleteFile: onDeleteAgentFile,
	loadFileContent: loadAgentFileContent,
	warmKnowledgeSandbox: warmAgentKnowledgeSandboxForPage,
	reset: resetAgentKnowledge,
} = useAgentKnowledge({
	projectId,
	agentId,
	agent,
	initialized,
	isUnsaved,
	isKnowledgeBaseEnabled,
	isStaleAgentTarget,
	ensureAgentPersisted,
	telemetry: builderTelemetry,
});

async function refreshAgentAfterIntegrationChange(
	targetProjectId: string = projectId.value,
	targetAgentId: string = agentId.value,
) {
	if (isStaleAgentTarget(targetProjectId, targetAgentId)) return;
	await Promise.all([
		fetchAgent(targetProjectId, targetAgentId),
		fetchConfig(targetProjectId, targetAgentId),
		refreshConfigValidation(targetProjectId, targetAgentId),
	]);
}

function sessionIdForPreview(): string | undefined {
	return effectiveSessionId.value ?? previewThreads.value[0]?.id;
}

async function openPreview(preferredSessionId?: string) {
	showConfiguration.value = false;
	preferredSidePanel.value = 'preview';
	if (preferredSessionId) {
		onSessionPick(preferredSessionId);
	} else {
		activeChatSessionId.value = sessionIdForPreview() ?? null;
	}
	persistedPreviewOpen.value = true;
}

function openArtifactPreview(preferredSessionId?: string) {
	if (preferredSessionId) {
		onSessionPick(preferredSessionId);
	} else {
		bindPreviewSession();
	}
	persistedPreviewOpen.value = true;
}

function viewPreviewTrace() {
	if (!currentSessionHasMessages.value || !effectiveSessionId.value) return;
	trackClickedTraceDetailsFromTestPanel({ agentId: agentId.value });
	void router.push({
		name: AGENT_SESSION_DETAIL_VIEW,
		params: {
			projectId: projectId.value,
			agentId: agentId.value,
			threadId: effectiveSessionId.value,
		},
	});
}

function startNewPreviewSession() {
	onNewChat();
}

async function onDeletePreviewSession(sessionId: string) {
	if (!canDeletePreviewSession.value) return;
	await deleteSession(sessionId);
}

async function onOpenPreview(
	source?: InferTelemetryProps<typeof TELEMETRY_EVENT.AGENTS.USER_OPENED_AGENT_PREVIEW>['source'],
	expectedTarget?: { projectId: string; agentId: string },
	preferredSessionId?: string,
): Promise<boolean> {
	if (!canOpenPreview.value) return false;
	const request = ++previewRequest;
	const target = expectedTarget ?? { projectId: projectId.value, agentId: agentId.value };
	try {
		await flushAutosave();
	} catch {
		return false;
	}
	if (
		request !== previewRequest ||
		isStaleAgentTarget(target.projectId, target.agentId) ||
		!canOpenPreview.value
	) {
		return false;
	}
	if (isArtifactMode.value) {
		openArtifactPreview(preferredSessionId);
	} else {
		if (canvasBuilder.value) visualizationChatClosed.value = false;
		await openPreview(preferredSessionId);
	}
	telemetry.track(TELEMETRY_EVENT.AGENTS.USER_OPENED_AGENT_PREVIEW, {
		agent_id: agentId.value,
		...(source ? { source } : {}),
	});
	return true;
}

async function onPreviewTask(instructions: string) {
	const target = { projectId: projectId.value, agentId: agentId.value };
	if (!(await onOpenPreview(undefined, target))) return;

	// Reset first so the same objective can be previewed more than once.
	taskPreviewPrompt.value = undefined;
	await nextTick();
	if (isStaleAgentTarget(target.projectId, target.agentId)) return;
	taskPreviewPrompt.value = instructions;
}

function getBuilderQuery() {
	const query = { ...route.query };
	delete query[CONTINUE_SESSION_ID_PARAM];
	delete query[NEW_SESSION_PARAM];
	delete query[OPEN_PREVIEW_PARAM];
	delete query.prompt;
	return query;
}

function closePreviewRoute() {
	void router.push({
		name: AGENT_BUILDER_VIEW,
		params: { projectId: projectId.value, agentId: agentId.value },
		query: getBuilderQuery(),
	});
}

function returnToBuilderFromPreview() {
	void router.push(agentBuilderHref.value);
}

function closePreviewDock() {
	previewRequest++;
	persistedPreviewOpen.value = false;
	showConfiguration.value = false;
	if (!isArtifactMode.value) closePreviewRoute();
}

function onPreviewDockResize({ width }: ResizeData) {
	preferredSidePanel.value = 'preview';
	previewDockWidth.value = width;
}

function onPublished(updated: AgentResource) {
	agent.value = updated;
	void versionHistoryPanel.value?.refresh();
}

function onUnpublished(updated: AgentResource) {
	agent.value = updated;
	void versionHistoryPanel.value?.refresh();
}

function onOpenVersionHistory(tab: 'versions' | 'timeline' = 'versions') {
	if (!agent.value || isUnsaved.value) return;
	versionHistoryTab.value = tab;
	isVersionHistoryOpen.value = true;
}

function onCloseVersionHistory() {
	isVersionHistoryOpen.value = false;
}

async function onReverted(updated: AgentResource) {
	agent.value = updated;
	agentName.value = updated.name;
	await Promise.all([
		fetchConfig(projectId.value, agentId.value),
		refreshConfigValidation(projectId.value, agentId.value),
	]);
	tasksReloadKey.value += 1;
}

/**
 * Pick the session the preview chat should bind to when no explicit one has been
 * chosen yet. Resume the latest private chat after the Preview list loads.
 */
function bindPreviewSession() {
	if (effectiveSessionId.value || previewSessionsLoading.value) return;
	selectLatestPreviewSession();
}

function selectLatestPreviewSession() {
	const latest = previewThreads.value[0];
	if (latest) {
		setSessionInUrl(latest.id);
		return;
	}
	onNewChat();
}

// Base hashes are captured when the edit is scheduled, not when the debounced
// save fires: a refresh landing in between would otherwise lend a stale
// snapshot the fresh hash and let it overwrite the newer server state.
interface ConfigAutosaveSnapshot {
	type: 'config';
	projectId: string;
	agentId: string;
	config: AgentJsonConfig;
	revision: number;
	/** `undefined` while the agent's config has not been fetched yet (e.g. before it is persisted). */
	baseConfigHash: string | null | undefined;
}

interface SkillAutosaveSnapshot {
	type: 'skill';
	projectId: string;
	agentId: string;
	skillId: string;
	skill: AgentSkill;
	baseSkillHash: string | undefined;
	availableTo?: AgentSkillAvailability;
}

interface McpAvailabilitySnapshot {
	type: 'mcp';
	projectId: string;
	agentId: string;
	enabled: boolean;
}

/**
 * Create the agent the first time the user actually configures something, so an
 * artifact that is only looked at never reaches the database. Every mutating
 * path funnels through here; the cached promise keeps the independent autosave
 * chains (config, skill, MCP) from racing into two agents.
 *
 * The agent is created under the already-minted `agentId`, so an agent-building
 * chat request on the same thread converges on this agent rather than a second
 * one: `artifactPersistAgent` creates-or-adopts, and the route-backed path
 * (no host, so no thread to prove ownership with) uses the strict REST create.
 *
 * Only fully acknowledged targets are memoized — for the host path that means
 * bound as well as created, so a retry after a failed binding goes back to the
 * host instead of silently declaring the artifact saved.
 */
interface PersistedAgent {
	agent: AgentCreationResource;
	configRevision?: number;
}

const persistFlights = new Map<string, Promise<PersistedAgent>>();
const persistedAgentsByTarget = new Map<string, PersistedAgent>();

function clearRoutePendingState(targetAgentId: string) {
	if (isArtifactMode.value) return;
	unsavedAgentIds.delete(targetAgentId);
	if (routePendingAgentId.value === targetAgentId) routePendingAgentId.value = null;
	const historyState = history.state as Record<string, unknown>;
	if (historyState[PENDING_AGENT_ID_STATE] !== targetAgentId) return;
	const { [PENDING_AGENT_ID_STATE]: _, ...state } = historyState;
	history.replaceState(state, '');
}

/**
 * The agent row behind a pending artifact, or null when it genuinely does not
 * exist yet — a 404 is the ordinary answer for a new-agent draft. Anything else
 * is propagated: guessing "absent" on an unclear failure risks drafting over a
 * real agent. The resource is returned rather than a boolean so the hydration
 * below doesn't read the same agent twice.
 */
async function probePendingAgentRow(
	targetProjectId: string,
	targetAgentId: string,
): Promise<AgentResource | null> {
	try {
		return await getAgent(rootStore.restApiContext, targetProjectId, targetAgentId);
	} catch (error) {
		if (isNotFoundError(error)) return null;
		throw error;
	}
}

/**
 * Agent whose row exists but whose host binding has not landed yet, so the next
 * mutation retries it. Not a reason to keep drafting: the row is real and
 * hydrated, and re-showing a blank draft over it is what the probe exists to
 * prevent.
 */
const unboundExistingAgent = ref<AgentResource | null>(null);

/**
 * Retire a stale pending marker whose agent row turned out to exist. Takes the
 * probed row rather than reading `agent.value`, which a stale target switch can
 * leave pointing at a different agent.
 */
async function adoptExistingPendingRow(existing: AgentResource): Promise<void> {
	if (!props.artifactPersistAgent) return;
	// `unboundExistingAgent` tracks one target, so a bind that settles after the
	// user moved on must not clear (or claim) the current target's retry state.
	const ownsRetryState = () => existing.id === agentId.value;
	try {
		await props.artifactPersistAgent({
			projectId: existing.projectId,
			agentId: existing.id,
			name: existing.name,
		});
		if (ownsRetryState()) unboundExistingAgent.value = null;
	} catch (error) {
		// Queued rather than surfaced: the artifact already shows the persisted
		// agent, so the only casualty is the thread binding.
		if (ownsRetryState()) unboundExistingAgent.value = existing;
		console.warn('Failed to bind an existing agent to its artifact', error);
	}
}

/** Retry a binding that failed after the probe, before the write it precedes. */
async function retryPendingBind(): Promise<void> {
	const existing = unboundExistingAgent.value;
	if (!existing || existing.id !== agentId.value) return;
	await adoptExistingPendingRow(existing);
}

async function createPendingAgent(
	targetProjectId: string,
	targetAgentId: string,
	name: string,
	initialConfig?: AgentJsonConfig,
): Promise<AgentCreationResource> {
	const request = {
		projectId: targetProjectId,
		agentId: targetAgentId,
		name,
		...(typeof route.query.folderId === 'string' ? { parentFolderId: route.query.folderId } : {}),
		config: initialConfig,
	};
	if (props.artifactPersistAgent) {
		return await props.artifactPersistAgent(request);
	}
	// Manual edits must also save when the Assistant thread is only a local draft.
	try {
		return await createAgent(rootStore.restApiContext, targetProjectId, name, {
			id: targetAgentId,
			parentFolderId: request.parentFolderId,
			config: initialConfig,
		});
	} catch (error) {
		// The Assistant agent builds a pending agent under this same id, so it can win the insert.
		const lostInsert = error instanceof ResponseError && error.httpStatusCode === 409;
		if (!aiThreadId.value || !lostInsert) throw error;
		const existing = await getAgent(rootStore.restApiContext, targetProjectId, targetAgentId);

		if (request.parentFolderId && existing.parentFolderId !== request.parentFolderId) {
			await moveAgent(
				rootStore.restApiContext,
				targetProjectId,
				targetAgentId,
				request.parentFolderId,
			);
			existing.parentFolderId = request.parentFolderId;
		}

		return { ...existing, config: null, configHash: null, adopted: true };
	}
}

function applyPersistedAgent(
	targetProjectId: string,
	targetAgentId: string,
	saved: PersistedAgent,
) {
	clearRoutePendingState(targetAgentId);
	if (isStaleAgentTarget(targetProjectId, targetAgentId)) return;
	isUnsaved.value = false;
	agent.value = saved.agent;
	if (!saved.agent.adopted) acceptCreation(targetProjectId, targetAgentId, saved.agent);
}

async function persistAgent(
	snapshot?: ConfigAutosaveSnapshot,
): Promise<PersistedAgent | undefined> {
	const targetProjectId = snapshot?.projectId ?? projectId.value;
	const targetAgentId = snapshot?.agentId ?? agentId.value;
	await retryPendingBind();
	if (!isUnsaved.value && !isStaleAgentTarget(targetProjectId, targetAgentId)) return;
	if (snapshot?.baseConfigHash !== undefined) return;
	const targetKey = `${targetProjectId}:${targetAgentId}`;
	const persisted = persistedAgentsByTarget.get(targetKey);
	if (persisted) {
		applyPersistedAgent(targetProjectId, targetAgentId, persisted);
		return persisted;
	}
	let flight = persistFlights.get(targetKey);
	if (!flight) {
		flight = (async () => {
			const initialConfig = snapshot?.config;
			const name =
				initialConfig?.name ?? localConfig.value?.name ?? locale.baseText('agents.new.defaultName');
			const created = await createPendingAgent(targetProjectId, targetAgentId, name, initialConfig);
			const saved = { agent: created, configRevision: snapshot?.revision };
			persistedAgentsByTarget.set(targetKey, saved);
			upsertProjectAgentsListCache(targetProjectId, created);
			applyPersistedAgent(targetProjectId, targetAgentId, saved);
			return saved;
		})();
		persistFlights.set(targetKey, flight);
	}
	try {
		return await flight;
	} finally {
		if (persistFlights.get(targetKey) === flight) persistFlights.delete(targetKey);
	}
}

async function ensureAgentPersisted(): Promise<void> {
	await persistAgent();
}

async function handleAutosaveConflict(snapshot: {
	projectId: string;
	agentId: string;
}): Promise<'stale'> {
	if (!isStaleAgentTarget(snapshot.projectId, snapshot.agentId)) {
		await onConfigUpdated();
		if (!isStaleAgentTarget(snapshot.projectId, snapshot.agentId)) {
			showMessage({
				title: locale.baseText('agents.builder.remoteChange.title'),
				message: locale.baseText('agents.builder.remoteChange.message'),
				type: 'warning',
			});
		}
	}
	return 'stale';
}

async function persistConfigSnapshot(
	snapshot: ConfigAutosaveSnapshot,
): Promise<'conflict' | Awaited<ReturnType<typeof updateConfig>>> {
	const creation = await persistAgent(snapshot);
	const persisted =
		creation ?? persistedAgentsByTarget.get(`${snapshot.projectId}:${snapshot.agentId}`);
	if (persisted?.agent.adopted && snapshot.baseConfigHash === undefined) return 'conflict';
	if (creation?.configRevision === snapshot.revision && creation.agent.config) {
		return {
			config: creation.agent.config,
			versionId: creation.agent.versionId,
			stale: isStaleAgentTarget(snapshot.projectId, snapshot.agentId),
		};
	}
	return await updateConfig(
		snapshot.projectId,
		snapshot.agentId,
		snapshot.config,
		snapshot.baseConfigHash === undefined
			? (persisted?.agent.configHash ?? null)
			: snapshot.baseConfigHash,
	);
}

async function saveConfig(snapshot: ConfigAutosaveSnapshot): Promise<AutosaveResult> {
	if (isEditingLocked.value) return 'skipped';
	let result: Awaited<ReturnType<typeof persistConfigSnapshot>>;
	try {
		result = await persistConfigSnapshot(snapshot);
	} catch (error) {
		if (!(error instanceof ResponseError) || error.httpStatusCode !== 409) throw error;
		result = 'conflict';
	}
	if (result === 'conflict') {
		configAutosave.reset();
		return await handleAutosaveConflict(snapshot);
	}
	return await finishConfigSave(snapshot, result);
}

async function finishConfigSave(
	snapshot: ConfigAutosaveSnapshot,
	result: Awaited<ReturnType<typeof updateConfig>>,
): Promise<AutosaveResult> {
	// The write landed regardless of staleness below — tell other surfaces
	// (e.g. canvas agent cards invalidate their capability-summary cache).
	agentsEventBus.emit('agentUpdated', { agentId: snapshot.agentId, source: 'agent-builder' });
	// Drop the response if the user has switched to a different agent in the
	// meantime — both `config` (handled inside useAgentConfig) and
	// `agent.versionId` would otherwise be polluted with values for the
	// previous agent.
	if (result.stale) return undefined;
	// Apply the server's config only if this is still the latest local edit.
	// The editor reports input before its debounced config update reaches this view.
	if (snapshot.revision === configEditRevision) config.value = result.config;
	if (localConfig.value?.name === snapshot.config.name) emit('name-saved', result.config.name);
	if (agent.value && agent.value.id === snapshot.agentId && result.versionId !== undefined) {
		agent.value = { ...agent.value, versionId: result.versionId };
	}
	try {
		await Promise.all([
			fetchAgent(snapshot.projectId, snapshot.agentId),
			refreshConfigValidation(snapshot.projectId, snapshot.agentId),
		]);
	} catch (error) {
		console.error(error);
	}
	if (isStaleAgentTarget(snapshot.projectId, snapshot.agentId)) return 'outdated';
	if (snapshot.revision !== configEditRevision) {
		invalidateConfigValidation();
		return 'outdated';
	}
	return undefined;
}

async function saveSkill(snapshot: SkillAutosaveSnapshot): Promise<AutosaveResult> {
	if (isEditingLocked.value) return 'skipped';
	await ensureAgentPersisted();
	let result;
	try {
		result = await updateAgentSkill(
			rootStore.restApiContext,
			snapshot.projectId,
			snapshot.agentId,
			snapshot.skillId,
			snapshot.skill,
			snapshot.baseSkillHash,
			snapshot.availableTo,
		);
	} catch (error) {
		if (error instanceof ResponseError && error.httpStatusCode === 409) {
			skillAutosave.reset();
			return await handleAutosaveConflict(snapshot);
		}
		throw error;
	}
	agentsEventBus.emit('agentUpdated', { agentId: snapshot.agentId, source: 'agent-builder' });
	if (agent.value?.id !== snapshot.agentId) return undefined;
	// A save makes a new version only when the content changed, so a new hash means the next
	// version. A draft that follows the latest version runs it.
	const versions = agent.value.skillVersions?.[snapshot.skillId];
	const savedNewVersion =
		!!versions && agent.value.skillHashes?.[snapshot.skillId] !== result.skillHash;
	agent.value = {
		...agent.value,
		versionId: result.versionId,
		...(versions && savedNewVersion
			? {
					skillVersions: {
						...agent.value.skillVersions,
						[snapshot.skillId]: {
							...versions,
							latest: versions.latest + 1,
							draft: versions.pinned ? versions.draft : versions.latest + 1,
						},
					},
				}
			: {}),
		skillHashes: {
			...(agent.value.skillHashes ?? {}),
			[snapshot.skillId]: result.skillHash,
		},
		skills: {
			...(agent.value.skills ?? {}),
			[snapshot.skillId]: result.skill,
		},
	};
	await refreshConfigValidation(snapshot.projectId, snapshot.agentId);
	return undefined;
}

// Debounce shorter than the workflow canvas' 1500ms — the publish button's
// "enabled" state is gated on the save landing, so a longer wait makes the
// UI feel laggy right after an edit.
const configAutosave = useAgentConfigAutosave<ConfigAutosaveSnapshot>({
	save: saveConfig,
	onError: (error: unknown) => {
		// Surface backend validation errors (e.g. incompatible workflow-tool
		// triggers or body nodes) so the user isn't left wondering why their
		// edit didn't stick. `localConfig` still holds the failed edit, so the
		// next successful autosave will persist it.
		showError(error, locale.baseText('agents.builder.saveError'));
	},
});
const skillAutosave = useAgentConfigAutosave<SkillAutosaveSnapshot>({
	save: saveSkill,
	onSaved: (snapshot) => {
		telemetry.track(TELEMETRY_EVENT.AGENTS.USER_SAVED_AGENT_SKILL, {
			agent_id: snapshot.agentId,
			skill_id: snapshot.skillId,
		});
	},
	onError: (error: unknown) => {
		showError(error, locale.baseText('agents.builder.skills.saveError'));
	},
});
// The MCP availability flag lives on the agent resource, not the JSON config,
// so it saves through its own autosave loop — while sharing the header's
// Saving/Saved indicator with config and skill edits.
const mcpAvailabilityOverride = ref<boolean | null>(null);
const agentAvailableInMcp = computed(
	() => mcpAvailabilityOverride.value ?? agent.value?.availableInMCP ?? false,
);

async function saveMcpAvailability(
	snapshot: McpAvailabilitySnapshot,
): Promise<'skipped' | undefined> {
	// The AI may be mutating this agent right now — mirrors `saveConfig`/`saveSkill`.
	if (isEditingLocked.value) return 'skipped';
	await ensureAgentPersisted();
	await mcpStore.toggleAgentMcpAccess(snapshot.agentId, snapshot.enabled);
	if (snapshot.enabled) {
		mcp.trackMcpAccessEnabledForAgent(snapshot.agentId);
	}
	if (isStaleAgentTarget(snapshot.projectId, snapshot.agentId)) return undefined;
	if (agent.value?.id === snapshot.agentId) {
		agent.value = { ...agent.value, availableInMCP: snapshot.enabled };
	}
	// Keep the override if the user flipped the switch again while this save
	// was in flight — the newer value has its own save chained behind us.
	if (mcpAvailabilityOverride.value === snapshot.enabled) {
		mcpAvailabilityOverride.value = null;
	}
	return undefined;
}

const mcpAutosave = useAgentConfigAutosave<McpAvailabilitySnapshot>({
	save: saveMcpAvailability,
	onError: (error: unknown) => {
		// Revert the optimistic toggle — unlike config edits there is no local
		// pending state that a later autosave would persist.
		mcpAvailabilityOverride.value = null;
		showError(error, locale.baseText('agents.toggleMCP.error.title'));
	},
});

function onCollectTracesUpdated(collectTraces: boolean) {
	if (!agent.value) return;
	agent.value = { ...agent.value, collectTraces };
}

function onToggleMcpAccess(enabled: boolean) {
	if (!agent.value) return;
	// Acquire the write lock before persisting any change.
	agentCollaborationStore.requestWriteAccess();
	mcpAvailabilityOverride.value = enabled;
	mcpAutosave.scheduleAutosave({
		type: 'mcp',
		projectId: projectId.value,
		agentId: agentId.value,
		enabled,
	});
}

const saveStatus = computed(() => {
	const statuses = [
		configAutosave.saveStatus.value,
		skillAutosave.saveStatus.value,
		mcpAutosave.saveStatus.value,
	];
	if (statuses.includes('saving')) {
		return 'saving';
	}
	if (statuses.includes('saved')) {
		return 'saved';
	}
	return 'idle';
});

async function settleAutosave() {
	await Promise.all([
		configAutosave.settleAutosave(),
		skillAutosave.settleAutosave(),
		mcpAutosave.settleAutosave(),
	]);
}

/** Acquire the write lock, then settle pending autosaves before a
 * revert-to-published. The lock is lazy — acquired on first mutating
 * action, released on inactivity — matching the workflow pattern. */
async function beforeRevertToPublished() {
	agentCollaborationStore.requestWriteAccess();
	await settleAutosave();
}

function cancelQueuedAutosaves() {
	configAutosave.cancelPendingAutosave();
	skillAutosave.cancelPendingAutosave();
	mcpAutosave.cancelPendingAutosave();
}

/**
 * Flushes every autosave loop. The result is the config save.
 * Set `isolateSideSaveErrors` so a skill or MCP failure does not change it.
 * Leave it unset when a failure must reject, so a route change can retry the edit.
 */
async function flushAutosaveLoops(isolateSideSaveErrors = false): Promise<AutosaveResult> {
	// Locked means the AI or another client is mutating this agent right now —
	// flushing a pending edit here would persist a stale full config over
	// their writes.
	if (isEditingLocked.value) {
		cancelQueuedAutosaves();
		return 'skipped';
	}
	const sideFlush = (flush: Promise<AutosaveResult>) =>
		isolateSideSaveErrors
			? flush.then(
					() => undefined,
					() => undefined,
				)
			: flush;
	const [configResult] = await Promise.all([
		configAutosave.flushAutosave(),
		sideFlush(skillAutosave.flushAutosave()),
		sideFlush(mcpAutosave.flushAutosave()),
	]);
	return configResult;
}

// Evals can rewrite the agent's instructions on the server. That reads the saved config, so
// pending local edits land first. Editing stays locked until the write is done and the config
// is reloaded; an edit made in between would be saved against the old config hash and hit a
// conflict. The reload runs even when the write threw, since the server may have saved first.
// A locked editor has nothing of its own to save: the server rejects the write on its own
// lock check.
const runConfigWrite: AgentConfigWrite = async (write) => {
	if (!isEditingLocked.value) await flushAutosaveLoops();
	configWriteInFlight.value = true;
	try {
		return await write();
	} finally {
		try {
			await onConfigUpdated();
		} catch (error) {
			handleArtifactRefreshError(error);
		} finally {
			configWriteInFlight.value = false;
		}
	}
};
provide(AGENT_SESSION_ASSISTANT_KEY, {
	isAvailable: computed(() => !isArtifactMode.value && instanceAiReady.value),
	async handoff(params) {
		/** A child session can target a different Agent. The panel guards the current route. */
		if (params.projectId !== projectId.value) return false;
		return await handoffToAssistantPanel(
			buildInstanceAiAgentPreviewHandoffContext(params),
			params.initialDraft,
		);
	},
});
provide(AGENT_CONFIG_WRITE_KEY, runConfigWrite);
provide(OPEN_AGENT_PREVIEW_KEY, {
	open: (sessionId?: string) => onOpenPreview(undefined, undefined, sessionId),
	canOpen: canOpenPreview,
	isRunnable: isBuilt,
	validationIssues: computed(() => configValidation.value?.issues ?? []),
});

async function flushAutosave(): Promise<AutosaveResult> {
	return await flushAutosaveLoops();
}

/**
 * Config outcome only. Skill and MCP saves still run. Their failures do not
 * change the result: a persisted cap must clear its budget stop. A later save
 * of that same cap would not try again.
 */
async function flushConfigAutosave(): Promise<AutosaveResult> {
	return await flushAutosaveLoops(true);
}

/** Flush variant for callers that await completion but not the save outcome. */
async function flushAutosaveIgnoringResult(): Promise<void> {
	await flushAutosave();
}

/** A failed save must not block a message to the embedded assistant, which can help fix the config. */
async function flushAutosaveBeforeAssistantSend(): Promise<void> {
	try {
		await flushAutosave();
	} catch {
		// The autosave already showed its own error toast.
	}
}

/**
 * The embedded assistant waits to mint its thread until a list-view starter is applied.
 * A failed save must not leave the panel without a thread: the failed edit stays queued
 * for a retry, and the assistant can help fix the config.
 */
async function beforeAiNewThread(): Promise<void> {
	const gate = starterReady;
	await gate?.promise;
	await flushAutosaveBeforeAssistantSend();
}

useEventListener(document, 'keydown', (event) => {
	if (!isCtrlKeyPressed(event) || event.key.toLowerCase() !== 's') return;
	event.preventDefault();
	void flushAutosave().catch(() => {});
});

/** Resolves false when the user chooses to stay on the agent after a failed save. */
async function flushPendingRouteDraftBeforeNavigation(): Promise<boolean> {
	if (!isRouteAgentPending.value || !isUnsaved.value) return true;
	try {
		await flushAutosave();
		return true;
	} catch {
		// The autosave already showed its error toast. A save that keeps failing (e.g. an
		// imported skill from another project) must not trap the user on this agent.
		const choice = await openAgentConfirmationModal({
			title: locale.baseText('agents.builder.leaveUnsaved.title'),
			description: locale.baseText('agents.builder.leaveUnsaved.description'),
			confirmButtonText: locale.baseText('agents.builder.leaveUnsaved.confirm'),
			cancelButtonText: locale.baseText('agents.builder.leaveUnsaved.cancel'),
			isDestructive: true,
		});
		if (choice !== MODAL_CONFIRM) return false;
		// Drop the failed edits so the unmount flush does not retry them.
		cancelQueuedAutosaves();
		return true;
	}
}

onBeforeRouteLeave(flushPendingRouteDraftBeforeNavigation);
onBeforeRouteUpdate(async (to) => {
	const nextProjectId = Array.isArray(to.params.projectId)
		? to.params.projectId[0]
		: to.params.projectId;
	const nextAgentId = Array.isArray(to.params.agentId) ? to.params.agentId[0] : to.params.agentId;
	if (nextProjectId === projectId.value && nextAgentId === agentId.value) return true;
	if (isRouteAgentPending.value) {
		return await flushPendingRouteDraftBeforeNavigation();
	}
	// An in-place switch skips the unmount flush, so persist queued edits here.
	// A failed save rejects and cancels the switch, so the edit stays for a retry.
	await flushAutosave();
	return true;
});

async function beforePreviewSend() {
	// Autosave failures already use their config/skill/MCP-specific error toasts.
	await flushAutosave();
	try {
		await ensureAgentPersisted();
	} catch (error) {
		showError(error, locale.baseText('agents.builder.preview.sendError'));
		throw error;
	}
}

async function beforeTestScenariosGenerate() {
	await flushAutosave();
	await ensureAgentPersisted();
}

/**
 * Raises a budget cap from a preview notice card. The card stays up (and
 * keeps blocking Send) until the new cap is persisted: a failed save must
 * not unblock the next run against the old cap. Offered only while the user
 * can edit the agent.
 */
async function onPreviewIncreaseBudget(payload: {
	field: BudgetAmountField;
	amount: number;
}): Promise<boolean> {
	if (!localConfig.value || !effectiveCanEditAgent.value) return false;
	const update = increasedBudgetConfig(localConfig.value, payload.field, payload.amount);
	if (!update) return false;
	onConfigFieldUpdate(update);
	try {
		// Only a persisted cap lifts the stop: a stale, skipped, or outdated
		// save means the next run would still stop against the old cap.
		return isPersistedSave(await flushConfigAutosave());
	} catch {
		return false;
	}
}

/**
 * Budget settings modal save. When the save persists a raised or removed cap,
 * clear the matching stop cards in the preview chat so Send unblocks — the
 * card's own increase flow is not the only way out of a stop.
 */
async function onBudgetSettingsSave(updates: Partial<AgentJsonConfig>) {
	const before = localConfig.value?.config?.guardrails?.budget;
	onConfigFieldUpdate(updates);
	const after = localConfig.value?.config?.guardrails?.budget;
	const clearedFields = raisedBudgetCaps(before, after);
	if (clearedFields.length === 0) return;
	// The flush awaits the network. The preview may show another agent or
	// session by the time it returns; that chat keeps its own stop.
	const target = {
		projectId: projectId.value,
		agentId: agentId.value,
		sessionId: effectiveSessionId.value,
	};
	try {
		if (!isPersistedSave(await flushConfigAutosave())) return;
	} catch {
		// The autosave onError toast already surfaced the failure.
		return;
	}
	if (
		target.projectId !== projectId.value ||
		target.agentId !== agentId.value ||
		target.sessionId !== effectiveSessionId.value
	) {
		return;
	}
	clearPreviewBudgetStops(clearedFields);
}

function clearPreviewBudgetStops(fields: BudgetAmountField[]) {
	previewChatPage.value?.clearBudgetStops(fields);
	previewDock.value?.clearBudgetStops(fields);
}

// Makes the lock a write boundary rather than only a disabled UI state: drop
// any autosave queued before the AI or another client took over this agent.
watch(isEditingLocked, (locked) => {
	if (!locked) return;
	cancelQueuedAutosaves();
	mcpAvailabilityOverride.value = null;
});

async function flushBeforePublish(): Promise<boolean> {
	const targetProjectId = projectId.value;
	const targetAgentId = agentId.value;

	agentCollaborationStore.requestWriteAccess();

	try {
		let result = await flushAutosave();

		if (isStaleAgentTarget(targetProjectId, targetAgentId)) return false;

		if (result === 'skipped' && !isEditingLocked.value && localConfig.value) {
			// Retry the current config after the lock clears. Its hash rejects intervening edits.
			replaceConfigAndScheduleSave(localConfig.value);
			result = await flushAutosave();
		}

		return isPersistedSave(result) && !isStaleAgentTarget(targetProjectId, targetAgentId);
	} catch {
		return false;
	}
}

/** Save current edits, then check whether the current draft can be published. */
async function refreshValidationBeforePublish(): Promise<boolean> {
	const targetProjectId = projectId.value;
	const targetAgentId = agentId.value;

	if (!(await flushBeforePublish())) return false;

	await refreshConfigValidation(targetProjectId, targetAgentId);
	if (isStaleAgentTarget(targetProjectId, targetAgentId)) return false;

	if (configValidation.value === null) return false;

	if (hasBlockingIssues(configValidation.value.issues)) return false;

	// Unpublished workflow tools do not disable the Publish button, but the
	// backend rejects the publish — surface them here instead of failing the
	// request (AGENT-1001).
	const unpublishedWorkflows = unpublishedWorkflowTools(
		configValidation.value.issues,
		localConfig.value?.tools ?? [],
		localConfig.value?.hitlConfigurations ?? [],
	);

	if (unpublishedWorkflows.length > 0) {
		uiStore.openModalWithData({
			name: AGENT_UNPUBLISHED_WORKFLOWS_MODAL_KEY,
			data: { workflows: unpublishedWorkflows },
		});

		return false;
	}

	return true;
}

function normalizeAgentMemoryConfig(config: AgentJsonConfig): AgentJsonConfig {
	return {
		...config,
		memory: {
			...config.memory,
			enabled: true,
			storage: 'n8n',
		},
	};
}

function onConfigFieldUpdate(updates: Partial<AgentJsonConfig>, meta?: { source: 'auto' }) {
	if (!localConfig.value) return;
	markConfigDraftEdited();
	// Acquire the write lock before persisting any change — the lock is
	// lazy (acquired on first edit, released on inactivity), matching the
	// workflow collaboration pattern.
	agentCollaborationStore.requestWriteAccess();
	// The persisted validation result no longer reflects the working copy —
	// Publish must not stay enabled against a result that predates this edit.
	invalidateConfigValidation();
	Object.assign(localConfig.value, updates);
	// Mirror identity edits onto the agent resource so the header reflects them
	// before the next fetch.
	if (updates.name !== undefined) {
		syncAgentIdentityFromConfig(localConfig.value);
	}
	// An auto-applied default (e.g. the seeded model) must not persist a pending
	// agent on its own — it rides along with the draft and is saved by the first
	// real edit or an assistant build instead. Except when a real edit's save is
	// already queued OR in flight: that snapshot was deep-copied before this
	// update landed, so it must be rescheduled (chained behind an in-flight one
	// if needed) to pick up the merged config.
	const ridesAlongWithDraft = meta?.source === 'auto' && isUnsaved.value;
	if (ridesAlongWithDraft && !configAutosave.hasPendingSave.value) return;

	configAutosave.scheduleAutosave({
		projectId: projectId.value,
		agentId: agentId.value,
		type: 'config',
		// The memory toggle is gone, but older agent configs may still have
		// session memory disabled. Normalize on save so legacy configs are
		// corrected the next time the user makes a real edit, without mutating
		// config during component mount.
		config: normalizeAgentMemoryConfig(copyAgentConfig(localConfig.value)),
		revision: configEditRevision,
		baseConfigHash: configHash.value,
	});
}

// Capability-section handlers (tools, skills, tasks, triggers). Extracted so the
// agent node's NDV can reuse them with its own config/skill autosave funnels.
const caps = useAgentCapabilitiesActions({
	localConfig,
	agent,
	projectId,
	agentId,
	connectedTriggers,
	ensureAgentPersisted,
	flushConfigSave: flushConfigAutosave,
	flushSkillSave: skillAutosave.flushAutosave,
	beforeAgentMutation: flushAutosaveIgnoringResult,
	refreshAgentAfterMutation: onConfigUpdated,
	validationIssues: computed(() => configValidation.value?.issues ?? []),
	canEditAgent: effectiveCanEditAgent,
	scheduleConfigUpdate: onConfigFieldUpdate,
	scheduleSkillSave: ({ skillId, skill, availableTo }) => {
		// Acquire the write lock before persisting any change.
		agentCollaborationStore.requestWriteAccess();
		// The persisted validation result no longer reflects the working copy —
		// mirrors `onConfigFieldUpdate`'s invalidation before scheduling a config autosave.
		invalidateConfigValidation();
		skillAutosave.scheduleAutosave({
			type: 'skill',
			projectId: projectId.value,
			agentId: agentId.value,
			skillId,
			skill,
			baseSkillHash: agent.value?.skillHashes?.[skillId],
			...(availableTo ? { availableTo } : {}),
		});
	},
	telemetry: {
		trackOpenedToolFromList: builderTelemetry.trackOpenedToolFromList,
		trackOpenedSkillFromList: builderTelemetry.trackOpenedSkillFromList,
		trackOpenedAddSkillModal: builderTelemetry.trackOpenedAddSkillModal,
		trackTriggerAdded: builderTelemetry.trackTriggerAdded,
		trackTriggerRemoved: builderTelemetry.trackTriggerRemoved,
	},
});
// Top-level alias so the template auto-unwraps the ref (nested `caps.appliedSkills`
// access is not unwrapped by the template compiler).
const appliedSkills = caps.appliedSkills;

function replaceConfigAndScheduleSave(nextConfig: AgentJsonConfig) {
	markConfigDraftEdited();
	invalidateConfigValidation();
	localConfig.value = copyAgentConfig(nextConfig);
	syncAgentIdentityFromConfig(localConfig.value);
	configAutosave.scheduleAutosave({
		projectId: projectId.value,
		agentId: agentId.value,
		type: 'config',
		config: normalizeAgentMemoryConfig(copyAgentConfig(localConfig.value)),
		revision: configEditRevision,
		baseConfigHash: configHash.value,
	});
}

function templateStarterMessage(template: AgentTemplate): PendingFirstMessage {
	return {
		message: locale.baseText('agents.builder.templates.prompt', {
			interpolate: {
				name: locale.baseText(template.labelKey),
				description: locale.baseText(template.descriptionKey),
			},
		}),
		authorship: {
			kind: 'prefill',
			prefillType: 'template_adjustment',
			prefillId: template.id,
		},
	};
}

// Apply a starter template to a blank agent: writes instructions and tools,
// pre-connects any channel triggers, and creates scheduled tasks. Refuses
// (with a toast) once the agent already has content — the intro is for a first build.
// Returns false when the prompt must not be sent.
async function applyTemplateConfig(template: AgentTemplate): Promise<boolean> {
	if (!localConfig.value) return false;
	const next = applyAgentTemplate(
		localConfig.value,
		template,
		locale.baseText('agents.new.defaultName'),
	);
	if (!next) {
		showMessage({
			title: locale.baseText('agents.builder.templates.notBlank.title'),
			message: locale.baseText('agents.builder.templates.notBlank.message'),
			type: 'warning',
		});
		return false;
	}
	replaceConfigAndScheduleSave(next);
	// Derive trigger chips from the applied integrations so the two stay in
	// sync — the template's draft entries plus a default n8n Chat it kept.
	connectedTriggers.value = (next.integrations ?? []).map((i) => i.type);
	templateApplied.value = true;
	// Persist the template config before the task writes and the chat message.
	const targetProjectId = projectId.value;
	const targetAgentId = agentId.value;
	try {
		await flushAutosave();
	} catch {
		// Invalid tool fields are expected in draft mode; the chat message
		// should still reach the assistant.
	}
	// The user may have opened another agent while the save was in flight.
	// The panel ref now belongs to that agent, so this prompt must not follow.
	if (isStaleAgentTarget(targetProjectId, targetAgentId)) return false;
	// Task creation writes the task ref into the server config and changes its
	// hash. Reload that config before the assistant prompt: the tasks counter
	// only refreshes task bodies, and the update push skips this tab. A later
	// edit would otherwise save against the old hash, get a 409, and lose the
	// change when the conflict reload lands.
	if (template.tasks?.length) {
		let tasksCreated = false;
		try {
			await ensureAgentPersisted();
			for (const task of template.tasks) {
				if (isStaleAgentTarget(targetProjectId, targetAgentId)) return false;
				await createAgentTask(rootStore.restApiContext, targetProjectId, targetAgentId, {
					...task,
					enabled: true,
				});
				tasksCreated = true;
			}
		} catch (error) {
			if (!isStaleAgentTarget(targetProjectId, targetAgentId)) {
				showError(error, locale.baseText('agents.builder.tasks.saveError'));
			}
		}
		if (isStaleAgentTarget(targetProjectId, targetAgentId)) return false;
		// A created task already changed the hash. Do not prompt the assistant
		// until this tab has reloaded that config.
		if (tasksCreated) {
			const refreshed = await refreshConfigAfterTemplateTasks(targetProjectId, targetAgentId);
			if (!refreshed || isStaleAgentTarget(targetProjectId, targetAgentId)) return false;
		}
	}
	return !isStaleAgentTarget(targetProjectId, targetAgentId);
}

async function settlePendingStarter() {
	const gate = starterReady;
	starterInFlight = true;
	try {
		const starter = currentStarter();
		if (!starter) return;
		if (starter.kind === 'prompt') {
			const text = starter.text.trim();
			if (text) {
				pendingStarterMessage.value = { message: text, authorship: USER_TYPED_MESSAGE };
			}
			return;
		}
		const template = AGENT_TEMPLATES.find((entry) => entry.id === starter.templateId);
		if (!template) return;
		if (await applyTemplateConfig(template)) {
			pendingStarterMessage.value = templateStarterMessage(template);
		}
	} finally {
		starterInFlight = false;
		if (starterReady === gate) settleStarter();
	}
}

const isApplyingTemplate = ref(false);

async function onApplyTemplate(template: AgentTemplate) {
	if (isApplyingTemplate.value) return;
	isApplyingTemplate.value = true;
	try {
		if (!(await applyTemplateConfig(template))) return;
		const templateIndex = AGENT_TEMPLATES.findIndex((entry) => entry.id === template.id);
		// Send the template prompt to the assistant right away so it starts
		// building. The prompt format is "Build {name} agent to {description}".
		// Catalog positions are one-based, matching the home-screen suggestion list.
		aiPanelRef.value?.submitSuggestion({
			prompt: templateStarterMessage(template).message,
			suggestionId: template.id,
			suggestionKind: 'prompt',
			position: templateIndex >= 0 ? templateIndex + 1 : 0,
			suggestionCatalogVersion: AGENT_TEMPLATE_SUGGESTIONS_VERSION,
			prefillType: 'template_adjustment',
		});
	} finally {
		isApplyingTemplate.value = false;
	}
}

/** Reload the config after task creation. One retry, then stop. */
async function refreshConfigAfterTemplateTasks(
	targetProjectId: string,
	targetAgentId: string,
): Promise<boolean> {
	let lastError: unknown;
	for (let attempt = 0; attempt < 2; attempt += 1) {
		if (isStaleAgentTarget(targetProjectId, targetAgentId)) return false;
		try {
			await onConfigUpdated();
			return !isStaleAgentTarget(targetProjectId, targetAgentId);
		} catch (error) {
			lastError = error;
		}
	}
	if (!isStaleAgentTarget(targetProjectId, targetAgentId)) {
		showError(lastError, locale.baseText('agents.builder.tasks.saveError'));
	}
	return false;
}

function persistMissingPersonalisationGradient() {
	if (!effectiveCanEditAgent.value) return;
	if (!localConfig.value) return;

	const nextConfig = addMissingAgentPersonalisation(localConfig.value);
	if (!nextConfig) return;

	replaceConfigAndScheduleSave(nextConfig);
}

async function onConfigUpdated(
	targetProjectId: string = projectId.value,
	targetAgentId: string = agentId.value,
): Promise<boolean> {
	// Modal flows (e.g. skill creation) write through their own API calls, not
	// `saveConfig` — notify other surfaces (canvas agent cards) here too.
	agentsEventBus.emit('agentUpdated', { agentId: targetAgentId, source: 'agent-builder' });
	await Promise.all([
		fetchAgent(targetProjectId, targetAgentId),
		fetchConfig(targetProjectId, targetAgentId),
		refreshConfigValidation(targetProjectId, targetAgentId),
	]);
	if (isStaleAgentTarget(targetProjectId, targetAgentId)) return false;
	// Refresh the connected-trigger list so chips reflect builder writes
	// without waiting for a tab switch. Mirrors the initial baseline fetch.
	const integrations = await ensureIntegrationsCatalog(targetProjectId).catch(() => []);
	if (isStaleAgentTarget(targetProjectId, targetAgentId)) return false;
	const triggerTypes = withN8nChat(integrations).map((i) => i.type);
	const connected = await builderTelemetry.fetchInitialTriggersBaseline(triggerTypes);
	if (isStaleAgentTarget(targetProjectId, targetAgentId)) return false;
	if (connected) connectedTriggers.value = connected;
	tasksReloadKey.value += 1;
	return true;
}

async function refreshArtifactShell() {
	await settleAutosave();
	await onConfigUpdated();
}

function handleArtifactRefreshError(error: unknown) {
	showError(error, locale.baseText('agents.builder.loadError'));
}

/**
 * The assistant can build a route-pending agent under the id this view minted.
 * Once the refetch above confirms the row exists, treat it as persisted the same
 * way `ensureAgentPersisted` does, so a reload never re-enters pending mode.
 */
function onAgentUpdateRefreshed(source?: string) {
	if (source !== 'instance-ai') return;
	if (!isRouteAgentPending.value || !isUnsaved.value || !agent.value) return;
	isUnsaved.value = false;
	clearRoutePendingState(agentId.value);
}

let externalRefreshTimer: ReturnType<typeof setTimeout> | undefined;
let externalUpdateTimer: ReturnType<typeof setTimeout> | undefined;
let externalUpdateAgeTimer: ReturnType<typeof setInterval> | undefined;
let externalUpdateAt = 0;
const recentExternalUpdate = ref<PushPayload<'agentUpdated'> | null>(null);
const externalUpdateAgeMinutes = ref(0);
const externalUpdateTime = computed(() =>
	locale.baseText('agents.builder.externalUpdate.time', {
		adjustToNumber: externalUpdateAgeMinutes.value,
		interpolate: { count: externalUpdateAgeMinutes.value },
	}),
);
const externalUpdateMessage = computed(() =>
	locale.baseText('agents.builder.externalUpdate.mcp', {
		interpolate: { time: externalUpdateTime.value },
	}),
);

function clearExternalUpdate() {
	clearTimeout(externalUpdateTimer);
	clearInterval(externalUpdateAgeTimer);
	externalUpdateAt = 0;
	externalUpdateAgeMinutes.value = 0;
	recentExternalUpdate.value = null;
}

watch([projectId, agentId], clearExternalUpdate);

const canApplyPushedAgentUpdate = computed(
	() =>
		!isEditingLocked.value &&
		!configAutosave.hasPendingSave.value &&
		!skillAutosave.hasPendingSave.value &&
		!mcpAutosave.hasPendingSave.value,
);

/**
 * Refetch, then run the "mark pending agent persisted" continuation — but only
 * against the agent the refresh was scheduled for. Both the timer callback and
 * the idle replay below capture their target up front and race an `await`, so
 * a target switch in between must not let A's refresh mark pending agent B
 * persisted.
 */
async function refreshAndMarkUpdated(
	targetProjectId: string,
	targetAgentId: string,
	source?: string,
) {
	await refreshArtifactShell();
	if (isStaleAgentTarget(targetProjectId, targetAgentId)) return;
	onAgentUpdateRefreshed(source);
}

function scheduleExternalRefresh(onlyWhenIdle = false, source?: string) {
	clearTimeout(externalRefreshTimer);
	const targetProjectId = projectId.value;
	const targetAgentId = agentId.value;
	externalRefreshTimer = setTimeout(() => {
		// A push that lands mid-autosave is deferred, not dropped: if the local
		// write was accepted first there is no 409 to catch the newer remote
		// state, so this tab would keep the older config. Replayed once idle.
		if (onlyWhenIdle && !canApplyPushedAgentUpdate.value) {
			pendingExternalRefresh.value = true;
			pendingExternalRefreshSource = source;
			return;
		}
		void refreshAndMarkUpdated(targetProjectId, targetAgentId, source).catch(
			handleArtifactRefreshError,
		);
	}, getDebounceTime(400));
}

watch(canApplyPushedAgentUpdate, (idle) => {
	if (idle && initialized.value) {
		void replayPendingExternalRefresh().catch(handleArtifactRefreshError);
	}
});

function onExternalAgentUpdated(event?: AgentUpdatedEvent) {
	if (event?.source === 'agent-builder') return;
	if (!event?.agentId || event.agentId !== agentId.value) return;
	// Mid-initialize the write may have landed after initialize()'s own config
	// fetch already resolved, so queue a replay instead of dropping the event.
	if (!initialized.value) {
		pendingExternalRefresh.value = true;
		pendingExternalRefreshSource = event.source;
		return;
	}
	scheduleExternalRefresh(event.source === 'push', event.source);
}

function onAgentPushMessage(event: PushMessage) {
	if (
		event.type !== 'agentUpdated' ||
		event.data.projectId !== projectId.value ||
		event.data.agentId !== agentId.value
	) {
		return;
	}
	if (event.data.source === 'mcp') {
		clearExternalUpdate();
		recentExternalUpdate.value = event.data;
		externalUpdateAt = Date.now();
		externalUpdateTimer = setTimeout(clearExternalUpdate, AGENT_EXTERNAL_UPDATE_NOTICE_DURATION);
		externalUpdateAgeTimer = setInterval(() => {
			externalUpdateAgeMinutes.value = Math.floor((Date.now() - externalUpdateAt) / TIME.MINUTE);
		}, TIME.MINUTE);
	}
	onExternalAgentUpdated({ agentId: event.data.agentId, source: 'push' });
}

async function replayPendingExternalRefresh() {
	if (!pendingExternalRefresh.value) return;
	pendingExternalRefresh.value = false;
	const source = pendingExternalRefreshSource;
	pendingExternalRefreshSource = undefined;
	await refreshAndMarkUpdated(projectId.value, agentId.value, source);
}

agentsEventBus.on('agentUpdated', onExternalAgentUpdated);
pushConnectionStore.pushConnect();
const removeAgentUpdateListener = pushConnectionStore.addEventListener(onAgentPushMessage);

// Serves a request from outside the builder to focus the eval surface (the
// assistant's post-setup suggestion). `immediate` so a request raised before
// this builder mounted is still honoured — which is the normal case, since the
// assistant reveals the agent artifact as part of accepting the suggestion.
watch(
	[() => agentEvalsStore.pendingEvalsFocus, agentId, mainTabOptions, initialized, isUnsaved],
	() => {
		if (!agentEvalsStore.pendingEvalsFocus) return;
		// Assistant requests can generate cases, which requires a saved Agent.
		if (!initialized.value || isUnsaved.value) return;
		// Keep focus requests pending while the Evals feature flag is off.
		if (!mainTabOptions.value.some((option) => option.value === 'evals')) return;

		const request = agentEvalsStore.consumeEvalsFocus(agentId.value);
		if (!request) return;
		activeMainTab.value = 'evals';
		if (request.generate) void onGenerateEvalCases();
	},
	{ immediate: true },
);

const folderMoveAction = ref<AgentFolderAction | null>(null);

const headerActions = computed(() => {
	const actions: Array<ActionDropdownItem<string>> = [];

	if (
		agent.value &&
		!isUnsaved.value &&
		effectiveCanEditAgent.value &&
		settingsStore.isFoldersFeatureEnabled
	) {
		actions.push({
			id: 'move-folder',
			label: locale.baseText('agents.folders.move'),
			icon: 'folder',
		});
	}

	// Same order as the workflow menu: description and favorite first, then import/export.
	if (effectiveCanEditAgent.value) {
		actions.push({
			id: 'edit-description',
			label: locale.baseText('agents.builder.editDescription'),
			icon: 'tags',
		});
	}

	if (agent.value) {
		actions.push({
			id: 'toggleFavorite',
			label:
				isFavorite.value === true
					? locale.baseText('favorites.remove')
					: locale.baseText('favorites.add'),
			icon: isFavorite.value === true ? 'star-filled' : 'star',
		});
	}

	actions.push({
		id: 'export-json',
		label: locale.baseText('agents.builder.exportJson' as BaseTextKey),
		icon: 'arrow-block-up',
		divided: actions.length > 0,
	});

	if (effectiveCanEditAgent.value) {
		actions.push({
			id: 'import-json',
			label: locale.baseText('agents.builder.importJson' as BaseTextKey),
			icon: 'arrow-block-down',
		});
	}

	actions.push({
		id: 'version-history',
		label: locale.baseText('menuActions.versionHistory'),
		icon: 'history',
		disabled: !agent.value || isUnsaved.value || isAiPanelFullWidth.value,
		divided: true,
	});

	return [...actions, ...archiveHeaderActions.value];
});

const archiveHeaderActions = computed((): Array<ActionDropdownItem<string>> => {
	if (!canDeleteAgent.value || isUnsaved.value) return [];
	if (!isAgentArchived.value) {
		return [
			{
				id: 'archive',
				label: locale.baseText('menuActions.archive'),
				icon: 'archive',
				divided: true,
			},
		];
	}
	return [
		{
			id: 'unarchive',
			label: locale.baseText('menuActions.unarchive'),
			icon: 'archive-restore',
			divided: true,
		},
		{ id: 'delete', label: locale.baseText('agents.builder.deleteAgent'), icon: 'trash-2' },
	];
});

async function onArchiveAgent() {
	const target = agent.value;
	const targetProjectId = projectId.value;
	const targetAgentId = agentId.value;
	if (!target) return;
	// Save pending edits first. The backend rejects edits to an archived agent.
	// A locked editor has no edits of its own to save.
	if (!isEditingLocked.value && !(await flushBeforePublish())) return;
	if (isStaleAgentTarget(targetProjectId, targetAgentId)) return;
	const updated = await archive(target);
	if (updated && !isStaleAgentTarget(targetProjectId, targetAgentId)) onUnpublished(updated);
}

async function onUnarchiveAgent() {
	const target = agent.value;
	const targetProjectId = projectId.value;
	const targetAgentId = agentId.value;
	if (!target) return;
	const updated = await unarchive(target);
	if (updated && !isStaleAgentTarget(targetProjectId, targetAgentId)) onUnpublished(updated);
}

async function exportAgentJson() {
	if (!localConfig.value) return;

	try {
		await flushAutosave();
	} catch {
		return;
	}
	if (!localConfig.value) return;

	const blob = new Blob([`${JSON.stringify(localConfig.value, null, 2)}\n`], {
		type: 'application/json',
	});
	const url = URL.createObjectURL(blob);
	const name = localConfig.value.name.trim().replace(/[\\/:*?"<>|]+/g, '-') || 'agent';
	const link = Object.assign(document.createElement('a'), {
		href: url,
		download: `${name}.json`,
	});
	document.body.appendChild(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
}

function openImportJsonModal() {
	if (!effectiveCanEditAgent.value) return;

	uiStore.openModalWithData({
		name: AGENT_JSON_IMPORT_MODAL_KEY,
		data: {
			onConfirm: replaceConfigAndScheduleSave,
		},
	});
}

function openDescriptionModal() {
	if (!localConfig.value) return;
	const targetAgentId = agentId.value;

	uiStore.openModalWithData({
		name: AGENT_DESCRIPTION_MODAL_KEY,
		data: {
			agentName: localConfig.value.name,
			description: localConfig.value.description ?? '',
			onConfirm: (description: string) => {
				// The modal outlives navigation: drop the edit if another agent is open now.
				if (agentId.value !== targetAgentId) return;
				// Send '' to clear: the backend keeps the stored value for omitted fields.
				onConfigFieldUpdate({ description });
			},
		},
	});
}

/**
 * Saves through the same path as `openDescriptionModal`. The channel modal
 * connects n8n Chat once this resolves, so the save must land first: a config
 * save that lands later would carry `integrations` without n8n Chat.
 */
async function saveN8nChatDescription(description: string): Promise<void> {
	const targetAgentId = agentId.value;
	if (description !== (localConfig.value?.description ?? '')) {
		onConfigFieldUpdate({ description });
	}
	// Flush even with nothing queued: it retries a snapshot that a failed save
	// put back, and rethrows the error of a failed debounced save.
	if (!isEditingLocked.value) await configAutosave.flushAutosave();
	// A locked editor, a conflict reload or an agent switch ends the flush
	// without this description.
	if (
		agentId.value !== targetAgentId ||
		isEditingLocked.value ||
		(localConfig.value?.description ?? '') !== description
	) {
		throw new Error(locale.baseText('agents.channels.n8nChat.description.saveError'));
	}
}

async function onHeaderAction(action: string) {
	if (action === 'move-folder') {
		if (isUnsaved.value) {
			return;
		}

		folderMoveAction.value = {
			mode: 'moveAgent',
			id: agentId.value,
			name: agent.value?.name,
			parentFolderId: agent.value?.parentFolderId,
		};

		return;
	}

	if (action === 'edit-description') {
		openDescriptionModal();
		return;
	}
	if (action === 'version-history') {
		onOpenVersionHistory();
		return;
	}
	if (action === 'export-json') {
		await exportAgentJson();
		return;
	}
	if (action === 'import-json') {
		openImportJsonModal();
		return;
	}
	if (action === 'toggleFavorite') {
		await favoritesStore.toggleFavorite(agentId.value, 'agent');
		return;
	}
	if (action === 'archive') {
		await onArchiveAgent();
		return;
	}
	if (action === 'unarchive') {
		await onUnarchiveAgent();
		return;
	}
	if (action === 'delete') {
		const confirmed = await openAgentConfirmationModal({
			title: locale.baseText('agents.delete.modal.title', {
				interpolate: { name: agentName.value },
			}),
			description: locale.baseText('agents.delete.modal.description', {
				interpolate: { name: agentName.value },
			}),
			isDestructive: true,
			confirmButtonText: locale.baseText('agents.delete.modal.button.delete'),
			cancelButtonText: locale.baseText('generic.cancel'),
		});
		if (confirmed !== MODAL_CONFIRM) return;

		// Drop any pending edits before navigation — the agent is being deleted and
		// the unmount flush must not save against it.
		await settleAutosave();
		configAutosave.cancelPendingAutosave();
		skillAutosave.cancelPendingAutosave();
		const capturedProjectId = projectId.value;

		try {
			await deleteAgent(rootStore.restApiContext, capturedProjectId, agentId.value);
			removeProjectAgentFromListCache(capturedProjectId, agentId.value);
			favoritesStore.removeFavoriteLocally(agentId.value, 'agent');
		} catch (error) {
			showError(error, locale.baseText('agents.builder.deleteError'));
			return;
		}

		// Clear local agent state before router.replace so the component teardown
		// doesn't keep rendering data for an agent that no longer exists.
		agent.value = null;
		localConfig.value = null;
		// Targeted: an untargeted emit clears the whole capability-summary cache
		// and forces every mounted card/NDV for *unrelated* agents to refetch.
		agentsEventBus.emit('agentUpdated', { agentId: agentId.value, source: 'agent-builder' });

		// Target path. Built as a plain string rather than via a named route so
		// there's no risk of a named-route resolution race during the agent
		// component's teardown (a cause of the navigation silently failing).
		const targetPath = `/projects/${capturedProjectId}/agents`;

		try {
			await router.replace(targetPath);
		} catch {
			// Vue Router occasionally rejects with NavigationFailure during
			// teardown; fall through to the hard-navigate below so the user
			// always ends up on the list page.
		}

		// Safety net: if the SPA router didn't actually leave the agent route
		// (a guard rejected, a redirect kicked in, etc.), force a full browser
		// navigation to the list page. Without this, a failed SPA navigation
		// leaves the user stranded on a page for an agent that no longer
		// exists server-side.
		await nextTick();
		if (route.params.agentId) {
			window.location.assign(targetPath);
		}
	}
}

/**
 * Stand-in for the resource the create endpoint would have returned, so the
 * editor and its children can treat an unsaved agent like any other freshly
 * created one instead of every consumer having to handle a null agent.
 */
function draftAgentResource(personalisation: AgentJsonConfig['personalisation']): AgentResource {
	const now = new Date().toISOString();

	return {
		resourceType: 'agent',
		id: agentId.value,
		name: locale.baseText('agents.new.defaultName'),
		projectId: projectId.value,
		parentFolderId: typeof route.query.folderId === 'string' ? route.query.folderId : null,
		project: null,
		isArchived: false,
		availableInMCP: false,
		collectTraces: false,
		isRunnable: false,
		hasPublishHistory: false,
		hasVersionHistory: false,
		createdAt: now,
		updatedAt: now,
		versionId: null,
		activeVersionId: null,
		config: personalisation
			? {
					name: locale.baseText('agents.new.defaultName'),
					model: '',
					instructions: '',
					personalisation,
				}
			: null,
		configHash: null,
		tools: {},
		skills: {},
		skillHashes: {},
		outdatedSkillIds: [],
		skillVersions: {},
		activeVersion: null,
	};
}

/**
 * True while a genuine target switch still owes the autosave-loop reset.
 * Set synchronously when a switching `initialize()` begins; cleared only by
 * `resetAutosaveLoops()`, so a same-target preserveState init that supersedes
 * the switching init inherits the obligation instead of dropping it.
 */
let autosaveResetPending = false;

function resetAutosaveLoops() {
	configAutosave.reset();
	skillAutosave.reset();
	mcpAutosave.reset();
	autosaveResetPending = false;
}

async function initialize({ preserveState = false }: { preserveState?: boolean } = {}) {
	const sessionsFetchRequestId = ++latestSessionsFetchRequestId;
	const targetProjectId = projectId.value;
	const targetAgentId = agentId.value;
	const targetAgentPending = isAgentPending.value;
	const targetArtifactPending = props.artifactAgentPending;
	const isCurrentInitialization = () =>
		!disposed && sessionsFetchRequestId === latestSessionsFetchRequestId;
	clearTimeout(externalRefreshTimer);
	// A refresh queued for the previous agent must not fire against this one.
	if (!preserveState) {
		initialized.value = false;
		sessionsStore.reset();
	}
	// A refresh queued before this (re)initialize is obsolete: it targeted the
	// agent that was current when the event fired, and the fetches below return
	// fresh data anyway. Only events arriving during this init need replaying.
	pendingExternalRefresh.value = false;
	try {
		if (preserveState) {
			// A same-ID pending → persisted hydration can supersede a genuine
			// A→B switch whose drain is still in flight. That switch's reset is
			// still owed — without it B inherits A's indicator and the flush
			// below would rethrow A's lastSaveError and abort B's init. The
			// loops only hold A's residue here (B can't schedule edits while
			// `initialized` is false), so resetting first is safe.
			if (autosaveResetPending) resetAutosaveLoops();
			// Same-agent hydration (pending → persisted): flush queued
			// config/skill/MCP snapshots before fetching so settle doesn't
			// drop a pending debounce. When AI-locked, flush cancels stale
			// queues and settle waits for in-flight writes.
			await flushAutosave();
			await settleAutosave();
		} else {
			// The reset obligation belongs to the target switch, not this init
			// instance: a same-target preserveState init that supersedes us
			// picks it up via this flag. Only `resetAutosaveLoops` clears it.
			autosaveResetPending = true;
			// Persist a pending MCP toggle before the new agent can replace its
			// snapshot. Other pending edits remain governed by their existing
			// switch/revert behavior.
			try {
				await Promise.all([
					configAutosave.settleAutosave(),
					skillAutosave.settleAutosave(),
					mcpAutosave.flushAutosave(),
				]);
			} finally {
				// Genuine A→B switch: always detach A's autosave loop from
				// `saveStatus`/`lastSaveError`, even when the drain throws —
				// otherwise B inherits A's indicator and A's lastSaveError
				// would abort B's later flush/publish. A stale init must not
				// reset: a newer genuine switch owns its own reset, and a newer
				// same-target hydration takes this one over via the flag.
				if (isCurrentInitialization()) resetAutosaveLoops();
			}
		}
		if (!isCurrentInitialization()) return;
		if (!preserveState) {
			agent.value = null;
			agentName.value = '';
			mcpAvailabilityOverride.value = null;
			activeChatSessionId.value = null;
			localConfig.value = null;
			connectedTriggers.value = [];
			setAiPanelFullWidth(openedForPendingAgent.value);
			resetAgentKnowledge();
			repointConfig(targetProjectId, targetAgentId);
			repointConfigValidation(targetProjectId, targetAgentId);
		}

		// An artifact's pending marker can be stale — the chat may have created the
		// agent under this id, or a previous session's binding write may have failed
		// — and a blank draft over an existing row would autosave itself over that
		// row on the first edit. So confirm the row is really absent before
		// drafting. Only artifacts need this: a route-backed draft's id is minted
		// milliseconds earlier by the entry point and no other writer can reach it,
		// so the probe would be a guaranteed 404 on every "New agent" click.
		// A route draft recovered from `unsavedAgentIds` (no history marker) was
		// left at some point, and the assistant may have saved it meanwhile.
		const recoveredRouteDraft =
			targetAgentPending && !targetArtifactPending && !historyMarksAgentPending(targetAgentId);
		const probedAgent =
			targetArtifactPending || recoveredRouteDraft
				? await probePendingAgentRow(targetProjectId, targetAgentId)
				: null;
		if (!isCurrentInitialization()) return;

		// An agent that does not exist yet has nothing to fetch: stand up the same
		// blank config the backend would have written, and let the first edit
		// create it (see `ensureAgentPersisted`). The personalisation backfill is
		// skipped too — it schedules a save, which would persist on mount alone.
		unboundExistingAgent.value = null;
		isUnsaved.value = targetAgentPending && !probedAgent;
		if (isUnsaved.value) {
			if (!preserveState) setAiPanelFullWidth(canEditAgent.value);
			const draftConfig: AgentJsonConfig = {
				name: locale.baseText('agents.new.defaultName'),
				model: '',
				instructions: '',
				tools: [],
				skills: [],
				// New agents start available in n8n Chat, as the backend's own create does.
				...(isAgentsN8nChatFlag.value
					? { integrations: [{ type: N8N_CHAT_INTEGRATION_TYPE, credentialId: '' }] }
					: {}),
			};
			// Seed the icon and gradient the backfill would normally add, so the
			// draft looks like any other new agent and the first save carries them.
			// Seeded rather than backfilled because the backfill schedules a save,
			// which would persist the agent on mount.
			localConfig.value = addMissingAgentPersonalisation(draftConfig) ?? draftConfig;
			connectedTriggers.value = (localConfig.value.integrations ?? []).map(({ type }) => type);
			agent.value = draftAgentResource(localConfig.value.personalisation);
			agentName.value = agent.value.name;
			if (currentStarter() && isCurrentInitialization()) {
				await settlePendingStarter();
			}
		} else {
			await Promise.all([
				fetchAgent(targetProjectId, targetAgentId, probedAgent ?? undefined),
				fetchConfig(targetProjectId, targetAgentId),
				fetchAgentFiles(targetProjectId, targetAgentId),
				refreshConfigValidation(targetProjectId, targetAgentId),
			]);
			if (!isCurrentInitialization()) return;
			if (!preserveState) {
				setAiPanelFullWidth(
					canEditAgent.value &&
						!isAgentArchived.value &&
						localConfig.value !== null &&
						isAgentConfigBlank(localConfig.value),
				);
			}
			persistMissingPersonalisationGradient();
			// Hand the host the row the stale marker pointed at so it can retire the
			// pending state.
			if (probedAgent) void adoptExistingPendingRow(probedAgent);
			if (recoveredRouteDraft) clearRoutePendingState(targetAgentId);
		}
		if (!isCurrentInitialization()) return;
		if (!preserveState && canEditAgent.value && agent.value?.activeVersionId === null) {
			aiPanelOpenForVisit.value = true;
		}
		// The tools picker and tool icons read the node types store, which stays
		// empty when this page is the first one loaded. Not awaited: the page does
		// not need it to render.
		void nodeTypesStore.loadNodeTypesIfNotLoaded().catch(() => undefined);
		// Keep agent credential pickers aligned with the workflow editor: load only
		// credentials the current user can use in this project context.
		credentialsStore.setCredentials([]);
		await Promise.all([
			credentialsStore.fetchUsableCredentials({ projectId: targetProjectId, forAgent: true }),
			credentialsStore.fetchCredentialTypes(false),
		]).catch(() => undefined);
		if (!isCurrentInitialization()) return;
		// A stale initialize can resume after a newer one has already taken ownership of polling.
		// Stop any in-flight auto-refresh from the previous agent before kicking
		// off a new fetch — keeps the store tied to the current project/agent.
		sessionsStore.stopAutoRefresh();
		previewSessionsLoaded.value = false;
		if (!isUnsaved.value) {
			void sessionsStore
				.fetchThreads(targetProjectId, targetAgentId)
				.catch((error: unknown) => {
					if (!isCurrentInitialization()) return;
					showError(error, locale.baseText('agentSessions.showError.load'));
				})
				.finally(() => {
					if (!isCurrentInitialization()) return;
					previewSessionsLoaded.value = true;
					sessionsStore.startAutoRefresh();
				});
		}
		const connectedTriggersAtBaselineStart = connectedTriggers.value;
		void (async () => {
			// Non-fatal — on failure, leave connectedTriggers unchanged.
			const integrations = await ensureIntegrationsCatalog(targetProjectId).catch(() => []);
			if (!isCurrentInitialization()) return;
			const triggerTypes = withN8nChat(integrations).map((i) => i.type);
			const connected = await builderTelemetry.fetchInitialTriggersBaseline(triggerTypes);
			if (
				isCurrentInitialization() &&
				connected &&
				connectedTriggers.value === connectedTriggersAtBaselineStart
			) {
				connectedTriggers.value = connected;
			}
		})();

		if (!isArtifactMode.value && route.query[NEW_SESSION_PARAM] === 'true') {
			persistedPreviewOpen.value = true;
			onNewChat();
		} else {
			if (!isArtifactMode.value && route.query[OPEN_PREVIEW_PARAM] === 'true') {
				persistedPreviewOpen.value = true;
			}
			if (isPreviewActive.value) bindPreviewSession();
		}

		if (!isArtifactMode.value && (route.query.prompt || route.query.expandBuildChat)) {
			void router.replace({
				query: { ...route.query, prompt: undefined, expandBuildChat: undefined },
			});
		}
	} catch (error: unknown) {
		if (isCurrentInitialization()) {
			showError(error, locale.baseText('agents.builder.loadError'));
		}
	} finally {
		if (isCurrentInitialization()) {
			if (!starterInFlight) settleStarter();
			initialized.value = true;
			void replayPendingExternalRefresh().catch(handleArtifactRefreshError);
			warmAgentKnowledgeSandboxForPage();
			// Acquire the collaboration write lock for the first opener. Only the
			// standalone builder participates in multi-tab/multi-user locking —
			// artifact mode is the AI builder, which has its own lock, and the
			// standalone preview has no editing controls.
			if (!isArtifactMode.value && !isStandalonePreview.value && !isUnsaved.value) {
				void agentCollaborationStore.initialize(projectId.value, agentId.value);
			}
		}
	}
}

watch(
	[projectId, agentId],
	([nextProjectId, nextAgentId], [previousProjectId, previousAgentId]) => {
		if (
			!isArtifactMode.value ||
			(nextProjectId === previousProjectId && nextAgentId === previousAgentId)
		) {
			return;
		}

		persistedPreviewOpen.value = props.artifactPreviewOpen ?? false;
		activeChatSessionId.value = null;
	},
);

// When a pending artifact becomes persisted under the same id, hydrate its
// agent-scoped state without unmounting the editor or any in-flight setup UI.
watch(
	[projectId, agentId, isAgentPending],
	([nextProjectId, nextAgentId, pending], [previousProjectId, previousAgentId]) => {
		const sameTarget = nextProjectId === previousProjectId && nextAgentId === previousAgentId;
		void initialize({ preserveState: sameTarget && !pending });
	},
	{ immediate: true },
);

// Builder and preview share the same component, so switching between them
// does not unmount and release the write lock. Release it when entering
// preview (no editing controls) and reacquire when returning to the builder.
watch(isStandalonePreview, (isPreview, wasPreview) => {
	if (isPreview === wasPreview || isArtifactMode.value) return;
	if (isPreview) {
		agentCollaborationStore.terminate();
	} else if (initialized.value && !isUnsaved.value) {
		void agentCollaborationStore.initialize(projectId.value, agentId.value);
	}
});

// Browser tab close does not run Vue's onBeforeUnmount, so the collaboration
// lock would linger until its TTL expires. Release it during beforeunload
// while the WebSocket is still alive to deliver the agentClosed message.
// terminate() is idempotent, so a double call with onBeforeUnmount is safe.
useEventListener(window, 'beforeunload', () => {
	if (!isArtifactMode.value && !isStandalonePreview.value) {
		agentCollaborationStore.terminate();
	}
});

onBeforeUnmount(async () => {
	disposed = true;
	cancelQueuedAiHandoff();
	latestSessionsFetchRequestId++;
	agentsEventBus.off('agentUpdated', onExternalAgentUpdated);
	agentsEventBus.off('credentialHelpRequested', onCredentialHelpRequested);
	agentsEventBus.off('workflowPublishHelpRequested', onWorkflowPublishHelpRequested);
	removeAgentUpdateListener();
	pushConnectionStore.pushDisconnect();
	clearTimeout(externalRefreshTimer);
	clearExternalUpdate();
	sessionsStore.stopAutoRefresh();
	// Drain pending saves before releasing the write lock so in-flight
	// writes land while this tab still holds the lock. Without this,
	// terminate() releases the lock immediately and the backend accepts
	// the queued saves after release — a new writer or Instance AI mutation
	// can then be overwritten by stale config or MCP state.
	if (!isArtifactMode.value) {
		try {
			await flushAutosave();
		} catch {
			// best-effort flush; the lock is still released below
		}
		agentCollaborationStore.terminate();
	} else {
		void flushAutosave().catch(() => {});
	}
});

// If the user is on Preview before the sessions list finishes loading, latch onto
// the most recent thread as soon as it arrives. Also fires when loading
// finishes with no threads so we can mint a fresh ephemeral session instead
// of leaving the chat panel empty.
watch(previewSessionsLoading, (isLoading, wasLoading) => {
	if (!wasLoading || isLoading || !initialized.value) return;
	if (!isPreviewActive.value) return;
	if (effectiveSessionId.value) return;
	bindPreviewSession();
});

watch(
	[isPreviewActive, initialized],
	([open, isInitialized]) => {
		if (open) persistedPreviewOpen.value = true;
		if (open && isInitialized && !previewSessionsLoading.value) bindPreviewSession();
	},
	{ immediate: true },
);

const pendingPreviewValidations = new Set<string>();
async function ensurePreviewSessionAvailable(sessionId: string) {
	if (previewSessionsLoading.value || currentSessionIsLocallyMinted.value) return;
	if (currentSession.value) {
		if (!currentSession.value.canContinueInPreview) acceptPreviewSession(currentSession.value);
		return;
	}
	const targetProjectId = projectId.value;
	const targetAgentId = agentId.value;
	const validationKey = JSON.stringify([targetProjectId, targetAgentId, sessionId]);
	if (pendingPreviewValidations.has(validationKey)) return;
	pendingPreviewValidations.add(validationKey);
	const isCurrent = () =>
		isPreviewActive.value &&
		!isStaleAgentTarget(targetProjectId, targetAgentId) &&
		effectiveSessionId.value === sessionId;
	try {
		const { thread } = await sessionsStore.getThreadDetail(
			targetProjectId,
			targetAgentId,
			sessionId,
		);
		if (isCurrent()) acceptPreviewSession(thread);
	} catch (error) {
		if (!isCurrent()) return;
		if (isNotFoundError(error)) {
			selectLatestPreviewSession();
		} else {
			showError(error, locale.baseText('agentSessions.showError.load'));
		}
	} finally {
		pendingPreviewValidations.delete(validationKey);
	}
}

function acceptPreviewSession(thread: AgentExecutionThread) {
	if (thread.canContinueInPreview) {
		sessionsStore.upsertThread(thread);
		return;
	}
	void router.replace({
		name: AGENT_SESSION_DETAIL_VIEW,
		params: { projectId: projectId.value, agentId: agentId.value, threadId: thread.id },
	});
}

watch(
	[effectiveSessionId, initialized, isPreviewActive, previewSessionsLoading],
	([sessionId, isInitialized, isOpen, isLoading]) => {
		if (!sessionId || !isInitialized || !isOpen || isLoading) return;
		void ensurePreviewSessionAvailable(sessionId);
	},
	{ immediate: true },
);

watch(
	[() => props.artifactPreviewSessionId, initialized],
	([sessionId, isInitialized]) => {
		if (!isArtifactMode.value || !isInitialized || !sessionId) return;
		openArtifactPreview(sessionId);
	},
	{ immediate: true },
);

function exitContinueMode() {
	clearContinueSessionParam();
}

function onConfirmVectorStore(vectorStore: AgentJsonVectorStoreConfig, originalName?: string) {
	const vectorStores = localConfig.value?.vectorStores ?? [];
	const matchName = originalName ?? vectorStore.name;
	const index = vectorStores.findIndex((existing) => existing.name === matchName);
	const nextVectorStores =
		index === -1
			? [...vectorStores, vectorStore]
			: vectorStores.map((existing, i) => (i === index ? vectorStore : existing));
	onConfigFieldUpdate({ vectorStores: nextVectorStores });
}

function onOpenAddVectorStoreModal() {
	builderTelemetry.trackStartedVectorStoreSetup();
	const vectorStores = localConfig.value?.vectorStores ?? [];
	uiStore.openModalWithData({
		name: AGENT_VECTOR_STORES_MODAL_KEY,
		data: {
			projectId: projectId.value,
			agentId: agentId.value,
			existingNames: vectorStores.map((vectorStore) => vectorStore.name),
			onConfirm: onConfirmVectorStore,
		},
	});
}

function onOpenEditVectorStoreModal(vectorStore: AgentJsonVectorStoreConfig) {
	const vectorStores = localConfig.value?.vectorStores ?? [];
	uiStore.openModalWithData({
		name: AGENT_VECTOR_STORES_MODAL_KEY,
		data: {
			projectId: projectId.value,
			agentId: agentId.value,
			existingNames: vectorStores.map((existing) => existing.name),
			vectorStore,
			onConfirm: (updated: AgentJsonVectorStoreConfig) =>
				onConfirmVectorStore(updated, vectorStore.name),
			onRemove: (name: string) => {
				onConfigFieldUpdate({
					vectorStores: (localConfig.value?.vectorStores ?? []).filter(
						(existing) => existing.name !== name,
					),
				});
			},
		},
	});
}

async function openVisualizationSettings() {
	activeMainTab.value = 'agent';
	await nextTick();
	visualizationSection.value = 'settings';
}

const visualizationChannelView = ref<ChannelView>('list');
const visualizationChannelOpen = ref(false);
const visualizationApprovalId = ref<string>();
const visualizationApproval = computed(() =>
	visualizationApprovalId.value
		? localConfig.value?.hitlConfigurations?.find(
				(entry) => entry.id === visualizationApprovalId.value,
			)
		: undefined,
);
const visualizationApprovalContext: AgentHitlContext = {
	get agentId() {
		return isAgentPending.value ? undefined : agentId.value;
	},
	get isPublished() {
		return Boolean(agent.value?.activeVersionId);
	},
	getConfig: () => localConfig.value,
	getCustomToolName: (id) =>
		agent.value?.tools && Object.hasOwn(agent.value.tools, id)
			? agent.value.tools[id]?.descriptor.name
			: undefined,
	saveConfiguration: saveVisualizationApproval,
	ensureAgentPersisted,
	onChannelsChanged: () => {
		void refreshAgentAfterIntegrationChange();
	},
};
function saveVisualizationApproval(configuration: AgentHitlConfiguration, toolKeys?: string[]) {
	if (!effectiveCanEditAgent.value || isEditingLocked.value || !localConfig.value) return;
	onConfigFieldUpdate(hitlConfigurationUpdates(localConfig.value, configuration, toolKeys));
	visualizationApprovalId.value = undefined;
}
function addVisualizationApproval(destination: ApprovalDestination) {
	saveVisualizationApproval({ ...destination, id: generateNanoId() });
}
function removeVisualizationApproval() {
	const id = visualizationApproval.value?.id;
	if (!effectiveCanEditAgent.value || isEditingLocked.value || !localConfig.value || !id) return;
	const tools = localConfig.value.tools?.map((tool) => ({
		...tool,
		approvalRoute: updateReviewRoute(tool.approvalRoute, id, false),
	}));
	const mcpServers = localConfig.value.mcpServers?.map((server) => ({
		...server,
		approvalRoute: updateReviewRoute(server.approvalRoute, id, false),
	}));
	onConfigFieldUpdate({
		hitlConfigurations: (localConfig.value.hitlConfigurations ?? []).filter(
			(entry) => entry.id !== id,
		),
		tools,
		mcpServers,
	});
	visualizationApprovalId.value = undefined;
}
watch([projectId, agentId, isVisualizing], () => {
	visualizationChannelOpen.value = false;
	visualizationApprovalId.value = undefined;
});
watch(
	() => embeddedAiWorking.value || embeddedAiBuilding.value,
	(building) => {
		if (!building || !isVisualizing.value) return;
		visualizationSection.value = undefined;
		visualizationChannelOpen.value = false;
		visualizationApprovalId.value = undefined;
	},
);
watch(
	() => !effectiveCanEditAgent.value || isEditingLocked.value,
	(disabled) => {
		if (disabled) visualizationApprovalId.value = undefined;
	},
);

function onVisualizationChannelConnected(type: string) {
	caps.onTriggerAdded({
		triggerType: type,
		triggers: [...new Set([...connectedTriggers.value, type])],
	});
}
function onVisualizationChannelDisconnected(type: string) {
	caps.onTriggerRemoved({
		triggerType: type,
		triggers: connectedTriggers.value.filter((item) => item !== type),
	});
}

function onVisualizationEdit(section: string) {
	if (embeddedAiWorking.value || embeddedAiBuilding.value) return;
	if (
		[
			'model',
			'settings',
			'instructions',
			'provider-tools',
			'memory',
			'knowledge',
			'sub-agents',
			'guardrails',
			'approvals',
		].includes(section)
	) {
		visualizationSection.value = section;
		return;
	}
	if (section === 'invocation') {
		visualizationChannelView.value = 'list';
		visualizationChannelOpen.value = true;
		return;
	}
	if (section.startsWith('channel:')) {
		visualizationChannelView.value = `${section.slice(8)}_edit`;
		visualizationChannelOpen.value = true;
		return;
	}
	if (!effectiveCanEditAgent.value || isEditingLocked.value) return;
	if (section.startsWith('sub-agent:')) {
		const id = section.slice(10);
		const subAgent = localConfig.value?.subAgents?.agents?.find((item) => item.agentId === id);
		if (!subAgent) return;
		const targetProjectId = projectId.value;
		const targetAgentId = agentId.value;
		uiStore.openModalWithData({
			name: AGENT_SUB_AGENTS_MODAL_KEY,
			data: {
				selectedAgent: {
					id,
					name: visualizationAgents.value?.find((item) => item.id === id)?.name ?? id,
				},
				agentHref: `/projects/${encodeURIComponent(targetProjectId)}/agents/${encodeURIComponent(id)}`,
				useWhen: subAgent.useWhen,
				invalidReasons: (configValidation.value?.issues ?? [])
					.filter((issue) => issue.capability.kind === 'subAgent' && issue.capability.id === id)
					.map((issue) =>
						locale.baseText(resolveAgentValidationIssueMessageKey(issue), { interpolate: { id } }),
					),
				onConfirm: ({ useWhen }: { useWhen?: string }) => {
					if (isStaleAgentTarget(targetProjectId, targetAgentId)) return;
					onConfigFieldUpdate({
						subAgents: {
							...localConfig.value?.subAgents,
							agents: localConfig.value?.subAgents?.agents?.map((item) =>
								item.agentId === id ? { ...item, useWhen } : item,
							),
						},
					});
				},
				onRemove: () => {
					if (isStaleAgentTarget(targetProjectId, targetAgentId)) return;
					onConfigFieldUpdate({
						subAgents: {
							...localConfig.value?.subAgents,
							agents: localConfig.value?.subAgents?.agents?.filter((item) => item.agentId !== id),
						},
					});
				},
			},
		});
	} else if (section.startsWith('task:')) {
		const taskId = section.slice(5);
		const task = visualizationTasks.value.find((item) => item.id === taskId);
		if (!task) return;
		const targetProjectId = projectId.value;
		const targetAgentId = agentId.value;
		uiStore.openModalWithData({
			name: AGENT_TASK_MODAL_KEY,
			data: {
				projectId: targetProjectId,
				agentId: targetAgentId,
				ensureAgentPersisted,
				task,
				isPublished: Boolean(agent.value?.activeVersionId),
				isRunnable: agent.value?.isRunnable === true,
				validationIssues: configValidation.value?.issues ?? [],
				getPreviewDisabledReason: () => previewDisabledReason.value,
				taskState: {
					enabled: localConfig.value?.tasks?.find((item) => item.id === taskId)?.enabled ?? true,
				},
				onPreview: onPreviewTask,
				onSaved: () => {
					if (!isStaleAgentTarget(targetProjectId, targetAgentId)) void onConfigUpdated();
				},
			},
		});
	} else if (section.startsWith('tool-')) {
		const index = Number(section.slice(5));
		if (localConfig.value?.tools?.[index]) caps.onOpenToolFromList(index);
	} else if (section.startsWith('skill:')) {
		caps.onOpenSkillFromList(section.slice(6));
	} else if (section.startsWith('mcp:')) {
		caps.onOpenToolFromList({ kind: 'mcpServer', serverName: section.slice(4) });
	} else if (section.startsWith('store:')) {
		const store = localConfig.value?.vectorStores?.[Number(section.slice(6))];
		if (store) onOpenEditVectorStoreModal(store);
	} else if (section.startsWith('approval:')) {
		const id = section.slice(9);
		if (localConfig.value?.hitlConfigurations?.some((item) => item.id === id)) {
			visualizationApprovalId.value = id;
		}
	} else if (section === 'tools' || section === 'workflows' || section === 'mcp') {
		caps.onOpenAddToolModal(
			section === 'workflows' ? 'workflows' : section === 'mcp' ? 'mcp' : 'nodes',
		);
	} else if (section === 'skills') {
		caps.onOpenAddSkillModal();
	}
}
async function onVisualizationAdd(section: string) {
	if (
		!effectiveCanEditAgent.value ||
		isEditingLocked.value ||
		embeddedAiWorking.value ||
		embeddedAiBuilding.value
	)
		return;
	if (section === 'memory') {
		onConfigFieldUpdate({
			memory: { ...localConfig.value?.memory, enabled: true, storage: 'n8n' },
		});
		visualizationSection.value = 'memory';
	} else if (section === 'vector-store') {
		await ensureAgentPersisted();
		onOpenAddVectorStoreModal();
	} else if (section === 'knowledge') {
		await ensureAgentPersisted();
		visualizationSection.value = 'knowledge';
	} else {
		onVisualizationEdit(section);
	}
}

async function onVisualizationDelete(node: AgentVisualizationNode) {
	if (
		!effectiveCanEditAgent.value ||
		isEditingLocked.value ||
		embeddedAiWorking.value ||
		embeddedAiBuilding.value ||
		!localConfig.value
	)
		return;
	const config = localConfig.value;
	if (node.id === 'invocation') {
		const channels = (config.integrations ?? []).map((item) => item.type);
		const tasks = (config.tasks ?? []).map((item) => item.id);
		try {
			await Promise.all([
				...channels.map(async (type) => {
					await disconnectIntegration(
						rootStore.restApiContext,
						projectId.value,
						agentId.value,
						type,
					);
					onVisualizationChannelDisconnected(type);
				}),
				...tasks.map(async (taskId) => {
					await deleteAgentTask(rootStore.restApiContext, projectId.value, agentId.value, taskId);
				}),
			]);
			if (channels.length > 0) await refreshAgentAfterIntegrationChange();
			if (tasks.length > 0) await onConfigUpdated();
		} catch (error) {
			showError(error, locale.baseText('error'));
		}
		return;
	}
	if (node.editSection?.startsWith('channel:')) {
		const type = node.editSection.slice(8);
		try {
			await disconnectIntegration(rootStore.restApiContext, projectId.value, agentId.value, type);
			onVisualizationChannelDisconnected(type);
			await refreshAgentAfterIntegrationChange();
		} catch (error) {
			showError(error, locale.baseText('error'));
		}
		return;
	}
	if (node.editSection?.startsWith('task:')) {
		const taskId = node.editSection.slice(5);
		try {
			await deleteAgentTask(rootStore.restApiContext, projectId.value, agentId.value, taskId);
			await onConfigUpdated();
		} catch (error) {
			showError(error, locale.baseText('error'));
		}
		return;
	}
	if (node.id === 'tools') {
		onConfigFieldUpdate({
			tools: (config.tools ?? []).filter((tool) => tool.type === 'workflow'),
			providerTools: {},
		});
		return;
	}
	if (node.id === 'workflows') {
		onConfigFieldUpdate({
			tools: (config.tools ?? []).filter((tool) => tool.type !== 'workflow'),
		});
		return;
	}
	if (node.id.startsWith('tool-')) {
		const index = Number(node.id.slice(5));
		if (config.tools?.[index]) caps.onRemoveTool(index);
		return;
	}
	if (node.id.startsWith('provider-')) {
		const name = node.id.slice(9);
		const { [name]: _removed, ...rest } = config.providerTools ?? {};
		onConfigFieldUpdate({ providerTools: rest });
		return;
	}
	if (node.id === 'mcp') {
		onConfigFieldUpdate({ mcpServers: [] });
		return;
	}
	if (node.editSection?.startsWith('mcp:')) {
		const serverName = node.editSection.slice(4);
		onConfigFieldUpdate({
			mcpServers: (config.mcpServers ?? []).filter((server) => server.name !== serverName),
		});
		return;
	}
	if (node.id === 'skills') {
		onConfigFieldUpdate({ skills: [] });
		return;
	}
	if (node.id.startsWith('skill-')) {
		caps.onRemoveSkill(node.id.slice(6));
		return;
	}
	if (node.id === 'knowledge') {
		for (const file of [...agentFiles.value]) {
			void onDeleteAgentFile(file);
		}
		onConfigFieldUpdate({ vectorStores: [], skills: [] });
		return;
	}
	if (node.id.startsWith('file-')) {
		const fileId = node.id.slice(5);
		const file = agentFiles.value.find((item) => item.id === fileId);
		if (file) void onDeleteAgentFile(file);
		return;
	}
	if (node.id.startsWith('store-')) {
		const store = config.vectorStores?.[Number(node.id.slice(6))];
		if (store) onRemoveVectorStore(store);
		return;
	}
	if (node.id === 'sub-agents') {
		onConfigFieldUpdate({
			subAgents: config.subAgents ? { ...config.subAgents, agents: [] } : undefined,
		});
		return;
	}
	if (node.editSection?.startsWith('sub-agent:')) {
		const subAgentId = node.editSection.slice(10);
		onConfigFieldUpdate({
			subAgents: {
				...config.subAgents,
				agents: (config.subAgents?.agents ?? []).filter((item) => item.agentId !== subAgentId),
			},
		});
		return;
	}
	if (node.id === 'guardrails') {
		onConfigFieldUpdate({
			config: {
				...config.config,
				guardrails: {
					...config.config?.guardrails,
					tools: [],
				},
			},
		});
		return;
	}
	if (node.id.startsWith('guardrail-')) {
		const guardrailId = node.id.slice(10);
		onConfigFieldUpdate({
			config: {
				...config.config,
				guardrails: {
					...config.config?.guardrails,
					tools: (config.config?.guardrails?.tools ?? []).filter((item) => item.id !== guardrailId),
				},
			},
		});
		return;
	}
	if (node.id === 'approvals') {
		const removedIds = new Set((config.hitlConfigurations ?? []).map((entry) => entry.id));
		const clearRoutes = (route: Parameters<typeof updateReviewRoute>[0]) => {
			let next = route;
			for (const id of removedIds) next = updateReviewRoute(next, id, false);
			return next;
		};
		onConfigFieldUpdate({
			hitlConfigurations: [],
			tools: config.tools?.map((tool) => ({
				...tool,
				approvalRoute: clearRoutes(tool.approvalRoute),
			})),
			mcpServers: config.mcpServers?.map((server) => ({
				...server,
				approvalRoute: clearRoutes(server.approvalRoute),
			})),
		});
		return;
	}
	if (node.id.startsWith('approval-')) {
		const id = node.id.slice(9);
		onConfigFieldUpdate({
			hitlConfigurations: (config.hitlConfigurations ?? []).filter((entry) => entry.id !== id),
			tools: config.tools?.map((tool) => ({
				...tool,
				approvalRoute: updateReviewRoute(tool.approvalRoute, id, false),
			})),
			mcpServers: config.mcpServers?.map((server) => ({
				...server,
				approvalRoute: updateReviewRoute(server.approvalRoute, id, false),
			})),
		});
		return;
	}
	if (node.id === 'memory') {
		onConfigFieldUpdate({ memory: undefined });
		return;
	}
	if (node.id === 'instructions') {
		onConfigFieldUpdate({ instructions: '' });
	}
}

function onRemoveVectorStore(vectorStore: AgentJsonVectorStoreConfig) {
	onConfigFieldUpdate({
		vectorStores: (localConfig.value?.vectorStores ?? []).filter(
			(existing) => existing.name !== vectorStore.name,
		),
	});
}

async function onContinueLoaded({ sessionId, count }: AgentContinueLoadedEvent) {
	if (count !== 0) return;
	// A new session loads no history, so this can run before its id is in the URL.
	await waitForSessionInUrl();
	if (
		currentSessionIsEphemeral.value &&
		sessionId === effectiveSessionId.value &&
		sessionId === continueSessionId.value
	) {
		exitContinueMode();
	}
}

function onSwitchAgent(nextAgentId: string) {
	if (!nextAgentId || nextAgentId === agentId.value) return;
	// The assistant thread is bound to this agent; the next agent gets its own.
	const { [ASSISTANT_THREAD_PARAM]: _assistantThread, ...query } = route.query;
	void router.push({
		name: isStandalonePreview.value ? AGENT_PREVIEW_VIEW : AGENT_BUILDER_VIEW,
		params: { projectId: projectId.value, agentId: nextAgentId },
		query: isStandalonePreview.value ? {} : query,
	});
}

const builderPromptHasContent = ref(false);
const templatePrompts = computed(() =>
	AGENT_TEMPLATES.map((template) => locale.baseText(template.placeholderKey)),
);
const promptInspiration = useAgentPromptInspiration({
	prompts: templatePrompts,
	enabled: () =>
		showAgentIntro.value &&
		showAiPanel.value &&
		(!inlineTestChat.value || !isPreviewDockOpen.value) &&
		!(compactChatLayout.value && showConfiguration.value) &&
		!hasSentBuilderMessage.value &&
		!builderPromptHasContent.value,
});

useKeybindings({
	ctrl_j: {
		disabled: function isAiPanelShortcutDisabled() {
			return !instanceAiAvailable.value;
		},
		run: toggleAiPanel,
		/** Enables closing with command whilst panel input is focused */
		allowInInputs: true,
	},
});
</script>

<template>
	<div
		ref="builderHost"
		:class="[
			$style.root,
			{ [$style.standalone]: !isArtifactMode, [$style.fullscreen]: compactChatLayout },
		]"
		data-testid="agent-builder-layout"
	>
		<AgentFolderDialog
			:project-id="projectId"
			:action="folderMoveAction"
			@close="folderMoveAction = null"
			@saved="fetchAgent()"
		/>
		<AgentTestHeader
			v-if="isStandalonePreview"
			:agent-id="agentId"
			:agent-name="agent?.name ?? agentName"
			:agent-href="agentBuilderHref"
			:session-title="currentSessionTitle"
			:session-options="sessionMenu"
			:has-trace="currentSessionHasMessages && Boolean(effectiveSessionId)"
			:can-delete-session="canDeletePreviewSession"
			:is-deleting-session="isDeletingSession"
			@back="returnToBuilderFromPreview"
			@delete-session="onDeletePreviewSession"
			@new-session="startNewPreviewSession"
			@session-select="onSessionPick"
			@view-trace="viewPreviewTrace"
		/>
		<AgentBuilderHeader
			v-else
			v-show="canvasBuilder || isVisualizing || !compactChatLayout || showConfiguration"
			ref="builderHeader"
			:agent="agent"
			:project-id="projectId"
			:agent-id="agentId"
			:project-name="projectName"
			:project-icon="projectIcon"
			:header-actions="headerActions"
			:save-status="saveStatus"
			:before-revert-to-published="beforeRevertToPublished"
			:is-unsaved="isUnsaved"
			:artifact-mode="isArtifactMode"
			:editing-locked="isEditingLocked"
			:config-validation-status="configValidation?.status ?? null"
			:config-validation-issues="configValidation?.issues ?? []"
			:before-publish="refreshValidationBeforePublish"
			:tasks="
				areSetupTasksVisible && !isSetupHeaderEnabled && !isAiPanelFullWidth
					? setupTasks
					: undefined
			"
			:visualizing="isVisualizing"
			:canvas-builder="canvasBuilder"
			:name="localConfig?.name ?? agent?.name"
			:can-edit="effectiveCanEditAgent"
			@rename="(name) => onConfigFieldUpdate({ name })"
			@settings="openVisualizationSettings"
			@visualize="isVisualizing = !isVisualizing"
			@setup-task-action="onSetupTaskAction"
			@header-action="onHeaderAction"
			@open-publish-timeline="onOpenVersionHistory('timeline')"
			@publish-ready="isPublishReady = $event"
			@published="onPublished"
			@unpublished="onUnpublished"
			@reverted="onReverted"
			@switch-agent="onSwitchAgent"
		/>
		<div
			v-if="canvasBuilder"
			:class="[
				$style.workspaceNavigation,
				{ [$style.noTransition]: isAiPanelResizing || isPreviewDockResizing },
			]"
			:style="{
				left:
					visualizationChatVisible && !compactLayout ? `${visualizationChatWidth}px` : undefined,
				top:
					isVisualizing && compactLayout && visualizationChatVisible
						? 'calc((100% + var(--n8n--agent-builder-header-height, var(--height--4xl))) / 2)'
						: undefined,
			}"
			data-testid="agent-builder-workspace-navigation"
		>
			<N8nSegmentControl
				:class="$style.workspaceTabs"
				:model-value="activeMainTab === 'sessions' ? 'sessions' : 'agent'"
				:options="[
					{ value: 'agent', label: locale.baseText('agents.builder.header.tab.agent') },
					{ value: 'sessions', label: locale.baseText('agents.builder.header.tab.executions') },
				]"
				:aria-label="locale.baseText('agents.builder.visualization.navigation')"
				data-testid="agent-builder-navigation"
				@update:model-value="activeMainTab = $event === 'sessions' ? 'sessions' : 'agent'"
			/>
		</div>
		<AgentCollaborationBanner v-if="!isArtifactMode" />
		<div
			v-if="
				!isArtifactMode &&
				(!isVisualizing || canvasBuilder) &&
				instanceAiAvailable &&
				!showAiPanel &&
				(!agentCollaborationStore.shouldBeReadOnly || canvasBuilder) &&
				!isAgentArchived
			"
			:class="[$style.aiToggleBar, { [$style.aiToggleBarCanvas]: isVisualizing }]"
		>
			<KeyboardShortcutTooltip
				:label="
					locale.baseText(
						canvasBuilder ? 'agents.builder.chatMode.chat' : 'agents.builder.header.editWithAi',
					)
				"
				:shortcut="{ metaKey: true, keys: ['J'] }"
			>
				<N8nButton
					variant="outline"
					size="medium"
					icon-only
					:aria-label="
						locale.baseText(
							canvasBuilder ? 'agents.builder.chatMode.chat' : 'agents.builder.header.editWithAi',
						)
					"
					:disabled="!agent"
					data-testid="agent-builder-instance-ai-btn"
					@click="toggleAiPanel"
				>
					<template #icon>
						<N8nIcon icon="n8n-assistant" :size="18" />
					</template>
				</N8nButton>
			</KeyboardShortcutTooltip>
		</div>
		<div
			v-if="!isVisualizing && compactChatLayout && showConfiguration"
			ref="mobileNavigation"
			:class="$style.mobileNavigation"
		>
			<N8nButton
				variant="outline"
				icon="messages-square"
				data-testid="agent-builder-show-chat"
				@click="showConfiguration = false"
				>{{ locale.baseText('agents.builder.chatMode.chat') }}</N8nButton
			>
		</div>
		<div :class="$style.externalUpdateNotice" role="status" aria-live="polite" aria-atomic="true">
			<N8nCanvasPill
				v-if="recentExternalUpdate"
				:class="$style.externalUpdatePill"
				data-testid="agent-builder-external-update"
			>
				<template #icon>
					<N8nIcon icon="info" aria-hidden="true" />
				</template>
				<span :class="$style.externalUpdateContent">
					<span :class="$style.externalUpdateText">{{ externalUpdateMessage }}</span>
					<N8nIconButton
						:class="$style.externalUpdateDismiss"
						icon="x"
						variant="ghost"
						size="xsmall"
						:aria-label="locale.baseText('generic.dismiss')"
						:title="locale.baseText('generic.dismiss')"
						data-testid="agent-builder-external-update-dismiss"
						@click="clearExternalUpdate"
					/>
				</span>
			</N8nCanvasPill>
		</div>
		<AgentVisualization
			:class="[
				$style.visualization,
				{ [$style.noTransition]: isAiPanelResizing || isPreviewDockResizing },
			]"
			v-if="isVisualizing && visualizationRoot && !showBuilderLoading"
			:root="visualizationRoot"
			:can-edit="effectiveCanEditAgent && !isEditingLocked"
			@edit="onVisualizationEdit"
			@add="onVisualizationAdd"
			@delete="onVisualizationDelete"
			@update:personalisation="(personalisation) => onConfigFieldUpdate({ personalisation })"
			:personalisation="localConfig?.personalisation"
			:style="{
				left:
					visualizationChatVisible && !compactLayout ? `${visualizationChatWidth}px` : undefined,
				top:
					compactLayout && visualizationChatVisible
						? 'calc((100% + var(--n8n--agent-builder-header-height, var(--height--4xl))) / 2)'
						: undefined,
				right: undefined,
				'--visualization-controls-offset':
					!isArtifactMode &&
					canvasBuilder &&
					instanceAiAvailable &&
					!showAiPanel &&
					!isAgentArchived
						? 'calc(var(--height--md) + var(--spacing--xs))'
						: undefined,
			}"
			:is-running="visualizationRunning"
			:is-building="embeddedAiWorking || embeddedAiBuilding"
			:active-node-ids="visualizationActiveNodeIds"
			:failed-node-ids="visualizationFailedNodeIds"
			:is-preview-open="isPreviewDockOpen"
			:is-runnable="isBuilt"
			:preview-disabled-reason="previewDisabledReason"
			:validation-issues="configValidation?.issues ?? []"
			@open-preview="onOpenPreview('primary')"
			@close-preview="closeTestChat"
			@close="canvasBuilder ? (visualizationSection = undefined) : (isVisualizing = false)"
		>
			<template #model>
				<AgentInfoPanel
					pill
					:config="localConfig"
					:project-id="projectId"
					:disabled="
						!effectiveCanEditAgent || isEditingLocked || embeddedAiWorking || embeddedAiBuilding
					"
					@update:config="(changes, meta) => onConfigFieldUpdate(changes, meta)"
				/>
			</template>
			<template #add-approvals="{ label, buttonClass }">
				<AgentApprovalDestinationMenu
					teleported
					:context="visualizationApprovalContext"
					:project-id="projectId"
					:disabled="
						!effectiveCanEditAgent || isEditingLocked || embeddedAiWorking || embeddedAiBuilding
					"
					:label="label"
					@select="addVisualizationApproval"
				>
					<template #trigger>
						<button
							type="button"
							:class="buttonClass"
							:aria-label="label"
							data-testid="agent-visualization-add"
							data-attr="agent-visualization-add"
						>
							<N8nIcon icon="plus" :size="24" />
						</button>
					</template>
				</AgentApprovalDestinationMenu>
			</template>
		</AgentVisualization>
		<div
			ref="builderContainer"
			data-testid="agent-builder-container"
			:class="[
				$style.builder,
				{
					[$style.visualizationLayout]: isVisualizing,
					[$style.visualizationStacked]: isVisualizing && compactLayout,
					[$style.previewOpen]:
						isPreviewDockOpen && !inlineTestChat && !props.artifactPreviewChatTarget,
					[$style.inlineTestChat]: inlineTestChat,
					[$style.chatFirst]: wideChat || inlineTestChat,
					[$style.compactChatLayout]: compactChatLayout,
					[$style.aiPanelOpen]: showAiPanel,
					[$style.previewResizing]: isPreviewDockResizing || isAiPanelResizing,
				},
			]"
			:style="{
				'--agent-ai-panel-width': `${isVisualizing ? visualizationChatWidth : renderedSidePanelWidths.ai}px`,
				'--agent-preview-chat-column-width':
					isVisualizing && compactLayout
						? '100%'
						: `${isVisualizing ? visualizationChatWidth : renderedSidePanelWidths.preview}px`,
				'--agent-builder-editor-min-width': `${AGENT_BUILDER_EDITOR_MIN_WIDTH}px`,
			}"
		>
			<aside
				v-if="showAiPanel || (canvasBuilder && instanceAiReady)"
				v-show="
					canvasBuilder ||
					(showAiPanel && (isVisualizing || !(compactChatLayout && showConfiguration)))
				"
				:class="[
					$style.aiDock,
					{
						[$style.aiDockClosed]: canvasBuilder && !showAiPanel,
						[$style.testModeActive]: inlineTestChat && isPreviewDockOpen,
						[$style.aiDockAnimated]: isAiDockAnimated,
						[$style.aiDockFullWidth]: isAiPanelFullWidth,
					},
				]"
				:aria-hidden="canvasBuilder && !showAiPanel ? 'true' : undefined"
				:inert="canvasBuilder && !showAiPanel"
				:data-full-width="isAiPanelFullWidth || undefined"
				data-testid="agent-ai-dock"
			>
				<N8nResizeWrapper
					:width="isVisualizing ? visualizationChatWidth : renderedSidePanelWidths.ai"
					:is-resizing-enabled="!compactChatLayout && !isAiPanelFullWidth"
					:grid-size="wideChat ? 1 : 20"
					:min-width="AGENT_MIN_PANEL_WIDTH"
					:max-width="chatPanelLayout.maxWidth"
					:default-width="chatPanelLayout.defaultWidth"
					:supported-directions="['right']"
					@resizestart="isAiPanelResizing = true"
					@resize="onAiPanelResize"
					@resizeend="isAiPanelResizing = false"
				>
					<InstanceAiChatPanel
						ref="aiPanelRef"
						v-show="!inlineTestChat || !isPreviewDockOpen"
						:visible="
							showAiPanel &&
							(!inlineTestChat || !isPreviewDockOpen) &&
							(isVisualizing || !(compactChatLayout && showConfiguration))
						"
						:closable="
							canvasBuilder ||
							(!isVisualizing &&
								!isAiPanelFullWidth &&
								(compactChatLayout || (!inlineTestChat && !wideChat)))
						"
						:show-open-full-assistant="false"
						:composer-height="inlineTestChat ? 'var(--agent-builder-composer-height)' : undefined"
						:placeholder="
							inlineTestChat
								? locale.baseText('agents.builder.chatMode.buildPlaceholder')
								: undefined
						"
						@message-sent="hasSentBuilderMessage = true"
						:placeholder-preview="promptInspiration.placeholder"
						@content-change="builderPromptHasContent = $event"
						:key="agentId"
						:subject="instanceAiEmbedSubject"
						:launch="instanceAiEmbedLaunch"
						:thread-id="aiThreadId"
						:before-new-thread="beforeAiNewThread"
						:before-send="flushAutosaveBeforeAssistantSend"
						:center-empty-state="isAiPanelFullWidth"
						data-testid="agent-ai-chat-panel"
						@update:thread-id="onAiThreadIdChange"
						@update:building="embeddedAiBuilding = $event"
						@update:working="embeddedAiWorking = $event"
						@close="closeBuilderChat"
					>
						<template v-if="inlineTestChat" #composer-footer>
							<AgentBuilderChatDisclaimer />
						</template>
						<template v-if="inlineTestChat" #composer-footer-start>
							<AgentBuilderChatMode
								:model-value="chatMode"
								:disabled="chatModeBusy"
								:test-disabled="!!testModeDisabledReason"
								:test-disabled-reason="testModeDisabledReason"
								:validation-issues="testValidationIssues"
								:discovery="!hasSentBuilderMessage && !isPreviewDockOpen && !showConfiguration"
								@update:model-value="setChatMode"
							/>
						</template>
						<template v-if="isAiPanelFullWidth" #empty>
							<AgentAssistantPanelEmptyState />
						</template>
						<template v-else-if="showAgentIntro" #empty>
							<AgentBuilderIntro @select="onApplyTemplate" />
						</template>
					</InstanceAiChatPanel>
				</N8nResizeWrapper>
			</aside>
			<div
				v-if="embeddedAiBuilding && !isVisualizing && !isAiPanelFullWidth"
				:class="$style.activityArea"
				:style="{
					left: showAiPanel ? `${renderedSidePanelWidths.ai}px` : undefined,
					right:
						isPreviewDockOpen && !inlineTestChat && !props.artifactPreviewChatTarget
							? `${renderedSidePanelWidths.preview}px`
							: undefined,
				}"
			>
				<AgentBuildingIndicator />
			</div>
			<div v-if="showBuilderLoading" :class="$style.loading">
				<N8nSpinner type="brand" size="xxlarge" />
			</div>
			<template v-else>
				<AgentTestChatPage
					v-if="isStandalonePreview"
					ref="previewChatPage"
					layout="page"
					:initialized="initialized && previewSessionReady"
					:project-id="projectId"
					:agent-id="agentId"
					:agent="agent"
					:local-config="localConfig"
					:connected-triggers="connectedTriggers"
					:effective-session-id="effectiveSessionId"
					:show-test-scenarios="showTestScenariosEmptyState"
					:new-session="currentSessionIsEphemeral"
					:initial-prompt="taskPreviewPrompt"
					:can-send-to-assistant="isArtifactMode ? instanceAiAvailable : instanceAiReady"
					:dismissed-fix-tool-call-ids="dismissedFixToolCallIds"
					:before-send="beforePreviewSend"
					:before-generate="beforeTestScenariosGenerate"
					budget-cards
					:increase-budget="effectiveCanEditAgent ? onPreviewIncreaseBudget : undefined"
					:chat-mode="panelChatMode"
					@continue-loaded="onContinueLoaded"
					@session-created="markSessionCreated"
					@new-session="startNewPreviewSession"
					@open-build="returnToBuilderFromPreview"
					@send-to-assistant="onSendPreviewToAssistant"
					@initial-consumed="taskPreviewPrompt = undefined"
				>
					<template v-if="isSafeTestingEnabled" #empty-state="{ sendPrompt }">
						<AgentTestRunEmptyState
							:agent-config="localConfig"
							:agent-name="localConfig?.name || agentName"
							@select-prompt="sendPrompt"
						/>
					</template>
					<template v-if="isSafeTestingEnabled" #after-reply="{ groupId, toolCalls, complete }">
						<AgentHeldActionsTray
							:actions="extractHeldActions(toolCalls)"
							:committed="heldActionsState.committedByReply.value[groupId]"
							:busy="heldActionsState.committingReplyId.value === groupId"
							:run-disabled="!complete || !effectiveSessionId"
							@run-actions="heldActionsState.openConfirmModal(groupId, $event)"
						/>
					</template>
				</AgentTestChatPage>

				<AgentBuilderEditorColumn
					ref="editorColumn"
					v-else
					v-show="
						canvasBuilder ||
						(isVisualizing
							? Boolean(visualizationSection)
							: !compactChatLayout || showConfiguration)
					"
					:canvas-mode="isVisualizing"
					:canvas-shell="canvasBuilder"
					:canvas-section="visualizationSection"
					@close-section="visualizationSection = undefined"
					v-model:active-main-tab="activeMainTab"
					:class="[
						!isVisualizing && $style.editorColumn,
						{ [$style.editorColumnCovered]: !isVisualizing && isAiPanelFullWidth },
					]"
					:inert="(!isVisualizing && isAiPanelFullWidth) || undefined"
					:chat-first="wideChat"
					:embedded-ai-building="embeddedAiBuilding"
					:local-config="localConfig"
					:agent="agent"
					:project-id="projectId"
					:agent-id="agentId"
					:agent-files="agentFiles"
					:agent-files-loading="agentFilesLoading"
					:agent-files-uploading="agentFilesUploading"
					:knowledge-base-enabled="isKnowledgeBaseEnabled"
					:deleting-agent-file-id="deletingAgentFileId"
					:load-agent-file-content="loadAgentFileContent"
					:applied-skills="appliedSkills"
					:connected-triggers="connectedTriggers"
					:can-edit-agent="effectiveCanEditAgent"
					:can-execute-agent="canExecuteAgent"
					:agent-available-in-mcp="agentAvailableInMcp"
					:tasks-reload-key="tasksReloadKey"
					:tasks="
						areSetupTasksVisible && isSetupHeaderEnabled && !isAgentArchived
							? setupTasks
							: undefined
					"
					:main-tab-options="mainTabOptions"
					:agent-unsaved="isUnsaved"
					:ensure-agent-persisted="ensureAgentPersisted"
					:saved-description="localConfig?.description ?? ''"
					:save-description="saveN8nChatDescription"
					:executions-description="executionsDescription"
					:generating-eval-cases="agentEvalsStore.isGeneratingCases(agentId)"
					:artifact-mode="isArtifactMode"
					:is-preview-open="isPreviewDockOpen"
					:hide-preview-button="inlineTestChat"
					:prevent-scroll="isPreviewDockResizing"
					:config-validation-issues="configValidation?.issues ?? []"
					:publish-ready="isPublishReady"
					:preview-disabled-reason="previewDisabledReason"
					@update:config="onConfigFieldUpdate"
					@update:budget-config="onBudgetSettingsSave"
					@draft:config="markConfigDraftEdited"
					@open-tool="caps.onOpenToolFromList"
					@open-skill="caps.onOpenSkillFromList"
					@add-tool="caps.onOpenAddToolModal"
					@add-skill="caps.onOpenAddSkillModal"
					@upload-files="onUploadAgentFiles"
					@delete-file="onDeleteAgentFile"
					@add-vector-store="onOpenAddVectorStoreModal"
					@edit-vector-store="onOpenEditVectorStoreModal"
					@remove-vector-store="onRemoveVectorStore"
					@remove-tool="caps.onRemoveTool"
					@remove-skill="caps.onRemoveSkill"
					@update:connected-triggers="caps.onConnectedTriggersUpdate"
					@trigger-added="caps.onTriggerAdded"
					@trigger-removed="caps.onTriggerRemoved"
					@toggle-task="caps.onToggleTask"
					@toggle-mcp-access="onToggleMcpAccess"
					@update:collect-traces="onCollectTracesUpdated"
					@tasks-changed="() => onConfigUpdated()"
					@preview-task="onPreviewTask"
					@agent-changed="refreshAgentAfterIntegrationChange"
					@generate-eval-cases="onGenerateEvalCases"
					@open-preview="onOpenPreview"
					@close-preview="closePreviewDock"
					@publish-agent="onSetupTaskPublishAgent"
					@setup-task-action="onSetupTaskAction"
				/>

				<AgentChannelModal
					v-if="visualizationChannelOpen"
					:key="`${projectId}:${agentId}`"
					v-model:open="visualizationChannelOpen"
					v-model:view="visualizationChannelView"
					:agent-id="agentId"
					:project-id="projectId"
					:is-published="Boolean(agent?.activeVersionId)"
					:disabled="!effectiveCanEditAgent || isEditingLocked"
					:ensure-agent-persisted="ensureAgentPersisted"
					:saved-description="localConfig?.description ?? ''"
					:save-description="saveN8nChatDescription"
					trigger-tabs
					:is-runnable="isBuilt"
					:validation-issues="configValidation?.issues ?? []"
					:preview-disabled-reason="previewDisabledReason"
					@channel-connected="onVisualizationChannelConnected"
					@channel-disconnected="onVisualizationChannelDisconnected"
					@tasks-changed="() => onConfigUpdated()"
					@preview-task="onPreviewTask"
					@agent-changed="refreshAgentAfterIntegrationChange"
				/>

				<AgentHitlConfigurationModal
					v-if="visualizationApproval"
					:key="`${projectId}:${agentId}:${visualizationApproval.id}`"
					:configuration="visualizationApproval"
					:context="visualizationApprovalContext"
					:project-id="projectId"
					@save="saveVisualizationApproval"
					@remove="removeVisualizationApproval"
					@close="visualizationApprovalId = undefined"
				/>

				<AgentVersionHistoryPanel
					v-if="!isStandalonePreview && isVersionHistoryOpen"
					ref="versionHistoryPanel"
					v-model:active-tab="versionHistoryTab"
					:project-id="projectId"
					:agent-id="agentId"
					:current-version-id="agent?.versionId"
					:has-unpublished-changes="hasAgentUnpublishedChanges(agent)"
					:agent-name="agent?.name ?? agentName"
					:editing-locked="isEditingLocked"
					:before-publish="flushBeforePublish"
					@close="onCloseVersionHistory"
					@reverted="onReverted"
					@published="onPublished"
					@unpublished="onUnpublished"
				/>

				<Teleport
					:to="props.artifactPreviewChatTarget ?? 'body'"
					:disabled="!props.artifactPreviewChatTarget"
				>
					<N8nResizeWrapper
						v-if="!isStandalonePreview"
						:class="[
							$style.previewResizeWrapper,
							{
								[$style.previewResizeOpen]:
									isPreviewDockOpen && (!canvasBuilder || !visualizationChatClosed),
								[$style.previewResizeClosed]:
									canvasBuilder && visualizationChatClosed && isPreviewDockOpen,
								[$style.previewOverlay]: !!props.artifactPreviewChatTarget,
							},
						]"
						:is-resizing-enabled="
							isPreviewDockOpen &&
							(isVisualizing ? !compactLayout && !inlineTestChat : !inlineTestChat) &&
							!props.artifactPreviewChatTarget
						"
						v-show="isVisualizing ? isPreviewDockOpen : !(compactChatLayout && showConfiguration)"
						:width="isVisualizing ? visualizationChatWidth : renderedSidePanelWidths.preview"
						:max-width="AGENT_MAX_PANEL_WIDTH"
						:default-width="defaultPanelWidth"
						:min-width="AGENT_MIN_PANEL_WIDTH"
						:supported-directions="['left']"
						:grid-size="8"
						@resizestart="isPreviewDockResizing = true"
						@resize="onPreviewDockResize"
						@resizeend="isPreviewDockResizing = false"
					>
						<AgentTestDock
							ref="previewDock"
							@stream-event="onVisualizationEvent"
							@update:streaming="onVisualizationStreaming"
							:inline="inlineTestChat"
							:overlay="!!props.artifactPreviewChatTarget"
							:force-docked="isVisualizing"
							:closable="canvasBuilder || compactChatLayout || isVisualizing"
							:placeholder="
								inlineTestChat
									? locale.baseText('agents.builder.chatMode.testPlaceholder', {
											interpolate: { agentName: localConfig?.name || agentName },
										})
									: undefined
							"
							@message-sent="hasSentBuilderMessage = true"
							:is-open="
								isPreviewDockOpen &&
								(!canvasBuilder || !visualizationChatClosed) &&
								(isVisualizing || !(compactChatLayout && showConfiguration))
							"
							:session-title="currentSessionTitle"
							:session-options="sessionMenu"
							:has-session="currentSessionHasMessages"
							:initialized="initialized && previewSessionReady"
							:project-id="projectId"
							:agent-id="agentId"
							:agent="agent"
							:local-config="localConfig"
							:connected-triggers="connectedTriggers"
							:effective-session-id="effectiveSessionId"
							:new-session="currentSessionIsEphemeral"
							:initial-prompt="taskPreviewPrompt"
							:show-test-scenarios="showTestScenariosEmptyState"
							:can-delete-session="canDeletePreviewSession"
							:is-deleting-session="isDeletingSession"
							:can-send-to-assistant="isArtifactMode ? instanceAiAvailable : instanceAiReady"
							:dismissed-fix-tool-call-ids="dismissedFixToolCallIds"
							:before-send="beforePreviewSend"
							:before-generate="beforeTestScenariosGenerate"
							budget-cards
							:increase-budget="effectiveCanEditAgent ? onPreviewIncreaseBudget : undefined"
							:chat-mode="panelChatMode"
							@view-trace="viewPreviewTrace"
							@new-session="startNewPreviewSession"
							@delete-session="onDeletePreviewSession"
							@session-select="onSessionPick"
							@close="closeTestChat"
							@continue-loaded="onContinueLoaded"
							@session-created="markSessionCreated"
							@send-to-assistant="onSendPreviewToAssistant"
							@open-build="!isArtifactMode && setChatMode('build')"
							@initial-consumed="taskPreviewPrompt = undefined"
						>
							<template v-if="isSafeTestingEnabled" #empty-state="{ sendPrompt }">
								<AgentTestRunEmptyState
									:agent-config="localConfig"
									:agent-name="localConfig?.name || agentName"
									@select-prompt="sendPrompt"
								/>
							</template>
							<template v-if="isSafeTestingEnabled" #header-actions>
								<AgentTestChatSentStatus :sent-count="heldActionsState.sentCount.value" />
							</template>
							<template v-if="isSafeTestingEnabled" #after-reply="{ groupId, toolCalls, complete }">
								<AgentHeldActionsTray
									:actions="extractHeldActions(toolCalls)"
									:committed="heldActionsState.committedByReply.value[groupId]"
									:busy="heldActionsState.committingReplyId.value === groupId"
									:run-disabled="!complete || !effectiveSessionId"
									@run-actions="heldActionsState.openConfirmModal(groupId, $event)"
								/>
							</template>
							<template v-if="inlineTestChat" #composer-footer>
								<AgentBuilderChatDisclaimer />
							</template>
							<template v-if="inlineTestChat" #composer-footer-start>
								<AgentBuilderChatMode
									:model-value="chatMode"
									:disabled="chatModeBusy"
									:test-disabled="!!testModeDisabledReason"
									:test-disabled-reason="testModeDisabledReason"
									:validation-issues="testValidationIssues"
									:discovery="!hasSentBuilderMessage && isPreviewDockOpen && !showConfiguration"
									@update:model-value="setChatMode"
								/>
							</template>
						</AgentTestDock>
					</N8nResizeWrapper>
				</Teleport>
			</template>
		</div>
		<AgentRunHeldActionsModal
			v-if="isSafeTestingEnabled"
			v-model:open="heldActionsState.confirmModalOpen.value"
			:actions="heldActionsState.pendingActions.value"
			:busy="heldActionsState.committingReplyId.value !== null"
			:error="heldActionsState.commitError.value"
			@confirm="heldActionsState.confirmCommit"
			@cancel="heldActionsState.cancelConfirmModal"
		/>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/motion';
@use '@n8n/design-system/css/common/var' as ds;

// Let the fullscreen builder paint above the app sidebar without moving its chats.
:global(#content):has(.fullscreen) {
	isolation: auto;
}

// Keep the sidebar width for measurement, but remove its hidden controls from keyboard navigation.
:global(body):has(.fullscreen) :global(#sidebar) {
	visibility: hidden;
}

.root.fullscreen {
	position: fixed;
	inset: 0;
	z-index: ds.$index-top;
	background: var(--background--surface);
}

.standalone {
	width: 100%;
	min-width: 0;
}

.root {
	--n8n--agent-builder-header-height: var(--height--4xl);

	position: relative;
	display: flex;
	flex-direction: column;
	height: 100%;
	min-height: 0;
}

.builder {
	position: relative;
	display: flex;
	height: 100%;
	min-height: 0;
	overflow: hidden;
	padding-right: 0;
	scrollbar-width: thin;
	scrollbar-color: var(--border-color) transparent;
	transition:
		padding-left var(--duration--snappy) var(--easing--ease-out),
		padding-right var(--duration--snappy) var(--easing--ease-out);

	&.previewOpen {
		padding-right: var(--agent-preview-chat-column-width, 30rem);
	}

	&.aiPanelOpen {
		padding-left: var(--agent-ai-panel-width);
	}

	&.previewResizing {
		transition: none;
	}

	@include motion.reduced-motion;
}

.chatFirst {
	--instance-ai-chat-max-width: 100%;
	--instance-ai-input-max-width: 100%;
	--agent-chat-max-width: 100%;
	--instance-ai-input-padding: 0 var(--spacing--sm) var(--spacing--sm);
	--agent-chat-input-padding: 0 var(--spacing--sm) var(--spacing--sm);

	.aiDock,
	.previewResizeWrapper {
		container-type: inline-size;
	}
}

.inlineTestChat {
	--agent-builder-composer-height: calc(
		var(--height--5xl) + var(--height--4xl) + var(--height--xs)
	);

	.previewResizeWrapper {
		left: 0;
		right: auto;
	}
}

.compactChatLayout,
.compactChatLayout.aiPanelOpen {
	padding-left: 0;
	padding-right: 0;
}

.mobileNavigation {
	display: flex;
	gap: var(--spacing--2xs);
	padding: var(--spacing--2xs);
	border-bottom: var(--border);
}

.previewResizeWrapper {
	position: absolute;
	top: 0;
	right: 0;
	bottom: 0;
	width: var(--agent-preview-chat-column-width);
	max-width: 100%;
	z-index: 1;
	pointer-events: none;
	transition:
		transform var(--duration--snappy) var(--easing--ease-out),
		visibility 0s linear 0s;
	@include motion.reduced-motion;

	&:has([data-preview-layout='fullpage']) {
		width: 100%;

		[data-dir='left'] {
			display: none;
		}
	}
}

.previewResizeClosed {
	transform: translateX(-100%);
	pointer-events: none;
	visibility: hidden;
	transition:
		transform var(--duration--snappy) var(--easing--ease-out),
		visibility 0s linear var(--duration--snappy);
	@include motion.reduced-motion;
}

.previewResizeWrapper.previewResizeClosed [data-testid='agent-preview-dock'] {
	visibility: inherit;
}

.previewOverlay {
	width: 100%;
	z-index: 5;
}

.previewResizeOpen {
	pointer-events: auto;
}

.loading {
	flex: 1 1 auto;
	display: flex;
	align-items: center;
	justify-content: center;
}

.showBuildChatButton {
	position: absolute;
	top: var(--spacing--2xs);
	left: var(--spacing--2xs);
	z-index: 3;
}

.workspaceNavigation {
	position: absolute;
	top: var(--n8n--agent-builder-header-height, var(--height--4xl));
	left: 0;
	right: 0;
	height: 0;
	display: flex;
	justify-content: center;
	z-index: 15;
	pointer-events: none;
	transition:
		left var(--duration--snappy) var(--easing--ease-out),
		top var(--duration--snappy) var(--easing--ease-out);
	@include motion.reduced-motion;
}
.workspaceTabs {
	transform: translateY(-50%);
	pointer-events: auto;
}
.visualizationLayout {
	padding-right: 0;
}
.visualizationStacked {
	padding-left: 0;
}
.visualizationLayout .aiDock {
	z-index: 12;
}
.visualizationLayout .aiDock.testModeActive {
	z-index: 13;
}
.visualizationStacked .aiDock {
	width: 100%;
	bottom: 50%;
}
.visualizationStacked .aiDockClosed {
	transform: translateY(-100%);
}
.visualizationLayout .previewResizeWrapper {
	left: 0;
	right: auto;
	z-index: 12;
}

.visualizationLayout.visualizationStacked .previewResizeWrapper {
	top: 0;
	bottom: 50%;
	width: 100%;
}

.visualizationStacked .previewResizeClosed {
	transform: translateY(-100%);
}

.visualization {
	transition:
		left var(--duration--snappy) var(--easing--ease-out),
		right var(--duration--snappy) var(--easing--ease-out),
		top var(--duration--snappy) var(--easing--ease-out);
	@include motion.reduced-motion;
	top: var(--n8n--agent-builder-header-height, var(--height--4xl));
}

.noTransition {
	transition: none;
}

.editorColumn {
	flex: 1 1 auto;
	min-width: 0;
	transition: opacity var(--duration--snappy) var(--easing--ease-out);

	@include motion.reduced-motion;
}

.editorColumnCovered {
	opacity: 0;
}

.activityArea {
	position: absolute;
	inset: 0;
	z-index: 2;
	pointer-events: none;
}

.aiDock {
	position: absolute;
	top: 0;
	left: 0;
	bottom: 0;
	width: var(--agent-ai-panel-width);
	border-right: var(--border);
	background: var(--background--surface);
	z-index: 1;
	transition:
		transform var(--duration--snappy) var(--easing--ease-out),
		visibility 0s linear 0s;
	@include motion.reduced-motion;
}

.aiDockClosed {
	transform: translateX(-100%);
	pointer-events: none;
	visibility: hidden;
	transition:
		transform var(--duration--snappy) var(--easing--ease-out),
		visibility 0s linear var(--duration--snappy);
	@include motion.reduced-motion;
}

.aiDockAnimated {
	transition: width var(--duration--snappy) var(--easing--ease-out);

	@include motion.reduced-motion;
}

.aiDockFullWidth {
	width: 100%;
	border-right-color: transparent;
}

.testModeActive {
	// Keep the shared resize handle above Test without blocking its chat.
	z-index: 3;
	background: transparent;
	pointer-events: none;

	[data-dir='right'] {
		pointer-events: auto;
	}
}

.externalUpdateNotice {
	position: absolute;
	top: var(--height--4xl);
	right: 0;
	left: 0;
	z-index: 10;
	display: flex;
	justify-content: center;
	padding-inline: var(--spacing--sm);
	pointer-events: none;
}

.externalUpdatePill {
	max-width: 100%;
	height: auto;
	min-height: var(--height--xl);
	margin-block: var(--spacing--xs);
	padding-block: var(--spacing--2xs);
	color: var(--color--neutral-white);
}

.externalUpdateContent {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.externalUpdateText {
	white-space: normal;
	overflow-wrap: anywhere;
}

.externalUpdateDismiss {
	flex-shrink: 0;
	color: var(--color--neutral-white);
	pointer-events: auto;
}

.aiToggleBar {
	position: absolute;
	top: calc(var(--n8n--agent-builder-header-height) + var(--spacing--2xs));
	left: var(--spacing--2xs);
	z-index: 1;
}

.aiToggleBarCanvas {
	top: calc(var(--n8n--agent-builder-header-height) + var(--spacing--lg));
	left: var(--spacing--lg);
	z-index: 11;
}
</style>
