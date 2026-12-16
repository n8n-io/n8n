<script setup lang="ts">
import { N8nSwitch } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import AgentFormSettingRow from './AgentFormSettingRow.vue';

defineProps<{
	modelValue: boolean;
	disabled?: boolean;
}>();

const emit = defineEmits<{
	'update:modelValue': [value: boolean];
}>();

const i18n = useI18n();
</script>

<template>
	<AgentFormSettingRow
		v-slot="{ controlProps }"
		:title="i18n.baseText('agents.toolConfig.approval.label')"
		:description="i18n.baseText('agents.toolConfig.approval.hint')"
	>
		<N8nSwitch
			v-bind="controlProps"
			:model-value="modelValue"
			:disabled="disabled"
			data-test-id="agent-tool-approval-toggle"
			@update:model-value="emit('update:modelValue', $event)"
		/>
	</AgentFormSettingRow>
</template>
