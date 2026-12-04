<script setup lang="ts">
import { ref } from 'vue';
import { N8nRadioGroup, N8nRadioGroupItem } from '@n8n/design-system';

const horizontal = ref('json');
const vertical = ref('json');
</script>

<template>
	<div :class="$style.stack">
		<N8nRadioGroup
			v-model="horizontal"
			orientation="horizontal"
			aria-label="Output format, horizontal"
		>
			<N8nRadioGroupItem id="radio-orientation-h-json" value="json" label="JSON" />
			<N8nRadioGroupItem id="radio-orientation-h-csv" value="csv" label="CSV" />
			<N8nRadioGroupItem id="radio-orientation-h-xml" value="xml" label="XML" />
		</N8nRadioGroup>
		<N8nRadioGroup v-model="vertical" orientation="vertical" aria-label="Output format, vertical">
			<N8nRadioGroupItem id="radio-orientation-v-json" value="json" label="JSON" />
			<N8nRadioGroupItem id="radio-orientation-v-csv" value="csv" label="CSV" />
			<N8nRadioGroupItem id="radio-orientation-v-xml" value="xml" label="XML" />
		</N8nRadioGroup>
	</div>
</template>

<style module lang="scss">
.stack {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
}
</style>
