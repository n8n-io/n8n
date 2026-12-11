<script setup lang="ts">
import { N8nIcon } from '@n8n/design-system';
import CredentialIcon from '@/features/credentials/components/CredentialIcon.vue';
import ModelSelectorNodeIcon from './ModelSelectorNodeIcon.vue';

defineProps<{
	/** Credential type of the selected model's provider, or `null` when nothing is selected. */
	credentialTypeName: string | null;
	/** Set when the selected model comes from an installed chat model node. */
	nodeTypeName?: string;
}>();
</script>

<template>
	<ModelSelectorNodeIcon
		v-if="nodeTypeName"
		:node-type-name="nodeTypeName"
		:credential-type-name="credentialTypeName ?? undefined"
		:pixel-size="18"
		icon-size="medium"
	/>
	<CredentialIcon
		v-else-if="credentialTypeName"
		:credential-type-name="credentialTypeName"
		:size="18"
	/>
	<N8nIcon v-else icon="bot" size="medium" />
</template>
