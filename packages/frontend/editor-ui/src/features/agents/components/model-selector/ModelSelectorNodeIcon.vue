<script setup lang="ts">
import { computed } from 'vue';
import { N8nIcon } from '@n8n/design-system';
import NodeIcon from '@/app/components/NodeIcon.vue';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import CredentialIcon from '@/features/credentials/components/CredentialIcon.vue';
import { useCredentialsStore } from '@/features/credentials/credentials.store';

/** The icon of an installed chat model node, then of its credential, then a generic one. */
const props = defineProps<{
	nodeTypeName: string;
	credentialTypeName?: string;
	pixelSize: number;
	iconSize: 'medium' | 'large';
}>();

const nodeTypesStore = useNodeTypesStore();
const credentialsStore = useCredentialsStore();

const nodeType = computed(() => nodeTypesStore.getNodeType(props.nodeTypeName));
const hasNodeIcon = computed(() => Boolean(nodeType.value?.icon ?? nodeType.value?.iconUrl));
/** Like `CredentialIcon`, a credential type can get its icon from a type that it extends. */
function hasIcon(credentialTypeName: string): boolean {
	const credentialType = credentialsStore.getCredentialTypeByName(credentialTypeName);
	if (!credentialType) return false;
	if (credentialType.icon ?? credentialType.iconUrl) return true;
	return (credentialType.extends ?? []).some(hasIcon);
}
const hasCredentialIcon = computed(() =>
	props.credentialTypeName ? hasIcon(props.credentialTypeName) : false,
);
</script>

<template>
	<NodeIcon v-if="hasNodeIcon" :node-type="nodeType" :size="pixelSize" />
	<CredentialIcon
		v-else-if="hasCredentialIcon"
		:credential-type-name="credentialTypeName ?? null"
		:size="pixelSize"
	/>
	<N8nIcon v-else icon="box" :size="iconSize" />
</template>
