<script setup lang="ts">
import { useResizeObserver } from '@vueuse/core';
import { ref } from 'vue';

const wrapper = ref<HTMLElement>();
const content = ref<HTMLElement>();

// A height transition cannot start from `auto`. The wrapper lets the layout resolve `auto` first,
// so the target already respects the space of the dialog, then it animates from the old height.
useResizeObserver(content, () => {
	const el = wrapper.value;
	if (!el) return;

	const from = el.getBoundingClientRect().height;
	el.style.transition = 'none';
	el.style.height = 'auto';
	const to = el.getBoundingClientRect().height;
	el.style.height = `${from}px`;
	void el.offsetHeight;
	el.style.transition = '';
	el.style.height = `${to}px`;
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
