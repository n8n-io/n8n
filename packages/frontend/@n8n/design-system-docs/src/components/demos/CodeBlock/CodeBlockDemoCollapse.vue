<script setup lang="ts">
import { N8nCodeBlock } from '@n8n/design-system';

const code = Array.from({ length: 24 }, function toLine(_, index) {
	return `const step${index + 1} = await runNode("node-${index + 1}");`;
}).join('\n');
</script>

<template>
	<N8nCodeBlock
		:code="code"
		language="typescript"
		:max-height="160"
		aria-label="Long code example"
		:class="$style.block"
	/>
</template>

<style module lang="scss">
.block {
	width: 100%;
	background-color: var(--background--surface);
}
</style>
