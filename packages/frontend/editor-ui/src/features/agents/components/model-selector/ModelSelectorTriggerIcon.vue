<script setup lang="ts">
import { N8nIcon } from '@n8n/design-system';
import CredentialIcon from '@/features/credentials/components/CredentialIcon.vue';

defineProps<{
	/** Credential type of the selected model's provider, or `null` when nothing is selected. */
	credentialTypeName: string | null;
	/** Icon name to show instead of the credential icon (e.g. the Gateway wallet). */
	iconOverride?: string;
}>();
</script>

<template>
	<N8nIcon v-if="iconOverride" :icon="iconOverride" size="medium" />
	<CredentialIcon
		v-else-if="credentialTypeName"
		:credential-type-name="credentialTypeName"
		:size="18"
	/>
	<N8nIcon v-else icon="bot" size="medium" />
</template>
