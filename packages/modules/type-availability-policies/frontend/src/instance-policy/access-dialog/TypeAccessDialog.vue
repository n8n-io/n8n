<script setup lang="ts">
import CredentialTypeAccessDialog from './CredentialTypeAccessDialog.vue';
import NodeTypeAccessDialog from './NodeTypeAccessDialog.vue';
import type { TypeAccessScope } from '../../policy-access/typeAccessScope';
import type { RestrictedTypeKind } from '../../type-availability-policies.constants';

const { useScope } = defineProps<{
	kind: RestrictedTypeKind;
	name: string;
	/** Makes the scope of the page, which decides the policy that the dialog changes. */
	useScope: () => TypeAccessScope;
	/** Names the project in the texts of a project policy dialog. */
	projectName?: string;
}>();

const open = defineModel<boolean>('open', { default: false });

// Made when the dialog opens, so each open reads again the access that an earlier read could not load.
const scope = useScope();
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
