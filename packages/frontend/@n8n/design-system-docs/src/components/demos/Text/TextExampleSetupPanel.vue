<script setup lang="ts">
import { ref } from 'vue';
import { N8nSwitch2, N8nText } from '@n8n/design-system';

const showCompleted = ref(true);
</script>

<template>
	<footer :class="$style.footer">
		<N8nText tag="label" size="small" :class="$style.toggleLabel">
			<N8nSwitch2 v-model="showCompleted" size="small" />
			Show completed steps
		</N8nText>
	</footer>
</template>

<style module>
.footer {
	display: flex;
	width: 100%;
	padding-top: var(--spacing--xs);
	border-top: var(--border);
}

.toggleLabel {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	cursor: pointer;
}
</style>
