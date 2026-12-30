<!-- Experiment cleanup (169_clarify_publishing) -->
<!--
	Injects a "Publish workflow" button inside the "Workflow executed successfully" toast.
	It follows `WorkflowErrorNudge` (the "Fix with n8n Assistant" button on the error toast) and
	shares its toast stacking helpers. It only touches toasts that carry
	the class of the current workflow, so the error nudge and the toasts of other workflows
	are not affected.
-->
<script setup lang="ts">
import { N8nButton } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useWorkflowId } from '@/app/composables/useWorkflowId';
import { nodeViewEventBus } from '@/app/event-bus';
import { restackContentToasts } from '@/features/ai/instanceAi/workflowErrorNudge/workflowErrorNudgePosition';
import {
	getClarifyPublishingToastWorkflowClass,
	useClarifyPublishingStore,
} from '@/experiments/clarifyPublishing/stores/clarifyPublishing.store';

const i18n = useI18n();
const clarifyPublishingStore = useClarifyPublishingStore();
const currentWorkflowId = useWorkflowId();

// Same rules as the header state: enrolled, ran successfully, ready to publish, not published.
const nudgeActive = computed(() =>
	clarifyPublishingStore.isToastNudgeActive(currentWorkflowId.value),
);

const embedHost = ref<HTMLElement | null>(null);
// Changes with every toast, so that the button and its border animation start fresh.
const embedKey = ref(0);

let mutationObserver: MutationObserver | undefined;

function contentToasts(root: ParentNode): HTMLElement[] {
	return [...root.querySelectorAll<HTMLElement>('.el-notification.content-toast')];
}

// Only the toasts of the current workflow: the button publishes the workflow of the header.
function nudgeToasts(root: ParentNode): HTMLElement[] {
	const workflowClass = getClarifyPublishingToastWorkflowClass(currentWorkflowId.value);
	return [...root.querySelectorAll<HTMLElement>('.el-notification')].filter((toast) =>
		toast.classList.contains(workflowClass),
	);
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
	if (!group) {
		removeEmbedHost();
		return;
	}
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
	removeEmbedHost();
}

function onPublish() {
	clarifyPublishingStore.trackToastPublishClick(currentWorkflowId.value);
	// The header runs its own publish flow: save, checks and the publish dialog.
	nodeViewEventBus.emit('publishWorkflow');
}

function closeNudgeToasts() {
	const root = document.getElementById('n8n-app') ?? document;
	for (const toast of nudgeToasts(root)) {
		toast.querySelector<HTMLElement>('.el-notification__closeBtn')?.click();
	}
}

// A toast with the button stays open until it is closed. After the publish, it has no more use.
// The button can be gone before the publish completes, so this does not depend on the button.
watch(
	() => clarifyPublishingStore.publishedBefore[currentWorkflowId.value] === true,
	(published) => {
		if (published) closeNudgeToasts();
	},
);

watch(
	[nudgeActive, currentWorkflowId],
	([active]) => {
		if (!active) {
			stopTracking();
			return;
		}

		startEmbedded();
	},
	{ immediate: true, flush: 'post' },
);

onBeforeUnmount(stopTracking);
</script>

<template>
	<div :class="$style.root">
		<Teleport v-if="nudgeActive && embedHost" :to="embedHost">
			<div :key="embedKey" :class="$style.embed">
				<!-- The solid button of the design system: white on black in light mode, black on white in dark mode. -->
				<N8nButton
					variant="solid"
					size="small"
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
	margin-top: var(--spacing--sm);
}
</style>
<!-- EOF Experiment cleanup -->
