<script setup lang="ts">
import type { McpServerEventPayload } from '@n8n/api-types';
import { computed } from 'vue';

import { jsonStringUrl, jsonTokens } from '../utils/mcp-server-events';

/** The compact form shows only the start of a long payload, because it has one line. */
const COMPACT_MAX_LENGTH = 400;

// The payload of an event as colored JSON: on one line, or indented on many lines.
const props = withDefaults(
	defineProps<{
		value: McpServerEventPayload;
		/** Indents the JSON and keeps its line breaks. */
		pretty?: boolean;
		/** Makes each string value that is an `http` or `https` URL a link that opens in a new tab. */
		links?: boolean;
	}>(),
	{ pretty: false, links: false },
);

const tokens = computed(() =>
	jsonTokens(
		props.pretty
			? JSON.stringify(props.value, null, 2)
			: JSON.stringify(props.value).slice(0, COMPACT_MAX_LENGTH),
	).map((token) => ({
		...token,
		url: props.links && token.kind === 'string' ? jsonStringUrl(token.text) : null,
	})),
);
</script>

<template>
	<code :class="[$style.json, pretty ? $style.pretty : $style.compact]"
		><template v-for="(token, index) in tokens" :key="index"
			><span v-if="token.url" :class="$style.string"
				>"<a
					:href="token.url"
					target="_blank"
					rel="noopener noreferrer"
					:class="$style.link"
					data-test-id="mcp-event-json-link"
					>{{ token.text.slice(1, -1) }}</a
				>"</span
			><span v-else :class="$style[token.kind]">{{ token.text }}</span></template
		></code
	>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';

.json {
	font-family: var(--font-family--monospace);
	font-size: var(--font-size--2xs);
	color: var(--text-color--subtle);
}

.compact {
	display: block;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.pretty {
	display: block;
	line-height: var(--line-height--lg);
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}

.key {
	color: var(--text-color);
}

.string {
	color: var(--text-color--success);
}

.number {
	color: var(--text-color--info);
}

.literal {
	color: var(--text-color--warning);
}

.link {
	color: inherit;
	text-decoration: underline;
	text-underline-offset: var(--spacing--5xs);
	border-radius: var(--radius--4xs);

	&:hover {
		color: var(--color--primary);
	}

	&:focus-visible {
		@include focus.focus-ring;
	}
}
</style>
