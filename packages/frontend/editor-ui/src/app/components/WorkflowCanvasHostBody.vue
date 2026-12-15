<script lang="ts" setup>
import { computed, onMounted, onUnmounted, provide, ref, useTemplateRef, watch } from 'vue';
import { N8nSpinner } from '@n8n/design-system';
import { ResponseError } from '@n8n/rest-api-client';
import type { IWorkflowDb } from '@/Interface';
import type { IExecutionResponse } from '@/features/execution/executions/executions.types';
import { injectStrict } from '@/app/utils/injectStrict';
import { EmbeddedCanvasElementKey, WorkflowDocumentStoreKey } from '@/app/constants/injectionKeys';
import { useWorkflowInitialization } from '@/app/composables/useWorkflowInitialization';
import MainHeader from '@/app/components/MainHeader/MainHeader.vue';
import EntityNotFound from '@/app/views/EntityNotFound.vue';
import EntityUnAuthorised from '@/app/views/EntityUnAuthorised.vue';
import NodeView from '@/app/views/NodeView.vue';
import LogsPanel from '@/features/execution/logs/components/LogsPanel.vue';
import { canvasEventBus } from '@/features/workflows/canvas/canvas.eventBus';
import { useCanvasStore } from '@/app/stores/canvas.store';
import { useNodeCreatorStore } from '@/features/shared/nodeCreator/nodeCreator.store';
import { useWorkflowSaveStore } from '@/app/stores/workflowSave.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import { createExecutionDataId, useExecutionDataStore } from '@/app/stores/executionData.store';
import { createWorkflowDocumentId } from '@/app/stores/workflowDocument.store';

const props = defineProps<{
	workflowId: string;
	refreshKey: number;
	/** Workflow data to open without a fetch (e.g. an editor hand-off snapshot). Falls back to fetching by id. */
	initialWorkflow?: IWorkflowDb;
	/** Whether the server has `initialWorkflow`. A new editor workflow has an id before it is saved. */
	initialWorkflowSaved?: boolean;
	/** Execution to display once on open, seeded directly (e.g. an editor hand-off snapshot). */
	initialExecution?: IExecutionResponse;
}>();

const emit = defineEmits<{
	ready: [];
	'workflow-loaded': [workflowId: string];
}>();

// Inject the host's scoped provides. Workflow id / document store resolve to the
// host's local refs, not the app-level globals.
const currentWorkflowDocumentStore = injectStrict(WorkflowDocumentStoreKey);

// The header here sits below the page top, so fixed overlays align to the canvas.
provide(EmbeddedCanvasElementKey, useTemplateRef<HTMLElement>('canvas'));

const canvasStore = useCanvasStore();
const nodeCreatorStore = useNodeCreatorStore();
const workflowSaveStore = useWorkflowSaveStore();
const workflowsListStore = useWorkflowsListStore();

// The host sits inside another page, so a failed load shows here and that page stays open.
const loadError = ref<'unauthorized' | 'notFound'>();

const { isLoading, initializeData, initializeWorkflow, openWorkflow, cleanup } =
	useWorkflowInitialization({
		onLoadError: (error, workflowId) => {
			// A late failure of a workflow the user left must not cover the open one.
			if (workflowId !== props.workflowId) return;
			loadError.value =
				error instanceof ResponseError && error.httpStatusCode === 403
					? 'unauthorized'
					: 'notFound';
		},
	});

/**
 * Display-only counterpart of the editor's debug-mode execution loading: shows
 * the hand-off execution snapshot on the canvas. Seeds its per-execution store
 * and marks it the displayed execution — no fetch, since the editor already had
 * the run data and handed it over. A live or pending run always wins — it owns
 * `activeExecutionId`, which we never touch here. Unlike the editor's
 * `applyExecutionData` it has no debug side effects (node matching, pin-data).
 */
function showInitialExecution() {
	if (!props.initialExecution) return;
	const executionState = useWorkflowExecutionStateStore(createWorkflowDocumentId(props.workflowId));
	if (executionState.activeExecutionId !== undefined) return;
	const { id } = props.initialExecution;
	useExecutionDataStore(createExecutionDataId(id)).setExecution(props.initialExecution);
	executionState.setDisplayedExecutionId(id);
}

