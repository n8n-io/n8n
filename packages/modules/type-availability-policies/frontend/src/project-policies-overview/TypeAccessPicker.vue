<script setup lang="ts">
import { N8nCombobox2, N8nNodeIcon, type ComboboxItem } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { matchesAllTerms } from '@n8n/utils/search/matches-all-terms';
import { computed, onMounted, ref, shallowRef } from 'vue';

import type { PickedType } from '../policy-access/useTypeProjectAccess';
import { FALLBACK_NODE_TYPE_ICON } from '../policy-access/nodeTypeIcon';
import type { TypeIcon } from '../policy-access/typeAccessTable.types';
import { useTypeDecorations } from '../policy-access/useTypeDecorations';
import { fetchInstanceAccess } from '../type-availability-policies.api';
import type { RestrictedTypeKind } from '../type-availability-policies.constants';

// The combobox renders every option it gets, so the list shows only the first matches of each kind.
const MAX_OPTIONS_PER_KIND = 50;

type TypeOption = PickedType & { value: string; icon: TypeIcon };

const picked = defineModel<PickedType | null>({ default: null });

const i18n = useI18n();
const rootStore = useRootStore();
const decorations = {
	node: useTypeDecorations('node'),
	credential: useTypeDecorations('credential'),
};

const names = shallowRef<Record<RestrictedTypeKind, string[]> | null>(null);
const loading = ref(true);
const searchTerm = ref('');

const valueOf = (kind: RestrictedTypeKind, name: string) => `${kind}:${name}`;

const collator = new Intl.Collator();

const options = computed(() => {
	const byKind = (kind: RestrictedTypeKind): TypeOption[] =>
		(names.value?.[kind] ?? [])
			.map((name) => ({
				kind,
				name,
				...decorations[kind].decorationOf(name),
				value: valueOf(kind, name),
			}))
			.sort((a, b) => collator.compare(a.displayName, b.displayName));
	return { node: byKind('node'), credential: byKind('credential') };
});

const optionsByValue = computed(
	() =>
		new Map(
			[...options.value.node, ...options.value.credential].map((option) => [option.value, option]),
		),
);

const iconOf = (value: string) => optionsByValue.value.get(value)?.icon ?? FALLBACK_NODE_TYPE_ICON;

const modelValue = computed(() =>
	picked.value ? valueOf(picked.value.kind, picked.value.name) : '',
);

// The picked type always stays among the items, so the combobox can show its label.
const items = computed<ComboboxItem[]>(() => {
	const query = searchTerm.value;
	const selected = optionsByValue.value.get(modelValue.value);
	const group = (kind: RestrictedTypeKind, label: string): ComboboxItem[] => {
		const shown: TypeOption[] = [];
		for (const option of options.value[kind]) {
			if (shown.length === MAX_OPTIONS_PER_KIND) break;
			if (matchesAllTerms(query, [option.displayName, option.name])) shown.push(option);
		}
		if (selected?.kind === kind && !shown.includes(selected)) shown.push(selected);
		// The field draws `#item-leading` for the picked value only when its item has an icon.
		const groupItems = shown.map(({ value, displayName }) => ({
			value,
			label: displayName,
			icon: { type: 'icon' as const, value: 'shield' },
		}));
		return groupItems.length > 0 ? [{ type: 'group', label, items: groupItems }] : [];
	};
	return [
		...group(
			'node',
			i18n.baseText('typeAvailabilityPolicies.projectsOverview.typeAccess.group.nodes'),
		),
		...group(
			'credential',
			i18n.baseText('typeAvailabilityPolicies.projectsOverview.typeAccess.group.credentials'),
		),
	];
});

// On close the combobox puts the picked label back as the search term. An open from that label
// lists every type, and a key typed into the closed field still filters.
function onOpenChange(open: boolean) {
	const pickedLabel = optionsByValue.value.get(modelValue.value)?.displayName;
	if (open && searchTerm.value === pickedLabel) searchTerm.value = '';
}

function onUpdate(value: unknown) {
	const option = typeof value === 'string' ? optionsByValue.value.get(value) : undefined;
	picked.value = option
		? { kind: option.kind, name: option.name, displayName: option.displayName }
		: null;
}

// The server lists the types that its policy pages show, so the picker offers the same ones.
async function loadNames(): Promise<Record<RestrictedTypeKind, string[]> | null> {
	try {
		const [nodeAccess, credentialAccess] = await Promise.all([
			fetchInstanceAccess(rootStore.restApiContext, 'node'),
			fetchInstanceAccess(rootStore.restApiContext, 'credential'),
		]);
		return {
			node: nodeAccess.types.map((type) => type.name),
			credential: credentialAccess.types.map((type) => type.name),
		};
	} catch {
		// `names` stays `null`, and the picker stays disabled.
		return null;
	}
}

// The options wait for the display names, so the list does not show internal names first.
onMounted(async () => {
	const [loadedNames] = await Promise.all([
		loadNames(),
		decorations.node.load(),
		decorations.credential.load(),
	]);
	names.value = loadedNames;
	loading.value = false;
});
</script>

<template>
	<N8nCombobox2
		:model-value="modelValue"
		:items="items"
		:loading="loading"
		:disabled="!loading && names === null"
		:placeholder="i18n.baseText('typeAvailabilityPolicies.projectsOverview.typeAccess.placeholder')"
		:aria-label="i18n.baseText('typeAvailabilityPolicies.projectsOverview.typeAccess.label')"
		size="large"
		:icon="{ type: 'icon', value: 'shield' }"
		ignore-filter
		clearable
		data-test-id="project-policies-type-access"
		@update:model-value="onUpdate"
		@update:search-term="(value: string) => (searchTerm = value)"
		@update:open="onOpenChange"
	>
		<template #item-leading="{ item, ui }">
			<N8nNodeIcon v-bind="iconOf(item.value)" :size="16" :class="ui.class" />
		</template>
	</N8nCombobox2>
</template>
