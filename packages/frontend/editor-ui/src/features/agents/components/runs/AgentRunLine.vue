<script setup lang="ts">
/**
 * One line of a run tile: an icon slot and one line of text. A click sends the line back to the
 * parent, which opens that conversation.
 *
 * New text either types in (one run on its own) or fades in place (a comparison, where many rows run
 * at once and typing in all of them is too busy).
 */
import { N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { usePreferredReducedMotion } from '@vueuse/core';
import { computed, onBeforeUnmount, ref, watch } from 'vue';

import AgentRunLineIcon from './AgentRunLineIcon.vue';
import type { AgentRunLineData, AgentRunLineSelectEvent } from './agentRunTile.types';

/** Time between two typed characters. */
const TYPING_STEP_MS = 20;

const props = withDefaults(
	defineProps<{
		line: AgentRunLineData;
		/** Another line changed last: this one fades back. */
		dim?: boolean;
		/** Type new text in and roll the icon. Off for the quiet ended tile. */
		live?: boolean;
		/** Show the lane label (the model) before the text. */
		showLabel?: boolean;
		/** Let the text wrap. The ended comparison shows the whole reason. */
		wrap?: boolean;
		/** A light success background marks the better side of a comparison. */
		highlight?: boolean;
		/** The compact density of long lists. */
		dense?: boolean;
		/** How new text arrives while the line is live. */
		motion?: 'type' | 'fade';
		/** With `wrap`, cut the text after this many lines. The full text stays in the title. */
		clamp?: number;
	}>(),
	{
		dim: false,
		live: false,
		showLabel: false,
		wrap: false,
		highlight: false,
		dense: false,
		motion: 'type',
		clamp: undefined,
	},
);

const emit = defineEmits<{ select: [event: AgentRunLineSelectEvent] }>();

const i18n = useI18n();
const reducedMotion = usePreferredReducedMotion();

const shown = ref(props.line.text);
const typing = ref(false);
let timer: ReturnType<typeof setInterval> | undefined;

function stopTyping() {
	if (timer) clearInterval(timer);
	timer = undefined;
	typing.value = false;
}

watch(
	() => props.line.text,
	(text) => {
		stopTyping();
		const thinking = props.line.kind === 'thinking';
		if (
			!props.live ||
			props.motion === 'fade' ||
			thinking ||
			reducedMotion.value === 'reduce' ||
			!text
		) {
			shown.value = text;
			return;
		}
		shown.value = '';
		typing.value = true;
		timer = setInterval(() => {
			shown.value = text.slice(0, shown.value.length + 1);
			if (shown.value.length >= text.length) stopTyping();
		}, TYPING_STEP_MS);
	},
);

onBeforeUnmount(stopTyping);

/** The fade swap: the old text leaves upwards, the new text comes up into its place. */
const swap = computed(() => props.live && props.motion === 'fade');

const ariaLabel = computed(() =>
	i18n.baseText('agentRunTile.line.open', {
		interpolate: {
			who: props.line.label ?? i18n.baseText(`agentRunTile.role.${props.line.role}`),
			text: props.line.text,
		},
	}),
);

function onSelect() {
	emit('select', {
		lineId: props.line.id,
		role: props.line.role,
		...(props.line.runId ? { runId: props.line.runId } : {}),
		...(props.line.step !== undefined ? { step: props.line.step } : {}),
	});
}
</script>

<template>
	<!-- A raw button: the line is a full-width row, and N8nButton would add its own padding and type. -->
	<button
		type="button"
		:class="[
			$style.line,
			{
				[$style.dim]: dim,
				[$style.wrap]: wrap,
				[$style.highlight]: highlight,
				[$style.dense]: dense,
				[$style.clamped]: wrap && clamp !== undefined,
			},
		]"
		:style="clamp !== undefined ? { '--agent-run-line--clamp': clamp } : undefined"
		:aria-label="ariaLabel"
		:title="line.text"
		data-test-id="agent-run-line"
		:data-line-id="line.id"
		:data-kind="line.kind"
		@click="onSelect"
	>
		<AgentRunLineIcon :kind="line.kind" :animated="live" />
		<N8nText
			v-if="showLabel && line.label"
			size="small"
			color="text-light"
			:class="$style.label"
			data-test-id="agent-run-line-label"
			>{{ line.label }}</N8nText
		>
		<N8nText
			size="small"
			color="text-base"
			:class="[$style.text, { [$style.thinking]: line.kind === 'thinking' && live }]"
			data-test-id="agent-run-line-text"
		>
			<Transition
				mode="out-in"
				:enter-from-class="swap ? $style['swap-enter-from'] : undefined"
				:enter-active-class="swap ? $style['swap-enter-active'] : undefined"
				:leave-active-class="swap ? $style['swap-leave-active'] : undefined"
				:leave-to-class="swap ? $style['swap-leave-to'] : undefined"
				:css="swap"
			>
				<span :key="line.text" :class="[$style.shown, { [$style.caret]: typing }]">{{
					shown
				}}</span>
			</Transition>
		</N8nText>
		<N8nText
			v-if="line.meta"
			size="small"
			color="text-light"
			:class="$style.meta"
			data-test-id="agent-run-line-meta"
			>{{ line.meta }}</N8nText
		>
	</button>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/focus';

