<script lang="ts" setup>
// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
import ClaudeEntryPoint from '@/experiments/surfaceMcpToClaudeTrialUsers/McpDiscoveryEntry.vue';
// EOF Experiment cleanup
import {
	computed,
	nextTick,
	onMounted,
	onUnmounted,
	ref,
	shallowRef,
	useTemplateRef,
	watch,
} from 'vue';
import { storeToRefs } from 'pinia';
import { useRoute, useRouter } from 'vue-router';
import { computedAsync, createReusableTemplate, useResizeObserver, whenever } from '@vueuse/core';
import { v4 as uuidv4 } from 'uuid';
import type {
	InstanceAiAttachment,
	InstanceAiFileAttachment,
	InstanceAiThreadSource,
	InstanceAiThreadSubject,
} from '@n8n/api-types';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import {
	N8nButton,
	N8nCallout,
	N8nIconButton,
	N8nSpinner,
	N8nText,
	useChatInputAutoFocus,
} from '@n8n/design-system';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useToast } from '@n8n/composables/useToast';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { countAttachedNodes } from './utils/buildNodesAttachment';
import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { usePageRedirectionHelper } from '@/app/composables/usePageRedirectionHelper';
import { getExperimentTelemetryPayload } from '@/experiments/utils';
import { usePostHog } from '@/app/stores/posthog.store';
// Experiment cleanup (171_gateway_credits_adoption_nudges)
import { useAgentListStore } from '@/features/agents/agentList.store';
import {
	GATEWAY_CREDITS_STARTER_PROMPTS,
	GATEWAY_CREDITS_STARTER_PROMPTS_VERSION,
} from '@/experiments/gatewayCreditsAdoptionNudges/starterPrompts';
// EOF Experiment cleanup
import {
	// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
	INSTANCE_AI_INSPIRATION_FROM_TAXONOMY_EXPERIMENT,
	// EOF Experiment cleanup
	GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT, // Experiment cleanup (171_gateway_credits_adoption_nudges)
	INSTANCE_AI_PERSONALIZED_PROMPT_SUGGESTIONS_EXPERIMENT,
	WORKFLOW_PREVIEWS_ABOVE_ASSISTANT_EXPERIMENT,
} from '@/app/constants/experiments';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useCloudPlanStore } from '@n8n/stores/cloudPlan.store';
// Experiment cleanup (162_onboarding_builds_prompt)
import { useUsersStore } from '@n8n/stores/users.store';
import { ResponseError } from '@n8n/rest-api-client';
import { TIME } from '@/app/constants/durations';
import { claimOnboardingBuild } from './onboardingBuild';
import {
	createOnboardingPromptTracking,
	useOnboardingPromptEdits,
	type OnboardingPromptTracking,
	type OnboardingPromptSubmission,
} from './onboardingPromptTelemetry';
import { getOnboardingBuildId } from './onboardingHandoff';
import { useInstanceAiReady } from './composables/useInstanceAiAvailability';
// EOF Experiment cleanup
import { useInstanceAiStore } from './instanceAi.store';
import { useAssistantCreditsStore } from './assistantCredits.store';
import type { InstanceAiMessageAuthorship } from './prefills';
import { useInstanceAiSettingsStore } from './instanceAiSettings.store';
import {
	INSTANCE_AI_VIEW, // Experiment cleanup (162_onboarding_builds_prompt)
	INSTANCE_AI_THREADS_VIEW, // Experiment cleanup (162_onboarding_builds_prompt)
	INSTANCE_AI_THREAD_VIEW,
	INSTANCE_AI_PENDING_APP_ID_QUERY,
	INSTANCE_AI_PROJECT_ID_QUERY,
	INSTANCE_AI_SOURCE_QUERY,
	isInstanceAiThreadSource,
} from './constants';
import { useCreditWarningBanner } from './composables/useCreditWarningBanner';
import {
	InstanceAiProactiveStarterMessage,
	useInstanceAiProactiveAgentExperiment,
} from '@/experiments/instanceAiProactiveAgent';
import {
	InstanceAiPromptSuggestionsV2,
	INSTANCE_AI_PROMPT_SUGGESTIONS_V2,
	INSTANCE_AI_PROMPT_SUGGESTIONS_V2_VERSION,
	useInstanceAiPromptSuggestionsV2Experiment,
} from '@/experiments/instanceAiPromptSuggestionsV2';
// Experiment cleanup (124_workflow_previews_above_assistant)
import {
	WORKFLOW_PREVIEWS_ABOVE_ASSISTANT_SUGGESTIONS_VERSION,
	WorkflowPreviewsAboveAssistant,
	useWorkflowPreviewsAboveAssistantExperiment,
	type WorkflowPreviewExampleData,
} from '@/experiments/workflowPreviewsAboveAssistant';
// EOF Experiment cleanup
import {
	InstanceAiPersonalizedPromptSuggestions,
	INSTANCE_AI_PERSONALIZED_PROMPT_SUGGESTIONS_VERSION,
	getTopUsedV2FallbackSuggestions,
	resolvePersonalizedPromptSuggestions,
	usePersonalizedPromptProfileOverride,
	useInstanceAiPersonalizedPromptSuggestionsExperiment,
	type PersonalizedPromptMetadataLoadState,
	type PersonalizedPromptSuggestionResolution,
} from '@/experiments/instanceAiPersonalizedPromptSuggestions';
// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
import {
	isPersonalizedPromptSuggestionResolution,
	isTaxonomyPromptSuggestionResolution,
	resolveTaxonomyPromptSuggestions,
	resolveTaxonomySegment,
	TaxonomyPromptSuggestions,
	useInstanceAiInspirationFromTaxonomyExperiment,
	type TaxonomyPromptSuggestionResolution,
} from '@/experiments/instanceAiInspirationFromTaxonomy';
// EOF Experiment cleanup
import {
	WorkflowPreviewSuggestions,
	WorkflowPreviewCanvas,
	INSTANCE_AI_WORKFLOW_PREVIEW_SUGGESTIONS,
	INSTANCE_AI_WORKFLOW_PREVIEW_SUGGESTIONS_VERSION,
	getPreviewWorkflow,
} from '@/experiments/instanceAiWorkflowPreviewSuggestions';
import ApprovalModeSelector from './components/ApprovalModeSelector.vue';
import InstanceAiInput from './components/InstanceAiInput.vue';
import InstanceAiEmptyState from './components/InstanceAiEmptyState.vue';
import InstanceAiViewHeader from './components/InstanceAiViewHeader.vue';
import DitherTrailGrid from './components/DitherTrailGrid.vue';
import WorkflowBuilderUnavailableNotice from './components/WorkflowBuilderUnavailableNotice.vue';
import LimitedModeNotice from './components/LimitedModeNotice.vue';
import ModelTrainingNotice from './components/ModelTrainingNotice.vue';
import CreditWarningBanner from '@/features/ai/assistant/components/Agent/CreditWarningBanner.vue';
import ProjectSelect from './components/ProjectSelect.vue';
import {
	EMPTY_ASSISTANT_MENTION_COUNTS,
	type AssistantMentionCounts,
} from '@/features/ai/assistant-at-mentions/assistantAtMentions.types';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { InstanceAiFreeNudge } from '@/experiments/instanceAiFreeNudge';
import { useAgentsN8nChatVariant } from '@/features/agents/composables/useAgentsN8nChatFlag';
import N8nChatAgentSection from '@/features/agents/n8nChatPage/components/N8nChatAgentSection.vue';
import {
	ASSISTANT_AGENT_ACCEPTED_MIME_TYPES,
	clearAssistantAgentLaunch,
	discardPendingAssistantAgentMessage,
	stashAssistantAgentLaunch,
	stashPendingAssistantAgentMessage,
} from './assistantAgent/assistantAgentThreads';
import { base64ToFile, resolveFileMimeType } from '@/app/utils/fileUtils';
import { isFileAcceptedByAccept } from '@/features/ai/shared/utils/fileAccept';
import {
	// Experiment cleanup (162_onboarding_builds_prompt)
	ensurePersonalProjectId,
	// EOF Experiment cleanup
	provisionSubjectThread,
} from './composables/useInstanceAiHandoff';
import {
	INSTANCE_AI_APP_SUGGESTIONS,
	INSTANCE_AI_APP_SUGGESTIONS_VERSION,
} from './appEmptyStateSuggestions';

// Experiment cleanup: remove with instanceAiPromptSuggestionsV2.
const INSTANCE_AI_PROMPT_SUGGESTIONS_V2_TITLE_KEY: BaseTextKey =
	'experiments.instanceAiPromptSuggestionsV2.emptyState.title';
const INSTANCE_AI_PROMPT_SUGGESTIONS_V2_PLACEHOLDER_KEY: BaseTextKey =
	'experiments.instanceAiPromptSuggestionsV2.input.placeholder';
