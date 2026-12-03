<script setup lang="ts">
import CredentialTypeAccessDialog from './CredentialTypeAccessDialog.vue';
import NodeTypeAccessDialog from './NodeTypeAccessDialog.vue';
import { useProjectTypeAccessScope } from '../../project-policy/useProjectTypeAccessScope';
import type { RestrictedTypeKind } from '../../type-availability-policies.constants';
import { useInstanceTypeAccessScope } from '../useInstanceTypeAccessScope';

const { projectName } = defineProps<{
	kind: RestrictedTypeKind;
	name: string;
	/** The project whose policy the dialog changes. Without it, the dialog changes the instance policy. */
	projectName?: string;
}>();

const open = defineModel<boolean>('open', { default: false });

// Made when the dialog opens, so each open reads again the access that an earlier read could not load.
const scope =
	projectName === undefined ? useInstanceTypeAccessScope() : useProjectTypeAccessScope();
</script>

<template>
	<NodeTypeAccessDialog
		v-if="kind === 'node'"
		v-model:open="open"
		:node-type="name"
		:scope="scope"
		:project-name="projectName"
	/>
	<CredentialTypeAccessDialog
		v-else
		v-model:open="open"
		:credential-type="name"
		:scope="scope"
		:project-name="projectName"
	/>
</template>
