<script setup lang="ts">
import CredentialTypeAccessDialog from './CredentialTypeAccessDialog.vue';
import NodeTypeAccessDialog from './NodeTypeAccessDialog.vue';
import type { RestrictedTypeKind } from '../../type-availability-policies.constants';
import { useInstanceTypeAccessScope } from '../useInstanceTypeAccessScope';

defineProps<{ kind: RestrictedTypeKind; name: string }>();

const open = defineModel<boolean>('open', { default: false });

// Made when the dialog opens, so each open reads again the access that an earlier read could not load.
const scope = useInstanceTypeAccessScope();
</script>

<template>
	<NodeTypeAccessDialog
		v-if="kind === 'node'"
		v-model:open="open"
		:node-type="name"
		:scope="scope"
	/>
	<CredentialTypeAccessDialog v-else v-model:open="open" :credential-type="name" :scope="scope" />
</template>
