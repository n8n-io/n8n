<script setup lang="ts">
import { N8nEmptyState } from '@n8n/design-system';
</script>

<template>
	<N8nEmptyState
		:icon="{
			type: 'cards',
			center: 'mcp',
			sides: ['code', 'terminal', 'bot', 'sparkles', 'globe'],
		}"
		heading="Connect AI assistants to your workflows"
		description="Let MCP clients build, run, and change workflows in your instance."
		button-text="Turn on MCP access"
		button-variant="solid"
	/>
</template>
