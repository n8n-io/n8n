<script setup lang="ts">
import { N8nSwitch } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import AgentFormSettingRow from './AgentFormSettingRow.vue';

const props = defineProps<{
	modelValue: boolean;
	resourceType: 'workflow' | 'dataTable';
	disabled?: boolean;
}>();

const emit = defineEmits<{
	'update:modelValue': [value: boolean];
}>();

const i18n = useI18n();

const label = computed(() =>
	props.resourceType === 'workflow'
		? i18n.baseText('agents.toolConfig.anyWorkflow.label')
		: i18n.baseText('agents.toolConfig.anyDataTable.label'),
);
const hint = computed(() =>
	props.resourceType === 'workflow'
		? i18n.baseText('agents.toolConfig.anyWorkflow.hint')
		: i18n.baseText('agents.toolConfig.anyDataTable.hint'),
);
const controlId = computed(() => `agent-tool-any-${props.resourceType}-toggle`);
</script>

<template>
	<AgentFormSettingRow :control-id="controlId" :title="label" :description="hint">
		<N8nSwitch
			:id="controlId"
			:model-value="modelValue"
			:disabled="disabled"
			:aria-label="label"
			:data-test-id="controlId"
			@update:model-value="emit('update:modelValue', $event)"
		/>
	</AgentFormSettingRow>
</template>
