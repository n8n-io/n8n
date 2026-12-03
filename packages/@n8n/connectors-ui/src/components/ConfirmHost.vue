<script setup lang="ts">
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nDialogFooter,
} from '@n8n/design-system';
import { computed } from 'vue';

import { useConfirm } from '@/composables/useConfirm';
import { t } from '@/i18n';

const { current, settle } = useConfirm();

const open = computed({
	get: () => current.value !== null,
	set: (value: boolean) => {
		if (!value) settle(false);
	},
});
</script>

<template>
	<N8nDialog
		v-model:open="open"
		size="small"
		:header="current?.title"
		data-test-id="confirm-dialog"
	>
		<N8nDialogBody>
			<N8nDialogDescription>{{ current?.message }}</N8nDialogDescription>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton variant="ghost" data-test-id="confirm-cancel" @click="settle(false)">
				{{ t('generic.cancel') }}
			</N8nButton>
			<N8nButton variant="destructive" data-test-id="confirm-accept" @click="settle(true)">
				{{ current?.confirmLabel }}
			</N8nButton>
		</N8nDialogFooter>
	</N8nDialog>
</template>
