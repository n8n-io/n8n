<script setup lang="ts">
/**
 * The one dropdown of the comparison and "Try a change" views: "Trying gpt-5.4-mini ▾", "To …",
 * or the kind of change to try. The trigger matches the model picker of the Build tab, a bordered
 * button with a bold value and a chevron. With one option it is plain text, since there is nothing
 * to pick.
 */
import { N8nDropdownMenu, N8nIcon, N8nText, type DropdownMenuItemProps } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

export interface ModelPickerOption {
	value: string;
	label: string;
	/** Shown but not selectable, for a kind of change that is not ready yet. */
	disabled?: boolean;
}

const props = defineProps<{
	options: ModelPickerOption[];
	modelValue?: string;
	/** The words before the value. Defaults to "Trying"; an empty string shows none. */
	prefix?: string;
	/** The name of the trigger, before its value. Defaults to "Trying model". */
	label?: string;
	disabled?: boolean;
	/** Keeps the trigger, and its menu, when there is only one option. */
	alwaysMenu?: boolean;
	/** A small trigger for a column header: the height of one header line, never cut short. */
	compact?: boolean;
}>();

const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const i18n = useI18n();

const current = computed(
	() => props.options.find((option) => option.value === props.modelValue) ?? props.options[0],
);
const prefix = computed(() => props.prefix ?? i18n.baseText('agentComparison.block.trying'));
const items = computed<Array<DropdownMenuItemProps<string>>>(() =>
	props.options.map((option) => ({
		id: option.value,
		label: option.label,
		disabled: option.disabled,
		checked: option.value === current.value?.value,
	})),
);
const hasMenu = computed(() => props.alwaysMenu || props.options.length > 1);
/** The name says the selected value too: "Trying model: gpt-5.4-mini". */
const accessibleName = computed(() =>
	i18n.baseText('agentComparison.picker.name', {
		interpolate: {
			label: props.label ?? i18n.baseText('agentComparison.block.candidate'),
			value: current.value?.label ?? '',
		},
	}),
);
</script>

<template>
	<N8nDropdownMenu
		v-if="hasMenu"
		:items="items"
		placement="bottom-start"
		:disabled="disabled"
		data-test-id="agent-model-picker"
		@select="emit('update:modelValue', $event)"
	>
		<template #trigger>
			<button
				type="button"
				:class="[$style.trigger, { [$style.compact]: compact }]"
				:disabled="disabled"
				:aria-label="accessibleName"
			>
				<span :class="$style.label">
					<span v-if="prefix" :class="$style.prefix">{{ prefix }}</span>
					<span :class="$style.value">{{ current?.label }}</span>
				</span>
				<N8nIcon icon="chevron-down" :size="compact ? 'small' : 'medium'" :class="$style.chevron" />
			</button>
		</template>
	</N8nDropdownMenu>
	<N8nText v-else step="sm" color="text-base" :class="$style.static">
		<span v-if="prefix" :class="$style.prefix">{{ prefix }}</span>
		<span :class="$style.value">{{ current?.label }}</span>
	</N8nText>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/focus';

// The look of the model picker on the Build tab (AiModelSelectorDropdown), from the same tokens.
.trigger {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--xs);
	max-width: 100%;
	height: var(--height--lg);
	padding: 0 var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius--2xs);
	background-color: var(--background--surface);
	color: var(--text-color);
	font-family: inherit;
	font-size: var(--font-size--sm);
	cursor: pointer;
	outline: none;
	transition: background-color var(--duration--snappy) var(--easing--ease-out);

	&:focus-visible {
		@include focus.focus-ring-with-border;
	}

	&:hover {
		background-color: var(--background--hover);
	}

	&:active,
	&[aria-expanded='true'] {
		background-color: var(--background--active);
	}

	&:disabled {
		cursor: not-allowed;
		opacity: 0.5;
	}
}

// One header line tall, with the text size of the header next to it. The model name shows whole.
.compact {
	gap: var(--spacing--4xs);
	max-width: none;
	height: var(--height--sm);
	padding: 0 var(--spacing--3xs) 0 var(--spacing--2xs);
	font-size: var(--font-size--xs);

	.value {
		overflow: visible;
		font-weight: var(--font-weight--medium);
	}
}

.label,
.static {
	display: inline-flex;
	align-items: baseline;
	gap: var(--spacing--4xs);
	min-width: 0;
}

.prefix {
	color: var(--text-color--subtle);
	font-weight: var(--font-weight--regular);
}

.value {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	font-weight: var(--font-weight--bold);
}

.chevron {
	flex-shrink: 0;
	color: var(--text-color--subtle);
}
</style>
