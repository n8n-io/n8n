<script lang="ts" setup>
import { computed } from 'vue';
import {
	N8nActionDropdown,
	N8nButton,
	N8nButtonGroup,
	N8nIconButton,
	type ActionDropdownItem,
} from '@n8n/design-system';

type Action = {
	label: string;
	value: string;
	disabled?: boolean;
};

type Props = {
	label: string;
	// Names the icon-only toggle for screen readers.
	toggleLabel: string;
	// Also disables the menu, so the bar shows one state for the whole button.
	disabled?: boolean;
	// More actions in the chevron menu.
	actions: Action[];
};

defineOptions({ inheritAttrs: false });

const props = defineProps<Props>();

const emit = defineEmits<{
	click: [];
	action: [value: string];
}>();

const dropdownItems = computed<Array<ActionDropdownItem<string>>>(() =>
	props.actions.map((action) => ({
		id: action.value,
		label: action.label,
		disabled: action.disabled,
	})),
);
</script>

<template>
	<N8nButtonGroup>
		<N8nButton
			variant="outline"
			:label="label"
			:disabled="disabled"
			v-bind="$attrs"
			@click="emit('click')"
		/>
		<N8nActionDropdown
			:items="dropdownItems"
			:disabled="disabled"
			placement="bottom-end"
			@select="emit('action', $event)"
		>
			<template #activator>
				<N8nIconButton
					variant="outline"
					icon="chevron-down"
					:aria-label="toggleLabel"
					:disabled="disabled"
					data-test-id="split-button-toggle"
				/>
			</template>
		</N8nActionDropdown>
	</N8nButtonGroup>
</template>
