<script setup lang="ts">
import { N8nSpinner } from '@n8n/design-system';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

import type { WorkflowPreviewData } from '@mcp-apps/apps/workflow-preview/types';
import { useI18n } from '@mcp-apps/i18n';
import { readJsonMessage } from '@mcp-apps/utils/post-message';

import OpenInN8nButton from '../open-in-n8n-button.vue';

const props = defineProps<{
	workflow: WorkflowPreviewData;
	workflowUrl: string;
	workflowName?: string;
	nodeCountLabel?: string;
	previewUrl: string;
	previewSent: boolean;
	previewTheme?: 'light' | 'dark';
}>();

const emit = defineEmits<{
	open: [];
	canvasRendered: [];
	frameBlocked: [];
	previewCrash: [message?: string];
	previewError: [message: string];
	previewSentChange: [value: boolean];
}>();

const { t } = useI18n();

// Give the embedded editor enough time to load and emit its postMessage handshake.
const PREVIEW_READY_TIMEOUT_MS = 8000;
const iframeRef = ref<HTMLIFrameElement>();
let previewReadyTimeout: ReturnType<typeof setTimeout> | undefined;
let previewRequestId: string | undefined;

watch(
	() => [props.previewUrl, props.workflow] as const,
	() => {
		previewRequestId = undefined;
		emit('previewSentChange', false);
		clearPreviewReadyTimeout();

		previewReadyTimeout = setTimeout(() => {
			previewReadyTimeout = undefined;
			emit('previewError', t('workflowPreview.error.previewUnavailable'));
		}, PREVIEW_READY_TIMEOUT_MS);
	},
	{ immediate: true },
);

function clearPreviewReadyTimeout() {
	if (!previewReadyTimeout) return;
	clearTimeout(previewReadyTimeout);
	previewReadyTimeout = undefined;
}

function sendWorkflowToPreview(frame: Window, previewOrigin: string) {
	// A host without randomUUID can still show the preview without confirming it.
	previewRequestId = crypto.randomUUID?.();
	frame.postMessage(
		JSON.stringify({
			command: 'openWorkflow',
			previewRequestId,
			workflow: props.workflow,
			canOpenNDV: false,
			hideNodeIssues: true,
			suppressNotifications: true,
		}),
		previewOrigin,
	);
	emit('previewSentChange', true);
}

function getPreviewOrigin() {
	try {
		return new URL(props.previewUrl).origin;
	} catch {
		return undefined;
	}
}

function handlePreviewMessage(event: MessageEvent) {
	const frame = iframeRef.value?.contentWindow;
	if (!frame || event.source !== frame || event.origin !== getPreviewOrigin()) return;

	const message = readJsonMessage(event.data);
	if (!message) return;

	if (message.command === 'n8nReady') {
		if (previewReadyTimeout === undefined) return;
		clearPreviewReadyTimeout();
		sendWorkflowToPreview(frame, event.origin);
	} else if (message.command === 'workflowRendered') {
		if (!previewRequestId || message.previewRequestId !== previewRequestId) return;
		previewRequestId = undefined;
		emit('canvasRendered');
	} else if (message.command === 'error') {
		previewRequestId = undefined;
		emit('previewCrash', getPreviewErrorMessage(message));
	}
}

function getPreviewErrorMessage(message: Record<string, unknown>) {
	if (typeof message.message === 'string') return message.message;
	if (typeof message.error === 'string') return message.error;
	return undefined;
}

function handlePolicyViolation(event: SecurityPolicyViolationEvent) {
	if (previewReadyTimeout === undefined) return;
	if (event.disposition !== 'enforce' || event.effectiveDirective !== 'frame-src') return;
	const origin = getPreviewOrigin();
	// Browsers can omit the path of a blocked cross-origin URL.
	if (origin && (event.blockedURI === origin || event.blockedURI.startsWith(`${origin}/`))) {
		clearPreviewReadyTimeout();
		emit('frameBlocked');
	}
}

onMounted(() => {
	document.addEventListener('securitypolicyviolation', handlePolicyViolation);
	window.addEventListener('message', handlePreviewMessage);
});

onBeforeUnmount(() => {
	document.removeEventListener('securitypolicyviolation', handlePolicyViolation);
	window.removeEventListener('message', handlePreviewMessage);
	clearPreviewReadyTimeout();
});
</script>

<template>
	<section class="preview-card">
		<header class="preview-header">
			<div class="workflow-meta">
				<p class="eyebrow">{{ t('workflowPreview.readyLabel') }}</p>
				<h1>{{ workflowName ?? t('workflowPreview.untitledWorkflow') }}</h1>
				<p v-if="nodeCountLabel" class="node-count">
					{{ nodeCountLabel }}
				</p>
			</div>
			<OpenInN8nButton @click="emit('open')" />
		</header>
		<div class="iframe-shell">
			<N8nSpinner v-if="!previewSent" class="preview-spinner" type="brand" size="xxlarge" />
			<iframe
				ref="iframeRef"
				class="preview-frame"
				:class="{ 'is-ready': previewSent }"
				:src="previewUrl"
				:title="t('workflowPreview.frameTitle')"
			/>
		</div>
	</section>
</template>

<style scoped lang="scss">
.preview-card {
	display: flex;
	flex-direction: column;
	width: 100%;
	border: var(--border);
	border-radius: var(--radius--md);
	background: var(--background--surface);
	box-shadow:
		var(--shadow--xs),
		inset var(--shadow--outline);
	overflow: hidden;
}

.preview-header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
	padding: var(--spacing--xs) var(--spacing--sm);
	border-bottom: var(--border);
}

.workflow-meta {
	min-width: 0;
}

.workflow-meta h1,
.workflow-meta p {
	margin: 0;
}

.workflow-meta h1 {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	font-size: var(--font-size--md);
	line-height: var(--line-height--xl);
	color: var(--text-color);
}

.eyebrow,
.node-count {
	font-size: var(--font-size--2xs);
	line-height: var(--line-height--xl);
	color: var(--text-color--subtler);
}

.iframe-shell {
	position: relative;
	flex: 1;
	min-height: 280px;
	background: var(--canvas--color--background);
}

.preview-frame {
	width: 100%;
	height: 100%;
	min-height: 280px;
	border: 0;
	opacity: 0;
	transition: opacity var(--duration--snappy) var(--easing--ease-out);
}

.preview-frame.is-ready {
	opacity: 1;
}

.preview-spinner {
	position: absolute;
	top: 50%;
	left: 50%;
	transform: translate(-50%, -50%);
	z-index: 1;
}
</style>
