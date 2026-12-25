<script setup lang="ts">
/** Layout-only wrapper. Joins buttons into one control. Children keep their own variant and size. **/
defineSlots<{ default?: () => unknown }>();
</script>

<template>
	<div role="group" :class="$style.group">
		<slot />
	</div>
</template>

<style lang="scss" module>
.group {
	position: relative;
	isolation: isolate;
	display: inline-flex;
	width: max-content;

	> *,
	> * > :is(button, a) {
		position: relative;
	}

	/** Each button has its own drop shadow. At the seams, the shadow of one button shows over its neighbour as a second line. **/
	> :is(button, a):not(:only-child),
	> *:not(:only-child) > :is(button, a) {
		--button--shadow: 0 0 0 0 transparent !important;
		--button--shadow--hover: 0 0 0 0 transparent !important;
		--button--shadow--active: 0 0 0 0 transparent !important;
	}

	> *:focus-visible,
	> *:has(:focus-visible) {
		z-index: 2;
	}

	/** Direct button, or button one level inside a wrapper (dropdown, tooltip) **/
	> *:not(:first-child),
	> *:not(:first-child) > :is(button, a) {
		border-start-start-radius: 0 !important;
		border-end-start-radius: 0 !important;
	}

	> *:not(:last-child),
	> *:not(:last-child) > :is(button, a) {
		border-start-end-radius: 0 !important;
		border-end-end-radius: 0 !important;
	}

	> * + * {
		margin-inline-start: -1px;
	}

	/** Divider on the shared seam, so that items without a visible border are also separated.
	 * It is drawn on the button (also inside a wrapper), so that the button variant can set its color. **/
	> * + :is(button, a),
	> * + * > :is(button, a),
	> * + :not(:is(button, a), :has(> :is(button, a))) {
		&::before {
			content: '';
			position: absolute;
			inset-block: 0;
			inset-inline-start: 0;
			z-index: 1;
			width: 1px;
			background-color: var(
				--button-group--divider-color,
				var(--button--divider-color, var(--border-color))
			);
			pointer-events: none;
		}
	}
}
</style>