const INSTANCE_AI_WORKFLOW_PREVIEW_SUGGESTIONS_TITLE_KEY =
	'experiments.instanceAiWorkflowPreviewSuggestions.emptyState.title' as BaseTextKey;
const INSTANCE_AI_WORKFLOW_PREVIEW_SUGGESTIONS_PLACEHOLDER_KEY =
	'experiments.instanceAiWorkflowPreviewSuggestions.input.placeholder' as BaseTextKey;
const INSTANCE_AI_PERSONALIZED_PROMPT_SUGGESTIONS_PLACEHOLDER_KEY: BaseTextKey =
	'experiments.instanceAiPersonalizedPromptSuggestions.input.placeholder';
const PERSONALIZED_PROMPT_METADATA_TIMEOUT_MS = 2000;
const INSTANCE_AI_PERSONALIZED_PROMPT_SUGGESTIONS_EXPOSURE_EVENT =
	'Instance AI personalized prompt suggestions exposed';
const store = useInstanceAiStore();
const appSettingsStore = useSettingsStore();
const cloudPlanStore = useCloudPlanStore();
const projectsStore = useProjectsStore();
const route = useRoute();
const router = useRouter();
const pendingAppId = computed(() => {
	const value = route.query[INSTANCE_AI_PENDING_APP_ID_QUERY];
	return typeof value === 'string' && value.length > 0 ? value : undefined;
});
const isCreatingApp = computed(() => pendingAppId.value !== undefined);
/** The new app of the Apps page. The first build creates it under the id that the page minted. */
function pendingAppSubject(projectId: string): InstanceAiThreadSubject | undefined {
	if (!pendingAppId.value) return undefined;
	return { type: 'app', id: pendingAppId.value, projectId, pending: true };
}
function resolveInitialProjectId(): string | undefined {
	const queryProjectId = route.query[INSTANCE_AI_PROJECT_ID_QUERY];
	if (typeof queryProjectId === 'string' && queryProjectId.length > 0) {
		return queryProjectId;
	}
	return projectsStore.personalProject?.id;
}

/** Prefer a hand-off source from navigation; fall back for direct empty-state visits. */
function resolveLaunchSource(): InstanceAiThreadSource {
	const querySource = route.query[INSTANCE_AI_SOURCE_QUERY];
	return isInstanceAiThreadSource(querySource) ? querySource : 'assistant_page';
}

const selectedProject = ref(resolveInitialProjectId());
// An instance that loses its team-project license keeps its projects, but the
// user cannot work in them. Hide the picker then, the same way the sidebar
// project list hides itself.
const canSelectProject = computed(
	() =>
		!isCreatingApp.value &&
		projectsStore.isTeamProjectFeatureEnabled &&
		projectsStore.myProjects.length > 1,
);
const settingsStore = useInstanceAiSettingsStore();
const creditsStore = useAssistantCreditsStore();
const { isLowCredits, isOutOfCredits } = storeToRefs(creditsStore);
const rootStore = useRootStore();
const toast = useToast();
const telemetry = useTelemetry();
const i18n = useI18n();
// Opening a new conversation drops the tab title of the thread we came from —
// this view mounts on every entry to the empty route, the parent layout doesn't.
useDocumentTitle().set(i18n.baseText('instanceAi.view.title'));
const { goToUpgrade } = usePageRedirectionHelper();
const creditBanner = useCreditWarningBanner(isLowCredits);
const outOfCreditsMessage = computed(() => {
	if (!isOutOfCredits.value) return undefined;
	return i18n.baseText('instanceAi.error.outOfCredits.title');
});
const { isFeatureEnabled: isProactiveAgentExperimentEnabled } =
	useInstanceAiProactiveAgentExperiment();
const { isFeatureEnabled: isPromptSuggestionsV2ExperimentEnabled } =
	useInstanceAiPromptSuggestionsV2Experiment();
// Experiment cleanup (124_workflow_previews_above_assistant)
const {
	isFeatureEnabled: isWorkflowPreviewsAboveAssistantEnabled,
	variant: workflowPreviewsAboveAssistantVariant,
} = useWorkflowPreviewsAboveAssistantExperiment();
// EOF Experiment cleanup
// Variant A replaces the workflow preview with an agent picker. It forces the
// default layout and wins over every other empty-state experiment.
const { isVariantA: isAgentsN8nChatVariantA } = useAgentsN8nChatVariant();
const forcesDefaultEmptyLayout = computed(
	() => isCreatingApp.value || isAgentsN8nChatVariantA.value,
);
// The picker reports when it loaded no agents (or failed), and then gives its
// place back to the normal suggestion chain and workflow preview. The layout
// stays forced, so the composer does not remount when the picker empties.
const isAgentPickerEmpty = ref(false);
const showAgentPicker = computed(
	() => isAgentsN8nChatVariantA.value && !isCreatingApp.value && !isAgentPickerEmpty.value,
);
// Experiment cleanup (124_workflow_previews_above_assistant)
const showWorkflowPreviewsAboveAssistant = computed(
	() => isWorkflowPreviewsAboveAssistantEnabled.value && !forcesDefaultEmptyLayout.value,
);
// EOF Experiment cleanup
const composerHasContent = ref(false);
const isStartingThread = ref(false);
// Experiment cleanup (124_workflow_previews_above_assistant)
const workflowPreviewPromptKey = ref<BaseTextKey | null>(null);
const workflowPreviewInjectPulse = ref(false);
const workflowPreviewInputProps = computed(() => ({
	previewPromptKey: composerHasContent.value ? null : workflowPreviewPromptKey.value,
	suggestionCatalogVersion: WORKFLOW_PREVIEWS_ABOVE_ASSISTANT_SUGGESTIONS_VERSION,
}));
// EOF Experiment cleanup
const {
	currentVariant: personalizedPromptSuggestionsVariant,
	isTreatmentVariant: isPersonalizedPromptSuggestionsTreatmentVariant,
	suggestionFormat: personalizedPromptSuggestionsFormat,
} = useInstanceAiPersonalizedPromptSuggestionsExperiment();
const posthogStore = usePostHog();
// Experiment cleanup (171_gateway_credits_adoption_nudges)
const gatewayExperiment = GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT;
const agentListStore = useAgentListStore();
// The chat picker lists only agents available in chat. Check all visible agents before showing the prompts.
const hasNoAgents = computedAsync(
	async () => {
		try {
			await agentListStore.fetchTotalCount();
			return agentListStore.totalCount === 0;
		} catch {
			return false;
		}
	},
	undefined,
	{ lazy: true },
);
const gatewayVariant = computed(() => {
	const variant = posthogStore.getVariant(gatewayExperiment.name);
	if (variant !== gatewayExperiment.variant && variant !== gatewayExperiment.control) return;
	if (!appSettingsStore.isAgentsEnabled) return variant;
	if (hasNoAgents.value === undefined) return null;
	return hasNoAgents.value ? variant : undefined;
});
// EOF Experiment cleanup
// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
const { currentVariant: inspirationFromTaxonomyVariant, isRowsVariant: isTaxonomyRowsVariant } =
	useInstanceAiInspirationFromTaxonomyExperiment();
const isTaxonomyExperimentAssigned = computed(
	() =>
		inspirationFromTaxonomyVariant.value ===
			INSTANCE_AI_INSPIRATION_FROM_TAXONOMY_EXPERIMENT.control ||
		inspirationFromTaxonomyVariant.value ===
			INSTANCE_AI_INSPIRATION_FROM_TAXONOMY_EXPERIMENT.variant,
);
// EOF Experiment cleanup
// Experiment cleanup (162_onboarding_builds_prompt)
const onboardingProactiveStarter = ref<boolean>();
const onboardingBuildId = appSettingsStore.isCloudDeployment
	? getOnboardingBuildId(route.hash)
	: undefined;
const isOpeningOnboardingPrompt = ref(!!onboardingBuildId);
// EOF Experiment cleanup
const showProactiveStarter = computed(
	() =>
		onboardingProactiveStarter.value ?? // Experiment cleanup (162_onboarding_builds_prompt)
		(isProactiveAgentExperimentEnabled.value && !forcesDefaultEmptyLayout.value),
);
const shouldTrackPersonalizedPromptSuggestionsExposure = computed(
	() =>
		typeof personalizedPromptSuggestionsVariant.value === 'string' &&
		!showProactiveStarter.value &&
		!isCreatingApp.value &&
		!showAgentPicker.value &&
		!showWorkflowPreviewsAboveAssistant.value && // Experiment cleanup (124_workflow_previews_above_assistant)
		settingsStore.isWorkflowBuilderAvailable,
);
const personalizedPromptSuggestionResolution = ref<
	| PersonalizedPromptSuggestionResolution
	| TaxonomyPromptSuggestionResolution // Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
	| null
