<script lang="ts" setup>
import {
	computed,
	inject,
	nextTick,
	onScopeDispose,
	provide,
	ref,
	useTemplateRef,
	watch,
} from 'vue';
import { useEventListener } from '@vueuse/core';
import type { AnnotationVote, ExecutionSummary } from 'n8n-workflow';
import type { PermissionsRecord } from '@n8n/permissions';
import { useI18n } from '@n8n/i18n';
import { useStyles } from '@n8n/composables/useStyles';
import {
	N8nDialog,
	N8nDialogClose,
	N8nDialogHeader,
	N8nDialogOverlay,
	N8nSpinner,
	N8nText,
} from '@n8n/design-system';
import {
	CanvasLayerDepthKey,
	CanvasNodesAddedToChatKey,
	ContextMenuZIndexKey,
	EmbeddedCanvasElementKey,
	LogsPanelHostKey,
	NdvLayerKey,
} from '@/app/constants/injectionKeys';
import {
	APP_MODALS_ELEMENT_ID,
	LOCAL_STORAGE_EXECUTION_PREVIEW_DIALOG_LOGS_PANEL_HEIGHT,
} from '@/app/constants';
import type { ExecutionRetryMode } from '@/features/execution/executions/executions.types';
import { useUIStore } from '@/app/stores/ui.store';
import ExecutionPreviewHeader from './ExecutionPreviewHeader.vue';
import ExecutionPreviewHost from './ExecutionPreviewHost.vue';

const props = defineProps<{
	execution?: ExecutionSummary;
	workflowPermissions: PermissionsRecord['workflow'];
	executionPermissions: PermissionsRecord['execution'];
}>();

const emit = defineEmits<{
	retry: [mode: ExecutionRetryMode];
	delete: [];
	stop: [];
	vote: [vote: AnnotationVote | null];
}>();

const open = defineModel<boolean>('open', { required: true });

const i18n = useI18n();
const uiStore = useUIStore();
const { APP_Z_INDEXES } = useStyles();
const body = useTemplateRef<HTMLElement>('body');
const host = useTemplateRef<InstanceType<typeof ExecutionPreviewHost>>('host');

// The app modals element sits in the isolated page content, below this dialog
// at any z-index. Render the node details view on the body. This dialog sits on
// a layer below the node details view, so the view and the dialogs that it opens
// show on top.
provide(NdvLayerKey, { teleportTo: 'body', zIndex: APP_Z_INDEXES.NDV });
// The canvas context menu must show on top of this dialog.
provide(ContextMenuZIndexKey, APP_Z_INDEXES.CANVAS_DIALOG + 1);
// Close the dialog, so that the user sees the nodes added to the chat.
provide(CanvasNodesAddedToChatKey, () => {
	open.value = false;
});
// The canvas fills the dialog body, so overlays such as the node creator align
// to the page and not to the canvas of the artifact behind the dialog.
provide(EmbeddedCanvasElementKey, ref(null));
provide(LogsPanelHostKey, {
	context: 'artifact_execution_preview',
	heightStorageKey: LOCAL_STORAGE_EXECUTION_PREVIEW_DIALOG_LOGS_PANEL_HEIGHT,
	heightContainer: () => body.value,
});

/**
 * The canvas behind the dialog must not handle shortcuts, such as delete or
 * paste, that the user presses in this dialog or in its node details view.
 */
provide(CanvasLayerDepthKey, inject(CanvasLayerDepthKey, 0) + 1);
let releaseCanvas: (() => void) | undefined;
watch(
	open,
	(isOpen) => {
		if (isOpen) {
			releaseCanvas ??= uiStore.coverCanvas();
			return;
		}
		releaseCanvas?.();
		releaseCanvas = undefined;
	},
	{ immediate: true },
);
onScopeDispose(() => releaseCanvas?.());

const isPending = computed(
	() => props.execution?.status === 'new' || props.execution?.status === 'running',
);
const isNodeDetailsViewOpen = computed(() => host.value?.isNodeDetailsViewOpen ?? false);

/**
 * The node details view closes itself on Escape before the dialog sees the
 * key. Record its state in the capture phase, before any handler runs.
 */
let escapeStartedInNodeDetailsView = false;
useEventListener(
	document,
	'keydown',
	(event: KeyboardEvent) => {
		if (event.key === 'Escape') {
			escapeStartedInNodeDetailsView = isNodeDetailsViewOpen.value;
		}
	},
	{ capture: true },
);

function getDialogElement(): HTMLElement | null {
	return body.value?.closest<HTMLElement>('[role="dialog"]') ?? null;
}

/**
 * The node details view takes the focus when it opens. Remember the last
 * focused element in this dialog, so that focus can return there.
 */
