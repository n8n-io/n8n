<script setup lang="ts">
import { ref } from 'vue';
import { N8nAlertDialog, N8nButton } from '@n8n/design-system';

const open = ref(false);
const saved = ref(false);

function save() {
	saved.value = true;
	open.value = false;
}
</script>

<template>
	<div>
		<N8nButton label="Save changes" @click="open = true" />
		<N8nAlertDialog
			v-model:open="open"
			title="Save changes?"
			description="Your workflow settings will be saved."
			action-label="Save"
			@action="save"
		/>
		<p v-if="saved" role="status">Changes saved.</p>
	</div>
</template>