>(null);
// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
const shouldShowTaxonomySuggestions = computed(() =>
	isTaxonomyPromptSuggestionResolution(personalizedPromptSuggestionResolution.value),
);
watch(
	[
		isTaxonomyExperimentAssigned,
		() => appSettingsStore.isCloudDeployment,
		() => cloudPlanStore.state.initialized,
		() => cloudPlanStore.currentUserCloudInfo,
		showAgentPicker,
	],
	() => {
		if (!isTaxonomyExperimentAssigned.value) return;
		if (!appSettingsStore.isCloudDeployment || !cloudPlanStore.state.initialized) return;
		if (showAgentPicker.value) return;

		const segment = resolveTaxonomySegment(
			cloudPlanStore.currentUserCloudInfo?.information ?? null,
		);
		if (segment.source !== 'taxonomy') return;

		posthogStore.setExperimentEligible(INSTANCE_AI_INSPIRATION_FROM_TAXONOMY_EXPERIMENT.name, true);
	},
	{ immediate: true },
);
const isSalesAndMarketingSegment = computed(
	() =>
		appSettingsStore.isCloudDeployment &&
		cloudPlanStore.state.initialized &&
		resolveTaxonomySegment(cloudPlanStore.currentUserCloudInfo?.information ?? null).source ===
			'taxonomy',
);
const shouldTrackInspirationFromTaxonomyExposure = computed(() => {
	if (!isTaxonomyExperimentAssigned.value) {
		return false;
	}

	if (!isSalesAndMarketingSegment.value) {
		return false;
	}

	// These layouts replace the suggestion list on the Assistant empty state.
	// The n8n Chat agent picker replaces it only while it has agents to show.
	if (
		showProactiveStarter.value ||
		isCreatingApp.value ||
		showAgentPicker.value ||
		showWorkflowPreviewsAboveAssistant.value
	) {
		return false;
	}

	return true;
});
// EOF Experiment cleanup
const activeWorkflowPreviewFile = ref<string>();
const activeWorkflowPreview = computed(() => {
	if (!activeWorkflowPreviewFile.value) return null;
	return getPreviewWorkflow(activeWorkflowPreviewFile.value) ?? null;
});
const personalizedPromptProfileOverride = usePersonalizedPromptProfileOverride();
let personalizedPromptMetadataTimeout: ReturnType<typeof setTimeout> | null = null;
let hasTrackedPersonalizedPromptSuggestionsExposure = false;
let hasTrackedInspirationFromTaxonomyExposure = false; // Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
// Experiment cleanup (124_workflow_previews_above_assistant)
let hasTrackedWorkflowPreviewsEmptyStateView = false;
const shouldTrackWorkflowPreviewsEmptyStateView = computed(
	() =>
		workflowPreviewsAboveAssistantVariant.value !== null &&
		!showProactiveStarter.value &&
		!forcesDefaultEmptyLayout.value,
);
// EOF Experiment cleanup
const isAnyPersonalizedSuggestionsTreatmentActive = computed(
	() =>
		isTaxonomyRowsVariant.value || // Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
		isPersonalizedPromptSuggestionsTreatmentVariant.value,
);

const personalizedPromptFallbackSuggestions = computed(() =>
	getTopUsedV2FallbackSuggestions((key) => i18n.baseText(key)),
);

function clearPersonalizedPromptMetadataTimeout() {
	if (!personalizedPromptMetadataTimeout) {
		return;
	}

	clearTimeout(personalizedPromptMetadataTimeout);
	personalizedPromptMetadataTimeout = null;
}

function setPersonalizedPromptResolution(metadataLoadState: PersonalizedPromptMetadataLoadState) {
	// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
	// Control keeps the default empty state. Only the variant renders the rows.
	if (isTaxonomyRowsVariant.value) {
		const taxonomyResolution = resolveTaxonomyPromptSuggestions({
			metadata: cloudPlanStore.currentUserCloudInfo?.information ?? null,
			metadataLoadState,
			suggestionFormat: 'rows',
		});

		if (taxonomyResolution.source === 'taxonomy') {
			personalizedPromptSuggestionResolution.value = taxonomyResolution;
			return;
		}

		if (!isPersonalizedPromptSuggestionsTreatmentVariant.value) {
			personalizedPromptSuggestionResolution.value = taxonomyResolution;
			return;
		}
	}
	// EOF Experiment cleanup

	const format = personalizedPromptSuggestionsFormat.value;
	if (!format) {
		personalizedPromptSuggestionResolution.value = null;
		return;
	}

	personalizedPromptSuggestionResolution.value = resolvePersonalizedPromptSuggestions({
		metadata: personalizedPromptProfileOverride.value
			? null
			: (cloudPlanStore.currentUserCloudInfo?.information ?? null),
		metadataLoadState: personalizedPromptProfileOverride.value ? 'loaded' : metadataLoadState,
		format,
		profileOverride: personalizedPromptProfileOverride.value,
		fallbackSuggestions: personalizedPromptFallbackSuggestions.value,
	});
}

function resolvePersonalizedPromptMetadata() {
	clearPersonalizedPromptMetadataTimeout();
	personalizedPromptSuggestionResolution.value = null;

	if (!isAnyPersonalizedSuggestionsTreatmentActive.value) {
		return;
	}

	// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
	if (!isTaxonomyRowsVariant.value && personalizedPromptProfileOverride.value) {
		setPersonalizedPromptResolution('loaded');
		return;
	}
	// EOF Experiment cleanup

	if (!appSettingsStore.isCloudDeployment) {
		setPersonalizedPromptResolution('not_cloud');
		return;
	}

	if (cloudPlanStore.state.initialized) {
		setPersonalizedPromptResolution(cloudPlanStore.currentUserCloudInfo ? 'loaded' : 'failed');
		return;
	}

	personalizedPromptMetadataTimeout = setTimeout(() => {
		personalizedPromptMetadataTimeout = null;
		setPersonalizedPromptResolution('timed_out');
	}, PERSONALIZED_PROMPT_METADATA_TIMEOUT_MS);
}

watch(
	[
		isTaxonomyRowsVariant, // Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
		inspirationFromTaxonomyVariant, // Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
		isPersonalizedPromptSuggestionsTreatmentVariant,
		personalizedPromptSuggestionsFormat,
		personalizedPromptProfileOverride,
		() => appSettingsStore.isCloudDeployment,
	],
	resolvePersonalizedPromptMetadata,
	{ immediate: true },
);

watch(
	shouldTrackPersonalizedPromptSuggestionsExposure,
	(shouldTrackExposure) => {
		const variant = personalizedPromptSuggestionsVariant.value;
		if (
			!shouldTrackExposure ||
			hasTrackedPersonalizedPromptSuggestionsExposure ||
			typeof variant !== 'string'
		) {
			return;
		}

		telemetry.track(
			INSTANCE_AI_PERSONALIZED_PROMPT_SUGGESTIONS_EXPOSURE_EVENT,
			getExperimentTelemetryPayload(
				INSTANCE_AI_PERSONALIZED_PROMPT_SUGGESTIONS_EXPERIMENT,
				variant,
			),
		);
		hasTrackedPersonalizedPromptSuggestionsExposure = true;
	},
	{ immediate: true },
);

// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
watch(
	shouldTrackInspirationFromTaxonomyExposure,
	(shouldTrackExposure) => {
		const variant = inspirationFromTaxonomyVariant.value;
		if (
			!shouldTrackExposure ||
			hasTrackedInspirationFromTaxonomyExposure ||
			typeof variant !== 'string'
		) {
			return;
		}

		telemetry.track(
			TELEMETRY_EVENT.INSTANCE_AI.INSPIRATION_FROM_TAXONOMY_EXPOSED,
			getExperimentTelemetryPayload(INSTANCE_AI_INSPIRATION_FROM_TAXONOMY_EXPERIMENT, variant),
		);
		hasTrackedInspirationFromTaxonomyExposure = true;
	},
	{ immediate: true },
);
// EOF Experiment cleanup

// Experiment cleanup (124_workflow_previews_above_assistant)
watch(
	shouldTrackWorkflowPreviewsEmptyStateView,
	(shouldTrack) => {
		const variant = workflowPreviewsAboveAssistantVariant.value;
		if (!shouldTrack || hasTrackedWorkflowPreviewsEmptyStateView || variant === null) {
			return;
		}

		telemetry.track(
			TELEMETRY_EVENT.INSTANCE_AI.WORKFLOW_PREVIEWS_ABOVE_ASSISTANT_EXPOSED,
			getExperimentTelemetryPayload(WORKFLOW_PREVIEWS_ABOVE_ASSISTANT_EXPERIMENT, variant),
		);
		hasTrackedWorkflowPreviewsEmptyStateView = true;
	},
	{ immediate: true },
);
// EOF Experiment cleanup

watch(
	[() => cloudPlanStore.state.initialized, () => cloudPlanStore.currentUserCloudInfo],
	([initialized]) => {
		if (
			!isAnyPersonalizedSuggestionsTreatmentActive.value ||
			personalizedPromptSuggestionResolution.value !== null ||
			!initialized
		) {
			return;
		}

		clearPersonalizedPromptMetadataTimeout();
		setPersonalizedPromptResolution(cloudPlanStore.currentUserCloudInfo ? 'loaded' : 'failed');
	},
);

// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
const isTaxonomySuggestionsPending = computed(
	() => isTaxonomyRowsVariant.value && personalizedPromptSuggestionResolution.value === null,
);
// EOF Experiment cleanup
const shouldShowPersonalizedPromptSuggestions = computed(() =>
	isPersonalizedPromptSuggestionResolution(personalizedPromptSuggestionResolution.value),
);

// Experiment cleanup: remove with instanceAiPromptSuggestionsV2.
const emptyStatePromptSuggestionProps = computed(() => {
	if (isCreatingApp.value) {
		return {
			suggestions: INSTANCE_AI_APP_SUGGESTIONS,
			suggestionCatalogVersion: INSTANCE_AI_APP_SUGGESTIONS_VERSION,
			placeholderKey: 'apps.assistant.empty.placeholder' as BaseTextKey,
		};
	}

	// Variant A shows the agent picker, not suggestion chips. With no agents it
	// falls through to the normal suggestion chain below.
	if (showAgentPicker.value) {
		return { placeholderKey: INSTANCE_AI_WORKFLOW_PREVIEW_SUGGESTIONS_PLACEHOLDER_KEY };
	}

	if (showProactiveStarter.value) {
		return {};
	}

	// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
	if (isTaxonomySuggestionsPending.value) {
		return {
			suggestions: [],
			placeholderKey: INSTANCE_AI_PERSONALIZED_PROMPT_SUGGESTIONS_PLACEHOLDER_KEY,
		};
	}

	const resolution = personalizedPromptSuggestionResolution.value;
	if (isTaxonomyPromptSuggestionResolution(resolution)) {
		return {
			suggestions: resolution.suggestions,
			suggestionsComponent: TaxonomyPromptSuggestions,
			suggestionsComponentProps: {},
			suggestionCatalogVersion: resolution.telemetryPayload.suggestion_catalog_version,
			suggestionTelemetryPayload: getExperimentTelemetryPayload(
				INSTANCE_AI_INSPIRATION_FROM_TAXONOMY_EXPERIMENT,
				inspirationFromTaxonomyVariant.value,
				resolution.telemetryPayload,
			),
			placeholderKey: INSTANCE_AI_PERSONALIZED_PROMPT_SUGGESTIONS_PLACEHOLDER_KEY,
		};
	}
	// EOF Experiment cleanup

	if (isPersonalizedPromptSuggestionsTreatmentVariant.value) {
		if (!resolution) {
			return {
				suggestions: [],
				placeholderKey: INSTANCE_AI_PERSONALIZED_PROMPT_SUGGESTIONS_PLACEHOLDER_KEY,
			};
		}

		if (isPersonalizedPromptSuggestionResolution(resolution)) {
			return {
				suggestions: resolution.suggestions,
				suggestionsComponent: InstanceAiPersonalizedPromptSuggestions,
				suggestionsComponentProps: {
					fallbackSuggestions: resolution.fallbackSuggestions,
					format: personalizedPromptSuggestionsFormat.value,
					showSeeMore: resolution.showSeeMore,
				},
				suggestionCatalogVersion: INSTANCE_AI_PERSONALIZED_PROMPT_SUGGESTIONS_VERSION,
				suggestionTelemetryPayload: getExperimentTelemetryPayload(
					INSTANCE_AI_PERSONALIZED_PROMPT_SUGGESTIONS_EXPERIMENT,
					personalizedPromptSuggestionsVariant.value,
					resolution.telemetryPayload,
				),
				placeholderKey: INSTANCE_AI_PERSONALIZED_PROMPT_SUGGESTIONS_PLACEHOLDER_KEY,
			};
		}
	}

	if (isPromptSuggestionsV2ExperimentEnabled.value) {
		return {
			suggestions: INSTANCE_AI_PROMPT_SUGGESTIONS_V2,
			suggestionsComponent: InstanceAiPromptSuggestionsV2,
			suggestionCatalogVersion: INSTANCE_AI_PROMPT_SUGGESTIONS_V2_VERSION,
			placeholderKey: INSTANCE_AI_PROMPT_SUGGESTIONS_V2_PLACEHOLDER_KEY,
		};
	}

	// Experiment cleanup (171_gateway_credits_adoption_nudges)
	const variant = gatewayVariant.value;
	// The composer stays mounted behind the spinner and tracks the suggestions it receives.
	if (isOpeningOnboardingPrompt.value || variant === null) {
		return {
			suggestions: [],
			placeholderKey: INSTANCE_AI_WORKFLOW_PREVIEW_SUGGESTIONS_PLACEHOLDER_KEY,
		};
	}
	const showGatewayPrompts = variant === gatewayExperiment.variant;
	return {
		suggestions: showGatewayPrompts
			? GATEWAY_CREDITS_STARTER_PROMPTS
			: INSTANCE_AI_WORKFLOW_PREVIEW_SUGGESTIONS,
		suggestionsComponent: WorkflowPreviewSuggestions,
		suggestionCatalogVersion: showGatewayPrompts
			? GATEWAY_CREDITS_STARTER_PROMPTS_VERSION
			: INSTANCE_AI_WORKFLOW_PREVIEW_SUGGESTIONS_VERSION,
		suggestionTelemetryPayload:
			variant && getExperimentTelemetryPayload(gatewayExperiment, variant),
		placeholderKey: INSTANCE_AI_WORKFLOW_PREVIEW_SUGGESTIONS_PLACEHOLDER_KEY,
	};
});

whenever(
	() =>
		!composerHasContent.value &&
		!isStartingThread.value &&
		!showWorkflowPreviewsAboveAssistant.value &&
		settingsStore.isWorkflowBuilderAvailable &&
		emptyStatePromptSuggestionProps.value.suggestionsComponent === WorkflowPreviewSuggestions &&
		gatewayVariant.value,
	(variant) => {
		telemetry.track(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_ADOPTION_NUDGE_EXPOSED,
			getExperimentTelemetryPayload(gatewayExperiment, variant, {
				placement: 'assistant_starter_prompts',
			}),
		);
	},
	{ immediate: true, once: true, flush: 'post' },
);
// EOF Experiment cleanup
// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
const showClaudeBeforeSuggestions = computed(
	() =>
		!showWorkflowPreviewsAboveAssistant.value &&
		emptyStatePromptSuggestionProps.value.suggestionsComponent === TaxonomyPromptSuggestions,
);
// EOF Experiment cleanup
const emptyStateTitleKey = computed<BaseTextKey>(() => {
	if (isCreatingApp.value) return 'apps.assistant.empty.title';

	// Variant A keeps the default empty-state title while its agent picker shows.
	if (showAgentPicker.value) {
		return INSTANCE_AI_WORKFLOW_PREVIEW_SUGGESTIONS_TITLE_KEY;
	}
	if (
		shouldShowTaxonomySuggestions.value || // Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
		isTaxonomySuggestionsPending.value || // Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
		shouldShowPersonalizedPromptSuggestions.value ||
		(isPersonalizedPromptSuggestionsTreatmentVariant.value &&
			personalizedPromptSuggestionResolution.value === null)
	) {
		return INSTANCE_AI_PROMPT_SUGGESTIONS_V2_TITLE_KEY;
	}
	if (isPromptSuggestionsV2ExperimentEnabled.value) {
		return INSTANCE_AI_PROMPT_SUGGESTIONS_V2_TITLE_KEY;
	}
	return INSTANCE_AI_WORKFLOW_PREVIEW_SUGGESTIONS_TITLE_KEY;
});

// The Assistant agent accepts only the files it can read. Check them on drop, not at send.
const composerAcceptedMimeTypes = computed(() =>
	settingsStore.isAssistantAgentEnabled ? ASSISTANT_AGENT_ACCEPTED_MIME_TYPES : undefined,
);

const chatInputRef = ref<InstanceType<typeof InstanceAiInput> | null>(null);
// Layout changes mount a new, empty composer.
watch(chatInputRef, () => {
	composerHasContent.value = false;
});

