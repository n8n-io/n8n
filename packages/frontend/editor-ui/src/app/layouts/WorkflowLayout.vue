<script lang="ts" setup>
import { computed, ref, watch, onMounted, onBeforeUnmount, provide } from 'vue';
import BaseLayout from './BaseLayout.vue';
import { useLayoutProps } from '@/app/composables/useLayoutProps';
import { InstanceAiEditorCapabilityKey } from '@/app/composables/useInstanceAiEditorCapability';
import { useWorkflowInitialization } from '@/app/composables/useWorkflowInitialization';
import { usePostMessageHandler } from '@/app/composables/usePostMessageHandler';
import { usePushConnectionStore } from '@/app/stores/pushConnection.store';
import { useLogsStore } from '@/app/stores/logs.store';
import AskAssistantFloatingButton from '@/features/ai/assistant/components/Chat/AskAssistantFloatingButton.vue';
import CanvasChatOverlay from '@/features/ai/chatHub/components/CanvasChatOverlay.vue';
import { useAssistantStore } from '@/features/ai/assistant/assistant.store';
import { useChatHubPanelStore } from '@/features/ai/chatHub/chatHubPanel.store';
import { useInstanceAiHandoffCapability } from '@/features/ai/instanceAi/composables/useInstanceAiHandoffCapability';
import AppHeader from '@/app/components/app/AppHeader.vue';
import AppSidebar from '@/app/components/app/AppSidebar.vue';
import LogsPanel from '@/features/execution/logs/components/LogsPanel.vue';
import LoadingView from '@/app/views/LoadingView.vue';
import TypesLoadErrorState from '@/app/components/TypesLoadErrorState.vue';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useLocalStorage } from '@vueuse/core';
import { LOCAL_STORAGE_LOGS_PANEL_OPEN } from '@/app/constants';

const { layoutProps } = useLayoutProps();
const assistantStore = useAssistantStore();
const chatHubPanelStore = useChatHubPanelStore();
const pushConnectionStore = usePushConnectionStore();
const settingsStore = useSettingsStore();
const isCanvasOnly = settingsStore.isCanvasOnly;

// The editor remembers the logs panel across reloads. The store holds session
// state only, so the AI Assistant artifact never inherits this value (INS-1192).
const logsStore = useLogsStore();
const isLogsPanelOpenInEditor = useLocalStorage(LOCAL_STORAGE_LOGS_PANEL_OPEN, false);
watch(isLogsPanelOpenInEditor, (isOpen) => logsStore.toggleOpen(isOpen), { immediate: true });
watch(
	() => logsStore.isOpen,
	(isOpen) => {
		isLogsPanelOpenInEditor.value = isOpen;
	},
);

const {
	isLoading,
	workflowId,
	currentWorkflowDocumentStore,
	isOnboardingRoute,
	isDebugRoute,
	initializeData,
	initializeWorkflow,
	handleDebugModeRoute,
	cleanup,
	failedTypeLoads,
	retryTypeLoads,
} = useWorkflowInitialization({ showTypesLoadErrorInPlace: true });

const hasFailedTypeLoad = computed(
	() => failedTypeLoads.value.nodeTypes || failedTypeLoads.value.credentialTypes,
);
// The onboarding route only redirects and needs no types. The route it opens shows the error.
const showTypesLoadError = computed(() => hasFailedTypeLoad.value && !isOnboardingRoute.value);
const isRetryingTypeLoads = ref(false);
// Until initializeData ends, onMounted decides if the workflow opens. Then only the watcher opens it.
const isDataInitialized = ref(false);

async function onRetryTypeLoads() {
	isRetryingTypeLoads.value = true;
	await retryTypeLoads();
	isRetryingTypeLoads.value = false;
}

const { setup: setupPostMessages, cleanup: cleanupPostMessages } = usePostMessageHandler({
	currentWorkflowDocumentStore,
});

// As the standalone editor host, this layout defines what the editor's
// Instance AI entry points do here: hand the current workflow off to a new
// thread. Editors embedded elsewhere get their host's capability — or none.
provide(InstanceAiEditorCapabilityKey, useInstanceAiHandoffCapability());

onMounted(async () => {
	pushConnectionStore.pushConnect();
	setupPostMessages();
	await initializeData();
	isDataInitialized.value = true;
	// Without the types, every node renders as unknown. The watcher below opens the workflow later.
	if (showTypesLoadError.value) return;
	await initializeWorkflow();
});

// Opens the workflow once the types arrive, by any path: a retry, a late startup load, or another caller.
watch(hasFailedTypeLoad, async (hasFailed, hadFailed) => {
	if (isDataInitialized.value && hadFailed && !hasFailed && !isOnboardingRoute.value) {
		await initializeWorkflow(true);
	}
});

watch(
	workflowId,
	async (newId, oldId) => {
		if (showTypesLoadError.value) return;
		if (newId !== oldId && newId) {
			await initializeWorkflow(true);
		}
	},
	{ flush: 'post' },
);

// Watch for entering debug mode on the same workflow (e.g., from executions tab)
// The workflowId watch won't trigger because the ID doesn't change.
// Skip if isLoading is true - initializeWorkflow already handles debug mode.
watch(
	isDebugRoute,
	async (isDebug, wasDebug) => {
		if (isDebug && !wasDebug && !isLoading.value) {
			await handleDebugModeRoute();
		}
	},
	{ flush: 'post' },
);

onBeforeUnmount(() => {
	pushConnectionStore.pushDisconnect();
	cleanupPostMessages();
	cleanup();
});
</script>

<template>
	<BaseLayout>
		<template #header>
			<AppHeader />
		</template>
		<template v-if="!isCanvasOnly" #sidebar>
			<AppSidebar />
		</template>
		<TypesLoadErrorState
			v-if="showTypesLoadError"
			:failed="failedTypeLoads"
			:retrying="isRetryingTypeLoads"
			@retry="onRetryTypeLoads"
		/>
		<!-- Gate on a non-null document store, not just isLoading: during a load/switch the
		provided store is briefly null (disposed before the new one is created), and NodeView's
		strict injectNDVStore() reads throw if it mounts in that window. Mirrors WorkflowCanvasHostBody's isReady.
		Exclude the onboarding route: it renders a redirect-only view that never provides a
		document store and must mount so its onMounted redirect can fire. -->
		<LoadingView v-else-if="isLoading || (!currentWorkflowDocumentStore && !isOnboardingRoute)" />
		<RouterView v-else />
		<template v-if="layoutProps.logs" #footer>
			<LogsPanel />
		</template>
		<template v-if="!isCanvasOnly" #overlays>
			<AskAssistantFloatingButton v-if="assistantStore.isFloatingButtonShown" />
			<CanvasChatOverlay v-if="chatHubPanelStore.isFloatingChatEnabled" />
		</template>
	</BaseLayout>
</template>
