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
			:class="{ [$style.step]: groupLabel }"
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
		font-size: var(--n8n-markdown--font-size--base, var(--font-size--sm));
		line-height: var(--line-height--lg);
		overflow-wrap: anywhere;
		color: var(--text-color--subtler);

		&:hover,
		&:focus-visible {
			color: var(--text-color--subtle);
			text-decoration: underline 1px;
			text-underline-offset: 3px;
		}
	}
}

.step {
	position: relative;
	margin-left: calc(var(--spacing--md) + var(--spacing--3xs) - var(--spacing--4xs));
	padding-block: calc((var(--height--md) - 1lh) / 2);

	&::before,
	&::after {
		content: '';
		position: absolute;
		left: calc(-0.5 * var(--spacing--md) - var(--spacing--3xs));
		transform: translateX(-50%);
	}

	&::before {
		top: calc((var(--height--md) - var(--spacing--3xs)) / 2);
		width: var(--spacing--3xs);
		height: var(--spacing--3xs);
		border-radius: 50%;
		background: var(--text-color--subtler);
	}

	&:not(:last-child)::after {
		top: calc(var(--height--md) / 2 + var(--spacing--3xs));
		bottom: calc(var(--spacing--3xs) - var(--height--md) / 2);
		width: 1px;
		background: var(--border-color);
	}
}
</style>
