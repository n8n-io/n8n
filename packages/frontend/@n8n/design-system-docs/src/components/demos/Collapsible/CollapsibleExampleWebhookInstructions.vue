<script setup lang="ts">
import { ref } from 'vue';
import { N8nCodeBlock, N8nCollapsiblePanel, N8nText } from '@n8n/design-system';

const open = ref(false);

const messageExample = JSON.stringify({ message: 'What is the status of order 1042?' }, null, 2);
</script>

<template>
	<div :class="$style.wrapper">
		<N8nCollapsiblePanel
			v-model="open"
			title="How to call this webhook"
			:show-actions-on-hover="false"
		>
			<div :class="$style.content">
				<N8nText size="small" bold>Send a message</N8nText>
				<N8nText size="small" color="text-light">
					Send a POST request with a JSON body to the webhook URL.
				</N8nText>
				<N8nCodeBlock :code="messageExample" language="json" />
			</div>
		</N8nCollapsiblePanel>
	</div>
</template>

<style module lang="scss">
.wrapper {
	width: 100%;
	max-width: 480px;
}

.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}
</style>
