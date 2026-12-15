<script setup lang="ts">
import { N8nButton, N8nText } from '@n8n/design-system';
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
	/** Renders below the row, for content that needs the full width. */
	extra?: () => unknown;
}>();

const emit = defineEmits<{
	add: [];
}>();

const i18n = useI18n();
</script>

<template>
	<div :class="$style.group">
		<div :class="$style.header">
			<div :class="$style.heading">
				<N8nText bold>{{ props.title }}</N8nText>
				<N8nText color="text-light">{{ props.description }}</N8nText>
			</div>

			<div v-if="props.itemCount === 0" :class="$style.emptyActions">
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
		</div>

		<AgentChipRow
			v-if="props.itemCount > 0"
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
		<slot name="extra" />
	</div>
</template>

<style module lang="scss">
.group {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	width: 100%;
}

.header {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
	min-height: var(--spacing--xl);
}

.heading {
	display: flex;
	flex: 1 1 0;
	flex-direction: column;
	gap: var(--spacing--5xs);
	min-width: min(100%, 16rem);
}

.emptyActions {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
}
</style>
