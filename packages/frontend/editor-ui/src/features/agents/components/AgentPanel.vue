<script setup lang="ts">
import { computed, inject, useId } from 'vue';

import { AGENT_PANEL_FRAMELESS_KEY } from './agentBuilderInjectionKeys';
import AgentPanelHeader from './AgentPanelHeader.vue';

interface AgentPanelProps {
	header: string;
	description?: string;
	headerVisibility?: 'visible' | 'visually-hidden';
	hideHeader?: boolean;
	containerClass?: string;
}

const props = withDefaults(defineProps<AgentPanelProps>(), {
	description: undefined,
	headerVisibility: 'visible',
	hideHeader: false,
});

const headerId = useId();
const injectedFrameless = inject(AGENT_PANEL_FRAMELESS_KEY, undefined);
const isFrameless = computed(() => injectedFrameless?.value === true);
</script>

<template>
	<section
		:class="[$style.panelContainer, { [$style.frameless]: isFrameless }, props.containerClass]"
		:aria-labelledby="props.hideHeader ? undefined : headerId"
	>
		<template v-if="!props.hideHeader">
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
		</template>
		<slot />
	</section>
</template>

<style module lang="scss">
.panelContainer {
	width: 100%;
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	--agent-panel-padding-inline: var(--spacing--sm);
	padding-inline: var(--agent-panel-padding-inline);
	padding-block: var(--spacing--md);
	background-color: var(--background--surface);
	border-radius: var(--radius);
	border: var(--border);
	box-shadow: var(--shadow--xs);
}

.frameless {
	--agent-panel-padding-inline: 0px;
	padding: 0;
	background-color: transparent;
	border: none;
	border-radius: 0;
	box-shadow: none;
}
</style>
