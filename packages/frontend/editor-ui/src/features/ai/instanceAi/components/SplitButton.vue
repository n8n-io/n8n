<script lang="ts" setup>
import { N8nActionDropdown, N8nButton, N8nButtonGroup, N8nIconButton } from '@n8n/design-system';
import type { ActionDropdownItem } from '@n8n/design-system';
import { computed } from 'vue';

const props = withDefaults(
	defineProps<{
		variant?: 'solid' | 'outline' | 'destructive';
		size?: 'small' | 'medium';
		label: string;
		items: Array<ActionDropdownItem<string>>;
		disabled?: boolean;
		dataTestId?: string;
		dropdownTestId?: string;
		caretAriaLabel?: string;
	}>(),
	{
		variant: 'solid',
		size: 'medium',
		caretAriaLabel: 'More options',
	},
);

const emit = defineEmits<{
	click: [];
	select: [id: string];
}>();

const hasSplit = computed(() => props.items.length > 0);
</script>

<template>
	<N8nButtonGroup v-if="hasSplit" :class="variant !== 'outline' && $style.filled">
		<N8nButton
			:variant="variant"
			:label="label"
			:data-test-id="dataTestId"
			:size="size"
			:disabled="disabled"
			@click="emit('click')"
		/>
		<N8nActionDropdown
			:items="items"
			:class="$style.splitButtonDropdown"
			:data-test-id="dropdownTestId"
			placement="bottom-start"
			@select="(id: string) => emit('select', id)"
		>
			<template #activator>
				<N8nIconButton
					:variant="variant"
					icon="chevron-down"
					:aria-label="caretAriaLabel"
					:size="size"
					:disabled="disabled"
				/>
			</template>
		</N8nActionDropdown>
	</N8nButtonGroup>
	<N8nButton
		v-else
		:variant="variant"
		:label="label"
		:data-test-id="dataTestId"
		:size="size"
		:disabled="disabled"
		@click="emit('click')"
	/>
</template>

<style lang="scss" module>
.filled {
	--button-group--divider-color: var(--color--white-alpha-300);
}

.splitButtonDropdown {
	display: flex;
}
</style>