// Experiment cleanup (162_onboarding_builds_prompt)
const assistantReady = useInstanceAiReady();
const canAutoSubmit = computed(
	() => assistantReady.value && settingsStore.isWorkflowBuilderAvailable && !isOutOfCredits.value,
);
const OPENING_PROMPT_TIMEOUT_MS = 5 * TIME.SECOND;
const [DefinePromptNotice, PromptNotice] = createReusableTemplate();
const onboardingNotice = shallowRef<{ kind: 'retry' | 'history'; action: () => void }>();
const AGENT_NAVIGATION_GRACE_MS = 10 * TIME.SECOND;
const editPendingPrompt = shallowRef<() => void>();
const visibleNotice = computed(() => {
	if (onboardingNotice.value?.kind === 'retry' && chatInputRef.value?.isDirty()) return undefined;
	return onboardingNotice.value;
});
type AutoBuild = {
	recoverDraft?: () => boolean;
	navigatingToSentThread?: boolean;
	discardPendingAgentMessage?: () => boolean;
	isViewActive: () => boolean;
	isCurrent: () => boolean;
	isSameOwner: () => boolean;
	submission?: Promise<void>;
};
let activeAutoBuild: AutoBuild | undefined;
let lastSubmissionMode: OnboardingPromptSubmission['mode'] | undefined;
const onboardingTracking = shallowRef<OnboardingPromptTracking>();
useOnboardingPromptEdits(
	() => chatInputRef.value?.getEditorElement?.(),
	() => onboardingTracking.value,
);

function showBuildHistoryNotice() {
	toast.showMessage({
		type: 'info',
		title: i18n.baseText('experiments.onboardingBuildsPrompt.alreadyClaimed'),
		message: i18n.baseText('experiments.onboardingBuildsPrompt.checkHistory'),
		duration: 0,
	});
}

function revealComposer() {
	editPendingPrompt.value = undefined;
	isOpeningOnboardingPrompt.value = false;
	void nextTick(() => chatInputRef.value?.focus());
}

async function claimAndOpenPrompt(id: string, allowAutoSubmit: boolean, autoBuild: AutoBuild) {
	if (lastSubmissionMode || chatInputRef.value?.isDirty()) return;
	const supportsAutoSubmit = allowAutoSubmit && canAutoSubmit.value;
	const claim = await claimOnboardingBuild(rootStore.restApiContext, id, supportsAutoSubmit);
	if (!autoBuild.isCurrent() || lastSubmissionMode) return;
	if (claim.intent === 'already-claimed') {
		showBuildHistoryNotice();
		void router.replace({ hash: '' });
		return;
	}
	const input = chatInputRef.value;
	if (!input || input.isDirty()) return;
	input.setPrefill({ text: claim.prompt, prefillType: 'cloud_onboarding_build' });
	onboardingTracking.value = createOnboardingPromptTracking(
		claim.prompt,
		claim.intent === 'build' ? 'build' : 'edit',
		autoBuild.isSameOwner,
		telemetry,
	);
	onboardingTracking.value.loaded();
	if (claim.intent === 'build' && supportsAutoSubmit && canAutoSubmit.value) {
		// The composer emits submit with the same checks and authorship as a Send click.
		activeAutoBuild = autoBuild;
		try {
			await input.submit();
		} finally {
			activeAutoBuild = undefined;
		}
		// Vue emits submit without waiting for the handler to open the thread.
		await autoBuild.submission;
	}
}

function handleOpeningTimeout(attempt: AutoBuild, retry: () => void) {
	if (!attempt.submission) {
		onboardingNotice.value = { kind: 'retry', action: retry };
		return;
	}

	if (attempt.navigatingToSentThread) void router.replace(route.fullPath);
	const canRecover = attempt.discardPendingAgentMessage?.() ?? true;
	if (canRecover && attempt.recoverDraft?.()) return;

	// Delivery is uncertain. Keep the late acceptance callback, not the draft.
	onboardingTracking.value = undefined;
	onboardingNotice.value = {
		kind: 'history',
		action: () => {
			void router.replace({ name: INSTANCE_AI_THREADS_VIEW });
		},
	};
}

function openOnboardingPrompt(id: string) {
	const users = useUsersStore();
	const ownerId = users.currentUserId;
	const instanceId = rootStore.instanceId;
	let projectId = selectedProject.value;
	let active = true;
	const isSameOwner = () =>
		users.isInstanceOwner && users.currentUserId === ownerId && rootStore.instanceId === instanceId;
	const isActive = () =>
		active &&
		isSameOwner() &&
		chatInputRef.value !== null &&
		selectedProject.value === projectId &&
		route.name === INSTANCE_AI_VIEW &&
		getOnboardingBuildId(route.hash) === id &&
		Object.keys(route.query).every((key) => key.startsWith('utm_'));
	if (!ownerId || !isActive()) {
		revealComposer();
		return;
	}

	// A late flag evaluation can remount the composer and discard the owner's edits.
	onboardingProactiveStarter.value = showProactiveStarter.value;
	let timer: ReturnType<typeof setTimeout>;
	let currentAttempt: AutoBuild | undefined;
	function cancel() {
		active = false;
		clearTimeout(timer);
		// On a successful route change the thread still needs the pending message.
		if (!isSameOwner() || route.name !== INSTANCE_AI_THREAD_VIEW) {
			currentAttempt?.discardPendingAgentMessage?.();
		}
		currentAttempt = undefined;
		editPendingPrompt.value = undefined;
		isOpeningOnboardingPrompt.value = false;
		onboardingNotice.value = undefined;
		onboardingTracking.value = undefined;
		onboardingProactiveStarter.value = undefined;
	}
	watch(isActive, cancel, { once: true, flush: 'sync' });
	onUnmounted(cancel);

	async function load(allowAutoSubmit: boolean) {
		onboardingNotice.value = undefined;
		isOpeningOnboardingPrompt.value = true;
		const isCurrent = (): boolean => currentAttempt === attempt && isActive();
		const attempt: AutoBuild = { isViewActive: isActive, isCurrent, isSameOwner };
		currentAttempt = attempt;

		function stopWaiting() {
			if (!isCurrent()) return;
			currentAttempt = undefined;
			clearTimeout(timer);
			revealComposer();
			// A retry can recover the text, but must never send it automatically.
			handleOpeningTimeout(attempt, () => {
				void load(false);
			});
		}

		timer = setTimeout(() => {
			if (!isCurrent()) return;
			// The agent sends the message only after the thread opens. Give a slow route
			// time to load, and let the owner return to the draft during that time.
			if (!attempt.discardPendingAgentMessage) {
				stopWaiting();
				return;
			}
			editPendingPrompt.value = stopWaiting;
			timer = setTimeout(stopWaiting, AGENT_NAVIGATION_GRACE_MS);
		}, OPENING_PROMPT_TIMEOUT_MS);

		try {
			if (!projectId) {
				const personalProjectId = await ensurePersonalProjectId();
				if (!isActive()) return;
				// A late project still makes manual Send usable, but must not start a claim.
				if (!projectId && personalProjectId) {
					projectId = personalProjectId;
					selectedProject.value = projectId;
				}
				if (!isCurrent()) return;
				if (!projectId) throw new Error('Could not load the personal project');
			}
			await claimAndOpenPrompt(id, allowAutoSubmit, attempt);
		} catch (error) {
			if (!isCurrent() || lastSubmissionMode) return;
			const expired = error instanceof ResponseError && error.httpStatusCode === 404;
			toast.showMessage({
				type: 'error',
				title: i18n.baseText('experiments.onboardingBuildsPrompt.loadFailed'),
				message: i18n.baseText(
					expired
						? 'experiments.onboardingBuildsPrompt.expired'
						: 'experiments.onboardingBuildsPrompt.retry',
				),
			});
			if (expired) void router.replace({ hash: '' });
		} finally {
			if (isCurrent()) {
				currentAttempt = undefined;
				clearTimeout(timer);
				revealComposer();
			}
		}
	}

	void load(true);
}
// EOF Experiment cleanup

watch(
	() => route.query[INSTANCE_AI_PROJECT_ID_QUERY],
	() => {
		// Re-resolve on every change, including when the query is cleared, so
		// navigating away from a project-scoped entry falls back to the
		// personal project instead of leaving the previous project selected.
		selectedProject.value = resolveInitialProjectId();
	},
);

const emptyLayoutRef = useTemplateRef<HTMLElement>('emptyLayout');
const centeredInputRef = useTemplateRef<HTMLElement>('centeredInput');
const CANVAS_NATURAL_HEIGHT_PX = 420;
const PREVIEW_MIN_SCALE = 0.3;

const previewScale = ref(1);
const previewRemainingSpace = ref(CANVAS_NATURAL_HEIGHT_PX);

function updatePreviewScale() {
	if (!emptyLayoutRef.value || !centeredInputRef.value) return;
	const containerRect = emptyLayoutRef.value.getBoundingClientRect();
	const inputRect = centeredInputRef.value.getBoundingClientRect();
	const layoutStyles = getComputedStyle(emptyLayoutRef.value);
	const bottomPadding = parseFloat(layoutStyles.paddingBottom);
	const gap = parseFloat(layoutStyles.gap) || 0;
	const remainingSpace = containerRect.bottom - inputRect.bottom - bottomPadding - gap;
	previewRemainingSpace.value = Math.max(0, remainingSpace);
	previewScale.value = Math.max(0, Math.min(1, remainingSpace / CANVAS_NATURAL_HEIGHT_PX));
}

useResizeObserver(emptyLayoutRef, updatePreviewScale);
useResizeObserver(centeredInputRef, updatePreviewScale);

