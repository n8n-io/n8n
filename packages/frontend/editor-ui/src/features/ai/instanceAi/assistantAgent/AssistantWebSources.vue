<script lang="ts" setup>
import { N8nAiActivityStepGroup } from '@n8n/design-system';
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
const groupLabel = computed(() => {
	const count = sources.value.length;
	if (count <= 2) return undefined;
	return i18n.baseText('instanceAi.activitySummary.references', {
		adjustToNumber: count,
		interpolate: { count: String(count) },
	});
});
</script>

<template>
	<component
		:is="groupLabel ? N8nAiActivityStepGroup : 'div'"
		v-if="sources.length"
		:class="$style.sources"
		:label="groupLabel"
	>
		<a
			v-for="source in sources"
			:key="source.url"
			:href="source.url"
			target="_blank"
			rel="noopener noreferrer"
		>
			{{ source.label }}
		</a>
	</component>
</template>

<style module lang="scss">
.sources {
	margin-top: var(--spacing--sm);

	a {
		display: block;
		width: fit-content;
		margin-top: var(--spacing--4xs);
		font-size: var(--font-size--xs);
		overflow-wrap: anywhere;
		color: var(--text-color--subtler);

		&:hover,
		&:focus-visible {
			text-decoration: underline 1px;
			text-underline-offset: 3px;
		}
	}
}
</style>
