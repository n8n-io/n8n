<script setup lang="ts">
import { ref } from 'vue';
import { N8nAlertDialog, N8nButton, N8nTag, N8nText } from '@n8n/design-system';

const open = ref(false);

const services = ['OpenAI', 'Anthropic', 'Google Gemini', 'Firecrawl', 'Brave Search', 'PDF.co'];

function contactAdmin() {
	open.value = false;
}
</script>

<template>
	<div>
		<N8nButton label="Top up credits" @click="open = true" />
		<N8nAlertDialog
			v-model:open="open"
			title="Contact your admin to top up"
			description="Only the instance owner can top up credits. Ask them to add credits so you can keep using AI models and connected services without managing API keys."
			action-label="Contact admin"
			size="medium"
			@action="contactAdmin"
		>
			<div :class="$style.services">
				<N8nText size="small" color="text-light">Zero setup access to:</N8nText>
				<div :class="$style.grid" role="list">
					<N8nTag
						v-for="service in services"
						:key="service"
						:text="service"
						:clickable="false"
						role="listitem"
					/>
				</div>
			</div>
		</N8nAlertDialog>
	</div>
</template>

<style module lang="scss">
.services {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.grid {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--3xs);
}
</style>
