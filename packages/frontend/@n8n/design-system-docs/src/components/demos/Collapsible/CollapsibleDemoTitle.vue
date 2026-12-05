<script setup lang="ts">
import { ref } from 'vue';
import { N8nBadge, N8nCollapsiblePanel, N8nText } from '@n8n/design-system';

const open = ref(false);
</script>

<template>
	<div :class="$style.wrapper">
		<N8nCollapsiblePanel v-model="open">
			<template #title>
				<span :class="$style.title">
					Test run 4
					<N8nBadge variant="success" size="small">Passed</N8nBadge>
				</span>
			</template>
			<div>
				<N8nText size="small" color="text-light">12 of 12 test cases passed.</N8nText>
			</div>
		</N8nCollapsiblePanel>
	</div>
</template>

<style module lang="scss">
.wrapper {
	width: 100%;
	max-width: 400px;
}

.title {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--2xs);
}
</style>
