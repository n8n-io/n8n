<script setup lang="ts">
import { useEventListener, useIntersectionObserver, useResizeObserver } from '@vueuse/core';
import { nextTick, onMounted, ref, useTemplateRef, watch } from 'vue';

import { useI18n } from '../../composables/useI18n';
import N8nIconButton from '../N8nIconButton';
import type {
	ChatScrollAreaEmits,
	ChatScrollAreaExposed,
	ChatScrollAreaProps,
	ChatScrollAreaSlots,
	ScrollAnchorSnapshot,
} from './ChatScrollArea.types';
import {
	AT_BOTTOM_THRESHOLD_PX,
	LOAD_OLDER_ROOT_MARGIN,
	getAnchoredScrollTop,
	isNearBottom,
	isNearTop,
	scrollToBottom,
	takeScrollSnapshot,
} from './ChatScrollArea.utils';
import N8nTooltip from '../N8nTooltip';

defineOptions({ name: 'N8nChatScrollArea' });

const props = withDefaults(defineProps<ChatScrollAreaProps>(), {
	follow: true,
	loadingOlder: false,
});

const emit = defineEmits<ChatScrollAreaEmits>();

defineSlots<ChatScrollAreaSlots>();

const { t } = useI18n();

const viewport = useTemplateRef<HTMLElement>('viewport');
const content = useTemplateRef<HTMLElement>('content');
const topSentinel = useTemplateRef<HTMLElement>('topSentinel');
const bottomSentinel = useTemplateRef<HTMLElement>('bottomSentinel');
const inputOverlay = useTemplateRef<HTMLElement>('inputOverlay');

const isAtBottom = ref(true);
const inputHeight = ref(0);
/** Stays `false` until the first jump to the bottom, so the start position does not load older messages. */
const isReady = ref(false);
let anchorSnapshot: ScrollAnchorSnapshot | undefined;

/**
 * Emits `load-older` when the top is near. Reads `scrollTop` directly,
 * because an observer entry can be from before the last scroll.
 */
function requestOlder() {
	if (!isReady.value || props.loadingOlder || !viewport.value) return;
	if (!isNearTop(viewport.value)) return;
	emit('load-older');
}

function setAtBottom(value: boolean) {
	if (value === isAtBottom.value) return;
	isAtBottom.value = value;
	emit('update:atBottom', value);
}

useIntersectionObserver(bottomSentinel, ([entry]) => setAtBottom(entry?.isIntersecting ?? false), {
	root: viewport,
	rootMargin: `0px 0px ${AT_BOTTOM_THRESHOLD_PX}px 0px`,
});

useIntersectionObserver(
	topSentinel,
	([entry]) => {
		if (!entry?.isIntersecting) return;
		requestOlder();
	},
	{ root: viewport, rootMargin: LOAD_OLDER_ROOT_MARGIN },
);

useEventListener(
	viewport,
	'scrollend',
	function reconcileAtBottomAfterScrollInterrupt() {
		if (!viewport.value) return;
		setAtBottom(isNearBottom(viewport.value));
	},
	{ passive: true },
);

/** Keeps the bottom in view when content grows and the user is at the bottom. */
useResizeObserver(content, () => {
	if (!viewport.value || !props.follow || !isAtBottom.value) return;
	scrollToBottom(viewport.value);
});

useResizeObserver(inputOverlay, ([entry]) => {
	inputHeight.value = entry?.borderBoxSize?.[0]?.blockSize ?? entry?.contentRect.height ?? 0;
});

watch(
	() => props.loadingOlder,
	async (loading, wasLoading) => {
		if (!viewport.value || !content.value) return;
		if (loading) {
			anchorSnapshot = takeScrollSnapshot(viewport.value, content.value);
			return;
		}
		if (!wasLoading) return;
		await nextTick();
		if (anchorSnapshot && viewport.value) {
			viewport.value.scrollTop = getAnchoredScrollTop(anchorSnapshot, viewport.value);
		}
		anchorSnapshot = undefined;
		/** A page that does not fill the view leaves the top visible, and the observer does not fire again. */
		requestOlder();
	},
);

/** Scrolls to the bottom. Following starts again when the bottom is visible. */
function onScrollToBottom(behavior: ScrollBehavior = 'smooth') {
	if (!viewport.value) return;
	scrollToBottom(viewport.value, behavior);
	/** Follows content that is added in the same tick. The observer confirms the state later. */
	setAtBottom(true);
}

const exposed: ChatScrollAreaExposed = { scrollToBottom: () => onScrollToBottom('auto') };
defineExpose(exposed);

/**
 * Measures the input before the first jump, so the spacer has its final
 * height and the last message is not hidden under the input.
 */
