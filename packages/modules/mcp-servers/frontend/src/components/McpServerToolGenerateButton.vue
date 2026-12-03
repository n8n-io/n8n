<script setup lang="ts">
import { N8nButton } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

// Shared italic text-only "Generate" button for AI-drafted MCP server tool fields.
defineProps<{
	disabled?: boolean;
	testId?: string;
}>();

const emit = defineEmits<{
	click: [];
}>();

const i18n = useI18n();
</script>

<template>
	<N8nButton
		variant="ghost"
		size="xsmall"
		:label="i18n.baseText('mcpServers.tools.row.generate')"
		:disabled="disabled"
		:class="$style.generate"
		:data-test-id="testId"
		:data-attr="testId"
		@click="emit('click')"
	/>
</template>

<style lang="scss" module>
// "Generate": a small text button with no border and no background.
// Two classes, to win over the size and variant classes of N8nButton.
.generate.generate {
	--button--color: var(--text-color--subtle);
	--button--color--background-hover: transparent;
	--button--color--background-active: transparent;
	--button--padding: 0;
	flex: none;
	font-style: italic;
	font-weight: var(--font-weight--regular);

	&:hover:not(:disabled) {
		--button--color: var(--text-color);
	}
}
</style>