const hasSpaceForPreview = computed(() => previewScale.value >= PREVIEW_MIN_SCALE);

const workflowPreviewWrapperStyle = computed(() => ({
	transform: `scale(${previewScale.value})`,
	transformOrigin: 'top center',
	height: `${previewRemainingSpace.value}px`,
	'--workflow-preview-canvas-height': `${Math.max(CANVAS_NATURAL_HEIGHT_PX, previewRemainingSpace.value)}px`,
}));

useChatInputAutoFocus(chatInputRef, {
	disabled: () => isStartingThread.value || isOpeningOnboardingPrompt.value, // Experiment cleanup (162_onboarding_builds_prompt)
});
function handleWorkflowPreview(workflowFile: string | null) {
	activeWorkflowPreviewFile.value = workflowFile ?? undefined;
}

onMounted(() => {
	// Experiment cleanup (162_onboarding_builds_prompt)
	if (onboardingBuildId) {
		openOnboardingPrompt(onboardingBuildId);
		return;
	}
	// EOF Experiment cleanup
	void nextTick(() => chatInputRef.value?.focus());
});

onUnmounted(clearPersonalizedPromptMetadataTimeout);

function restoreDraftAfterFailedSubmit(restoreDraft: () => boolean) {
	void nextTick(() => {
		// Puts the text, the attachments and the pre-fill provenance back, and
		// declines if the user has already typed something newer.
		restoreDraft();
		chatInputRef.value?.focus();
	});
}

// Experiment cleanup (162_onboarding_builds_prompt): rename submitMessage to handleSubmit.
function handleSubmit(...args: Parameters<typeof submitMessage>) {
	const submission = submitMessage(...args);
	if (activeAutoBuild) activeAutoBuild.submission = submission;
	return submission;
}
// EOF Experiment cleanup

async function submitMessage(
	message: string,
	attachments: InstanceAiAttachment[] | undefined,
	restoreDraft: () => boolean,
	authorship: InstanceAiMessageAuthorship,
	responseStartedAtEpochMs?: number,
	mentionCounts: AssistantMentionCounts = EMPTY_ASSISTANT_MENTION_COUNTS,
	mentionedWorkflowIds: readonly string[] = [],
) {
	if (!settingsStore.isWorkflowBuilderAvailable) {
		return;
	}

	if (!selectedProject.value) {
		restoreDraftAfterFailedSubmit(restoreDraft);
		toast.showError(new Error('Please select a project before starting a thread.'), 'Send failed');
		return;
	}

	// Experiment cleanup (162_onboarding_builds_prompt): keep the ordinary send and draft
	// restoration below. Remove the autoBuild checks when Cloud can no longer submit a prompt.
	const autoBuild = activeAutoBuild;
	// A manual send can leave the composer empty while the original send is still pending.
	lastSubmissionMode = autoBuild ? 'auto' : 'manual';
	const onboardingPrompt: OnboardingPromptSubmission | undefined = onboardingTracking.value
		? { tracking: onboardingTracking.value, mode: lastSubmissionMode }
		: undefined;
	onboardingNotice.value = undefined;
	// EOF Experiment cleanup
	if (settingsStore.isAssistantAgentEnabled) {
		await startAssistantAgentThread(
			selectedProject.value,
			message,
			attachments,
			restoreDraft,
			authorship,
			mentionCounts,
			onboardingPrompt,
			autoBuild,
		);
		return;
	}

	const onOnboardingPromptAccepted = onboardingPrompt?.tracking.onAccepted(
		message,
		onboardingPrompt.mode,
	); // Experiment cleanup (162_onboarding_builds_prompt)
	let threadId: string;
	// The composer clears on submit, but this view stays up until the send is
	// accepted. Put the prompt back so the user sees what they sent meanwhile.
	if (autoBuild) {
		// The overlay already blocks input. Until sendMessage starts we can safely restore.
		autoBuild.recoverDraft = restoreDraft;
	} else {
		isStartingThread.value = true;
		void nextTick(restoreDraft);
	}

	// Persist the thread on the BE first. Otherwise we'd navigate to
	// `/assistant/:threadId` for a thread the BE doesn't know about, and the
	// follow-up `postMessage` would 404.
	try {
		const launch = { source: resolveLaunchSource(), origin: 'internal' as const };
		const subject = pendingAppSubject(selectedProject.value);
		if (subject) {
			threadId = await provisionSubjectThread(subject, launch);
		} else {
			threadId = uuidv4();
			await store.syncThread(threadId, selectedProject.value, launch);
		}
	} catch {
		if (!autoBuild) isStartingThread.value = false;
		if (autoBuild && !autoBuild.isCurrent()) return; // Experiment cleanup (162_onboarding_builds_prompt)
		restoreDraftAfterFailedSubmit(restoreDraft);
		toast.showError(new Error('Failed to start a new thread. Try again.'), 'Send failed');
		return;
	}

	// Experiment cleanup (162_onboarding_builds_prompt)
	if (autoBuild && !autoBuild.isCurrent()) {
		if (autoBuild.isSameOwner()) await store.deleteThread(threadId, { silent: true });
		return;
	}
	if (autoBuild) autoBuild.recoverDraft = undefined;
	// EOF Experiment cleanup
	const thread = store.getOrCreateRuntime(threadId, selectedProject.value);
	// Await admission before navigating. A refused send (e.g. a concurrency cap) must not
	// drop the user into a blank thread, and handing the draft to the destination view is
	// not an option: it reads its composer draft from localStorage once, synchronously, on
	// mount, which always precedes this response. `sendMessage` has already surfaced the
	// reason, so restore what was typed and stay put.
	let sent: boolean;
	try {
		sent = await thread.sendMessage(message, {
			authorship,
			attachments,
			pushRef: rootStore.pushRef,
			...(responseStartedAtEpochMs !== undefined ? { responseStartedAtEpochMs } : {}),
			...(mentionCounts.total > 0 ? { mentionCounts } : {}),
			...(mentionedWorkflowIds.length > 0 ? { mentionedWorkflowIds } : {}),
		});
	} catch (error) {
		if (!autoBuild) isStartingThread.value = false;
		// Experiment cleanup (162_onboarding_builds_prompt)
		if (autoBuild) {
			if (autoBuild.isCurrent()) showBuildHistoryNotice();
			return;
		}
		// EOF Experiment cleanup
		throw error;
	}
	if (!sent) {
		if (!autoBuild) isStartingThread.value = false;
		if (autoBuild && !autoBuild.isSameOwner()) return; // Experiment cleanup (162_onboarding_builds_prompt)
		if (!autoBuild) restoreDraftAfterFailedSubmit(restoreDraft);
		// `syncThread` already persisted the thread and `sendMessage` already opened its SSE,
		// so without this every refusal would strand a blank thread in the sidebar and leave
		// an EventSource open behind it (deleting disposes the runtime, which closes it).
		// Discarding it also keeps the server's view matching what the user was just told: if
		// a run did start but its response never arrived, this tears it down rather than
		// leaving it burning credits on a conversation they believe never began. Runs after
		// the restore is queued so cleanup can never delay giving the draft back.
		//
		// Silent because the refusal was already reported; a second "delete failed" for
		// cleanup the user never asked for would only confuse. A refused delete returns
		// early, before the store's own teardown, so dispose the runtime here -- the thread
		// itself does still exist and rightly stays listed, but its EventSource was opened
		// for a turn that never started and nothing else would ever close it.
		const deleted = await store.deleteThread(threadId, { silent: true });
		if (!deleted) {
			store.disposeRuntime(threadId);
		}
		// Experiment cleanup (162_onboarding_builds_prompt)
		// After the timeout, only a confirmed deletion makes the draft safe to restore.
		if (deleted && autoBuild?.isViewActive() && lastSubmissionMode === 'auto') {
			onboardingNotice.value = undefined;
			if (!chatInputRef.value?.isDirty() && restoreDraft()) {
				onboardingTracking.value = onboardingPrompt?.tracking;
			}
		} else if (!deleted && autoBuild?.isCurrent()) {
			showBuildHistoryNotice();
		}
		// EOF Experiment cleanup
		return;
	}

	onOnboardingPromptAccepted?.(); // Experiment cleanup (162_onboarding_builds_prompt)
	// Track message-with-nodes only after a successful send, so refused sends and
	// retries don't inflate the node-count metric.
	const nodeCount = countAttachedNodes(attachments);
	if (nodeCount > 0) {
		telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.USER_SENT_CHAT_MESSAGE_WITH_NODES, {
			node_count: nodeCount,
			runtime: 'instance-ai',
		});
	}

	try {
		// Experiment cleanup (162_onboarding_builds_prompt)
		if (autoBuild && !autoBuild.isCurrent()) return;
		if (autoBuild) autoBuild.navigatingToSentThread = true;
		// EOF Experiment cleanup
		const failure = await router.replace({
			name: INSTANCE_AI_THREAD_VIEW,
			params: { threadId },
		});
		if (!failure) return;
	} catch (error) {
		if (!autoBuild) toast.showError(error, i18n.baseText('generic.error'));
	} finally {
		if (!autoBuild) isStartingThread.value = false;
	}
	// Experiment cleanup (162_onboarding_builds_prompt)
	if (autoBuild?.isCurrent()) {
		toast.showMessage({
			type: 'info',
			title: i18n.baseText('experiments.onboardingBuildsPrompt.sent'),
			message: i18n.baseText('experiments.onboardingBuildsPrompt.openHistory'),
			duration: 0,
		});
	}
	// EOF Experiment cleanup
}

