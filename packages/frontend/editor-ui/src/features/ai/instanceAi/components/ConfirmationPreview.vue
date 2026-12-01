<template>
	<div :class="$style.preview">
		<slot />
	</div>
</template>

<style lang="scss" module>
.preview {
	font-family: monospace;
	font-size: var(--font-size--sm);
	color: var(--text-color--subtle);
	word-break: break-all;
	padding: var(--spacing--2xs) 0;
	border-radius: var(--radius);
}
</style>
