<script setup lang="ts">
import { N8nItem, N8nSwitch } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import shared from '../styles/agent-panel.module.scss';

defineProps<{
	availableInMcp: boolean;
	disabled: boolean;
}>();

const emit = defineEmits<{
	'toggle-mcp-access': [enabled: boolean];
}>();

const i18n = useI18n();
</script>

<template>
	<N8nItem
		:class="shared.agentItem"
		:title="i18n.baseText('agents.builder.mcp.availableInMCP.label')"
		:description="i18n.baseText('agents.builder.mcp.availableInMCP.hint')"
	>
		<template #actions>
			<N8nSwitch
				:model-value="availableInMcp"
				:disabled="disabled"
				data-testid="agent-available-in-mcp-toggle"
				@update:model-value="(value: boolean) => emit('toggle-mcp-access', value)"
			/>
		</template>
	</N8nItem>
</template>
