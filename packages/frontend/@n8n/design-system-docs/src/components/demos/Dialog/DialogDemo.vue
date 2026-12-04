<script setup lang="ts">
import { ref } from 'vue';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nDialogFooter,
} from '@n8n/design-system';

const open = ref(false);
</script>

<template>
	<div>
		<N8nButton label="View workflow details" @click="open = true" />
		<N8nDialog v-model:open="open" header="Workflow details" size="medium">
			<N8nDialogBody>
				<N8nDialogDescription
					>This workflow sends a daily sales report to your team.</N8nDialogDescription
				>
			</N8nDialogBody>
			<N8nDialogFooter>
				<N8nButton label="Done" @click="open = false" />
			</N8nDialogFooter>
		</N8nDialog>
	</div>
</template>
