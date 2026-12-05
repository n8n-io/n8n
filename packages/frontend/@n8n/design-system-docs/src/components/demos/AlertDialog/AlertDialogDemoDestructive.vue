<script setup lang="ts">
import { ref } from 'vue';
import { N8nAlertDialog, N8nButton } from '@n8n/design-system';

const open = ref(false);
const deleted = ref(false);

function deleteWorkflow() {
	deleted.value = true;
	open.value = false;
}
</script>

<template>
	<div>
		<N8nButton variant="destructive" label="Delete workflow" @click="open = true" />
		<N8nAlertDialog
			v-model:open="open"
			title="Delete this workflow?"
			description="You cannot undo this action. All executions of this workflow will also be deleted."
			action-label="Delete"
			action-variant="destructive"
			@action="deleteWorkflow"
		/>
		<p v-if="deleted" role="status">Workflow deleted.</p>
	</div>
</template>
