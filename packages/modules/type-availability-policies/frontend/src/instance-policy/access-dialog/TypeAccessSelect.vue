<script setup lang="ts">
import { policyActionSchema, type PolicyAction } from '@n8n/api-types';
import { N8nIcon, N8nSelect2, N8nSpinner, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import { ACCESS_ICON } from '../../policy-access/accessDisplay';
import { accessLabelKey, type AccessOption } from '../../policy-access/accessOptions';

const {
	modelValue,
	options,
	label,
	disabled = false,
	loading = false,
} = defineProps<{
	/** `undefined` while the access of the type is not loaded. */
	modelValue: PolicyAction | undefined;
	/** The access that the scope of the dialog can set. */
	options: readonly AccessOption[];
	/** The name of the type, for the accessible label. */
	label: string;
	disabled?: boolean;
	/**
	 * Shows a spinner, for example while a change waits for a check. The select stays enabled,
	 * because a disabled select loses the focus.
	 */
	loading?: boolean;
}>();

const emit = defineEmits<{ 'update:modelValue': [action: PolicyAction] }>();

const i18n = useI18n();

const selectedLabel = computed(() =>
	modelValue ? i18n.baseText(accessLabelKey(options, modelValue)) : '',
);

const items = computed(() =>
	options.map((option) => ({
		value: option.access,
		label: i18n.baseText(option.label),
	})),
);

function iconOf(value: string | number) {
	const action = policyActionSchema.safeParse(value);
	return action.success ? ACCESS_ICON[action.data] : undefined;
}

function descriptionOf(value: string | number): string | undefined {
	const option = options.find((entry) => entry.access === value);
	return option?.description ? i18n.baseText(option.description) : undefined;
}

function onChange(value: string | number | undefined) {
	const action = policyActionSchema.safeParse(value);
	if (action.success && action.data !== modelValue) emit('update:modelValue', action.data);
}
</script>

<template>
	<!-- N8nSelect2 applies class to the trigger, and its root is full width. This wrapper is the flex item. -->
	<div :class="$style.select">
		<!-- Remount when the value arrives. A select that mounted empty keeps a refused pick. -->
		<N8nSelect2
			:key="modelValue === undefined ? 'empty' : 'loaded'"
			:model-value="modelValue"
			:items="items"
			:disabled="disabled || modelValue === undefined"
			:aria-label="
				i18n.baseText('typeAvailabilityPolicies.access.ariaLabel', { interpolate: { name: label } })
			"
			size="small"
			align="end"
			menu-width="content"
			item-overflow="wrap"
			:class="[$style.trigger, { [$style.disabled]: disabled }]"
			data-test-id="type-access-select"
			@update:model-value="onChange"
		>
			<template #default>
				{{ selectedLabel }}
			</template>
			<template #item-leading="{ item, ui }">
				<N8nSpinner
					v-if="loading && item.value === modelValue"
					type="dots"
					size="small"
					data-test-id="type-access-select-loading"
				/>
				<N8nIcon
					v-else-if="iconOf(item.value)"
					:class="ui.class"
					:icon="iconOf(item.value)?.icon ?? 'check'"
					:color="iconOf(item.value)?.color"
					size="small"
					:data-test-id="item.value === modelValue ? 'type-access-select-icon' : undefined"
				/>
			</template>
			<template #item-label="{ item }">
				<span :class="$style.text">
					{{ item.label }}
					<N8nText v-if="descriptionOf(item.value)" size="small" color="text-light">
						{{ descriptionOf(item.value) }}
					</N8nText>
				</span>
			</template>
		</N8nSelect2>
	</div>
</template>

<style lang="scss" module>
.select {
	width: 9.5rem;
	flex-shrink: 0;
}

// A disabled trigger is dimmed. A row that is still loading keeps the enabled look.
.trigger:not(.disabled)[data-disabled] {
	opacity: 1;
}

// A locked access uses a filled disabled field. An access that is still loading stays on the
// default disabled treatment, so the row does not flash grey before the value arrives.
.trigger.disabled {
	background-color: var(--background--disabled);
	color: var(--text-color--disabled);
	-webkit-text-fill-color: var(--text-color--disabled);
}

.text {
	display: flex;
	flex-direction: column;
	line-height: var(--line-height--md);
}
</style>
