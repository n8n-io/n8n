<script setup lang="ts">
import { computed } from 'vue';
import { N8nIcon, type AiModelSelectorMenuItem } from '@n8n/design-system';
import CredentialIcon from '@/features/credentials/components/CredentialIcon.vue';
import ModelSelectorNodeIcon from './ModelSelectorNodeIcon.vue';

const props = defineProps<{
	item: AiModelSelectorMenuItem;
}>();

/** Set on the items of an installed chat model node. */
const nodeTypeName = computed(() => {
	const data: object | undefined = props.item.data;
	return data && 'nodeType' in data && typeof data.nodeType === 'string'
		? data.nodeType
		: undefined;
});
</script>

<template>
	<N8nIcon v-if="item.data?.leadingIcon" :icon="item.data.leadingIcon" size="large" />
	<ModelSelectorNodeIcon
		v-else-if="nodeTypeName"
		:node-type-name="nodeTypeName"
		:credential-type-name="item.data?.credentialType"
		:pixel-size="16"
		icon-size="large"
	/>
	<CredentialIcon
		v-else-if="item.data?.credentialType"
		:credential-type-name="item.data.credentialType"
		:size="16"
	/>
</template>
