<script setup lang="ts">
import type { XYPosition } from '@/Interface';
import { injectNDVStore } from '@/features/ndv/shared/ndv.store';
import { v4 as uuid } from 'uuid';
import { computed, nextTick, ref, watch } from 'vue';

type Props = {
	type: string;
	disabled?: boolean;
	sticky?: boolean;
	/** A function gets the target element, to calculate the offset when the drag enters it */
	stickyOffset?: XYPosition | ((target: HTMLElement) => XYPosition);
	stickyOrigin?: 'top-left' | 'center';
};

const props = withDefaults(defineProps<Props>(), {
	disabled: false,
	sticky: false,
	stickyOffset: (): XYPosition => [0, 0],
	stickyOrigin: 'top-left',
});

const emit = defineEmits<{
	drop: [value: string, event: MouseEvent];
}>();

const hovering = ref(false);
const targetRef = ref<HTMLElement>();
const id = ref(uuid());

const ndvStore = injectNDVStore();
const isDragging = computed(() => ndvStore.value.isDraggableDragging);
const draggableType = computed(() => ndvStore.value.draggableType);
const draggableDimensions = computed(() => ndvStore.value.draggable.dimensions);
const droppable = computed(
	() => !props.disabled && isDragging.value && draggableType.value === props.type,
);
const activeDrop = computed(() => droppable.value && hovering.value);

watch(activeDrop, async (active) => {
	if (active) {
		// The first move can also start the drag. Wait for v-show to reveal the preview.
		await nextTick();
		if (!activeDrop.value || !targetRef.value) return;

		const stickyPosition = getStickyPosition();
		ndvStore.value.setDraggableTarget({ id: id.value, stickyPosition });
	} else if (ndvStore.value.draggable.activeTarget?.id === id.value) {
		// Only clear active target if it is this one
		ndvStore.value.setDraggableTarget(null);
	}
});

function onMouseEnter() {
	hovering.value = true;
}

function onMouseLeave() {
	hovering.value = false;
}

function onMouseUp(event: MouseEvent) {
	if (activeDrop.value) {
		const data = ndvStore.value.draggableData;
		emit('drop', data, event);
	}
}

function getStickyPosition(): XYPosition | null {
	if (props.disabled || !props.sticky || !hovering.value || !targetRef.value) {
		return null;
	}

	const { left, top, width, height } = targetRef.value.getBoundingClientRect();
	const [offsetX, offsetY] =
		typeof props.stickyOffset === 'function'
			? props.stickyOffset(targetRef.value)
			: props.stickyOffset;

	if (props.stickyOrigin === 'center') {
		return [
			left + offsetX + width / 2 - (draggableDimensions.value?.width ?? 0) / 2,
			top + offsetY + height / 2 - (draggableDimensions.value?.height ?? 0) / 2,
		];
	}

	return [left + offsetX, top + offsetY];
}
</script>

<template>
	<div ref="targetRef" @mouseenter="onMouseEnter" @mouseleave="onMouseLeave" @mouseup="onMouseUp">
		<slot :droppable="droppable" :active-drop="activeDrop"></slot>
	</div>
</template>
