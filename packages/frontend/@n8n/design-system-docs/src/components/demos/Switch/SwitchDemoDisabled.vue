<script setup lang="ts">
import { N8nSwitch2, N8nTooltip } from '@n8n/design-system';
</script>

<template>
	<N8nTooltip content="Upgrade to the Enterprise plan to enforce 2FA." placement="top">
		<N8nSwitch2
			:model-value="false"
			size="large"
			disabled
			aria-label="Enforce two-factor authentication"
		/>
	</N8nTooltip>
</template>
