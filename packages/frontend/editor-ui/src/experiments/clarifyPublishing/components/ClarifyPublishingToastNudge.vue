<!-- Experiment cleanup (169_clarify_publishing) -->
<!--
	Injects a "Publish workflow" button inside the "Workflow executed successfully" toast.
	It follows `WorkflowErrorNudge` (the "Fix with n8n Assistant" button on the error toast) and
	shares its outline and toast stacking helpers. The button looks like the header Publish button. It only touches toasts that carry
	`CLARIFY_PUBLISHING_TOAST_CLASS`, so the error nudge is not affected.
-->
<script setup lang="ts">
import { N8nButton } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useWorkflowId } from '@/app/composables/useWorkflowId';
import { nodeViewEventBus } from '@/app/event-bus';
import { WORKFLOW_ERROR_NUDGE_BORDER_PASS_MS } from '@/features/ai/instanceAi/workflowErrorNudge/composables/useWorkflowErrorNudge';
import {
	buildNudgeOutline,
	type NudgeOutline,
} from '@/features/ai/instanceAi/workflowErrorNudge/workflowErrorNudgeOutline';
import { restackContentToasts } from '@/features/ai/instanceAi/workflowErrorNudge/workflowErrorNudgePosition';
import {
	CLARIFY_PUBLISHING_TOAST_CLASS,
	useClarifyPublishingStore,
} from '../stores/clarifyPublishing.store';

const i18n = useI18n();
const clarifyPublishingStore = useClarifyPublishingStore();
const currentWorkflowId = useWorkflowId();

// Same rules as the header state: enrolled, ran successfully, ready to publish, not published.
const nudgeActive = computed(() =>
	clarifyPublishingStore.isToastNudgeActive(currentWorkflowId.value),
);

const actionRef = ref<HTMLElement | null>(null);
const embedHost = ref<HTMLElement | null>(null);
// Changes with every toast, so that the button and its border animation start fresh.
const embedKey = ref(0);
const outline = ref<NudgeOutline>();

let mutationObserver: MutationObserver | undefined;
let cardResizeObserver: ResizeObserver | undefined;
let strokePx = 0;

function readCssPx(element: HTMLElement, declaration: string): number {
	const probe = document.createElement('div');
	probe.style.position = 'absolute';
	probe.style.visibility = 'hidden';
	probe.style.pointerEvents = 'none';
	probe.style.height = '0';
	probe.style.width = declaration;
	element.appendChild(probe);
	const px = probe.getBoundingClientRect().width;
	probe.remove();
	return px;
}

function outlineElement(): HTMLElement | null {
	const button = actionRef.value?.querySelector('button');
	return button instanceof HTMLElement ? button : null;
}

function updateOutline() {
	const element = outlineElement();
	if (!element) {
		outline.value = undefined;
		return;
	}

	if (strokePx <= 0 && actionRef.value) {
		strokePx = readCssPx(actionRef.value, 'var(--spacing--4xs)');
	}

	// The sweep follows the centre line of the ring around the button, so it runs over the ring.
	// The ring is `strokePx` wide, and it starts at the edge of the button.
	const half = strokePx / 2;
	const box = element.getBoundingClientRect();
	const style = getComputedStyle(element);
	outline.value = buildNudgeOutline({
		width: box.width + strokePx,
		height: box.height + strokePx,
		radius: (Number.parseFloat(style.borderTopLeftRadius) || 0) + half,
		bottomRadius: (Number.parseFloat(style.borderBottomLeftRadius) || 0) + half,
		stroke: strokePx,
	});
}

function startCardOutline() {
	updateOutline();
	const element = outlineElement();
	if (!element) return;

	cardResizeObserver?.disconnect();
	cardResizeObserver = new ResizeObserver(() => updateOutline());
	cardResizeObserver.observe(element);
}

function stopCardOutline() {
	cardResizeObserver?.disconnect();
	cardResizeObserver = undefined;
	outline.value = undefined;
}

function contentToasts(root: ParentNode): HTMLElement[] {
	return [...root.querySelectorAll<HTMLElement>('.el-notification.content-toast')];
}

function nudgeToasts(root: ParentNode): HTMLElement[] {
	return [
		...root.querySelectorAll<HTMLElement>(`.el-notification.${CLARIFY_PUBLISHING_TOAST_CLASS}`),
	];
}

function topmostToast(toasts: HTMLElement[]): HTMLElement | undefined {
	return toasts.reduce<HTMLElement | undefined>((highest, toast) => {
		const edgePx = (element: HTMLElement) => {
			const bottomPx = Number.parseFloat(element.style.bottom);
			const offsetPx = Number.isFinite(bottomPx) ? bottomPx : 0;
			return offsetPx + element.offsetHeight;
		};
		if (!highest || edgePx(toast) >= edgePx(highest)) return toast;
		return highest;
	}, undefined);
}

