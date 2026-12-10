<script setup lang="ts">
import { useI18n } from '@n8n/i18n';
import { computed, onMounted, useTemplateRef } from 'vue';

import { useInstancePolicy } from './useInstancePolicy';
import { useInstanceTypeAccess } from './useInstanceTypeAccess';
import { useAppliedTheme } from '../composables/useAppliedTheme';
import { catalogNodeIcon, catalogNodeOf } from '../policy-access/communityNode';
import { useBulkSelection } from '../policy-access/useBulkSelection';
import TypeAccessTable, { type TypeAccessTableRow } from '../policy-access/TypeAccessTable.vue';
import { useTypeDecorations } from '../policy-access/useTypeDecorations';

const emit = defineEmits<{ open: [name: string]; openProjects: [name: string, label: string] }>();

const i18n = useI18n();
const instancePolicy = useInstancePolicy();
const theme = useAppliedTheme();
const { canManageProjectPolicies } = instancePolicy;
const { types, loading, changeAccess, changeAccessMany } = useInstanceTypeAccess('node');
const { selection, bulkBusy, bulkChange } = useBulkSelection(changeAccessMany);
const { ready, decorationOf, load: loadDecorations } = useTypeDecorations('node');

// Changes only with a new read of the access, not with each change of access.
const catalogDecorations = computed(() => {
	const byName = new Map<string, Pick<TypeAccessTableRow, 'displayName' | 'icon'>>();
	for (const type of instancePolicy.typeAccess.node?.types.values() ?? []) {
		const catalogNode = catalogNodeOf(type);
		if (!catalogNode) continue;
		byName.set(type.name, {
			displayName: catalogNode.displayName,
			icon: catalogNodeIcon(catalogNode, theme.value),
		});
	}
	return byName;
});

// Empty until the summaries load, so that the rows do not show type names first. An unknown type
// shows its name, as the Credential types tab does.
const rows = computed<TypeAccessTableRow[]>(() =>
	ready.value
		? types.value.map((type) => {
				const catalogDecoration = catalogDecorations.value.get(type.name);
				// A node that is not installed has no usage of its own to count, and no project lists.
				if (catalogDecoration) {
					return { ...type, ...catalogDecoration, usage: null, restrictedBy: null };
				}

				return {
					...type,
					...decorationOf(type.name),
					usage: instancePolicy.usageOf('node', type.name),
					restrictedBy: instancePolicy.restrictedByOf('node', type.name, type.access),
				};
			})
		: [],
);

onMounted(async () => {
	await Promise.all([
		loadDecorations(),
		instancePolicy.loadUsage('node'),
		// Read on each visit, so a project policy that changed elsewhere shows.
		instancePolicy.loadProjectPolicies('node'),
	]);
});

const table = useTemplateRef<InstanceType<typeof TypeAccessTable>>('table');

defineExpose({ returnFocus: (name: string | undefined) => table.value?.returnFocus(name) });
</script>

<template>
	<TypeAccessTable
		ref="table"
		v-model:selection="selection"
		:rows="rows"
		kind="node"
		:bulk-busy="bulkBusy"
		:loading="loading || !ready"
		:search-placeholder="i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.search.node')"
		:no-match-text="i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.noMatch.node')"
		show-source
		:show-project-policies="canManageProjectPolicies"
		:project-count="instancePolicy.projectCountOf('node')"
		data-test-id="node-types-tab"
		@change="changeAccess"
		@bulk-change="bulkChange"
		@open="(name) => emit('open', name)"
		@open-projects="(name, label) => emit('openProjects', name, label)"
	>
		<template #toolbar-start>
			<slot name="toolbar-start" />
		</template>
	</TypeAccessTable>
</template>
