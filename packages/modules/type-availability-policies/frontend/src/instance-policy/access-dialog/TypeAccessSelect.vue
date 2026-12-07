<script setup lang="ts">
import { policyActionSchema, type PolicyAction } from '@n8n/api-types';
import { N8nIcon, N8nSelect2, type IconColor, type IconName } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed } from 'vue';

const {
	modelValue,
	label,
	disabled = false,
	loading = false,
} = defineProps<{
	/** `undefined` while the access of the type is not loaded. */
	modelValue: PolicyAction | undefined;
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

const ACCESS_LABEL_KEY: Record<PolicyAction, BaseTextKey> = {
	allow: 'typeAvailabilityPolicies.access.allow',
	deny: 'typeAvailabilityPolicies.access.deny',
	delegate: 'typeAvailabilityPolicies.access.delegate',
};

// The design has no icon for a delegated type.
const ACCESS_ICON: Partial<Record<PolicyAction, { icon: IconName; color: IconColor }>> = {
	allow: { icon: 'check', color: 'success' },
	deny: { icon: 'lock', color: 'danger' },
};

// The design offers only Allowed and Restricted. A type that the API delegated keeps its value.
const options = computed<PolicyAction[]>(() =>
	modelValue === 'delegate' ? ['allow', 'deny', 'delegate'] : ['allow', 'deny'],
);

const selectedLabel = computed(() =>
	modelValue ? i18n.baseText(ACCESS_LABEL_KEY[modelValue]) : '',
);

const items = computed(() =>
	options.value.map((action) => ({
		value: action,
		label: i18n.baseText(ACCESS_LABEL_KEY[action]),
	})),
);

function iconFor(value: string | number) {
	if (value !== 'allow' && value !== 'deny') return undefined;
	return ACCESS_ICON[value];
}

function onChange(value: string | number | undefined) {
	const action = policyActionSchema.safeParse(value);
	if (action.success && action.data !== modelValue) emit('update:modelValue', action.data);
}
</script>

<template>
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
		:class="[$style.select, { [$style.disabled]: disabled }]"
		data-test-id="type-access-select"
		@update:model-value="onChange"
	>
		<template #default>
			<span :class="$style.value">
				<N8nIcon
					v-if="loading"
					icon="loader-circle"
					size="small"
					spin
					data-test-id="type-access-select-loading"
				/>
				{{ selectedLabel }}
			</span>
		</template>
		<template #item-leading="{ item, ui }">
			<N8nIcon
				v-if="!loading && iconFor(item.value)"
				:icon="iconFor(item.value)?.icon ?? 'check'"
				:color="iconFor(item.value)?.color"
				size="small"
				data-test-id="type-access-select-icon"
				v-bind="ui"
			/>
		</template>
	</N8nSelect2>
</template>

<style lang="scss" module>
.select {
	width: 9.5rem;
	flex-shrink: 0;

	// A disabled trigger is dimmed. A row that is still loading keeps the enabled look.
	&:not(.disabled)[data-disabled] {
		opacity: 1;
	}
}

// A locked access uses a filled disabled field. An access that is still loading stays on the
// default disabled treatment, so the row does not flash grey before the value arrives.
.select.disabled {
	background-color: var(--background--disabled);
	color: var(--text-color--disabled);
	-webkit-text-fill-color: var(--text-color--disabled);
}

.value {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--3xs);
	min-width: 0;
}
</style>
