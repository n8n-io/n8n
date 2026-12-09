<script lang="ts" setup>
import { computed } from 'vue';
import {
	N8nActionDropdown,
	N8nButton,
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
	<div :class="$style.group">
		<N8nButton
			variant="outline"
			:label="label"
			:disabled="disabled"
			:class="$style.main"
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
					:class="$style.toggle"
					data-test-id="split-button-toggle"
				/>
			</template>
		</N8nActionDropdown>
	</div>
</template>

<style lang="scss" module>
.group {
	display: inline-flex;
	border: 1px solid var(--border-color);
	border-radius: var(--radius--full);

	.main,
	.toggle {
		--button--border--shadow: 0 0 0 0 transparent;
		--button--border--shadow--hover: 0 0 0 0 transparent;
		--button--border--shadow--active: 0 0 0 0 transparent;
	}

	.main {
		border-top-right-radius: 0;
		border-bottom-right-radius: 0;
	}

	.toggle {
		border-top-left-radius: 0;
		border-bottom-left-radius: 0;
		border-left: 1px solid var(--border-color);
	}
}
</style>
