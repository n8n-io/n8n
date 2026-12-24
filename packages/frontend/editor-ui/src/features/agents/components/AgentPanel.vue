<script setup lang="ts">
import { N8nItemGroup } from '@n8n/design-system';
import { useId } from 'vue';

import AgentPanelHeader from './AgentPanelHeader.vue';

interface AgentPanelProps {
	header: string;
	description?: string;
	headerVisibility?: 'visible' | 'visually-hidden';
	containerClass?: string;
}

const props = withDefaults(defineProps<AgentPanelProps>(), {
	description: undefined,
	headerVisibility: 'visible',
});

const headerId = useId();
</script>

<template>
	<section :class="$style.panel" :aria-labelledby="headerId">
		<N8nItemGroup :class="[$style.panelContainer, props.containerClass]">
			<slot v-if="$slots.header" name="header" :header-id="headerId" />
			<AgentPanelHeader
				v-else
				:header-id="headerId"
				:title="props.header"
				:header-visibility="props.headerVisibility"
				:description="props.description"
			>
				<template v-if="$slots['header-actions']" #actions>
					<slot name="header-actions" />
				</template>
			</AgentPanelHeader>
			<slot />
		</N8nItemGroup>
	</section>
</template>

<style module lang="scss">
.panel {
	width: 100%;
}

.panelContainer {
	--agent-panel-padding-inline: var(--spacing--sm);
	--agent-panel-gap: var(--spacing--sm);
	--n8n-item--spacing-block: var(--agent-panel-gap);

	&[data-divider] {
		gap: var(--agent-panel-gap);
		padding-inline: var(--agent-panel-padding-inline);
		padding-block: var(--spacing--md);
		border-radius: var(--radius);
	}

	> [data-item] {
		width: auto;
		margin-inline: calc(-1 * var(--agent-panel-padding-inline));
		margin-block-start: calc(-1 * var(--agent-panel-gap));
	}

	> [data-item]:is(:last-child, :has(+ :not([data-item]))) {
		margin-block-end: calc(-1 * var(--agent-panel-gap));
	}
}
</style>
