<script setup lang="ts">
import { DialogContent, DialogTitle, DialogDescription } from 'reka-ui';
import { computed, provide, useCssModule } from 'vue';

import N8nVisuallyHidden from '../N8nVisuallyHidden';
import type { DialogSize } from './Dialog.types';
import N8nDialogClose from './DialogClose.vue';
import { dialogCloseButtonKey } from './dialogContext';

export interface DialogContentProps {
	/**
	 * Dialog width preset
	 * @default 'base'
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
	 * Render above another open dialog
	 */
	stacked?: boolean;
}

export interface DialogContentEmits {
	escapeKeyDown: [event: KeyboardEvent];
	interactOutside: [event: Event];
	openAutoFocus: [event: Event];
	closeAutoFocus: [event: Event];
}

const props = withDefaults(defineProps<DialogContentProps>(), {
	size: 'medium',
	trapFocus: true,
	disableOutsidePointerEvents: true,
	closeOnOverlayClick: true,
	closeOnEscape: true,
	showCloseButton: true,
});

const emit = defineEmits<DialogContentEmits>();

const $style = useCssModule();

const sizeClasses: Record<DialogSize, string> = {
	small: $style.small,
	medium: $style.medium,
	large: $style.large,
	xlarge: $style.xlarge,
	'2xlarge': $style['2xlarge'],
	'3xlarge': $style['3xlarge'],
	'4xlarge': $style['4xlarge'],
	fit: $style.fit,
	full: $style.full,
	cover: $style.cover,
};

const sizeClass = computed(() => sizeClasses[props.size]);

provide(dialogCloseButtonKey, {
	show: computed(() => props.showCloseButton),
});

/** ARIA Fallbacks: These are visually hidden but accessible to screen readers **/
const needsFallbackTitle = computed(() => !!props.ariaLabel);
const needsFallbackDescription = computed(() => !!props.ariaDescription);

/**
 * Portaled UI that belongs to a control inside the dialog.
 * It is mounted outside the dialog, so a click on it looks like an outside click.
 *
 * Element Plus dropdowns teleport to the body. Reka UI menus teleport to the body
 * inside `[data-reka-popper-content-wrapper]`. CodeMirror suggestion tooltips
 * mount in `#cm-tooltip-container`. Toasts mount on the body too. Closing a
 * toast must not close the dialog.
 *
 * TODO: Drop the Element Plus selectors once those components use Reka UI.
 */
const PORTALED_INTERACTIVE_SELECTOR =
	'.el-popper, .el-select-dropdown, .el-overlay, .el-notification, .cm-tooltip, [data-reka-popper-content-wrapper]';

function handleInteractOutside(e: Event) {
	const target = e.target instanceof Element ? e.target : null;
	if (target?.closest(PORTALED_INTERACTIVE_SELECTOR)) {
		e.preventDefault();
	}
	if (!props.closeOnOverlayClick) {
		e.preventDefault();
	}
	emit('interactOutside', e);
}

function handleEscapeKeyDown(event: KeyboardEvent) {
	// Escape inside a message box mounted in this dialog closes only the message box.
	if (event.target instanceof Element && event.target.closest('.el-message-box')) {
		event.preventDefault();
		return;
	}
	if (!props.closeOnEscape) {
		event.preventDefault();
	}
	emit('escapeKeyDown', event);
}
</script>

<template>
	<DialogContent
		:force-mount="forceMount"
		:trap-focus="trapFocus"
		:disable-outside-pointer-events="disableOutsidePointerEvents"
		data-n8n-dialog-content
		:class="[$style.content, sizeClass, stacked && $style.stacked]"
		@escape-key-down="handleEscapeKeyDown"
		@interact-outside="handleInteractOutside"
		@open-auto-focus="emit('openAutoFocus', $event)"
		@close-auto-focus="emit('closeAutoFocus', $event)"
	>
		<!-- Fallback accessible title for screen readers when DialogTitle is not provided -->
		<N8nVisuallyHidden v-if="needsFallbackTitle" as-child>
			<DialogTitle>{{ ariaLabel }}</DialogTitle>
		</N8nVisuallyHidden>

		<!-- Fallback accessible description for screen readers when DialogDescription is not provided -->
		<N8nVisuallyHidden v-if="needsFallbackDescription" as-child>
			<DialogDescription>{{ ariaDescription }}</DialogDescription>
		</N8nVisuallyHidden>

		<slot />

		<N8nDialogClose v-if="showCloseButton" :class="$style.dismiss" />
	</DialogContent>
</template>

<style module lang="scss">
@use '../../css/mixins/motion';

@keyframes dialogFadeIn {
	from {
		opacity: 0;
		transform: translate(-50%, calc(-50% + var(--spacing--2xs))) scale(0.98);
	}
	to {
		opacity: 1;
		transform: translate(-50%, -50%);
	}
}

@keyframes dialogFadeOut {
	from {
		opacity: 1;
		transform: translate(-50%, -50%);
	}
	to {
		opacity: 0;
		transform: translate(-50%, calc(-50% + var(--spacing--2xs))) scale(0.98);
	}
}

