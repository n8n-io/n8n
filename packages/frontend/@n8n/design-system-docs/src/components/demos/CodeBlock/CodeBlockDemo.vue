<script setup lang="ts">
import { N8nCodeBlock } from '@n8n/design-system';

const code = `const workflow = {
  name: "Example workflow",
  active: true,
};`;
</script>

<template>
	<N8nCodeBlock
		:code="code"
		language="typescript"
		aria-label="Example TypeScript code"
		:class="$style.block"
	/>
</template>

<style module lang="scss">
.block {
	width: 100%;
	background-color: var(--background--surface);
}
</style>
