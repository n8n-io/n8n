<script setup lang="ts">
import type { PromotionRepository } from '@n8n/api-types';
import { N8nButton, N8nNotice, N8nSpinner } from '@n8n/design-system';
import { N8nOption, N8nSelect } from '@n8n/design-system/legacy';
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

const MAX_DISPLAY_SEARCH_LENGTH = 50;

function truncateSearch(query: string): string {
	if (query.length <= MAX_DISPLAY_SEARCH_LENGTH) return query;
	return `${query.slice(0, MAX_DISPLAY_SEARCH_LENGTH).trimEnd()}…`;
}

const i18n = useI18n();
const $style = useCssModule();
const { options, search, loading, error, validationError, onSearch, cancel, retry } =
	usePromotionGitHostDiscovery(props);
const selectedRepository = ref<PromotionRepository>();
watch(
	() => [props.providerId, props.revision],
	() => {
		selectedRepository.value = undefined;
	},
);

const isBranch = computed(() => props.kind === 'branch');
const unavailable = computed(() => props.disabled || (isBranch.value && !props.repositoryId));
const displaySearch = computed(() => truncateSearch(search.value));
const activeError = computed(() => validationError.value ?? error.value);
const emptyMessage = computed(() => {
	if (!isBranch.value) {
		return i18n.baseText('settings.promotions.discovery.repository.empty');
	}
	if (search.value) {
		return i18n.baseText('settings.promotions.discovery.branch.searchEmpty', {
			interpolate: { search: displaySearch.value },
		});
	}
	return i18n.baseText('settings.promotions.discovery.branch.empty');
});
const showBranchInlineState = computed(
	() =>
		isBranch.value &&
		!loading.value &&
		Boolean(activeError.value || (search.value && options.value.length === 0)),
);
const visibleOptions = computed(() => {
	if (showBranchInlineState.value) return [];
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

// Only the first load replaces the list with a loading message. Later loads keep the list at
// its size and dim it, so the dropdown does not resize on every search.
const refreshing = computed(() => loading.value && options.value.length > 0);
const showCustomEmpty = computed(() => (loading.value && !refreshing.value) || isBranch.value);
const showSearchHint = computed(
	() => Boolean(search.value) && !loading.value && !activeError.value && options.value.length > 0,
);
const showEmptyStatus = computed(
	() =>
		!loading.value &&
		!activeError.value &&
		!unavailable.value &&
		options.value.length === 0 &&
		(!props.modelValue || Boolean(search.value)),
);
const popperClass = computed(() =>
	[$style.popper, refreshing.value && $style.refreshing].join(' '),
);

function select(value: string) {
	const option = visibleOptions.value.find((item) => item.value === value);
	cancel();
	onSearch('');
	emit('update:modelValue', value);
	if (option?.repository) {
		selectedRepository.value = option.repository;
		emit('selected', option.repository);
	}
}

// Without a custom filter method, Element Plus filters the loaded options by label on every
// keystroke. That hides them before the server answers. The discovery composable does the search
// instead.
function skipLocalFilter() {}

function onInput(event: Event) {
	// Dropdown close events must not clear the search used by retry.
	if (event.target instanceof HTMLInputElement) onSearch(event.target.value);
}

let keepOpenOnClick = false;

function onPickerMouseDown(event: MouseEvent) {
	keepOpenOnClick =
		event.target instanceof HTMLInputElement &&
		event.target.getAttribute('aria-expanded') === 'true';
}

function onPickerClick(event: MouseEvent) {
	// Keep an already-open searchable dropdown open when clicking its input to edit the query.
	const shouldKeepOpen = keepOpenOnClick;
	keepOpenOnClick = false;
	if (shouldKeepOpen && event.target instanceof HTMLInputElement) {
		event.stopPropagation();
	}
}
</script>

<template>
	<div
		:class="$style.picker"
		@mousedown.capture="onPickerMouseDown"
		@click.capture="onPickerClick"
		@input="onInput"
	>
		<N8nSelect
			:id="inputId"
			:model-value="modelValue"
			:disabled="unavailable"
			:loading="loading && !refreshing"
			:popper-class="popperClass"
			filterable
			:filter-method="skipLocalFilter"
			:placeholder="
				i18n.baseText(
					kind === 'repository'
						? 'settings.promotions.discovery.repository.placeholder'
						: 'settings.promotions.discovery.branch.placeholder',
				)
			"
			:no-data-text="emptyMessage"
			:no-match-text="emptyMessage"
			@update:model-value="select"
		>
			<template v-if="showCustomEmpty" #empty>
				<div
					v-if="loading && !refreshing"
					:class="$style.loading"
					role="status"
					:aria-label="i18n.baseText('generic.loading')"
					data-test-id="promotion-git-host-loading"
				>
					<N8nSpinner type="dots" />
				</div>
				<div
					v-else-if="isBranch && activeError"
					:class="$style.inlineError"
					role="alert"
					data-test-id="promotion-git-host-error"
				>
					<span :class="$style.inlineErrorMessage">{{ activeError }}</span>
					<N8nButton
						v-if="error && !validationError"
						type="button"
						variant="outline"
						size="small"
						:disabled="unavailable || loading"
						@click.stop="retry"
					>
						{{ i18n.baseText('generic.retry') }}
					</N8nButton>
				</div>
				<div
					v-else-if="isBranch"
					:class="$style.inlineEmpty"
					data-test-id="promotion-git-host-empty"
				>
					{{ emptyMessage }}
				</div>
			</template>
			<N8nOption
				v-for="option in visibleOptions"
				:key="`${option.value}:${option.label}`"
				:value="option.value"
				:label="option.label"
			/>
		</N8nSelect>
		<span :class="$style.srOnly" role="status">
			<span v-if="showSearchHint">
				{{
					i18n.baseText('settings.promotions.discovery.searchHint', {
						interpolate: { search: displaySearch },
					})
				}}
			</span>
			<span v-if="showEmptyStatus">
				{{ emptyMessage }}
			</span>
		</span>
		<N8nNotice v-if="!isBranch && activeError" theme="danger" role="alert">
			{{ activeError }}
			<N8nButton
				v-if="error && !validationError"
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

// The dropdown is teleported to the body, so these rules target the Element Plus class names.
.popper {
	// Open at full size instead of growing in.
	&:global(.el-zoom-in-top-enter-active),
	&:global(.el-zoom-in-top-leave-active) {
		transition: none;
	}
}

.loading {
	display: flex;
	justify-content: center;
	padding-block: var(--spacing--xs);
}

.inlineError {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
	padding: var(--spacing--xs) var(--spacing--sm);
	color: var(--color--danger);
	font-size: var(--font-size--2xs);
	line-height: var(--line-height--md);
}

.inlineErrorMessage {
	min-width: 0;
	overflow-wrap: anywhere;
}

.inlineEmpty {
	padding: var(--spacing--xs) var(--spacing--sm);
	color: var(--color--text--tint-1);
	font-size: var(--font-size--2xs);
	line-height: var(--line-height--md);
}

.refreshing :global(.el-select-dropdown__item) {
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
