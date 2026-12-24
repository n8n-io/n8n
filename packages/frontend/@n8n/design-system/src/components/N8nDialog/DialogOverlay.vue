<script setup lang="ts">
import { DialogOverlay } from 'reka-ui';
import { computed } from 'vue';

export interface DialogOverlayProps {
	/**
	 * Force mount for animation control
	 */
	forceMount?: boolean;
	/**
	 * Render above another open dialog
	 */
	stacked?: boolean;
	/**
	 * Always render the overlay. Reka renders it only for a modal dialog, so a non-modal
	 * dialog sets this and renders the overlay while it is open
	 */
	visible?: boolean;
	/**
	 * Stacking order of the overlay. Overrides the default dialog layer
	 */
	zIndex?: number;
}

const props = defineProps<DialogOverlayProps>();

const style = computed(() => (props.zIndex === undefined ? undefined : { zIndex: props.zIndex }));
</script>

<template>
	<div
		v-if="visible"
		data-dialog-overlay
		data-state="open"
		:class="[$style.overlay, stacked && $style.stacked]"
		:style="style"
	/>
	<DialogOverlay
		v-else
		data-dialog-overlay
		:force-mount="forceMount"
		:class="[$style.overlay, stacked && $style.stacked]"
		:style="style"
	/>
</template>

<style module lang="scss">
@use '../../css/mixins/motion';

@keyframes overlayFadeIn {
	from {
		opacity: 0;
	}
	to {
		opacity: 1;
	}
}

@keyframes overlayFadeOut {
	from {
		opacity: 1;
	}
	to {
		opacity: 0;
	}
}

.overlay {
	position: fixed;
	inset: 0;
	background-color: light-dark(var(--color--black-alpha-300), var(--color--black-alpha-600));
	backdrop-filter: blur(8px);
	z-index: 1949; // See APP_Z_INDEXES in useStyles.ts
}

.stacked {
	z-index: 1951;
}

.overlay[data-state='open'] {
	animation: overlayFadeIn var(--animation--duration--snappy) ease;

	@include motion.reduced-motion;
}

.overlay[data-state='closed'] {
	animation: overlayFadeOut var(--animation--duration--snappy) ease;

	@include motion.reduced-motion;
}
</style>