.content {
	/* Include the focus outline so a focused control stays inside the dialog edge. */
	--n8n-dialog-region--padding: calc(
		var(--n8n-dialog-content--padding, var(--spacing--md)) + var(--focus--border-width)
	);
	--n8n-dialog-close--size: var(--spacing--lg);
	--n8n-dialog-title--line: calc(var(--font-size--lg) * var(--line-height--xl));
	--n8n-dialog-close--inset-block-start: calc(
		var(--n8n-dialog-region--padding) +
			(var(--n8n-dialog-title--line) - var(--n8n-dialog-close--size)) / 2
	);
	--n8n-dialog-close--inset-inline-end: var(--n8n-dialog-region--padding);

	&:not(:has([data-slot='dialog-header'])) [data-slot='dialog-body'] {
		padding-block-start: var(
			--n8n-dialog-body--padding-block-start,
			var(--n8n-dialog-region--padding)
		);
		margin-block-start: 0;
	}

	&:not(:has([data-slot='dialog-header'])):has(.dismiss) [data-slot='dialog-body'] {
		padding-block-start: var(
			--n8n-dialog-body--padding-block-start,
			calc(var(--n8n-dialog-close--size) + var(--spacing--xs))
		);
	}

	&:has([data-slot='dialog-footer']) [data-slot='dialog-body'] {
		padding-block-end: var(--n8n-dialog-body--padding-block-end, var(--focus--border-width));
		margin-block-end: calc(var(--focus--border-width) * -1);
	}

	&:not(:has([data-slot='dialog-header'])) .dismiss {
		top: var(--spacing--sm);
		inset-inline-end: var(--spacing--sm);
	}

	&:has([data-slot='dialog-header']) .dismiss {
		top: var(--n8n-dialog-close--inset-block-start);
		inset-inline-end: var(--n8n-dialog-close--inset-inline-end);
	}

	position: fixed;
	top: 50%;
	left: 50%;
	transform: translate(-50%, -50%);
	width: 100%;
	display: flex;
	flex-direction: column;
	max-height: calc(100dvh - var(--spacing--lg));

	border-radius: var(--radius--lg);
	background-color: light-dark(var(--background--surface), var(--background--subtle));
	outline: 1px solid var(--border-color);
	box-shadow:
		0 0 0 0.5px light-dark(transparent, var(--color--black-alpha-500)),
		0 8px 8px light-dark(var(--color--black-alpha-100), var(--color--black-alpha-300)),
		0 32px 32px light-dark(var(--color--black-alpha-100), var(--color--black-alpha-200)),
		0 64px 64px light-dark(rgba(0, 0, 0, 0.06), var(--color--black-alpha-100));
	z-index: 1950; // See APP_Z_INDEXES in useStyles.ts
	max-width: var(--dialog--max-width);

	&:focus {
		outline: none;
	}
}

.dismiss {
	position: absolute;
	z-index: 1;
}

.stacked {
	z-index: 1952; // Higher than default .content z-index to ensure the dialog is always on top.
}

.content[data-state='open'] {
	animation: dialogFadeIn var(--animation--duration--snappy) ease-out;

	@include motion.reduced-motion;
}

.content[data-state='closed'] {
	animation: dialogFadeOut var(--animation--duration--snappy) ease-out;

	@include motion.reduced-motion;
}

.small {
	--dialog--max-width: calc(100dvw - var(--spacing--lg));

	@media (min-width: 640px) {
		--dialog--max-width: 360px;
	}
}

.medium {
	--dialog--max-width: calc(100dvw - var(--spacing--lg));

	@media (min-width: 640px) {
		--dialog--max-width: 480px;
	}
}

.large {
	--dialog--max-width: calc(100dvw - var(--spacing--lg));

	@media (min-width: 640px) {
		--dialog--max-width: 564px;
	}
}

.xlarge {
	--dialog--max-width: calc(100dvw - var(--spacing--lg));

	@media (min-width: 640px) {
		--dialog--max-width: 640px;
	}
}

.\32xlarge {
	--dialog--max-width: calc(100dvw - var(--spacing--lg));

	@media (min-width: 640px) {
		--dialog--max-width: 780px;
	}
}

.\33xlarge {
	--dialog--max-width: calc(100dvw - var(--spacing--lg));

	@media (min-width: 640px) {
		--dialog--max-width: 920px;
	}
}

.\34xlarge {
	--dialog--max-width: calc(100dvw - var(--spacing--lg));

	@media (min-width: 640px) {
		--dialog--max-width: 1060px;
	}
}

.fit {
	--dialog--max-width: calc(100dvw - var(--spacing--lg));
	width: fit-content;
}

.full {
	--dialog--max-width: calc(100dvw - var(--spacing--lg));
}

.cover {
	width: 100%;
	height: 100%;
	max-width: calc(100dvw - var(--spacing--lg));
	max-height: calc(100dvh - var(--spacing--lg));

	[data-slot='dialog-body'] {
		flex: 1 1 auto;
		overflow: auto;
	}
}
</style>

<style lang="scss">
/* A modal dialog sets pointer-events: none on the body.
   Portaled content outside the dialog must opt back in, or a click passes through it.
   That closes a menu or a CodeMirror suggestion list without applying the selected value,
   and the list cannot scroll. */
.el-popper,
.el-notification,
.cm-tooltip,
[data-reka-popper-content-wrapper] {
	pointer-events: auto;
}

/* Message boxes mount inside the open dialog to stay in its focus trap.
   The dialog transform makes it the containing block for the fixed overlay,
   so inherit the dialog border radius to keep the backdrop corners rounded. */
[data-n8n-dialog-content] > .el-overlay {
	border-radius: inherit;
}
</style>
