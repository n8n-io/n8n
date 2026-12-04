<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { N8nButton, N8nIcon, N8nSpinner, N8nText } from '@n8n/design-system';

const status = ref<'Idle' | 'Running' | 'Succeeded'>('Idle');
let timer: ReturnType<typeof setTimeout> | undefined;

/** Starts a fake execution that completes after two seconds. */
function runExecution() {
	status.value = 'Running';
	timer = setTimeout(function complete() {
		status.value = 'Succeeded';
	}, 2000);
}

onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
	<div :class="$style.row">
		<N8nButton
			variant="outline"
			label="Execute workflow"
			:disabled="status === 'Running'"
			@click="runExecution"
		/>
		<span :class="$style.status" role="status">
			<N8nSpinner v-if="status === 'Running'" size="small" aria-hidden="true" />
			<N8nIcon
				v-else-if="status === 'Succeeded'"
				icon="circle-check"
				size="small"
				color="success"
			/>
			<N8nText v-if="status !== 'Idle'" size="small">{{ status }}</N8nText>
		</span>
	</div>
</template>

<style module lang="scss">
.row {
	display: flex;
	align-items: center;
	gap: var(--spacing--md);
}

.status {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}
</style>
