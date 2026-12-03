<script setup lang="ts">
import { N8nInputLabel, N8nText } from '@n8n/design-system';

defineProps<{ label: string; inputName?: string; required?: boolean; hint?: string }>();
</script>

<template>
	<div :class="$style.field">
		<N8nInputLabel :label="label" :input-name="inputName" :required="required">
			<slot />
		</N8nInputLabel>
		<N8nText v-if="hint" size="small" color="text-light">{{ hint }}</N8nText>
	</div>
</template>

<style module>
.field {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}
</style>
