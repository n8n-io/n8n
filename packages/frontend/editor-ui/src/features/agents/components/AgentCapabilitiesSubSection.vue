<script setup lang="ts">
import { N8nButton, N8nItem } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import AgentChipRow from './AgentChipRow.vue';

const props = withDefaults(
	defineProps<{
		title: string;
		description: string;
		itemCount: number;
		/** Accessible label and tooltip for the add button when the group has items. */
		addLabel: string;
		addButtonTestId?: string;
		disabled?: boolean;
	}>(),
	{
		addButtonTestId: undefined,
		disabled: false,
	},
);

defineSlots<{
	default?: () => unknown;
	suggestions?: () => unknown;
}>();

const emit = defineEmits<{
	add: [];
}>();

const i18n = useI18n();
</script>

<template>
	<N8nItem
		:class="props.itemCount === 0 && $style.stackableItem"
		:title="props.title"
		:description="props.description"
		:orientation="props.itemCount > 0 ? 'vertical' : 'horizontal'"
	>
		<template #actions>
			<AgentChipRow
				v-if="props.itemCount > 0"
				:class="$style.chips"
				:label="props.title"
				:show-label="false"
				:item-count="props.itemCount"
				:add-label="props.addLabel"
				:add-button-test-id="props.addButtonTestId"
				:disabled="props.disabled"
				@add="emit('add')"
			>
				<slot />
			</AgentChipRow>
			<div v-else :class="$style.emptyActions">
				<N8nButton
					variant="ghost"
					size="medium"
					icon="plus"
					:disabled="props.disabled"
					focusable-when-disabled
					:data-testid="props.addButtonTestId"
					:aria-label="props.addLabel"
					@click="emit('add')"
				>
					{{ i18n.baseText('generic.add') }}
				</N8nButton>
				<slot name="suggestions" />
			</div>
		</template>
	</N8nItem>
</template>

<style module lang="scss">
.chips {
	flex: 1 1 auto;
	min-width: 0;
}

.emptyActions {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
}

@container agent-editor (max-width: 25rem) {
	.stackableItem.stackableItem {
		flex-wrap: wrap;

		> [data-test-id='item-content'] {
			padding-block-end: var(--spacing--2xs);
		}

		> [data-test-id='item-actions'] {
			flex-basis: 100%;
			max-width: 100%;
			justify-content: flex-start;
			padding-block-end: var(--spacing--sm);
		}
	}

	.emptyActions {
		margin-inline-start: calc(-1 * var(--spacing--xs));
	}
}
</style>
