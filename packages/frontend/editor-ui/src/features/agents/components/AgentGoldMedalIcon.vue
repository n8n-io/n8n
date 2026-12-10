<script setup lang="ts">
/**
 * The medal of a gold case: a disc with two ribbon tails. A filled disc is a gold case. An outlined
 * disc is any other session. It takes the color of the text that surrounds it.
 */
const props = withDefaults(defineProps<{ filled?: boolean }>(), { filled: false });
</script>

<template>
	<svg
		:class="$style.medal"
		viewBox="0 0 16 16"
		fill="none"
		aria-hidden="true"
		data-test-id="agent-gold-medal-icon"
		:data-filled="props.filled"
	>
		<path
			d="M5.5 1.75 6.9 5.2M10.5 1.75 9.1 5.2"
			stroke="currentColor"
			stroke-width="1.5"
			stroke-linecap="round"
		/>
		<circle
			cx="8"
			cy="10.25"
			r="3.5"
			:fill="props.filled ? 'currentColor' : 'none'"
			stroke="currentColor"
			stroke-width="1.5"
		/>
	</svg>
</template>

<style module lang="scss">
.medal {
	flex: none;
	width: 1em;
	height: 1em;
}
</style>
