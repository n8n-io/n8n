<script lang="ts" setup>
import { N8nAiActivityStepGroup, N8nLink } from '@n8n/design-system';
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
	if (count <= 2) return '';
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
		<N8nLink
			v-for="source in sources"
			:key="source.url"
			:class="{ [$style.step]: groupLabel }"
			:to="source.url"
			theme="secondary"
			new-window
			rel="noopener noreferrer"
		>
			{{ source.label }}
		</N8nLink>
	</component>
</template>

<style module lang="scss">
.sources {
	--source-font-size: var(--n8n-markdown--font-size--base, var(--font-size--sm));
	margin-top: var(--spacing--sm);

	a {
		display: block;
		width: fit-content;
		--font-size--sm: var(--source-font-size);
		--link--color--secondary: var(--text-color--subtler);
		--link--color--secondary--hover: var(--text-color--subtle);
		font-size: var(--font-size--sm);
		line-height: var(--line-height--lg);
		overflow-wrap: anywhere;
		text-underline-offset: 3px;

		&:hover,
		&:focus-visible {
			--link--color--secondary: var(--text-color--subtle);
		}
	}
}

.step {
	position: relative;
	margin-inline-start: calc(var(--spacing--md) + var(--spacing--3xs) - var(--spacing--4xs));
	padding-block: calc((var(--height--md) - 1lh) / 2);

	&::before,
	&::after {
		content: '';
		position: absolute;
		inset-inline-start: calc(-0.5 * var(--spacing--md) - var(--spacing--3xs));
		transform: translateX(-50%);
	}

	&:dir(rtl)::before,
	&:dir(rtl)::after {
		transform: translateX(50%);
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
