<script setup lang="ts">
import { DialogRoot, DialogPortal } from 'reka-ui';
import { computed } from 'vue';

import N8nDialogContent from './DialogContent.vue';
import N8nDialogHeader from './DialogHeader.vue';
import N8nDialogOverlay from './DialogOverlay.vue';
import N8nDialogTitle from './DialogTitle.vue';
import type { DialogSize } from './Dialog.types';

export interface DialogProps {
	/**
	 * Controlled open state of the dialog
	 */
	open?: boolean;
	/**
	 * The open state of the dialog when it is initially rendered.
	 * Use when you do not need to control its open state.
	 */
	defaultOpen?: boolean;
	/**
	 * Whether the dialog is modal (blocks interaction with the rest of the page)
	 * @default true
	 */
	modal?: boolean;
	/**
	 * Dialog width preset
	 * @default 'medium'
	 */
	size?: DialogSize;
	/**
	 * Force mount for animation control
	 */
	forceMount?: boolean;
	/**
	 * Trap focus within dialog
	 * @default true
	 */
	trapFocus?: boolean;
	/**
	 * Prevent clicks outside dialog
	 * @default true
	 */
	disableOutsidePointerEvents?: boolean;
	/**
	 * Close the dialog when the user clicks outside it.
	 * Escape and the close button still close the dialog.
	 * @default true
	 */
	closeOnOverlayClick?: boolean;
	/**
	 * Close the dialog when the user presses Escape.
	 * An overlay click and the close button still close the dialog.
	 * @default true
	 */
	closeOnEscape?: boolean;
	/**
	 * Show the close button on the title row. The button is the last stop in the tab order.
	 * @default true
	 */
	showCloseButton?: boolean;
	/**
	 * Accessible label for the dialog (used when DialogTitle is not provided)
	 */
	ariaLabel?: string;
	/**
	 * Accessible description for the dialog (used when DialogDescription is not provided)
	 */
	ariaDescription?: string;
	/**
	 * Shorthand for rendering a dialog header with a title.
	 * Alternative to using N8nDialogHeader and N8nDialogTitle as children.
	 */
	header?: string;
	/**
	 * Render above another open dialog
	 */
	stacked?: boolean;
	/**
	 * Custom class for the dialog container
	 */
	containerClass?: string;
	/**
	 * Stacking order of the dialog. The overlay renders one level below it.
	 * Use it for a dialog that must render below a layer that it opens.
	 */
	zIndex?: number;
}

export interface DialogEmits {
	escapeKeyDown: [event: KeyboardEvent];
	interactOutside: [event: Event];
	openAutoFocus: [event: Event];
	closeAutoFocus: [event: Event];
	'update:open': [value: boolean];
}

const props = withDefaults(defineProps<DialogProps>(), {
	modal: true,
	size: 'medium',
	trapFocus: true,
	disableOutsidePointerEvents: true,
	closeOnOverlayClick: true,
	closeOnEscape: true,
	showCloseButton: true,
	stacked: false,
});
const emit = defineEmits<DialogEmits>();

defineOptions({ inheritAttrs: false });

const handleOpenChange = (value: boolean) => {
	emit('update:open', value);
};

const contentStyle = computed(() =>
	props.zIndex === undefined ? undefined : { zIndex: props.zIndex },
);
const overlayZIndex = computed(() => (props.zIndex === undefined ? undefined : props.zIndex - 1));
</script>

<template>
	<DialogRoot
		:open="open"
		:default-open="defaultOpen"
		:modal="modal"
		@update:open="handleOpenChange"
	>
		<DialogPortal>
			<N8nDialogOverlay :stacked="stacked" :z-index="overlayZIndex" />
			<N8nDialogContent
				v-bind="$attrs"
				:size="size"
				:force-mount="forceMount"
				:trap-focus="trapFocus"
				:disable-outside-pointer-events="disableOutsidePointerEvents"
				:close-on-overlay-click="closeOnOverlayClick"
				:close-on-escape="closeOnEscape"
				:show-close-button="showCloseButton"
				:aria-label="ariaLabel"
				:aria-description="ariaDescription"
				:stacked="stacked"
				:class="containerClass"
				:style="contentStyle"
				@escape-key-down="emit('escapeKeyDown', $event)"
				@interact-outside="emit('interactOutside', $event)"
				@open-auto-focus="emit('openAutoFocus', $event)"
				@close-auto-focus="emit('closeAutoFocus', $event)"
			>
				<N8nDialogHeader v-if="header">
					<N8nDialogTitle>{{ header }}</N8nDialogTitle>
				</N8nDialogHeader>
				<slot />
			</N8nDialogContent>
		</DialogPortal>
	</DialogRoot>
</template>
