<script setup lang="ts">
import { ref } from 'vue';

import {
	N8nToolConnectionCredentialPicker as ToolCredentialPicker,
	type McpServerConnectionItem,
	type ToolConnectionCredentialAdapter,
} from '@n8n/design-system/tools-connection';

defineProps<{
	item: McpServerConnectionItem;
	adapter: ToolConnectionCredentialAdapter | null;
	showConnectedIcon?: boolean;
}>();

const emit = defineEmits<{
	'select-credential': [authType: string, credentialId: string];
}>();

const picker = ref<InstanceType<typeof ToolCredentialPicker> | null>(null);

function open() {
	picker.value?.open();
}

defineExpose({ open });
</script>

<template>
	<ToolCredentialPicker
		ref="picker"
		:item="item"
		:credentials="item.credentials ?? []"
		:adapter="adapter"
		:show-connected-icon="showConnectedIcon"
		@select-credential="
			(_item, authType, credentialId) => emit('select-credential', authType, credentialId)
		"
	/>
</template>