/**
 * Starts a thread on the Assistant agent of the agents runtime. The thread view
 * sends the first message, so this view only hands it over and navigates.
 */
async function startAssistantAgentThread(
	projectId: string,
	message: string,
	attachments: InstanceAiAttachment[] | undefined,
	restoreDraft: () => boolean,
	authorship: InstanceAiMessageAuthorship,
	mentionCounts: AssistantMentionCounts,
	onboardingPrompt?: OnboardingPromptSubmission, // Experiment cleanup (162_onboarding_builds_prompt)
	autoBuild?: AutoBuild, // Experiment cleanup (162_onboarding_builds_prompt)
) {
	const acceptString = ASSISTANT_AGENT_ACCEPTED_MIME_TYPES;
	const fileAttachments: InstanceAiFileAttachment[] = [];
	for (const attachment of attachments ?? []) {
		if (attachment.type !== 'file') continue;
		const mimeType = resolveFileMimeType(attachment.fileName, attachment.mimeType);
		if (isFileAcceptedByAccept(attachment.fileName, mimeType, acceptString)) {
			fileAttachments.push(attachment);
			continue;
		}
		toast.showMessage({
			type: 'error',
			title: i18n.baseText('agents.chat.attachments.unsupportedType', {
				interpolate: { fileName: attachment.fileName },
			}),
		});
	}
	// The thread view cannot send references without text or a file, so keep the draft.
	if (!message.trim() && fileAttachments.length === 0) {
		restoreDraftAfterFailedSubmit(restoreDraft);
		return;
	}
	const pendingMessage = {
		threadId: uuidv4(),
		text: message,
		files: fileAttachments.map((attachment) =>
			base64ToFile(attachment.data, attachment.fileName, attachment.mimeType),
		),
		references: (attachments ?? []).filter((attachment) => attachment.type !== 'file'),
		authorship,
		mentionCounts,
		...(onboardingPrompt ? { onboardingPrompt } : {}), // Experiment cleanup (162_onboarding_builds_prompt)
	};
	stashPendingAssistantAgentMessage(pendingMessage);
	const subject = pendingAppSubject(projectId);
	stashAssistantAgentLaunch(pendingMessage.threadId, {
		projectId,
		source: resolveLaunchSource(),
		origin: 'internal',
		...(subject ? { subject } : {}),
	});
	function discardPending() {
		if (!discardPendingAssistantAgentMessage(pendingMessage)) return false;
		clearAssistantAgentLaunch(pendingMessage.threadId);
		return true;
	}
	// Experiment cleanup (162_onboarding_builds_prompt)
	if (autoBuild) {
		autoBuild.discardPendingAgentMessage = discardPending;
		autoBuild.recoverDraft = restoreDraft;
	}
	// Check after the route loads. Block only this thread if the build was cancelled.
	const removeGuard =
		autoBuild &&
		router.beforeResolve((to) => {
			if (to.name === INSTANCE_AI_THREAD_VIEW && to.params.threadId === pendingMessage.threadId) {
				return autoBuild.isCurrent();
			}
			return true;
		});
	// EOF Experiment cleanup
	try {
		const failure = await router.push({
			name: INSTANCE_AI_THREAD_VIEW,
			params: { threadId: pendingMessage.threadId },
			// Experiment cleanup (162_onboarding_builds_prompt)
			// Back should skip the Cloud draft once the thread opens.
			replace:
				authorship.kind === 'prefill' &&
				authorship.prefillType === 'cloud_onboarding_build' &&
				getOnboardingBuildId(route.hash) !== undefined,
			// EOF Experiment cleanup
		});
		if (!failure) return;
	} catch (error) {
		if (!autoBuild || autoBuild.isCurrent()) toast.showError(error, i18n.baseText('generic.error'));
	} finally {
		removeGuard?.(); // Experiment cleanup (162_onboarding_builds_prompt)
	}
	if (discardPending() && (!autoBuild || autoBuild.isCurrent())) {
		restoreDraftAfterFailedSubmit(restoreDraft);
	}
}

// Experiment cleanup (124_workflow_previews_above_assistant)
function handleWorkflowPreviewPrompt(promptKey: BaseTextKey | null) {
	workflowPreviewPromptKey.value = promptKey;
}

async function handleWorkflowPreviewExampleUse(
	example: WorkflowPreviewExampleData,
	position: number,
) {
	workflowPreviewPromptKey.value = null;
	await chatInputRef.value?.insertSuggestion({
		promptKey: example.promptKey,
		suggestionId: example.id,
		suggestionKind: 'prompt',
		position,
		prefillType: 'suggestion_catalog',
	});

	workflowPreviewInjectPulse.value = false;
	await nextTick();
	workflowPreviewInjectPulse.value = true;
}
// EOF Experiment cleanup
</script>

