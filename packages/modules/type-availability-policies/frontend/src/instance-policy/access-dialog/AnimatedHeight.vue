<script setup lang="ts">
import { useEventListener, useResizeObserver, useTimeoutFn } from '@vueuse/core';
import { ref } from 'vue';

const wrapper = ref<HTMLElement>();
const content = ref<HTMLElement>();

// A scrollbar would flash while the panel is still shorter than its content, so it hides while the
// height changes. A timer ends this, because `transitionend` does not fire for a skipped transition.
const { start: showScrollbarAfter } = useTimeoutFn(
	() => {
		if (wrapper.value) wrapper.value.style.overflowY = '';
	},
	0,
	{ immediate: false },
);

/** The height that the layout gives to the wrapper when it has no fixed height. */
function autoHeight(el: HTMLElement) {
	el.style.transition = 'none';
	el.style.height = 'auto';
	return el.getBoundingClientRect().height;
}

// A height transition cannot start from `auto`. The wrapper lets the layout resolve `auto` first,
// so the target already respects the space of the dialog, then it animates from the old height.
useResizeObserver(content, () => {
	const el = wrapper.value;
	if (!el) return;

	const from = el.getBoundingClientRect().height;
	const to = autoHeight(el);
	el.style.height = `${from}px`;
	void el.offsetHeight;
	el.style.transition = '';
	el.style.height = `${to}px`;

	const duration = parseFloat(getComputedStyle(el).transitionDuration) * 1000;
	if (Math.abs(from - to) < 1 || !(duration > 0)) return;
	el.style.overflowY = 'hidden';
	showScrollbarAfter(duration + 50);
});

// The fixed height does not follow the space of the dialog, so it is measured again after a resize.
useEventListener('resize', () => {
	const el = wrapper.value;
	if (!el) return;
	el.style.height = `${autoHeight(el)}px`;
	void el.offsetHeight;
	el.style.transition = '';
});
</script>

<template>
	<div ref="wrapper" :class="$style.wrapper">
		<div ref="content" :class="$style.content">
			<slot />
		</div>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/motion' as motion;

.wrapper {
	@include motion.height-transition;
	// It must not grow, or the dialog keeps the old height when the content shrinks.
	flex: 0 1 auto;
	min-height: 0;
	overflow-y: auto;
}

// `flow-root` keeps the margins of the children inside the measured height.
.content {
	display: flow-root;
}
</style>