.line {
	all: unset;
	box-sizing: border-box;
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	width: 100%;
	min-width: 0;
	min-height: var(--spacing--lg);
	padding: var(--spacing--5xs) var(--spacing--4xs);
	border-radius: var(--radius--2xs);
	cursor: pointer;
	transition:
		opacity var(--duration--snappy) ease,
		background-color var(--duration--snappy) ease;

	&:focus-visible {
		@include focus.focus-ring;
	}
}

@media (hover: hover) and (pointer: fine) {
	.line:hover {
		background: var(--background--hover);
	}
}

.dim {
	opacity: 0.45;
}

.highlight {
	background: var(--background--success);
	// The better side eases in just after its verdict has landed.
	transition:
		opacity var(--duration--snappy) ease,
		background-color var(--duration--base) ease var(--duration--snappy);
}

.dense {
	min-height: var(--spacing--md);
	padding-block: 0;
}

.label {
	flex: none;
	white-space: nowrap;
}

.text {
	flex: 1;
	min-width: 0;
}

.meta {
	flex: none;
	font-variant-numeric: tabular-nums;
	white-space: nowrap;
}

.shown {
	display: block;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.wrap {
	align-items: flex-start;
	padding-block: var(--spacing--4xs);
	line-height: var(--line-height--xl);

	.shown {
		white-space: normal;
		text-wrap: pretty;
	}
}

.clamped .shown {
	display: -webkit-box;
	-webkit-box-orient: vertical;
	-webkit-line-clamp: var(--agent-run-line--clamp);
	line-clamp: var(--agent-run-line--clamp);
}

// Fade swap: out fast, in a little slower, with a small rise.
.swap-leave-active {
	transition:
		opacity calc(var(--duration--snappy) * 0.6) var(--easing--ease-out-quint),
		transform calc(var(--duration--snappy) * 0.6) var(--easing--ease-out-quint);
}

.swap-enter-active {
	transition:
		opacity calc(var(--duration--snappy) * 0.9) var(--easing--ease-out-quint),
		transform calc(var(--duration--snappy) * 0.9) var(--easing--ease-out-quint);
}

.swap-leave-to {
	opacity: 0;
	transform: translateY(calc(-1 * var(--spacing--5xs)));
}

.swap-enter-from {
	opacity: 0;
	transform: translateY(var(--spacing--5xs));
}

// "Thinking…" breathes while the run goes on.
.thinking {
	animation: agent-run-breathe var(--duration--slowest) ease-in-out infinite;
}

.caret::after {
	content: '';
	display: inline-block;
	width: var(--border-width, 1px);
	height: 1em;
	margin-left: var(--spacing--5xs);
	vertical-align: text-bottom;
	background: currentColor;
	animation: agent-run-caret var(--duration--slow) steps(1) infinite;
}

@keyframes agent-run-breathe {
	50% {
		opacity: 0.45;
	}
}

@keyframes agent-run-caret {
	50% {
		opacity: 0;
	}
}

@media (prefers-reduced-motion: reduce) {
	.thinking,
	.caret::after {
		animation: none;
	}

	.swap-leave-to,
	.swap-enter-from {
		transform: none;
	}
}
</style>
