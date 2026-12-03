<script setup lang="ts">
import { useI18n } from '@n8n/i18n';
import { computed, onMounted } from 'vue';

import { useProjectPolicyStore } from './project-policy.store';
import { useProjectTypeAccess } from './useProjectTypeAccess';
import TypeAccessTable, { type TypeAccessTableRow } from '../policy-access/TypeAccessTable.vue';
import { useTypeDecorations } from '../policy-access/useTypeDecorations';
import type { RestrictedTypeKind } from '../type-availability-policies.constants';

const props = defineProps<{ kind: RestrictedTypeKind }>();

const i18n = useI18n();
const store = useProjectPolicyStore();
const { types, loading, changeAccess, selection, bulkBusy, bulkChange } = useProjectTypeAccess(
	props.kind,
);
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
</script>

<template>
	<!-- The type dialog is not part of the project page yet. A bulk restriction does not review usage. -->
	<TypeAccessTable
		v-model:selection="selection"
		:rows="rows"
		:bulk-busy="bulkBusy"
		:loading="loading || !ready"
		:openable="false"
		:usage-columns="['uses', 'workflows', 'activeWorkflows']"
		show-set-by
		:search-placeholder="
			i18n.baseText(`typeAvailabilityPolicies.instancePolicy.table.search.${kind}`)
		"
		:no-match-text="i18n.baseText(`typeAvailabilityPolicies.instancePolicy.table.noMatch.${kind}`)"
		:data-test-id="`project-${kind}-types-tab`"
		@change="changeAccess"
		@bulk-change="bulkChange"
	>
		<template #toolbar-start>
			<slot name="toolbar-start" />
		</template>
	</TypeAccessTable>
</template>
