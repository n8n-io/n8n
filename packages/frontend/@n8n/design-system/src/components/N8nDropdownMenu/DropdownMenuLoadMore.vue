<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue';

import N8nSpinner from '../N8nSpinner/Spinner.vue';

defineOptions({ name: 'N8nDropdownMenuLoadMore' });

const props = defineProps<{
	/** Number of loaded items. A change checks again if the end of the list is near. */
	itemCount: number;
	/** A page request is in progress. The row does not emit until it ends, then checks again. */
	loading: boolean;
}>();

const emit = defineEmits<{
	/** Emitted when the end of the list comes near the visible area of the menu. */
	'load-more': [];
}>();

const triggerRef = useTemplateRef<HTMLElement>('trigger');
let observer: IntersectionObserver | undefined;

function handleIntersection(entries: IntersectionObserverEntry[]) {
	if (props.loading) return;
	if (entries.some((entry) => entry.isIntersecting)) emit('load-more');
}

function disconnect() {
	observer?.disconnect();
	observer = undefined;
}

/**
 * A new observer reports the current state at once. This lets the next page load when
 * the end of the list stays visible after a page or a failed request.
 */
function observe() {
	disconnect();
	if (!triggerRef.value || typeof IntersectionObserver === 'undefined') return;
	observer = new IntersectionObserver(handleIntersection);
	observer.observe(triggerRef.value);
}

watch([() => props.itemCount, () => props.loading], observe, { flush: 'post' });
onMounted(observe);
onBeforeUnmount(disconnect);
</script>

<template>
	<div :class="$style.loadMore" aria-hidden="true" data-test-id="dropdown-menu-load-more">
		<span ref="trigger" :class="$style.trigger" />
		<N8nSpinner type="dots" size="small" />
	</div>
</template>

<style module lang="scss">
.loadMore {
	position: relative;
	display: flex;
	align-items: center;
	justify-content: center;
	flex-shrink: 0;
	/** Same as the minimum height of a menu item (floating-item mixin). */
	--load-more--item-height: var(--spacing--xl);
	min-height: var(--load-more--item-height);
	color: var(--text-color--subtle);
}

/**
 * The trigger reaches up over the last two item heights. The scroll container clips it,
 * so the next page starts to load before the user scrolls to the end of the list.
 */
.trigger {
	position: absolute;
	bottom: 0;
	left: 0;
	width: 100%;
	height: calc(100% + 2 * var(--load-more--item-height));
	pointer-events: none;
}
</style>
