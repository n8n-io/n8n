<script lang="ts" setup>
import { computed, nextTick, onMounted, onUnmounted, provide, watch } from 'vue';
import { hasPolicyRefusalMarker } from 'n8n-workflow';
import { POLICY_VIOLATION_KIND, POLICY_VIOLATION_SUBJECT_TYPE } from '@n8n/api-types';
import { getPolicyViolations } from '@n8n/frontend-module-type-availability-policies';
import { useI18n } from '@n8n/i18n';
import { N8nIcon, N8nSpinner, N8nText } from '@n8n/design-system';
import NodeView from '@/app/views/NodeView.vue';
import LogsPanel from '@/features/execution/logs/components/LogsPanel.vue';
import {
	EditorEnabledFeaturesKey,
	WorkflowDocumentStoreKey,
	WorkflowIdKey,
	type EditorEnabledFeatures,
} from '@/app/constants/injectionKeys';
import {
	useExecutionPreviewDocument,
	type ExecutionPreviewSource,
} from '@/features/execution/executions/composables/useExecutionPreviewDocument';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';
import { CanvasEventBusKey } from '@/features/workflows/canvas/canvas.eventBus';
import type { CanvasEventBusEvents } from '@/features/workflows/canvas/canvas.types';
import { createEventBus } from '@n8n/utils/event-bus';

const props = defineProps<{
	workflowId: string;
	executionId: string;
	nodeId?: string;
	source?: ExecutionPreviewSource;
}>();

const i18n = useI18n();

// These provides scope every injection-aware consumer in this subtree
// (NodeView/canvas render data, NDV, logs) to the preview's isolated stores.
// Unlike WorkflowCanvasHost — whose body composables inject the host's own
// provides and therefore need an outer/body split — nothing in this setup
// injects these keys, so providing and rendering live in one component.
provide(
	WorkflowIdKey,
	computed(() => props.workflowId),
);

const preview = useExecutionPreviewDocument({
	executionId: () => props.executionId,
	source: props.source,
});
provide(WorkflowDocumentStoreKey, preview.documentStore);

// A run that a policy refused names the types it was blocked for. Every other restricted type
// is a restriction of the current policy that the run may never have met.
const pastRun = computed(() => {
	// A parent run keeps the violations of a refused sub-workflow, without the marker.
	const error = preview.execution.value?.data?.resultData.error;
	const violations = hasPolicyRefusalMarker(error) ? (getPolicyViolations(error) ?? []) : [];
	const subjectsOf = (kind: string, subjectType: string) =>
		violations
			.filter((violation) => violation.kind === kind && violation.subjectType === subjectType)
			.flatMap(({ subject }) => (subject ? [subject] : []));

	return {
		blockedNodeTypes: subjectsOf(
			POLICY_VIOLATION_KIND.nodeTypeUnavailable,
			POLICY_VIOLATION_SUBJECT_TYPE.nodeType,
		),
		blockedCredentialTypes: subjectsOf(
			POLICY_VIOLATION_KIND.credentialTypeUnavailable,
			POLICY_VIOLATION_SUBJECT_TYPE.credentialType,
		),
	};
});

// The preview canvas can render next to another canvas (the editor kept alive
// behind the executions tab, or the Assistant artifact behind a dialog). Its own
// bus keeps preview-only events, such as the fit on load, from reaching that
// other canvas.
const canvasEventBus = createEventBus<CanvasEventBusEvents>();
provide(CanvasEventBusKey, canvasEventBus);

// Mirrors the old iframe knobs: the preview is always read-only, AI editing
// affordances are superseded, and execution result toasts are owned by the
// preview itself (the loader surfaces failed-execution toasts on open).
provide(
	EditorEnabledFeaturesKey,
	computed<EditorEnabledFeatures>(() => ({
		readOnly: true,
		aiAssistant: false,
		aiBuilder: false,
		executionSuccessToasts: false,
		executionErrorToasts: false,
		// Keep groups collapsed but surface the ones that contain a failed node.
		expandGroups: 'errored',
		pastRun: pastRun.value,
	})),
);

const isReady = computed(() => preview.documentStore.value !== null);
const hasExecutionData = computed(() => preview.execution.value !== null);
const hasLoadError = computed(() => preview.loadError.value !== null && !preview.isLoading.value);

function openDeepLinkedNode() {
	const documentStore = preview.documentStore.value;
	if (!documentStore || !props.nodeId) {
		return;
	}
	const node = documentStore.getNodeById(props.nodeId);
	if (node) {
		useNDVStore(documentStore.documentId).setActiveNodeName(node.name, 'other');
	}
}

let latestLoadRequest = 0;

async function loadExecution() {
	const loadRequest = ++latestLoadRequest;

	// Parity with the iframe (which was recreated per execution): close any
	// open NDV before swapping the displayed execution.
	const previousDocumentId = preview.documentStore.value?.documentId;
	if (previousDocumentId) {
		useNDVStore(previousDocumentId).unsetActiveNodeName();
	}

	await preview.load();

	if (loadRequest !== latestLoadRequest || !preview.documentStore.value) {
		return;
	}

	openDeepLinkedNode();

	await nextTick();
	const documentStore = preview.documentStore.value;
	if (loadRequest !== latestLoadRequest || !documentStore) {
		return;
	}

	preview.showExecutionErrorToast();
	documentStore.setViewport(null);
	canvasEventBus.emit('fitView:onNodesInit');
}

onMounted(loadExecution);
watch(() => props.executionId, loadExecution);
watch(() => props.nodeId, openDeepLinkedNode);

onUnmounted(() => {
	preview.dispose();
});

const isNodeDetailsViewOpen = computed(() => {
	const documentStore = preview.documentStore.value;
	return documentStore ? !!useNDVStore(documentStore.documentId).activeNodeName : false;
});

defineExpose({ isNodeDetailsViewOpen });
</script>

<template>
	<div :class="$style.host" data-test-id="execution-preview-host">
		<template v-if="isReady">
			<div :class="$style.canvas">
				<NodeView :key="preview.documentStore.value?.documentId" />
				<div v-if="preview.isLoading.value" :class="$style.loadingOverlay">
					<N8nSpinner type="brand" size="xxlarge" />
				</div>
			</div>
			<LogsPanel v-if="hasExecutionData" :class="$style.logs" :is-read-only="true" />
		</template>
		<div
			v-else-if="hasLoadError"
			:class="$style.centerState"
			data-test-id="execution-preview-error"
		>
			<N8nIcon icon="triangle-alert" color="danger" :size="48" />
			<N8nText color="text-dark" :bold="true">
				{{ i18n.baseText('nodeView.showError.openExecution.title') }}
			</N8nText>
		</div>
		<div v-else :class="$style.centerState">
			<N8nSpinner type="brand" size="xxlarge" />
		</div>
	</div>
</template>

<style lang="scss" module>
.host {
	position: relative;
	// Own stacking context so the canvas (VueFlow renders panes that capture
	// pointer events) stays below the absolutely-positioned execution actions
	// bar overlaid on top of it by the parent.
	z-index: 0;
	width: 100%;
	height: 100%;
	display: flex;
	flex-direction: column;
	min-height: 0;
}

.canvas {
	position: relative;
	flex: 1;
	min-height: 0;
	display: flex;
}

.loadingOverlay {
	position: absolute;
	inset: 0;
	display: flex;
	align-items: center;
	justify-content: center;
	background-color: var(--canvas--color--background);
	opacity: 0.75;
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
