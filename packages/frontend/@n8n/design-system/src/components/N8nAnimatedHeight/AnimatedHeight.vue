<script setup lang="ts">
import { useResizeObserver, useTimeoutFn } from '@vueuse/core';
import { ref } from 'vue';

/**
 * Animates its own height when the content changes size, for example when a panel switches tabs.
 * The height follows the space of the parent. In a flex column, a long content shrinks the wrapper
 * and scrolls inside it. Override `--animation--height-transition--duration` and
 * `--animation--height-transition--easing` to change the motion.
 */
defineSlots<{
	/** The content whose size changes. */
	default?: () => unknown;
}>();

const wrapper = ref<HTMLElement>();
const content = ref<HTMLElement>();

// A scrollbar would flash while the wrapper is still shorter than its content, so it hides while
// the height changes. A timer ends this, because `transitionend` does not fire for a skipped
// transition.
let isAnimating = false;
const scrollbarDelay = ref(0);
const { start: showScrollbar } = useTimeoutFn(
	() => {
		isAnimating = false;
		if (wrapper.value) wrapper.value.style.overflowY = '';
		// The space of the parent can change while the height animates, and that change waits.
		measureAgain();
	},
	scrollbarDelay,
	{ immediate: false },
);

// The layout height. `getBoundingClientRect` also scales with the transform of an ancestor, such
// as the opening animation of a dialog.
const layoutHeight = (el: HTMLElement) => parseFloat(getComputedStyle(el).height);

/** The height that the layout gives to the wrapper when it has no fixed height. */
function autoHeight(el: HTMLElement) {
	el.style.transition = 'none';
	el.style.height = 'auto';
	return layoutHeight(el);
}

// A height transition cannot start from `auto`. The wrapper lets the layout resolve `auto` first,
// so the target already respects the space of the parent, then it animates from the old height.
useResizeObserver(content, () => {
	const el = wrapper.value;
	if (!el) return;

	const from = layoutHeight(el);
	const to = autoHeight(el);
	el.style.height = `${from}px`;
	void el.offsetHeight;
	el.style.transition = '';
	el.style.height = `${to}px`;

	const duration = parseFloat(getComputedStyle(el).transitionDuration) * 1000;
	if (Math.abs(from - to) < 1 || !(duration > 0)) return;
	el.style.overflowY = 'hidden';
	isAnimating = true;
	scrollbarDelay.value = duration + 50;
	showScrollbar();
});

/** Sets the fixed height to the height that the layout gives to the wrapper now, without a transition. */
function measureAgain() {
	const el = wrapper.value;
	if (!el) return;
	el.style.height = `${autoHeight(el)}px`;
	void el.offsetHeight;
	el.style.transition = '';
}

// The fixed height does not follow the space of the parent, so it is measured again when this space
// changes. The animation of the wrapper also changes the parent, and measuring again would stop it.
useResizeObserver(
	() => wrapper.value?.parentElement,
	() => {
		if (!isAnimating) measureAgain();
	},
);
</script>

<template>
	<div ref="wrapper" :class="$style.wrapper">
		<div ref="content" :class="$style.content">
			<slot />
		</div>
	</div>
</template>

<style lang="scss" module>
@use '../../css/mixins/motion.scss';

.wrapper {
	@include motion.height-transition;
	// It must not grow, or a parent keeps the old height when the content shrinks.
	flex: 0 1 auto;
	min-height: 0;
	overflow-y: auto;
	// The scrollbar hides during the transition. Without a reserved gutter, the width of the content
	// changes when it returns, and text wraps again.
	scrollbar-gutter: stable;
}

// `flow-root` keeps the margins of the children inside the measured height.
.content {
	display: flow-root;
}
</style>
