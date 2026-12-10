<script setup lang="ts">
import { N8nHeading, N8nMarkdown, N8nText } from '@n8n/design-system';

withDefaults(
	defineProps<{
		text: string;
		variant?: 'body' | 'muted' | 'caption' | 'heading' | 'subheading';
		bold?: boolean;
		markdown?: boolean;
	}>(),
	{
		variant: 'body',
		bold: false,
		markdown: false,
	},
);
</script>

<template>
	<N8nMarkdown
		v-if="markdown"
		:content="text"
		class="n8n-markdown"
		:class="[$style.markdown, variant === 'muted' && $style.muted]"
	/>
	<N8nHeading v-else-if="variant === 'heading'" tag="h3" size="small" bold>
		{{ text }}
	</N8nHeading>
	<N8nText v-else-if="variant === 'subheading'" step="sm" bold>
		{{ text }}
	</N8nText>
	<N8nText v-else-if="variant === 'caption'" step="2xs" color="text-light" :bold="bold">
		{{ text }}
	</N8nText>
	<N8nText v-else-if="variant === 'muted'" step="sm" color="text-light" :bold="bold">
		{{ text }}
	</N8nText>
	<N8nText v-else step="sm" :bold="bold">
		{{ text }}
	</N8nText>
</template>

<style lang="scss" module>
.markdown {
	--n8n-markdown--font-size--base: var(--font-size--sm);
	--n8n-markdown--line-height: var(--line-height--lg);
	--n8n-markdown--color: currentColor;
	--n8n-markdown--spacing: var(--spacing--3xs);
}

.muted {
	color: var(--text-color--subtler);
}
</style>
