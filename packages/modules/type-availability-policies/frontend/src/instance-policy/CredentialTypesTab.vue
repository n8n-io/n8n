<script setup lang="ts">
import { useI18n } from '@n8n/i18n';
import { computed, onMounted, useTemplateRef } from 'vue';

import { useInstancePolicy } from './useInstancePolicy';
import { useInstanceTypeAccess } from './useInstanceTypeAccess';
import { useBulkSelection } from '../policy-access/useBulkSelection';
import TypeAccessTable, { type TypeAccessTableRow } from '../policy-access/TypeAccessTable.vue';
import { useTypeDecorations } from '../policy-access/useTypeDecorations';

const emit = defineEmits<{ open: [name: string] }>();

const i18n = useI18n();
const instancePolicy = useInstancePolicy();
const { types, loading, changeAccess, changeAccessMany } = useInstanceTypeAccess('credential');
const { selection, bulkBusy, bulkChange } = useBulkSelection(changeAccessMany);
const { decorationOf, load: loadDecorations } = useTypeDecorations('credential');

const rows = computed<TypeAccessTableRow[]>(() =>
	types.value.map((type) => ({
		...type,
		...decorationOf(type.name),
		usage: instancePolicy.usageOf('credential', type.name),
	})),
);

onMounted(async () => {
	await Promise.all([loadDecorations(), instancePolicy.loadUsage('credential')]);
});

const table = useTemplateRef<InstanceType<typeof TypeAccessTable>>('table');

defineExpose({ returnFocus: (name: string | undefined) => table.value?.returnFocus(name) });
</script>

<template>
	<TypeAccessTable
		ref="table"
		v-model:selection="selection"
		:rows="rows"
		:bulk-busy="bulkBusy"
		:loading="loading"
		:search-placeholder="
			i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.search.credential')
		"
		:no-match-text="
			i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.noMatch.credential')
		"
		data-test-id="credential-types-tab"
		@change="changeAccess"
		@bulk-change="bulkChange"
		@open="(name) => emit('open', name)"
	>
		<template #toolbar-start>
			<slot name="toolbar-start" />
		</template>
	</TypeAccessTable>
</template>