<template>
	<div :class="$style.chatArea">
		<InstanceAiViewHeader />

		<!-- Experiment cleanup (162_onboarding_builds_prompt) -->
		<DefinePromptNotice>
			<N8nCallout v-if="visibleNotice" theme="warning" data-test-id="onboarding-prompt-notice">
				{{
					visibleNotice.kind === 'retry'
						? i18n.baseText('experiments.onboardingBuildsPrompt.timedOut')
						: i18n.baseText('experiments.onboardingBuildsPrompt.buildPending')
				}}
				<template #trailingContent>
					<div :class="$style.noticeActions">
						<N8nButton variant="outline" size="small" @click="visibleNotice.action">
							{{
								visibleNotice.kind === 'retry'
									? i18n.baseText('generic.retry')
									: i18n.baseText('experiments.onboardingBuildsPrompt.historyAction')
							}}
						</N8nButton>
						<N8nIconButton
							icon="x"
							variant="ghost"
							size="small"
							:aria-label="i18n.baseText('generic.dismiss')"
							@click="onboardingNotice = undefined"
						/>
					</div>
				</template>
			</N8nCallout>
		</DefinePromptNotice>
		<div v-if="isOpeningOnboardingPrompt" :class="$style.openingPrompt">
			<div :class="$style.openingStatus" role="status">
				<N8nSpinner type="brand" size="xxlarge" aria-hidden="true" />
				<N8nText>{{ i18n.baseText('experiments.onboardingBuildsPrompt.opening') }}</N8nText>
			</div>
			<N8nButton v-if="editPendingPrompt" variant="ghost" @click="editPendingPrompt()">
				{{ i18n.baseText('experiments.onboardingBuildsPrompt.editInstead') }}
			</N8nButton>
		</div>
		<!-- EOF Experiment cleanup -->
		<!-- Keep the composer mounted so it can submit the Cloud prompt. -->
		<div v-show="!isOpeningOnboardingPrompt" :class="$style.contentArea">
			<div v-if="showProactiveStarter" :class="$style.proactiveLayout">
				<div :class="$style.proactiveMessageList">
					<InstanceAiProactiveStarterMessage />
				</div>
				<div :class="$style.proactiveInput">
					<CreditWarningBanner
						v-if="isOutOfCredits || creditBanner.visible.value"
						:credits-remaining="creditsStore.creditsRemaining"
						:credits-quota="creditsStore.creditsQuota"
						:message="outOfCreditsMessage"
						:dismissible="!isOutOfCredits"
						@upgrade-click="goToUpgrade('instance-ai', 'upgrade-instance-ai')"
						@dismiss="creditBanner.dismiss()"
					/>
					<WorkflowBuilderUnavailableNotice v-if="!settingsStore.isWorkflowBuilderAvailable" />
					<LimitedModeNotice />
					<!-- Experiment cleanup (162_onboarding_builds_prompt) -->
					<PromptNotice />
					<!-- EOF Experiment cleanup -->
					<InstanceAiInput
						ref="chatInputRef"
						:is-submitting="isStartingThread"
						:is-out-of-credits="isOutOfCredits"
						:is-workflow-builder-available="settingsStore.isWorkflowBuilderAvailable"
						mentions-enabled
						:mention-project-id="selectedProject"
						:inline-mentions="settingsStore.isAssistantAgentEnabled"
						@submit="handleSubmit"
						@content-change="composerHasContent = $event"
					>
						<template #footer-after-menu>
							<ApprovalModeSelector />
						</template>
						<template v-if="canSelectProject" #footer>
							<div :class="$style.inputFooter">
								<ProjectSelect v-model="selectedProject" />
							</div>
						</template>
					</InstanceAiInput>
				</div>
				<!-- Experiment cleanup (123_surface_mcp_to_claude_trial_users) -->
				<ClaudeEntryPoint placement="footer" />
				<!-- EOF Experiment cleanup -->
			</div>
			<div
				v-else
				ref="emptyLayout"
				:class="[
					$style.emptyLayout,
					// Experiment cleanup (124_workflow_previews_above_assistant)
					{ [$style.workflowPreviewsLayout]: showWorkflowPreviewsAboveAssistant },
					// EOF Experiment cleanup
				]"
				data-test-id="instance-ai-empty-layout"
			>
				<!-- Experiment cleanup (124_workflow_previews_above_assistant) -->
				<div
					v-if="showWorkflowPreviewsAboveAssistant"
					:class="$style.workflowPreviewSlot"
					data-test-id="workflow-previews-above-assistant-slot"
				>
					<WorkflowPreviewsAboveAssistant
						@preview-prompt="handleWorkflowPreviewPrompt"
						@use-example="handleWorkflowPreviewExampleUse"
					/>
				</div>
				<!-- EOF Experiment cleanup -->
				<InstanceAiEmptyState :title-key="emptyStateTitleKey" :show-title-icon="true" />
				<div
					ref="centeredInput"
					:class="[
						$style.centeredInput,
						workflowPreviewInjectPulse && $style.promptInjected, // Experiment cleanup (124_workflow_previews_above_assistant)
					]"
					data-test-id="instance-ai-centered-input"
					@animationend="
						workflowPreviewInjectPulse = false // Experiment cleanup (124_workflow_previews_above_assistant)
					"
				>
					<InstanceAiFreeNudge
						v-if="!isCreatingApp"
						:eligible="
							creditsStore.creditsQuota !== undefined &&
							!isOutOfCredits &&
							!creditBanner.visible.value &&
							settingsStore.isWorkflowBuilderAvailable
						"
					/>
					<CreditWarningBanner
						v-if="isOutOfCredits || creditBanner.visible.value"
						:credits-remaining="creditsStore.creditsRemaining"
						:credits-quota="creditsStore.creditsQuota"
						:message="outOfCreditsMessage"
						:dismissible="!isOutOfCredits"
						@upgrade-click="goToUpgrade('instance-ai', 'upgrade-instance-ai')"
						@dismiss="creditBanner.dismiss()"
					/>
					<WorkflowBuilderUnavailableNotice v-if="!settingsStore.isWorkflowBuilderAvailable" />
					<LimitedModeNotice />
					<!-- Experiment cleanup (162_onboarding_builds_prompt) -->
					<PromptNotice />
					<!-- EOF Experiment cleanup -->
					<InstanceAiInput
						ref="chatInputRef"
						:is-submitting="isStartingThread"
						:is-out-of-credits="isOutOfCredits"
						:is-workflow-builder-available="settingsStore.isWorkflowBuilderAvailable"
						mentions-enabled
						:mention-project-id="selectedProject"
						:inline-mentions="settingsStore.isAssistantAgentEnabled"
						:accepted-mime-types="composerAcceptedMimeTypes"
						v-bind="
							// Experiment cleanup (124_workflow_previews_above_assistant)
							showWorkflowPreviewsAboveAssistant
								? workflowPreviewInputProps
								: emptyStatePromptSuggestionProps
							// EOF Experiment cleanup
						"
						@submit="handleSubmit"
						@workflow-preview="handleWorkflowPreview"
						@content-change="composerHasContent = $event"
					>
						<template #footer-after-menu>
							<ApprovalModeSelector />
						</template>
						<!-- Experiment cleanup (123_surface_mcp_to_claude_trial_users) -->
						<template v-if="showClaudeBeforeSuggestions" #before-suggestions>
							<ClaudeEntryPoint :class="$style.claudeBeforeSuggestions" placement="footer" />
						</template>
						<!-- EOF Experiment cleanup -->
						<template v-if="canSelectProject" #footer>
							<div :class="$style.inputFooter">
								<ProjectSelect v-model="selectedProject" />
							</div>
						</template>
					</InstanceAiInput>
					<!-- Experiment cleanup (123_surface_mcp_to_claude_trial_users) -->
					<ClaudeEntryPoint
						v-if="!isCreatingApp && !showClaudeBeforeSuggestions"
						placement="footer"
					/>
					<!-- EOF Experiment cleanup -->
				</div>
				<!-- Variant A shows the agent picker here instead of the workflow preview. -->
				<N8nChatAgentSection v-if="showAgentPicker" @empty="isAgentPickerEmpty = true" />
				<Transition v-else name="workflow-preview-fade">
					<div
						v-if="
							!showWorkflowPreviewsAboveAssistant && // Experiment cleanup (124_workflow_previews_above_assistant)
							activeWorkflowPreview &&
							hasSpaceForPreview
						"
						:class="$style.workflowPreviewWrapper"
						:style="workflowPreviewWrapperStyle"
					>
						<WorkflowPreviewCanvas
							:key="activeWorkflowPreviewFile"
							:workflow="activeWorkflowPreview"
							:class="$style.workflowPreview"
						/>
					</div>
				</Transition>
			</div>
		</div>

		<ModelTrainingNotice />
		<DitherTrailGrid :height="640" />
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/motion'; // Experiment cleanup (124_workflow_previews_above_assistant)

.inputFooter {
	padding-top: calc(var(--spacing--2xs) + var(--radius--xl));
	padding-bottom: var(--spacing--2xs);
	padding-left: var(--spacing--2xs);
	padding-right: var(--spacing--2xs);

	margin-top: calc(-1 * var(--radius--xl));
	background-color: light-dark(var(--color--neutral-150), var(--color--neutral-800));
	border-bottom-left-radius: var(--radius--xl);
	border-bottom-right-radius: var(--radius--xl);
	border: var(--border);
	display: flex;
	flex-direction: row;
}

.chatArea {
	flex: 1;
	display: flex;
	flex-direction: column;
	min-width: 0;
	overflow: hidden;
	position: relative;
	background-color: var(--color--background--light-2);
}

// Experiment cleanup (162_onboarding_builds_prompt)
.noticeActions {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.openingPrompt {
	display: flex;
	flex: 1;
	flex-direction: column;
	justify-content: center;
	align-items: center;
	gap: var(--spacing--lg);
}

.openingStatus {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
}
// EOF Experiment cleanup

.contentArea {
	position: relative;
	display: flex;
	flex: 1;
	min-height: 0;
	position: relative;
	z-index: 1;
}

.emptyLayout {
	flex: 1;
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--lg);
	padding: var(--spacing--lg);
	padding-top: 20vh;
	overflow-y: auto;
	overflow-x: hidden;
}

.centeredInput {
	width: 100%;
	max-width: 680px;
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
.centeredInput .claudeBeforeSuggestions {
	margin-top: var(--spacing--lg);
}
// EOF Experiment cleanup

// Experiment cleanup (124_workflow_previews_above_assistant)
.workflowPreviewsLayout {
	gap: var(--spacing--lg);
	padding: 0 var(--spacing--lg) var(--spacing--2xl);
}

.workflowPreviewSlot {
	flex: 1;
	min-height: 0;
	width: 100%;
}

.promptInjected {
	animation: prompt-injected var(--duration--base) var(--easing--ease-out);

	@include motion.reduced-motion;
}

@keyframes prompt-injected {
	0% {
		transform: scale(1);
	}

	40% {
		transform: scale(1.02);
	}

	100% {
		transform: scale(1);
	}
}
// EOF Experiment cleanup

.workflowPreviewWrapper {
	width: 100%;
	max-width: 1600px;
	transition:
		transform 0.2s ease,
		height 0.2s ease;
}

.workflowPreview {
	width: 100%;
	max-width: 1600px;
}

.proactiveLayout {
	flex: 1;
	display: flex;
	flex-direction: column;
	min-height: 0;
}

.proactiveMessageList {
	flex: 1;
	width: 100%;
	max-width: 800px;
	margin: 0 auto;
	padding: var(--spacing--lg);
	display: flex;
	flex-direction: column;
	justify-content: flex-end;
}

.proactiveInput {
	width: 100%;
	max-width: 750px;
	margin: 0 auto;
	padding: 0 var(--spacing--lg) var(--spacing--sm);
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

:global(.workflow-preview-fade-enter-active) {
	transition:
		opacity 0.08s ease-out,
		transform 0.08s ease-out;
}

:global(.workflow-preview-fade-leave-active) {
	transition:
		opacity 0.18s ease,
		transform 0.18s ease;
}

:global(.workflow-preview-fade-enter-from) {
	opacity: 0;
	transform: translateY(8px);
}

:global(.workflow-preview-fade-leave-to) {
	opacity: 0;
	transform: translateY(4px);
}
</style>
