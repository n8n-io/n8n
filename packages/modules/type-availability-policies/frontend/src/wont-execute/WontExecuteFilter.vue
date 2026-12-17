<script setup lang="ts">
import { WORKFLOW_EXECUTION_BLOCK_CAUSES, type WorkflowExecutionBlockCause } from '@n8n/api-types';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useI18n } from '@n8n/i18n';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

import { EXECUTION_BLOCK_CAUSE_COPY } from './wontExecute';
import CauseCheckboxFilter from '../components/CauseCheckboxFilter.vue';

const selected = defineModel<WorkflowExecutionBlockCause[]>({ required: true });

const i18n = useI18n();
const telemetry = useTelemetry();

function onChange(causes: WorkflowExecutionBlockCause[]) {
	selected.value = causes;
	telemetry.track(TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_CHANGED_WILL_NOT_EXECUTE_FILTER, {
		selected_causes: causes,
	});
}
</script>

<template>
	<CauseCheckboxFilter
		:model-value="selected"
		:causes="WORKFLOW_EXECUTION_BLOCK_CAUSES"
		:label="i18n.baseText('typeAvailabilityPolicies.wontExecute.filter')"
		:cause-label="(cause) => i18n.baseText(EXECUTION_BLOCK_CAUSE_COPY[cause].label)"
		test-id-prefix="wont-execute-filter"
		@update:model-value="onChange"
	/>
</template>
