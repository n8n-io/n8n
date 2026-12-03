<script setup lang="ts">
import { useI18n } from '@n8n/i18n';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';

import { useBuildManuallyByDefaultStore } from '../stores/buildManuallyByDefault.store';

// The tip opens a moment after the composer minimizes and stays for about four seconds.
const TIP_DELAY_MS = 560;
const TIP_DURATION_MS = 4000;

defineSlots<{
	/**
	 * The button and its tooltip. While the tip shows, bind `tipVisible` and `tipContent`
	 * to the tooltip's `visible` and `content`. Both are undefined otherwise, so the
	 * tooltip works on hover as usual.
	 */
	default(props: { tipVisible: boolean | undefined; tipContent: string | undefined }): unknown;
}>();

const i18n = useI18n();
const store = useBuildManuallyByDefaultStore();

const isHighlighted = ref(false);
/** 'closing' holds the tooltip closed for one tick before it goes back to hover control. */
const tipState = ref<'hidden' | 'shown' | 'closing'>('hidden');
let showTimer: ReturnType<typeof setTimeout> | undefined;
let hideTimer: ReturnType<typeof setTimeout> | undefined;

const tipVisible = computed(() => {
	if (tipState.value === 'shown') return true;
	if (tipState.value === 'closing') return false;
	return undefined;
});
const tipContent = computed(() =>
	tipState.value === 'shown'
		? i18n.baseText('experiments.buildManuallyByDefault.assistantButton.tip')
		: undefined,
);

function clearTimers() {
	clearTimeout(showTimer);
	clearTimeout(hideTimer);
}

async function hideTip() {
	isHighlighted.value = false;
	if (tipState.value === 'hidden') return;
	// Close the controlled tooltip first. Going straight to hover control could leave it open.
	tipState.value = 'closing';
	await nextTick();
	if (tipState.value === 'closing') tipState.value = 'hidden';
}

watch(
	() => store.isAssistantButtonHighlightPending,
	async (isPending) => {
		if (!isPending || !store.consumeAssistantButtonHighlight()) return;
		clearTimers();
		// Remove the class for one painted frame, so a minimize during a highlight
		// replays the CSS animation.
		if (isHighlighted.value) {
			isHighlighted.value = false;
			await nextTick();
			await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
		}
		// A click outside closes the tooltip inside the tooltip itself, while `visible`
		// stays true. Close it through the prop first, so the next `true` opens it again.
		if (tipState.value === 'shown') {
			tipState.value = 'closing';
			await nextTick();
			tipState.value = 'hidden';
		}
		isHighlighted.value = true;
		showTimer = setTimeout(() => {
			tipState.value = 'shown';
		}, TIP_DELAY_MS);
		hideTimer = setTimeout(() => {
			void hideTip();
		}, TIP_DELAY_MS + TIP_DURATION_MS);
	},
	{ immediate: true },
);

onBeforeUnmount(clearTimers);
</script>

<template>
	<span :class="[$style.wrapper, { [$style.highlighted]: isHighlighted }]">
		<slot :tip-visible="tipVisible" :tip-content="tipContent" />
	</span>
</template>

<style lang="scss" module>
// Keyframes and timings come from the design prototype. No duration token matches them.
.wrapper {
	--highlight--color: var(--background--brand);

	position: relative;
	display: inline-flex;
	border-radius: var(--radius--full);
}

.highlighted {
	animation: highlight 1900ms ease-out 260ms both;

	svg {
		animation: tint 2200ms ease-in 260ms both;
	}
}

@media (prefers-reduced-motion: reduce) {
	.highlighted,
	.highlighted svg {
		animation: none;
	}
}

@keyframes highlight {
	0% {
		background-color: transparent;
		box-shadow: 0 0 0 0 color-mix(in srgb, var(--highlight--color) 50%, transparent);
	}
	15% {
		background-color: color-mix(in srgb, var(--highlight--color) 22%, transparent);
	}
	38% {
		box-shadow: 0 0 0 var(--spacing--2xs) transparent;
	}
	39% {
		box-shadow: 0 0 0 0 color-mix(in srgb, var(--highlight--color) 50%, transparent);
	}
	75% {
		background-color: color-mix(in srgb, var(--highlight--color) 18%, transparent);
		box-shadow: 0 0 0 var(--spacing--2xs) transparent;
	}
	100% {
		background-color: transparent;
		box-shadow: 0 0 0 0 transparent;
	}
}

// No 100% keyframe, so the icon returns to its own color.
@keyframes tint {
	0%,
	45% {
		color: var(--highlight--color);
	}
}
</style>
