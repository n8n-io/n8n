<script lang="ts" setup>
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import type { AgentsChatHostEvent } from '@/features/ai/shared/agentsChat/types';

import { parseWebSources } from './assistantHostEvents';

const props = defineProps<{ event: AgentsChatHostEvent }>();
const i18n = useI18n();
const sources = computed(() =>
	parseWebSources(props.event).map(({ url, title }) => ({
		url,
		label: title || new URL(url).hostname,
	})),
);
</script>

<template>
	<div v-if="sources.length" :class="$style.sources">
		<strong>{{ i18n.baseText('agents.builder.skills.references.title') }}</strong>
		<a
			v-for="source in sources"
			:key="source.url"
			:href="source.url"
			target="_blank"
			rel="noopener noreferrer"
		>
			{{ source.label }}
		</a>
	</div>
</template>

<style module lang="scss">
.sources {
	display: grid;
	gap: var(--spacing--4xs);
	margin-top: var(--spacing--sm);
	font-size: var(--font-size--sm);
	overflow-wrap: anywhere;
}
</style>
