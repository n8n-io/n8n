<script setup lang="ts">
import { N8nSwitch2, N8nText } from '@n8n/design-system';
</script>

<template>
	<div :class="$style.field">
		<N8nSwitch2
			:model-value="false"
			size="large"
			disabled
			aria-label="Enforce two-factor authentication"
			aria-describedby="switch-disabled-reason"
		/>
		<N8nText id="switch-disabled-reason" size="small" color="text-light">
			Upgrade to the Enterprise plan to enforce two-factor authentication.
		</N8nText>
	</div>
</template>

<style module>
.field {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--2xs);
}
</style>
