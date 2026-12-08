<script setup lang="ts">
import type { PromotionRepository } from '@n8n/api-types';
import { N8nButton, N8nCombobox2, N8nNotice } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, ref, useCssModule, watch } from 'vue';

import { usePromotionGitHostDiscovery } from '../composables/usePromotionGitHostDiscovery';

const props = defineProps<{
	modelValue: string;
	selectedLabel?: string;
	providerId: string;
	kind: 'repository' | 'branch';
	repositoryId?: string;
	revision?: number;
	inputId: string;
	disabled?: boolean;
}>();

const emit = defineEmits<{
	'update:modelValue': [value: string];
	selected: [repository: PromotionRepository];
}>();

const i18n = useI18n();
const $style = useCssModule();
const { options, search, loading, error, onSearch, cancel, retry } =
	usePromotionGitHostDiscovery(props);
const selectedRepository = ref<PromotionRepository>();
watch(
	() => [props.providerId, props.revision],
	() => {
		selectedRepository.value = undefined;
	},
);

const unavailable = computed(
	() => props.disabled || (props.kind === 'branch' && !props.repositoryId),
);
const emptyMessage = computed(() =>
	i18n.baseText(
		props.kind === 'repository'
			? 'settings.promotions.discovery.repository.empty'
			: 'settings.promotions.discovery.branch.empty',
	),
);
const visibleOptions = computed(() => {
	if (!props.modelValue || options.value.some(({ value }) => value === props.modelValue))
		return options.value;
	const selected =
		selectedRepository.value?.remoteUrl === props.modelValue
			? {
					value: props.modelValue,
					label: selectedRepository.value.fullPath,
					repository: selectedRepository.value,
				}
			: { value: props.modelValue, label: props.selectedLabel ?? props.modelValue };
	return [selected, ...options.value];
});
const items = computed(() =>
	visibleOptions.value.flatMap((option) =>
		option.value && option.label ? [{ value: option.value, label: option.label }] : [],
	),
);

// Only the first load replaces the list with a loading message. Later loads keep the list at
// its size and dim it, so the dropdown does not resize on every search.
const refreshing = computed(() => loading.value && options.value.length > 0);

// Opening the menu asks for an empty query. After blur the field is blank, but retry still
// uses the search that is already loaded.
let skipEmptyOpenQuery = false;

function onOpenChange(open: boolean) {
	skipEmptyOpenQuery = open && search.value !== '';
}

function onSearchTerm(value: string) {
	if (skipEmptyOpenQuery && value === '') {
		skipEmptyOpenQuery = false;
		return;
	}
	skipEmptyOpenQuery = false;
	onSearch(value);
}

function select(value: string | string[] | undefined) {
	if (typeof value !== 'string') return;
	const option = visibleOptions.value.find((item) => item.value === value);
	cancel();
	onSearch('');
	emit('update:modelValue', value);
	if (option?.repository) {
		selectedRepository.value = option.repository;
		emit('selected', option.repository);
	}
}
</script>

<template>
	<div :class="$style.picker">
		<N8nCombobox2
			:id="inputId"
			:model-value="modelValue || undefined"
			:items="items"
			:disabled="unavailable"
			:loading="loading && !refreshing"
			:content-class="refreshing ? $style.refreshing : undefined"
			remote
			:empty-text="loading && !refreshing ? '' : emptyMessage"
			:placeholder="
				i18n.baseText(
					kind === 'repository'
						? 'settings.promotions.discovery.repository.placeholder'
						: 'settings.promotions.discovery.branch.placeholder',
				)
			"
			@update:open="onOpenChange"
			@update:model-value="select"
			@update:search-term="onSearchTerm"
		/>
		<span
			v-if="loading && !refreshing"
			:class="$style.srOnly"
			role="status"
			:aria-label="i18n.baseText('generic.loading')"
			data-test-id="promotion-git-host-loading"
		/>
		<span :class="$style.srOnly" role="status">
			<span v-if="search">
				{{ i18n.baseText('settings.promotions.discovery.searchHint', { interpolate: { search } }) }}
			</span>
			<span
				v-if="!loading && !error && !unavailable && options.length === 0 && (!modelValue || search)"
			>
				{{ emptyMessage }}
			</span>
		</span>
		<N8nNotice v-if="error" theme="danger" role="alert">
			{{ error }}
			<N8nButton
				type="button"
				variant="outline"
				:disabled="unavailable || loading"
				@click.stop="retry"
			>
				{{ i18n.baseText('generic.retry') }}
			</N8nButton>
		</N8nNotice>
	</div>
</template>

<style lang="scss" module>
.picker {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.refreshing :global([role='option']) {
	opacity: 0.5;
}

.srOnly {
	position: absolute;
	width: 1px;
	height: 1px;
	overflow: hidden;
	clip-path: inset(50%);
	white-space: nowrap;
}
</style>
