<script setup lang="ts">
import { ref } from 'vue';
import { N8nAlertDialog, N8nButton } from '@n8n/design-system';

const open = ref(false);
const loading = ref(false);
const rotated = ref(false);

/** Simulates a request to the server. */
function wait(ms: number) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function rotateKey() {
	loading.value = true;
	await wait(1500);
	loading.value = false;
	rotated.value = true;
	open.value = false;
}
</script>

<template>
	<div>
		<N8nButton label="Rotate API key" @click="open = true" />
		<N8nAlertDialog
			v-model:open="open"
			title="Rotate this API key?"
			description="n8n creates a new key. The current key stops working when you close this dialog."
			action-label="Rotate"
			:loading="loading"
			@action="rotateKey"
		/>
		<p v-if="rotated" role="status">API key rotated.</p>
	</div>
</template>