onMounted(async () => {
	if (inputOverlay.value) inputHeight.value = inputOverlay.value.offsetHeight;
	await nextTick();
	if (viewport.value) scrollToBottom(viewport.value);
	isReady.value = true;
	/** A thread too short to scroll keeps the top visible, so it loads older messages here. */
	requestOlder();
});
</script>

<template>
	<div
		:class="$style.chatScrollArea"
		:style="{ '--chat--input--height': `${inputHeight}px` }"
		data-test-id="chat-scroll-area"
	>
		<div
			ref="viewport"
			:class="$style.viewport"
			tabindex="0"
			role="region"
			:aria-label="t('chatScrollArea.messages')"
			data-test-id="chat-scroll-area-viewport"
		>
			<div ref="topSentinel" :class="$style.sentinel" aria-hidden="true" />
			<div ref="content" :class="$style.content">
				<slot />
			</div>
			<div :class="$style.spacer" aria-hidden="true" />
			<div ref="bottomSentinel" :class="$style.sentinel" aria-hidden="true" />
		</div>
		<div ref="inputOverlay" :class="$style.inputOverlay">
			<Transition
				:enter-active-class="$style.scrollDownButtonEnter"
				:leave-active-class="$style.scrollDownButtonLeave"
			>
				<div v-if="!isAtBottom" :class="$style.scrollDown">
					<N8nTooltip :content="t('chatScrollArea.scrollToBottom')">
						<N8nIconButton
							icon="arrow-down"
							variant="solid"
							:class="$style.scrollDownButton"
							:aria-label="t('chatScrollArea.scrollToBottom')"
							data-test-id="chat-scroll-area-scroll-down"
							@click="onScrollToBottom('smooth')"
						/>
					</N8nTooltip>
				</div>
			</Transition>
			<slot name="input" />
		</div>
	</div>
</template>

<style lang="scss" module>
@use '../../css/mixins/focus';
@use '../../css/mixins/mixins';
@use '../../css/mixins/motion';

.chatScrollArea {
	position: relative;
	height: 100%;
	width: 100%;
	overflow: hidden;
}

.viewport {
	display: flex;
	flex-direction: column;
	height: 100%;
	width: 100%;
	overflow-y: auto;
	overflow-anchor: none;
	outline: none;
	// A thin thumb only, with no track background or borders.
	@include mixins.scroll-bar;
	// The default thumb is too faint on the light chat background. In dark mode this
	// token is about as light as the default thumb.
	scrollbar-color: var(--border-color--stronger) transparent;

	&::-webkit-scrollbar-thumb {
		background-color: var(--border-color--stronger);
	}

	&:focus-visible {
		@include focus.focus-ring;
		outline-offset: calc(-1 * var(--focus--border-width));
	}
	/**
	 * Fades content just above the input.
	 * The `scroll-mask` mixin only fades at the edge, so the offset needs a custom mask.
	 * A host sets `--n8n-chat-scroll-area--fade-end`, a distance from the bottom, to let
	 * the messages show behind floating controls at the top of the input slot.
	 */
	--chat--fade--end: calc(
		100% - var(--n8n-chat-scroll-area--fade-end, var(--chat--input--height, 0px))
	);
	mask-image: linear-gradient(
		to bottom,
		black 0,
		black calc(var(--chat--fade--end) - var(--spacing--xl)),
		transparent var(--chat--fade--end)
	);
}

/* Fills the free height, so slot content with `height: 100%` (an empty state) can center. */
.content {
	flex-grow: 1;
}

/* `flex-shrink: 0` keeps the sentinels and the spacer at full height when the content overflows. */
.sentinel {
	flex-shrink: 0;
	height: 1px;
	overflow-anchor: auto;
}

.spacer {
	flex-shrink: 0;
	height: var(--chat--input--height, 0);
}

.inputOverlay {
	position: absolute;
	right: 0;
	bottom: 0;
	left: 0;
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--xs);
	pointer-events: none;

	> * {
		pointer-events: auto;
	}
}

/**
 * Sits above the overlay, so it does not change the measured input height.
 * Centered with auto margins because the motion keyframes own `transform`.
 */
.scrollDown {
	position: absolute;
	left: var(--n8n-chat-scroll-area--x-offset--start, 0);
	right: var(--n8n-chat-scroll-area--x-offset--end, 0);
	bottom: var(--n8n-chat-scroll-area--y-offset, 100%);
	width: fit-content;
	margin: 0 auto var(--spacing--xs);

	.scrollDownButton {
		box-shadow: var(--shadow--xs);
	}
}

.scrollDownButtonEnter {
	@include motion.fade-in-up;
}

.scrollDownButtonLeave {
	@include motion.fade-out-down;
}
</style>