// NOTE: push-connection handlers (executionStarted, nodeExecuteAfter, etc.) are
// initialized today via MainHeader's onBeforeMount calling
// usePushConnection({ router }).initialize(). Because MainHeader is rendered
// inside this host, the artifact gets push handlers for free. If MainHeader
// were ever omitted from this body (e.g. a slimmer artifact header), execution
// events would silently stop landing on the canvas. Calling initialize() here
// would double-register the listener and double-process every event.
// Decoupling built-in push init from MainHeader is a follow-up. Module
// `pushHandlers` do not depend on it — App.vue dispatches those.

async function loadWorkflow(force: boolean) {
	loadError.value = undefined;
	// One-shot: open the editor hand-off snapshot on the initial mount instead
	// of fetching. Later refresh-key bumps (e.g. an agent edit) go through the
	// fetch path so the canvas reflects the saved workflow, not the stale snapshot.
	if (!force && props.initialWorkflow) {
		// The saved-workflow checks read this list, so add only a workflow that the server has.
		if (props.initialWorkflowSaved) workflowsListStore.addWorkflow(props.initialWorkflow);
		await openWorkflow(props.initialWorkflow);
		// `openWorkflow` loads the document but doesn't own the loading flag —
		// `initializeWorkflow` normally clears it — so clear it here or the host
		// stays in its loading state forever.
		isLoading.value = false;
	} else {
		await initializeWorkflow(force);
	}
	if (!loadError.value && currentWorkflowDocumentStore.value) {
		emit('workflow-loaded', props.workflowId);
	}
}

onMounted(async () => {
	await initializeData();
	await loadWorkflow(false);
	// One-shot: show the hand-off execution only on this initial mount, after the
	// workflow loads so its run data maps to nodes. Later refresh-key bumps (e.g.
	// an agent edit) re-load the workflow but must not re-pin this execution.
	showInitialExecution();
	emit('ready');
});

watch(
	() => [props.workflowId, props.refreshKey] as const,
	async () => {
		await loadWorkflow(true);
	},
);

/** Run after child teardown: children such as NodeView read the injected document store until they unmount. **/
onUnmounted(() => {
	cleanup();

	// Reset global singletons that hold per-workflow state and don't otherwise
	// clear on unmount. Without these, the next editor mount (e.g. navigating
	// back to /workflow/X after closing the artifact) sees stale state from
	// this artifact session — most user-visibly stuck node-creator-open hints,
	// stale range-selection mode, and lingering autosave state.
	nodeCreatorStore.isCreateNodeActive = false;
	canvasStore.setHasRangeSelection(false);
	canvasStore.newNodeInsertPosition = null;
	workflowSaveStore.reset();
});

function requestFitView() {
	canvasEventBus.emit('fitView');
}

defineExpose({ requestFitView });

const isReady = computed(() => !isLoading.value && !!currentWorkflowDocumentStore.value);
</script>

<template>
	<div :class="$style.host" data-test-id="workflow-canvas-host">
		<EntityUnAuthorised
			v-if="loadError === 'unauthorized'"
			entity-type="workflow"
			:class="$style.centerState"
			data-test-id="workflow-canvas-host-error"
		/>
		<EntityNotFound
			v-else-if="loadError === 'notFound'"
			entity-type="workflow"
			hide-action
			:class="$style.centerState"
			data-test-id="workflow-canvas-host-error"
		/>
		<template v-else-if="isReady">
			<MainHeader :class="$style.header" show-executions-menu />
			<div ref="canvas" :class="$style.canvas">
				<NodeView />
			</div>
			<LogsPanel :class="$style.logs" />
		</template>
		<div v-else :class="$style.centerState">
			<N8nSpinner type="dots" :size="80" />
		</div>
	</div>
</template>

<style lang="scss" module>
.host {
	position: relative;
	width: 100%;
	height: 100%;
	display: flex;
	flex-direction: column;
	min-height: 0;
}

.header {
	flex-shrink: 0;
}

.canvas {
	flex: 1;
	min-height: 0;
	display: flex;
}

.logs {
	flex-shrink: 0;
}

.centerState {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: var(--spacing--xs);
	flex: 1;
	min-height: 0;
}
</style>
