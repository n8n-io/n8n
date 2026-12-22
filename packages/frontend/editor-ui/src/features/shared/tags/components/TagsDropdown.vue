<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import { onClickOutside } from '@vueuse/core';
import type { ITag } from '@n8n/rest-api-client/api/tags';
import { MAX_TAG_NAME_LENGTH } from '../tags.constants';
import type { EventBus } from '@n8n/utils/event-bus';
import { type BaseTextKey, useI18n } from '@n8n/i18n';
import { v4 as uuid } from 'uuid';
import { useToast } from '@n8n/composables/useToast';

import { N8nCombobox, type IconOrEmoji } from '@n8n/design-system';

interface TagsDropdownProps {
	placeholder: string;
	modelValue: string[];
	eventBus: EventBus | null;
	allTags: ITag[];
	isLoading: boolean;
	tagsById: Record<string, ITag>;
	createEnabled?: boolean;
	manageEnabled?: boolean;
	createTag?: (name: string) => Promise<ITag>;
	multipleLimit?: number;
	createTagI18nKey?: BaseTextKey;
	/**
	 * i18n key for a note explaining why creating a tag isn't available, shown under
	 * "No tags exist". Set it only when the reason is a missing permission — leave it
	 * undefined when the consumer disabled creation itself (e.g. the workflow-list
	 * filter), or the note is a non-sequitur.
	 */
	createBlockedI18nKey?: BaseTextKey;
}

const i18n = useI18n();

const { showError } = useToast();

const props = withDefaults(defineProps<TagsDropdownProps>(), {
	placeholder: '',
	modelValue: () => [],
	eventBus: null,
	createEnabled: true,
	manageEnabled: true,
	createTag: undefined,
	multipleLimit: 0,
	createTagI18nKey: 'tagsDropdown.createTag',
	createBlockedI18nKey: undefined,
});

const emit = defineEmits<{
	'update:modelValue': [selected: string[]];
	esc: [];
	blur: [];
	'manage-tags': [];
}>();

const MANAGE_KEY = '__manage';
const CREATE_KEY = '__create';
const MESSAGE_KEY = '__message';

const selectRef = useTemplateRef<{ focusOnInput: () => void }>('selectRef');
const lookupGeneration = ref(0);

const filter = ref('');
const focused = ref(false);
const dropdownOpen = ref(false);
const preventUpdate = ref(false);

const container = ref<HTMLDivElement>();

const dropdownId = uuid();

const options = computed<ITag[]>(() => {
	return props.allTags.filter(
		(tag: ITag) => tag && tag.name.toLowerCase().includes(filter.value.toLowerCase()),
	);
});

const appliedTags = computed<string[]>(() => {
	return props.modelValue.filter((id: string) => props.tagsById[id]);
});

const containerClasses = computed(() => {
	return { 'tags-container': true, focused: focused.value };
});

const dropdownClasses = computed(() =>
	[
		'tags-dropdown',
		`tags-dropdown-${dropdownId}`,
		props.createEnabled ? 'tags-dropdown-create-enabled' : '',
		props.manageEnabled ? 'tags-dropdown-manage-enabled' : '',
	]
		.filter(Boolean)
		.join(' '),
);

const emptyMessage = computed(() => {
	if (props.createEnabled) return i18n.baseText('tagsDropdown.typeToCreateATag');
	if (props.allTags.length > 0) return i18n.baseText('tagsDropdown.noMatchingTagsExist');
	return i18n.baseText('tagsDropdown.noTagsExist');
});

type TagOption = {
	value: string;
	label: string;
	disabled?: boolean;
	icon?: IconOrEmoji;
	onSelect?: (event: Event) => void;
};

// Chip labels come from items. Keep applied tags even when the search hides them.
function appliedTagOptions(): TagOption[] {
	const selected: TagOption[] = [];
	const seen = new Set<string>();
	for (const id of props.modelValue) {
		const tag = props.tagsById[id];
		if (!tag || seen.has(tag.id)) continue;
		seen.add(tag.id);
		selected.push({ value: tag.id, label: tag.name });
	}
	return selected;
}

const tagItems = computed(() => {
	// The list is incomplete while the first fetch runs. Show chosen tags only.
	if (props.isLoading) return appliedTagOptions();

	const items: Array<TagOption | { type: 'separator' }> = [];
	const filtered = options.value;
	const filteredIds = new Set(filtered.map((tag) => tag.id));

	if (props.createEnabled && filtered.length === 0 && filter.value) {
		items.push({
			value: CREATE_KEY,
			label: i18n.baseText(props.createTagI18nKey, { interpolate: { filter: filter.value } }),
			icon: { type: 'icon', value: 'circle-plus' },
			onSelect: (event: Event) => {
				event.preventDefault();
				void onCreate();
			},
		});
	} else if (filtered.length === 0) {
		items.push({
			value: MESSAGE_KEY,
			label: emptyMessage.value,
			disabled: true,
		});
	}

	for (const tag of filtered) {
		items.push({ value: tag.id, label: tag.name });
	}

	for (const selected of appliedTagOptions()) {
		if (!filteredIds.has(selected.value)) items.push(selected);
	}

	if (props.manageEnabled) {
		if (items.length > 0) items.push({ type: 'separator' });
		items.push({
			value: MANAGE_KEY,
			label: i18n.baseText('tagsDropdown.manageTags'),
			icon: { type: 'icon', value: 'cog' },
			onSelect: (event: Event) => {
				event.preventDefault();
				openManageTags();
			},
		});
	}

	return items;
});

watch(
	() => props.allTags,
	() => {
		if (props.modelValue.length !== appliedTags.value.length) {
			emit('update:modelValue', appliedTags.value);
		}
	},
);

