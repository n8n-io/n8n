<script setup lang="ts">
import { ref } from 'vue';
import { N8nIconPicker, N8nInput, type IconOrEmoji } from '@n8n/design-system';

const icon = ref<IconOrEmoji>({ type: 'icon', value: 'briefcase' });
const name = ref('Marketing');
</script>

<template>
	<div :class="$style.row">
		<N8nIconPicker v-model="icon" button-tooltip="Select a project icon" />
		<N8nInput
			v-model="name"
			placeholder="Project name"
			aria-label="Project name"
			:class="$style.input"
		/>
	</div>
</template>

<style module lang="scss">
.row {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	width: 100%;
	max-width: 360px;
}

.input {
	flex: 1;
}
</style>
