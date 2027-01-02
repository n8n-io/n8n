<script setup lang="ts">
import BaseLayout from '@/app/layouts/BaseLayout.vue';
import AppBanners from '@/app/components/app/AppBanners.vue';
import AppModals from '@/app/components/app/AppModals.vue';
import AppCommandBar from '@/app/components/app/AppCommandBar.vue';
import AppLayout from '@/app/components/app/AppLayout.vue';
import AppNavigation from '@/app/components/appNavigation/AppNavigation.vue';
import { appSidebarTarget } from '@/app/components/app/appSidebarTarget';
import { useStandaloneAgentChat } from '@/features/agents/composables/useStandaloneAgentChat';
import { useBannersStore } from '@/features/shared/banners/banners.store';
import AppChatPanel from '@/app/components/app/AppChatPanel.vue';
import E2ETestModeMarker from '@/app/components/app/E2ETestModeMarker.vue';

import { useHistoryHelper } from '@/app/composables/useHistoryHelper';
import { useBackendStatus } from '@/app/composables/useBackendStatus';
import { useTelemetryContext } from '@/app/composables/useTelemetryContext';
import { useTelemetryInitializer } from '@/app/composables/useTelemetryInitializer';
import { useWorkflowDiffRouting } from '@/app/composables/useWorkflowDiffRouting';
import { useModulePushDispatcher } from '@/app/composables/useModulePushDispatcher';
// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
import { useMcpDiscoveryEnrollment } from '@/experiments/surfaceMcpToClaudeTrialUsers/useMcpDiscovery';
// EOF Experiment cleanup
import { useTrialIntroModalAutoOpen } from '@/experiments/trialIntroModal/useTrialIntroModalAutoOpen';
// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import { useUnpublishedWorkflowsReminderAutoOpen } from '@/experiments/unpublishedWorkflowsReminder/composables/useUnpublishedWorkflowsReminderAutoOpen';
// EOF Experiment cleanup
import WorkflowErrorNudge from '@/features/ai/instanceAi/workflowErrorNudge/components/WorkflowErrorNudge.vue';
// Experiment cleanup (169_clarify_publishing)
import ClarifyPublishingToastNudge from '@/experiments/clarifyPublishing/components/ClarifyPublishingToastNudge.vue';
// EOF Experiment cleanup
import { CODEMIRROR_TOOLTIP_CONTAINER_ELEMENT_ID, HIRING_BANNER } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import LoadingView from '@/app/views/LoadingView.vue';
import { N8nTooltipProvider } from '@n8n/design-system';
import { switchLocale } from '@/app/init/uiCatalog';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, onMounted, provide, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useStyles } from '@n8n/composables/useStyles';
import { useExposeCssVar } from '@/app/composables/useExposeCssVar';
import { useFloatingUiOffsets } from '@/app/composables/useFloatingUiOffsets';
import { useWorkflowId } from '@/app/composables/useWorkflowId';
import { WorkflowDocumentStoreKey, WorkflowIdKey } from '@/app/constants/injectionKeys';
import type {
	WorkflowDocumentId,
	WorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';

const route = useRoute();
const router = useRouter();
const { isStandaloneAgentChat } = useStandaloneAgentChat();
// The banners are not rendered on the standalone page: drop the height they last reported.
const bannersStore = useBannersStore();
watch(
	isStandaloneAgentChat,
	(standalone) => {
		if (standalone) bannersStore.updateBannersHeight(0);
	},
	{ immediate: true },
);
const rootStore = useRootStore();
const settingsStore = useSettingsStore();

const workflowId = useWorkflowId();
const currentWorkflowDocumentStore = shallowRef<WorkflowDocumentStore | null>(null);

provide(WorkflowIdKey, workflowId);
provide(WorkflowDocumentStoreKey, currentWorkflowDocumentStore);

// App.vue provides WorkflowDocumentStoreKey, so it cannot inject it. Expose the
// current workflow document id (null when no workflow is loaded, e.g.
// settings/credentials views); consumers derive their own scoped NDV store from
// it via useNDVStore() as needed.
const workflowDocumentId = computed<WorkflowDocumentId | null>(
	() => currentWorkflowDocumentStore.value?.documentId ?? null,
);

const { setAppZIndexes } = useStyles();
const { toastBottomOffset, toastRightOffset, toastTopOffset, askAiFloatingButtonBottomOffset } =
	useFloatingUiOffsets(workflowDocumentId);

// Initialize undo/redo
useHistoryHelper(route, workflowDocumentId);

// Initialize workflow diff routing management
useWorkflowDiffRouting();

useTelemetryInitializer();

// Initialize global backend status tracking
useBackendStatus();

useModulePushDispatcher({ router });

useTrialIntroModalAutoOpen();
// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
useUnpublishedWorkflowsReminderAutoOpen();
// EOF Experiment cleanup
// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
useMcpDiscoveryEnrollment();
// EOF Experiment cleanup

const loading = ref(true);
const defaultLocale = computed(() => rootStore.defaultLocale);
const isDemoMode = computed(() => route.name === VIEWS.DEMO);
const hasContentFooter = ref(false);

useTelemetryContext({
	ndv_source: computed(() =>
		workflowDocumentId.value
			? useNDVStore(workflowDocumentId.value).lastSetActiveNodeSource
			: undefined,
	),
});

onMounted(async () => {
	setAppZIndexes();
	logHiringBanner();
	loading.value = false;
});

const logHiringBanner = () => {
	if (settingsStore.isHiringBannerEnabled && !isDemoMode.value) {
		console.log(HIRING_BANNER);
	}
};

watch(route, (r) => {
	hasContentFooter.value = r.matched.some(
		(matchedRoute) => matchedRoute.components?.footer !== undefined,
	);
});

watch(
	defaultLocale,
	(newLocale) => {
		switchLocale(newLocale);
	},
	{ immediate: true },
);

const layoutRef = ref<Element | null>(null);

const setLayoutRef = (el: Element) => {
	layoutRef.value = el;
};

useExposeCssVar('--toast--offset', toastBottomOffset);
useExposeCssVar('--toast--right', toastRightOffset);
useExposeCssVar('--toast--top', toastTopOffset);
useExposeCssVar('--ask-assistant--floating-button--margin-bottom', askAiFloatingButtonBottomOffset);
</script>

<template>
	<N8nTooltipProvider>
		<LoadingView v-if="loading" />
		<BaseLayout v-else id="n8n-app" :class="$style.app">
			<template v-if="!isStandaloneAgentChat" #banners>
				<AppBanners />
			</template>
			<AppLayout @mounted="setLayoutRef">
				<RouterView />
			</AppLayout>
			<!-- One navigation for every layout, so a change of layout does not draw the rail again. -->
			<Teleport v-if="appSidebarTarget" :to="appSidebarTarget">
				<AppNavigation />
			</Teleport>
			<AppModals />
			<AppCommandBar v-if="!isStandaloneAgentChat" />
			<template #overlays>
				<div :id="CODEMIRROR_TOOLTIP_CONTAINER_ELEMENT_ID" />
				<E2ETestModeMarker />
				<WorkflowErrorNudge />
				<!-- Experiment cleanup (169_clarify_publishing) -->
				<ClarifyPublishingToastNudge />
				<!-- EOF Experiment cleanup -->
			</template>
			<template #aside>
				<AppChatPanel v-if="layoutRef" :layout-ref="layoutRef" />
			</template>
		</BaseLayout>
	</N8nTooltipProvider>
</template>

<style lang="scss" module>
// On the root level, whole app is a flex container
// with app grid and assistant sidebar as children
.app {
	height: 100vh;
	overflow: hidden;
}
</style>
