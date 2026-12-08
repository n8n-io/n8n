<script setup lang="ts">
import { getDebounceTime } from '@n8n/composables/useDebounce';
import { N8nCombobox2, N8nInputLabel, N8nText, type ComboboxOptionBase } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useDebounceFn } from '@vueuse/core';
import type { INodeProperties } from 'n8n-workflow';
import { computed, nextTick, ref, useId } from 'vue';

import { DEBOUNCE_TIME } from '@/app/constants';

import {
	useCredentialOptions,
	type CredentialOptionsContext,
} from '../../composables/useCredentialOptions';

const props = defineProps<
	CredentialOptionsContext & {
		parameter: INodeProperties;
		modelValue: string;
		showValidationWarnings?: boolean;
		compact?: boolean;
	}
>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();
const i18n = useI18n();
const inputId = useId();
const {
	options: loadedOptions,
	loading,
	errorMessage,
	filter,
	hasMore,
	search,
	loadMore,
} = useCredentialOptions(props);
const options = computed(() => {
	const staticOptions = props.parameter.options?.filter((option) => 'value' in option) ?? [];
	const query = filter.value.toLowerCase();
	return [
		...staticOptions.filter((option) => option.name.toLowerCase().includes(query)),
		...loadedOptions.value,
	];
});
const LOAD_MORE_VALUE = '__load-more__';
const menuOpen = ref(false);

const placeholder = computed(() =>
	typeof props.parameter.placeholder === 'string' ? props.parameter.placeholder : undefined,
);

const optionItems = computed(() => {
	const items: ComboboxOptionBase[] = options.value.flatMap((option) => {
		const value = String(option.value);
		if (!value || !option.name) return [];
		return [{ value, label: option.name }];
	});
	if (hasMore.value) {
		items.push({
			value: LOAD_MORE_VALUE,
			label: i18n.baseText('credentialEdit.options.loadMore'),
			disabled: loading.value,
			onSelect: (event) => {
				event.preventDefault();
				loadMore();
			},
		});
	}
	return items;
});

const debouncedSearch = useDebounceFn((term: string) => {
	search(term);
}, getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));

function onOptionValue(value: string | string[] | undefined) {
	if (typeof value !== 'string' || value === LOAD_MORE_VALUE) return;
	emit('update:modelValue', value);
}

function onMenuOpen(open: boolean) {
	menuOpen.value = open;
	debouncedSearch.cancel();
	if (!open) return;
	// The closed field keeps the last query. Reset it so reopen shows every option.
	search('');
	// A later click reopens the list without moving focus, so select the label
	// here. The next key then replaces it and starts a search.
	void nextTick(() => {
		const input = document.getElementById(inputId);
		if (input instanceof HTMLInputElement && input.value.length > 0) input.select();
	});
}

function isCommittedSelection(term: string): boolean {
	const current = options.value.find((option) => String(option.value) === props.modelValue);
	if (!current) return false;
	return current.name === term || String(current.value) === term;
}

function onSearchTerm(term: string) {
	// The field writes the chosen label into the input on focus and on select.
	// That is not a search, and it must not replace the loaded page.
	if (!menuOpen.value) return;
	if (isCommittedSelection(term)) {
		debouncedSearch.cancel();
		return;
	}
	void debouncedSearch(term);
}

const hasRequiredError = computed(
	() => props.parameter.required && props.showValidationWarnings && !props.modelValue,
);
const fieldError = computed(() => {
	if (hasRequiredError.value) {
		return i18n.baseText('parameterInputExpanded.thisFieldIsRequired');
	}
	if (errorMessage.value) {
		return i18n.baseText('credentialEdit.options.error', {
			interpolate: { message: errorMessage.value },
		});
	}
	return '';
});
</script>

<template>
	<N8nInputLabel
		:input-name="inputId"
		:label="i18n.credText(credentialType ?? '').inputLabelDisplayName(parameter)"
		:tooltip-text="i18n.credText(credentialType ?? '').inputLabelDescription(parameter)"
		:bold="!compact"
		:size="compact ? 'small' : 'medium'"
		show-tooltip
	>
		<N8nCombobox2
			:id="inputId"
			:model-value="modelValue || undefined"
			:items="optionItems"
			:size="compact ? 'small' : 'large'"
			:placeholder="placeholder"
			:teleported="false"
			:empty-text="i18n.baseText('credentialEdit.options.empty')"
			:loading="loading"
			open-on-click
			ignore-filter
			:aria-invalid="hasRequiredError ? 'true' : undefined"
			:aria-describedby="fieldError ? `${inputId}-error` : undefined"
			@update:model-value="onOptionValue"
			@update:open="onMenuOpen"
			@update:search-term="onSearchTerm"
		/>
		<N8nText
			v-if="fieldError"
			:id="`${inputId}-error`"
			class="mt-2xs"
			size="small"
			color="danger"
			role="alert"
		>
			{{ fieldError }}
		</N8nText>
	</N8nInputLabel>
</template>
