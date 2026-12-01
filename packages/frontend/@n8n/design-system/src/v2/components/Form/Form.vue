<script setup lang="ts">
import type { FormSlots } from './Form.types';

defineOptions({ name: 'N8nForm' });
defineSlots<FormSlots>();
</script>

<template>
	<div :class="$style.form">
		<slot />
	</div>
</template>

<style lang="css" module>
.form {
	--form--gap: var(--n8n-form--gap, var(--spacing--xl));

	display: flex;
	flex-direction: column;
	gap: var(--form--gap);

	> [data-form-section] + [data-form-section] {
		padding-top: var(--form--gap);
		border-top: var(--border);
	}
}
</style>
