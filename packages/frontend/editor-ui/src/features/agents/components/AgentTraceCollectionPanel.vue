<script setup lang="ts">
import { useToast } from '@n8n/composables/useToast';
import { N8nSwitch2, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { ref, watch } from 'vue';

import { setAgentTraceCollection } from '../composables/useAgentApi';
import shared from '../styles/agent-panel.module.scss';

const props = defineProps<{
	projectId: string;
	agentId: string;
	collectTraces: boolean;
	disabled: boolean;
}>();

const emit = defineEmits<{
	'update:collectTraces': [enabled: boolean];
}>();

const i18n = useI18n();
const toast = useToast();
const rootStore = useRootStore();

const enabled = ref(props.collectTraces);
// One save at a time: a failed save restores the stored value, not an unsaved one.
const saving = ref(false);
watch(
	() => [props.agentId, props.collectTraces] as const,
	() => {
		enabled.value = props.collectTraces;
		saving.value = false;
	},
);

async function onToggle(value: boolean) {
	if (props.disabled || saving.value) return;
	const { agentId } = props;
	const previous = enabled.value;
	saving.value = true;
	enabled.value = value;
	try {
		await setAgentTraceCollection(rootStore.restApiContext, props.projectId, agentId, value);
		// The user opened another agent before the save finished.
		if (props.agentId !== agentId) return;
		emit('update:collectTraces', value);
	} catch (error) {
		if (props.agentId !== agentId) return;
		enabled.value = previous;
		toast.showError(error, i18n.baseText('agents.builder.traceCollection.error'));
	} finally {
		if (props.agentId === agentId) saving.value = false;
	}
}
</script>

<template>
	<div :class="shared.settingRow">
		<div :class="shared.settingLabel">
			<N8nText step="sm" bold :class="shared.dataEntryLabel">
				{{ i18n.baseText('agents.builder.traceCollection.label') }}
			</N8nText>
			<N8nText size="small" :class="shared.dataEntrySubLabel">
				{{ i18n.baseText('agents.builder.traceCollection.hint') }}
			</N8nText>
		</div>
		<N8nSwitch2
			:model-value="enabled"
			:disabled="disabled"
			:class="shared.settingControl"
			data-testid="agent-collect-traces-toggle"
			@update:model-value="onToggle"
		/>
	</div>
</template>