let lastFocusedInDialog: HTMLElement | null = null;
useEventListener(document, 'focusin', (event: FocusEvent) => {
	if (event.target instanceof HTMLElement && getDialogElement()?.contains(event.target)) {
		lastFocusedInDialog = event.target;
	}
});

watch(isNodeDetailsViewOpen, async (isOpen, wasOpen) => {
	if (isOpen || !wasOpen) return;
	// Wait until the node details view leaves the DOM, or it could keep the focus.
	await nextTick();
	const dialog = getDialogElement();
	if (!dialog) return;
	const target =
		lastFocusedInDialog?.isConnected && dialog.contains(lastFocusedInDialog)
			? lastFocusedInDialog
			: dialog;
	target.focus();
});

function onEscapeKeyDown(event: KeyboardEvent) {
	if (escapeStartedInNodeDetailsView) {
		event.preventDefault();
	}
	escapeStartedInNodeDetailsView = false;
}

function isFocusEvent(event: Event) {
	return (
		event instanceof CustomEvent &&
		event.detail?.originalEvent instanceof FocusEvent &&
		event.detail.originalEvent.type === 'focusin'
	);
}

/**
 * Only a click on the backdrop closes the dialog. Focus that moves out (for
 * example into the node details view) and clicks in the node details view or
 * other app modals keep it open.
 */
function onInteractOutside(event: Event) {
	const target = event.target instanceof Element ? event.target : null;
	if (
		isFocusEvent(event) ||
		isNodeDetailsViewOpen.value ||
		target?.closest(`#${APP_MODALS_ELEMENT_ID}`)
	) {
		event.preventDefault();
	}
}
</script>

<template>
	<N8nDialog
		v-model:open="open"
		size="4xlarge"
		:modal="false"
		:trap-focus="false"
		:show-close-button="false"
		:aria-label="i18n.baseText('executionPreviewDialog.title')"
		:container-class="$style.dialog"
		:z-index="APP_Z_INDEXES.CANVAS_DIALOG"
		data-test-id="execution-preview-dialog"
		@escape-key-down="onEscapeKeyDown"
		@interact-outside="onInteractOutside"
	>
		<!--
			The dialog is not modal: a modal dialog traps focus and blocks pointer events
			outside it, which makes the node details view unusable. The overlay gives the
			modal look, and a click on it closes the dialog. It renders on the body, because
			the dialog content positions fixed children relative to itself.
		-->
		<Teleport to="body">
			<N8nDialogOverlay visible :z-index="APP_Z_INDEXES.CANVAS_DIALOG - 1" />
		</Teleport>
		<N8nDialogHeader :class="$style.header">
			<ExecutionPreviewHeader
				v-if="execution"
				:class="$style.details"
				:execution="execution"
				:workflow-permissions="workflowPermissions"
				:execution-permissions="executionPermissions"
				link-target="_blank"
				@retry="emit('retry', $event)"
				@delete="emit('delete')"
				@stop="emit('stop')"
				@vote="emit('vote', $event)"
			/>
			<N8nDialogClose :class="$style.close" />
		</N8nDialogHeader>
		<div ref="body" :class="$style.body" data-test-id="execution-preview-dialog-body">
			<div v-if="isPending" :class="$style.pending">
				<N8nSpinner type="brand" size="xxlarge" />
				<N8nText color="text-light" :class="$style.pendingMessage">
					{{
						execution?.status === 'new'
							? i18n.baseText('executionDetails.newMessage')
							: i18n.baseText('executionDetails.runningMessage')
					}}
				</N8nText>
			</div>
			<ExecutionPreviewHost
				v-else-if="execution"
				:key="execution.status"
				ref="host"
				:workflow-id="execution.workflowId"
				:execution-id="execution.id"
				source="assistant_artifact"
			/>
		</div>
	</N8nDialog>
</template>

<style module lang="scss">
.dialog {
	overflow: hidden;
}

.header {
	flex-direction: row;
	align-items: flex-start;
	gap: var(--spacing--xs);
	padding: 0;
	padding-inline-end: var(--spacing--sm);
	padding-block-start: var(--spacing--sm);
}

.details {
	flex: 1;
	min-width: 0;
	padding-block-start: 0;
	padding-inline-end: 0;
	background-color: transparent;
}

.close {
	flex-shrink: 0;
	transform: translateY(4px);
}

.body {
	display: flex;
	flex-direction: column;
	height: min(720px, calc(100dvh - var(--spacing--4xl)));
	min-height: 0;
	border-top: var(--border-width) solid var(--border-color);
}

.pending {
	display: flex;
	flex: 1;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: var(--spacing--lg);
}

.pendingMessage {
	width: 240px;
	text-align: center;
}
</style>
