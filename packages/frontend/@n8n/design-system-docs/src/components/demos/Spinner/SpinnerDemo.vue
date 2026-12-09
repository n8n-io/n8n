<script setup lang="ts">
import { N8nSpinner } from '@n8n/design-system';
</script>

<template>
	<div :class="$style.demoSpinner">
		<div :class="$style.demoSpinner__example">
			<N8nSpinner />
			<span>Grid (default)</span>
		</div>
		<div :class="$style.demoSpinner__example">
			<N8nSpinner type="dots" />
			<span>Dots</span>
		</div>
		<div :class="$style.demoSpinner__example">
			<N8nSpinner type="brand" />
			<span>Brand</span>
		</div>
	</div>
</template>

<style module>
.demoSpinner {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--xl);
}

.demoSpinner__example {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
}
</style>
