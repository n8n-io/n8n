<script setup lang="ts">
import { computed, onMounted, useTemplateRef } from 'vue';

import { useProjectPolicyStore } from './project-policy.store';
import { useProjectTypeAccess } from './useProjectTypeAccess';
import { useBulkSelection } from '../policy-access/useBulkSelection';
import TypeAccessTable, { type TypeAccessTableRow } from '../policy-access/TypeAccessTable.vue';
import { useTypeDecorations } from '../policy-access/useTypeDecorations';
import type { RestrictedTypeKind } from '../type-availability-policies.constants';

const props = defineProps<{
	kind: RestrictedTypeKind;
	projectName: string;
}>();

const emit = defineEmits<{ open: [name: string] }>();

const store = useProjectPolicyStore();
const { types, loading, changeAccess, changeAccessMany } = useProjectTypeAccess(
	props.kind,
	() => props.projectName,
);
const { selection, bulkBusy, bulkChange } = useBulkSelection(changeAccessMany);
const { ready, decorationOf, load: loadDecorations } = useTypeDecorations(props.kind);

// Node rows wait for the type summaries, so that they do not show type names first. Credential
// rows show at once and the names follow.
const rows = computed<TypeAccessTableRow[]>(() =>
	ready.value
		? types.value.map((type) => ({
				...type,
				...decorationOf(type.name),
				usage: store.usageOf(props.kind, type.name),
			}))
		: [],
);

onMounted(loadDecorations);

const table = useTemplateRef<InstanceType<typeof TypeAccessTable>>('table');

defineExpose({ returnFocus: (name: string | undefined) => table.value?.returnFocus(name) });
</script>

<template>
	<TypeAccessTable
		ref="table"
		v-model:selection="selection"
		:rows="rows"
		:kind="kind"
		:bulk-busy="bulkBusy"
		:loading="loading || !ready"
		:usage-columns="['uses', 'workflows', 'activeWorkflows']"
		show-set-by
		:data-test-id="`project-${kind}-types-tab`"
		@change="changeAccess"
		@bulk-change="bulkChange"
		@open="emit('open', $event)"
	>
		<template #toolbar-start>
			<slot name="toolbar-start" />
		</template>
	</TypeAccessTable>
</template>
