<script setup lang="ts">
import { N8nIcon, N8nTooltip } from '@n8n/design-system';
import type { IconName } from '@n8n/design-system';
import NodeIcon from '@/app/components/NodeIcon.vue';
import type { SimplifiedNodeType } from '@/Interface';

export type AgentSuggestedIconItem = {
	/** Accessible name and tooltip of the icon. */
	label: string;
	/** Design System icon, used for channel suggestions. */
	icon?: IconName;
	/** Node type, used for tool suggestions. */
	nodeType?: SimplifiedNodeType | null;
};

const props = withDefaults(
	defineProps<{
		items: AgentSuggestedIconItem[];
		testId?: string;
	}>(),
	{
		testId: undefined,
	},
);
</script>

<template>
	<ul :class="$style.list" :data-testid="props.testId">
		<li v-for="item in props.items" :key="item.label" :class="$style.item">
			<N8nTooltip placement="top">
				<span :class="$style.icon" role="img" :aria-label="item.label">
					<NodeIcon v-if="item.nodeType" :node-type="item.nodeType" :size="16" />
					<N8nIcon v-else-if="item.icon" :icon="item.icon" :size="16" />
				</span>
				<template #content>{{ item.label }}</template>
			</N8nTooltip>
		</li>
	</ul>
</template>

<style module lang="scss">
.list {
	display: flex;
	align-items: center;
	margin: 0;
	padding: 0;
	list-style: none;
}

.item {
	display: flex;

	/** Overlaps each circle with the one before it. The circle on the right
	 * paints on top, as later elements render above earlier ones. */
	& + .item {
		margin-inline-start: calc(-1 * var(--spacing--3xs));
	}
}

.icon {
	display: flex;
	align-items: center;
	justify-content: center;
	width: var(--spacing--lg);
	height: var(--spacing--lg);
	border: var(--border-width) var(--border-style) var(--border-color--subtle);
	border-radius: 50%;
	background-color: light-dark(var(--color--neutral-50), var(--color--black-alpha-100));
	> * {
		opacity: 0.55;
	}
}
</style>
