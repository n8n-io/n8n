<script setup lang="ts">
import { N8nButton, N8nItem, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import McpServerChipRow from './McpServerChipRow.vue';

// One capability group inside the Capabilities panel, matching AgentCapabilitiesSubSection.
const props = withDefaults(
	defineProps<{
		title: string;
		description: string;
		itemCount: number;
		/** Accessible label and tooltip for the add button. */
		addLabel: string;
		addButtonTestId?: string;
		addButtonAttr?: string;
		disabled?: boolean;
		/** Hides the add button, for read-only viewers or disabled capability kinds. */
		hideAdd?: boolean;
		/** Read-only fallback text shown on the right when empty and `hideAdd` is true. */
		emptyText?: string;
		emptyTestId?: string;
	}>(),
	{
		addButtonTestId: undefined,
		addButtonAttr: undefined,
		disabled: false,
		hideAdd: false,
		emptyText: undefined,
		emptyTestId: undefined,
	},
);

defineSlots<{
	default?: () => unknown;
}>();

const emit = defineEmits<{
	add: [];
}>();

const i18n = useI18n();
</script>

<template>
	<N8nItem
		:title="props.title"
		:description="props.description"
		:orientation="props.itemCount > 0 ? 'vertical' : 'horizontal'"
	>
		<template v-if="props.itemCount > 0 || !props.hideAdd || props.emptyText" #actions>
			<McpServerChipRow
				v-if="props.itemCount > 0"
				:class="$style.chips"
				:label="props.title"
				:show-label="false"
				:item-count="props.itemCount"
				:add-label="props.addLabel"
				:add-button-test-id="props.addButtonTestId"
				:add-button-attr="props.addButtonAttr"
				:disabled="props.disabled"
				:hide-add="props.hideAdd"
				@add="emit('add')"
			>
				<slot />
			</McpServerChipRow>
			<N8nButton
				v-else-if="!props.hideAdd"
				variant="ghost"
				size="medium"
				icon="plus"
				:disabled="props.disabled"
				focusable-when-disabled
				:data-test-id="props.addButtonTestId"
				:data-attr="props.addButtonAttr"
				:aria-label="props.addLabel"
				@click="emit('add')"
			>
				{{ i18n.baseText('generic.add') }}
			</N8nButton>
			<N8nText
				v-else-if="props.emptyText"
				size="small"
				color="text-light"
				:data-test-id="props.emptyTestId"
			>
				{{ props.emptyText }}
			</N8nText>
		</template>
	</N8nItem>
</template>

<style lang="scss" module>
.chips {
	flex: 1 1 auto;
	min-width: 0;
}
</style>
