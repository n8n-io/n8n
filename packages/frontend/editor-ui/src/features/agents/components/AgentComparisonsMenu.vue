<script setup lang="ts">
/**
 * The entry point to model comparisons in the Sessions toolbar: one menu that starts a comparison or
 * opens the past ones. `?comparisonEntry=more` shows the menu behind an icon-only More button instead
 * of the labelled button, so both layouts can be compared before one is kept.
 */
import { N8nButton, N8nDropdownMenu, N8nIcon, N8nIconButton } from '@n8n/design-system';
import type { DropdownMenuItemProps } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';
import { useRoute } from 'vue-router';

const emit = defineEmits<{ compare: []; 'open-past': [] }>();

const i18n = useI18n();
const route = useRoute();

const variant = computed(() => (route.query.comparisonEntry === 'more' ? 'more' : 'button'));

const ACTION = { compare: 'compare', past: 'past' } as const;

const items = computed<Array<DropdownMenuItemProps<string>>>(() => [
	{
		id: ACTION.compare,
		label:
			variant.value === 'more'
				? i18n.baseText('agentComparison.compareButton')
				: i18n.baseText('agentComparison.menu.new'),
		icon: { type: 'icon', value: 'scale' },
		iconSize: 'medium',
	},
	{
		id: ACTION.past,
		label: i18n.baseText('agentComparison.pastComparisons'),
		icon: { type: 'icon', value: 'history' },
		iconSize: 'medium',
	},
]);

function onSelect(actionId: string) {
	if (actionId === ACTION.compare) emit('compare');
	else if (actionId === ACTION.past) emit('open-past');
}
</script>

<template>
	<N8nDropdownMenu placement="bottom-end" :items="items" @select="onSelect">
		<template #trigger>
			<N8nIconButton
				v-if="variant === 'more'"
				icon="ellipsis"
				variant="outline"
				size="medium"
				:aria-label="i18n.baseText('agentComparison.menu.more')"
				data-test-id="agent-comparisons-menu"
			/>
			<N8nButton v-else variant="outline" size="medium" data-test-id="agent-comparisons-menu">
				{{ i18n.baseText('agentComparison.compareButton') }}
				<N8nIcon icon="chevron-down" size="small" />
			</N8nButton>
		</template>
	</N8nDropdownMenu>
</template>
