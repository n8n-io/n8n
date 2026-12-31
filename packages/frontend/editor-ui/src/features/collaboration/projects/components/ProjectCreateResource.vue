<script lang="ts" setup>
import type { ActionDropdownItem, ButtonVariant, UserAction } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import type { IUser } from 'n8n-workflow';
import { computed, useTemplateRef } from 'vue';

import { N8nActionDropdown, N8nIconButton } from '@n8n/design-system';

const props = defineProps<{
	actions: Array<UserAction<IUser>>;
	disabled?: boolean;
	variant?: ButtonVariant;
}>();

const emit = defineEmits<{
	action: [id: string];
}>();

const i18n = useI18n();
const actionDropdownRef = useTemplateRef('actionDropdownRef');

const dropdownItems = computed<Array<ActionDropdownItem<string>>>(() =>
	props.actions.map((action) => ({
		id: action.value,
		label: action.label,
		disabled: action.disabled,
		divided: action.divided,
		tooltip: action.tooltip,
		trailingIcon: action.type === 'external-link' ? 'external-link' : undefined,
	})),
);

defineExpose({
	open: () => actionDropdownRef.value?.open(),
	close: () => actionDropdownRef.value?.close(),
});
</script>

<template>
	<div :class="[$style.buttonGroup]">
		<slot></slot>
		<N8nActionDropdown
			ref="actionDropdownRef"
			:items="dropdownItems"
			placement="bottom-end"
			:teleported="false"
			@select="emit('action', $event)"
		>
			<template #activator>
				<N8nIconButton
					:disabled="disabled"
					:class="[$style.buttonGroupDropdown]"
					icon="chevron-down"
					:variant="variant ?? 'solid'"
					:aria-label="i18n.baseText('projects.create.moreOptions')"
					data-test-id="add-resource"
				/>
			</template>
		</N8nActionDropdown>
	</div>
</template>

<style lang="scss" module>
.buttonGroup {
	display: inline-flex;

	:global(> .button) {
		&:not(:first-child) {
			border-radius: 0;
		}

		&:first-child {
			border-top-right-radius: 0;
			border-bottom-right-radius: 0;
			/** Accounts for optical alignment as right side isn't rounded so looks bigger **/
			padding-inline-start: var(--spacing--sm);
		}
	}
}

.buttonGroupDropdown {
	border-left: 1px solid var(--color--black-alpha-100);
	border-top-left-radius: 0;
	border-bottom-left-radius: 0;

	/** Offset this icon as button is rounded so some icons optically look mis-aligned when centered **/
	:global(.n8n-icon) {
		transform: translateX(-2px);
	}
}
</style>
