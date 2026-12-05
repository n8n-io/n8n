<script setup lang="ts">
import { policyActionSchema, type PolicyAction } from '@n8n/api-types';
import { N8nIcon, N8nText } from '@n8n/design-system';
import { N8nOption, N8nSelect } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import { ACCESS_ICON } from '../../policy-access/accessDisplay';
import type { AccessOption } from '../../policy-access/accessOptions';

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

const valueIcon = computed(() => (modelValue ? ACCESS_ICON[modelValue] : undefined));

function onChange(value: unknown) {
	const action = policyActionSchema.safeParse(value);
	if (action.success && action.data !== modelValue) emit('update:modelValue', action.data);
}
</script>

<template>
	<!-- ElInput reads the prefix slot only on mount, so the select remounts when the prefix appears. -->
	<N8nSelect
		:key="loading || valueIcon ? 'prefixed' : 'plain'"
		:model-value="modelValue"
		:disabled="disabled || modelValue === undefined"
		:teleported="false"
		:aria-label="
			i18n.baseText('typeAvailabilityPolicies.access.ariaLabel', { interpolate: { name: label } })
		"
		size="small"
		:class="[$style.select, { [$style.disabled]: disabled }]"
		data-test-id="type-access-select"
		@update:model-value="onChange"
	>
		<template v-if="loading || valueIcon" #prefix>
			<N8nIcon
				v-if="loading"
				icon="loader-circle"
				size="small"
				spin
				data-test-id="type-access-select-loading"
			/>
			<N8nIcon
				v-else-if="valueIcon"
				:icon="valueIcon.icon"
				:color="valueIcon.color"
				size="small"
				data-test-id="type-access-select-icon"
			/>
		</template>
		<N8nOption
			v-for="option in options"
			:key="option.access"
			:value="option.access"
			:label="i18n.baseText(option.label)"
			:class="{ [$style.described]: option.description }"
		>
			<span :class="$style.option">
				<N8nIcon
					:icon="ACCESS_ICON[option.access].icon"
					:color="ACCESS_ICON[option.access].color"
					size="small"
				/>
				<span :class="$style.text">
					{{ i18n.baseText(option.label) }}
					<N8nText v-if="option.description" size="small" color="text-light">
						{{ i18n.baseText(option.description) }}
					</N8nText>
				</span>
			</span>
		</N8nOption>
	</N8nSelect>
</template>

<style lang="scss" module>
.select {
	width: 9.5rem;
	flex-shrink: 0;
}

// The default disabled select looks like an enabled one, so a locked access would look editable.
// An access that is not loaded keeps the default look, so it does not flash grey while it loads.
.disabled :global(.el-input__inner) {
	background-color: var(--background--disabled);
	color: var(--text-color--disabled);
	-webkit-text-fill-color: var(--text-color--disabled);
}

.option {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
}

.text {
	display: flex;
	flex-direction: column;
	line-height: var(--line-height--md);
}

// An option with a help line is two lines high. The default option has a fixed height of one line.
.described:global(.el-select-dropdown__item) {
	height: auto;
	padding-block: var(--spacing--3xs);
}
</style>
