<script setup lang="ts">
import { computed, inject } from 'vue';
import { AGENT_PANEL_FRAMELESS_KEY } from './agentBuilderInjectionKeys';

const injectedFrameless = inject(AGENT_PANEL_FRAMELESS_KEY, undefined);
const isFrameless = computed(() => injectedFrameless?.value === true);
</script>

<template>
	<div :class="[$style.tabPanel, { [$style.frameless]: isFrameless }]"><slot /></div>
</template>
<style lang="scss" module>
.tabPanel {
	display: flex;
	flex: 0 0 auto;
	flex-direction: column;
	gap: var(--spacing--lg);
	width: 100%;
	padding: 0 0 var(--spacing--2xl);
}

.frameless {
	padding-bottom: 0;
}
</style>