function toastGroup(toast: HTMLElement): HTMLElement | null {
	const group = toast.querySelector('.el-notification__group');
	return group instanceof HTMLElement ? group : null;
}

function removeEmbedHost() {
	embedHost.value?.remove();
	embedHost.value = null;
}

function syncEmbedHost() {
	const root = document.getElementById('n8n-app') ?? document;
	const toast = topmostToast(nudgeToasts(root));
	const group = toast ? toastGroup(toast) : null;
	if (!group) return;
	if (embedHost.value?.isConnected && embedHost.value.parentElement === group) return;

	removeEmbedHost();
	const host = document.createElement('div');
	group.append(host);
	embedKey.value++;
	embedHost.value = host;
	void nextTick(() => restackContentToasts(contentToasts(root)));
}

function startEmbedded() {
	const app = document.getElementById('n8n-app');
	if (app) {
		mutationObserver ??= new MutationObserver(() => syncEmbedHost());
		mutationObserver.observe(app, { childList: true });
	}
	syncEmbedHost();
}

function stopTracking() {
	mutationObserver?.disconnect();
	mutationObserver = undefined;
	stopCardOutline();
	removeEmbedHost();
}

function onPublish() {
	// The header runs its own publish flow: save, checks and the publish dialog.
	nodeViewEventBus.emit('publishWorkflow');
}

watch(
	nudgeActive,
	(active) => {
		if (!active) {
			stopTracking();
			return;
		}

		startEmbedded();
	},
	{ immediate: true, flush: 'post' },
);

watch(actionRef, (element) => {
	if (element) startCardOutline();
	else stopCardOutline();
});

onBeforeUnmount(stopTracking);
</script>

<template>
	<div :class="$style.root">
		<Teleport v-if="nudgeActive && embedHost" :to="embedHost">
			<div
				:key="embedKey"
				ref="actionRef"
				:class="$style.embed"
				:style="{ '--nudge-border-pass-duration': `${WORKFLOW_ERROR_NUDGE_BORDER_PASS_MS}ms` }"
			>
				<svg
					v-if="outline"
					:class="$style.outline"
					:viewBox="outline.viewBox"
					:width="outline.svgWidth"
					:height="outline.svgHeight"
					:style="{ top: `${-outline.stroke}px`, left: `${-outline.stroke}px` }"
					preserveAspectRatio="xMinYMin meet"
					aria-hidden="true"
				>
					<path
						:d="outline.strokeD"
						:class="$style.stroke"
						:stroke-width="outline.stroke"
						pathLength="200"
					/>
				</svg>
				<!-- The same brand button as the Publish button in the header. -->
				<N8nButton
					variant="brand"
					size="small"
					:class="$style.action"
					:label="i18n.baseText('workflows.publish.clarifyPublishing.toastAction')"
					data-test-id="clarify-publishing-toast-action"
					@click="onPublish"
				/>
			</div>
		</Teleport>
	</div>
</template>

<style lang="scss" module>
.root {
	display: contents;
}

.embed {
	position: relative;
	overflow: visible;
	margin-top: var(--spacing--sm);
}

// The same persistent ring as the header Publish button.
.embed .action.action {
	position: relative;
	z-index: 1;
	box-shadow: 0 0 0 var(--spacing--4xs)
		color-mix(in srgb, var(--background--brand) 30%, transparent);
}

.outline {
	position: absolute;
	// Above the ring of the button. The sweep never covers the button itself.
	z-index: 2;
	display: block;
	overflow: visible;
	pointer-events: none;
}

.stroke {
	fill: none;
	// Same colour as the background of the brand button.
	stroke: var(--background--brand);
	stroke-linejoin: round;
	stroke-linecap: round;
	opacity: 0;
	stroke-dasharray: 32 400;
	stroke-dashoffset: 36;
	animation:
		nudge-pass var(--nudge-border-pass-duration) linear forwards,
		nudge-pass-fade var(--nudge-border-pass-duration) linear forwards;

	@media (prefers-reduced-motion: reduce) {
		animation: none;
		stroke: none;
	}
}

@keyframes nudge-pass {
	0% {
		stroke-dashoffset: 36;
		animation-timing-function: linear;
	}

	14% {
		stroke-dashoffset: 24;
		animation-timing-function: var(--easing--ease-in);
	}

	68% {
		stroke-dashoffset: -68;
		animation-timing-function: var(--easing--ease-out);
	}

	100% {
		stroke-dashoffset: -100;
	}
}

@keyframes nudge-pass-fade {
	0% {
		opacity: 0;
	}

	14%,
	68% {
		opacity: 1;
	}

	100% {
		opacity: 0;
	}
}
</style>
<!-- EOF Experiment cleanup -->
