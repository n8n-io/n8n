<script setup lang="ts">
import { N8nSpinner } from '@n8n/design-system';
</script>

<template>
	<div :class="$style.wrapper" data-test-id="node-view-loader">
		<div :class="$style.spinner">
			<N8nSpinner type="brand" size="xxlarge" />
		</div>
	</div>
</template>

<style lang="scss" module>
.wrapper {
	top: 0;
	left: 0;
	width: 100%;
	height: 100%;
	position: absolute;
	display: flex;
	align-items: center;
	justify-content: center;
	background-color: light-dark(var(--color--neutral-50), var(--color--neutral-950));
}

.spinner {
	margin: 0 auto;
}
</style>
