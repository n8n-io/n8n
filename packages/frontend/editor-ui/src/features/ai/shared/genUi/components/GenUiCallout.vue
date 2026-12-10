<script setup lang="ts">
import { N8nCallout, N8nMarkdown, N8nText } from '@n8n/design-system';

import type { GenUiCalloutTheme } from '../genUiCatalog';

withDefaults(
	defineProps<{
		theme?: GenUiCalloutTheme;
		title?: string;
		text: string;
	}>(),
	{
		theme: 'info',
		title: undefined,
	},
);
</script>

<template>
	<N8nCallout :theme="theme" slim :class="$style.callout" data-test-id="gen-ui-callout">
		<div :class="$style.body">
			<N8nText v-if="title" step="xs" bold>{{ title }}</N8nText>
			<N8nMarkdown :content="text" class="n8n-markdown" :class="$style.text" />
		</div>
	</N8nCallout>
</template>

<style lang="scss" module>
.callout {
	align-items: flex-start;
}

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
}

.text {
	--n8n-markdown--font-size--base: var(--font-size--xs);
	--n8n-markdown--line-height: var(--line-height--md);
	--n8n-markdown--color: currentColor;
	--n8n-markdown--spacing: var(--spacing--4xs);
}
</style>