let inputKeydownTarget: HTMLInputElement | undefined;

function onInputKeydown(event: KeyboardEvent) {
	if (event.key === 'Escape') {
		emit('esc');
		return;
	}
	if (event.key !== 'Enter') return;

	if (filter.value.length === 0) {
		event.stopPropagation();
		preventUpdate.value = true;
		emit('blur');
		if (event.target instanceof HTMLInputElement) event.target.blur();
		return;
	}

	if (props.createEnabled && !props.isLoading && options.value.length === 0) {
		const highlighted = document.querySelector('[role="option"][data-highlighted]');
		const createHighlighted = highlighted?.querySelector('[data-icon="circle-plus"]');
		// Enter selects the highlighted option. Create only when that option is the create action.
		if (highlighted && !createHighlighted) return;

		event.preventDefault();
		event.stopPropagation();
		void onCreate();
	}
}

function bindInput() {
	const input = container.value?.querySelector('input');
	if (!(input instanceof HTMLInputElement) || input === inputKeydownTarget) return;
	inputKeydownTarget?.removeEventListener('keydown', onInputKeydown, true);
	input.setAttribute('maxlength', `${MAX_TAG_NAME_LENGTH}`);
	input.addEventListener('keydown', onInputKeydown, true);
	inputKeydownTarget = input;
}

onMounted(async () => {
	await nextTick();
	bindInput();
	props.eventBus?.on('focus', onBusFocus);
});

onBeforeUnmount(() => {
	inputKeydownTarget?.removeEventListener('keydown', onInputKeydown, true);
	props.eventBus?.off('focus', onBusFocus);
});

function onBusFocus() {
	focusOnInput();
}

function onSearchTerm(value: string) {
	filter.value = value;
}

async function onCreate() {
	if (props.isLoading || !props.createTag) return;

	const name = filter.value;
	try {
		const newTag = await props.createTag(name);
		emit('update:modelValue', [...props.modelValue, newTag.id]);

		filter.value = '';
		const input = container.value?.querySelector('input');
		if (input instanceof HTMLInputElement) {
			input.value = '';
			// A synthetic input event reopens a closed combobox and takes focus back.
			if (focused.value) {
				input.dispatchEvent(new InputEvent('input', { bubbles: true }));
			}
		}
	} catch (error) {
		showError(error, i18n.baseText('tagsDropdown.showError.title'), {
			message: i18n.baseText('tagsDropdown.showError.message', { interpolate: { name } }),
		});
	}
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function openManageTags() {
	filter.value = '';
	dropdownOpen.value = false;
	emit('manage-tags');
	emit('blur');
}

function onTagsUpdated(value: unknown) {
	if (!isStringArray(value)) return;

	if (value.includes(MANAGE_KEY)) {
		openManageTags();
		return;
	}
	if (value.includes(CREATE_KEY)) {
		void onCreate();
		return;
	}

	const selected = value.filter((id) => id !== MESSAGE_KEY && Boolean(props.tagsById[id]));
	if (selected.length !== value.filter((id) => id !== MESSAGE_KEY).length) {
		// A comma in the search text can add free text. Keep only known tag ids.
		if (selected.join('\0') !== appliedTags.value.join('\0')) {
			emit('update:modelValue', selected);
		}
		void nextTick(() => {
			lookupGeneration.value += 1;
			void nextTick(() => focusOnInput());
		});
		return;
	}
	if (props.multipleLimit > 0 && selected.length > props.multipleLimit) return;

	const removedTag = selected.length < appliedTags.value.length;
	setTimeout(() => {
		if (!preventUpdate.value) {
			emit('update:modelValue', selected);
		}
		preventUpdate.value = false;
	}, 0);

	if (removedTag) {
		void nextTick(() => focusOnInput());
	}
}

function focusOnInput() {
	selectRef.value?.focusOnInput();
	focused.value = true;
}

function onOpenChange(open: boolean) {
	dropdownOpen.value = open;
	if (!open) {
		filter.value = '';
		focused.value = false;
		return;
	}
	focused.value = true;
	void nextTick(() => bindInput());
}

onClickOutside(
	container,
	() => {
		emit('blur');
	},
	{ ignore: [`.tags-dropdown-${dropdownId}`, '#tags-manager-modal'], detectIframe: true },
);
</script>

<template>
	<div ref="container" :class="containerClasses" @keydown.stop>
		<N8nCombobox
			:key="lookupGeneration"
			ref="selectRef"
			:open="dropdownOpen"
			:model-value="appliedTags"
			:items="tagItems"
			multiple
			ignore-filter
			:loading="isLoading"
			:placeholder="placeholder"
			:empty-text="isLoading ? '...' : emptyMessage"
			:content-class="dropdownClasses"
			data-test-id="tags-dropdown"
			@update:model-value="onTagsUpdated"
			@update:search-term="onSearchTerm"
			@update:open="onOpenChange"
		>
			<template #item-label="{ item }">
				<span v-if="item.value === MESSAGE_KEY">
					<span data-test-id="tags-dropdown-message">{{ item.label }}</span>
					<span v-if="createBlockedI18nKey && !createEnabled" class="create-blocked-note">
						{{ i18n.baseText(createBlockedI18nKey) }}
					</span>
				</span>
				<template v-else>{{ item.label }}</template>
			</template>
		</N8nCombobox>
	</div>
</template>

<style lang="scss">
.tags-dropdown {
	--n8n-combobox--content-width: 224px;
	--n8n-combobox--content-min-width: 224px;
	--n8n-combobox--content-max-width: 224px;
}

.create-blocked-note {
	display: block;
	margin-top: var(--spacing--5xs);
	color: var(--color--text--tint-1);
	font-size: var(--font-size--2xs);
}
</style>
