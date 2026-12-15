<script setup lang="ts">
import type { PromotionRepository } from '@n8n/api-types';
import { N8nButton, N8nNotice, N8nSpinner } from '@n8n/design-system';
import { N8nOption, N8nSelect } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { computed, nextTick, ref, useCssModule, watch } from 'vue';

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
const selectRef = ref<InstanceType<typeof N8nSelect> | null>(null);
const inlineErrorRef = ref<HTMLElement | null>(null);
const { options, search, loading, error, validationError, onSearch, resetSearch, cancel, retry } =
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
const validationErrorId = computed(() => `${props.inputId}-validation-error`);
const canRetryInline = computed(
	() =>
		isBranch.value &&
		Boolean(error.value) &&
		!validationError.value &&
		!unavailable.value &&
		!loading.value,
);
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
const hideRepositoryEmptyPopper = computed(
	() =>
		!isBranch.value &&
		Boolean(activeError.value) &&
		!loading.value &&
		visibleOptions.value.length === 0,
);
const showCustomEmpty = computed(
	() => (loading.value && !refreshing.value) || isBranch.value || hideRepositoryEmptyPopper.value,
);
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
	[
		$style.popper,
		refreshing.value && $style.refreshing,
		hideRepositoryEmptyPopper.value && $style.hiddenPopper,
	]
		.filter(Boolean)
		.join(' '),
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

// Without a custom filter/remote method, Element Plus filters the loaded options by label on every
// keystroke. That hides them before the server answers. The discovery composable does the search
// instead.
function skipLocalFilter() {}

function onInput(event: Event) {
	// Dropdown close events must not clear the search used by retry.
	if (event.target instanceof HTMLInputElement) onSearch(event.target.value);
}

function onVisibleChange(visible: boolean) {
	if (visible || error.value) return;
	// Element Plus resets the input text on close without firing an input event. Clear zero-result
	// and validation-error search state so reopening does not show stale messages with no options.
	if (
		validationError.value ||
		(isBranch.value && !loading.value && Boolean(search.value) && options.value.length === 0)
	) {
		resetSearch();
	}
}

let keepOpenOnClick = false;

function onPickerMouseDown(event: MouseEvent) {
	keepOpenOnClick =
		event.target instanceof HTMLInputElement &&
		event.target.getAttribute('aria-expanded') === 'true';
}

function onPickerClick(event: MouseEvent) {
	// Keep an already-open searchable dropdown open when clicking its input to edit the query,
	// without stopping Element Plus's click handler so menuVisibleOnFocus still resets.
	const shouldKeepOpen = keepOpenOnClick;
	keepOpenOnClick = false;
	if (shouldKeepOpen && event.target instanceof HTMLInputElement && selectRef.value?.innerSelect) {
		selectRef.value.innerSelect.menuVisibleOnFocus = true;
	}
}

async function onInlineRetry() {
	await retry();
	await nextTick();
	selectRef.value?.focusOnInput();
}

function onPickerKeyDown(event: KeyboardEvent) {
	if (
		!canRetryInline.value ||
		!(event.target instanceof HTMLInputElement) ||
		event.target.getAttribute('aria-expanded') !== 'true'
	) {
		return;
	}
	if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
		const button = inlineErrorRef.value?.querySelector<HTMLButtonElement>('button');
		if (!button) return;
		event.preventDefault();
		event.stopPropagation();
		button.focus();
	} else if (event.key === 'Enter') {
		event.preventDefault();
		event.stopPropagation();
		void onInlineRetry();
	}
}

function onInlineRetryKeyDown(event: KeyboardEvent) {
	if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
		event.preventDefault();
		event.stopPropagation();
		selectRef.value?.focusOnInput();
	} else if (event.key === 'Escape') {
		event.preventDefault();
		event.stopPropagation();
		selectRef.value?.innerSelect?.handleClose();
		selectRef.value?.focusOnInput();
	} else if (event.key === 'Tab') {
		event.preventDefault();
		selectRef.value?.innerSelect?.handleClose();
		selectRef.value?.focusOnInput();
	}
}
</script>

<template>
	<div
		:class="$style.picker"
		@mousedown.capture="onPickerMouseDown"
		@click.capture="onPickerClick"
		@keydown.capture="onPickerKeyDown"
		@input="onInput"
	>
		<N8nSelect
			:id="inputId"
			ref="selectRef"
			:model-value="modelValue"
			:disabled="unavailable"
			:loading="loading && !refreshing"
			:popper-class="popperClass"
			:aria-invalid="validationError ? 'true' : undefined"
			:aria-describedby="validationError ? validationErrorId : undefined"
			filterable
			:remote="!isBranch"
			:remote-method="isBranch ? undefined : skipLocalFilter"
			:remote-show-suffix="!isBranch"
			:filter-method="isBranch ? skipLocalFilter : undefined"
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
			@visible-change="onVisibleChange"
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
					:id="validationError ? validationErrorId : undefined"
					ref="inlineErrorRef"
					:class="$style.inlineError"
					:role="validationError ? undefined : 'alert'"
					data-test-id="promotion-git-host-error"
				>
					<span :class="$style.inlineErrorMessage">{{ activeError }}</span>
					<N8nButton
						v-if="error && !validationError"
						type="button"
						variant="outline"
						size="small"
						tabindex="-1"
						:disabled="unavailable || loading"
						@click.stop="onInlineRetry"
						@keydown="onInlineRetryKeyDown"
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
		<p v-if="!isBranch && validationError" :id="validationErrorId" :class="$style.fieldError">
			{{ validationError }}
		</p>
		<N8nNotice v-else-if="!isBranch && error" theme="danger" role="alert">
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

// The dropdown is teleported to the body, so these rules target the Element Plus class names.
.popper {
	// Open at full size instead of growing in.
	&:global(.el-zoom-in-top-enter-active),
	&:global(.el-zoom-in-top-leave-active) {
		transition: none;
	}
}

.hiddenPopper {
	display: none;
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
	color: var(--text-color--danger);
	font-size: var(--font-size--sm);
	line-height: var(--line-height--md);
}

.inlineErrorMessage {
	min-width: 0;
	overflow-wrap: anywhere;
}

.inlineEmpty {
	padding: var(--spacing--xs) var(--spacing--sm);
	color: var(--text-color--subtler);
	font-size: var(--font-size--sm);
	line-height: var(--line-height--md);
}

.fieldError {
	margin: 0;
	color: var(--text-color--danger);
	font-size: var(--font-size--sm);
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
