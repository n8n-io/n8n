<script lang="ts" setup>
import { N8nStatusDot } from '@n8n/design-system';

defineProps<{
	/** True paints enabled. False paints disabled. */
	enabled: boolean;
}>();
</script>

<template>
	<N8nStatusDot :class="$style.dot" :variant="enabled ? 'success' : 'danger'" />
</template>

<style lang="scss" module>
.dot {
	align-self: center;
}
</style>
