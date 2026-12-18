<script setup lang="ts">
import { N8nIconButton, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

const i18n = useI18n();

withDefaults(
	defineProps<{
		position?: 'inline' | 'standalone' | 'detached';
		size?: 'small' | 'medium';
	}>(),
	{ position: 'inline', size: 'medium' },
);

const emit = defineEmits<{
	click: [];
}>();
</script>

<template>
	<N8nTooltip>
		<template #content>
			<div>{{ i18n.baseText('parameterOverride.applyOverrideButtonTooltip') }}</div>
		</template>

		<N8nIconButton
			icon="sparkles"
			variant="ghost"
			:size="size"
			icon-size="small"
			:class="[$style.overrideButton, $style[position], $style[size]]"
			:aria-label="i18n.baseText('parameterOverride.applyOverrideButtonTooltip')"
			data-test-id="from-ai-override-button"
			@click="emit('click')"
		/>
	</N8nTooltip>
</template>

<style lang="scss" module>
.overrideButton {
	--from-ai-button-border-color: var(--border-color);
	display: flex;
	align-items: center;
	justify-content: center;
	height: var(--from-ai-button-size);
	width: var(--from-ai-button-size);
	background-color: var(--color--foreground);
	color: var(--color--foreground--shade-2);
	cursor: pointer;

	&:hover {
		--from-ai-button-border-color: var(--color--secondary);
		background-color: var(--color--secondary);

		svg {
			// ensure enough contrast in both light and dark mode
			color: var(--color--neutral-250);
		}
	}

	&:focus-visible {
		--from-ai-button-border-color: var(--focus--border-color);
	}
}

.small {
	--from-ai-button-size: var(--height--sm);
}

.medium {
	--from-ai-button-size: var(--height--md);
}

.overrideButton.inline,
.overrideButton.standalone,
.overrideButton.detached {
	border: var(--border-width) var(--border-style) var(--from-ai-button-border-color);
}

.overrideButton.inline {
	border-left: 0;
	border-radius: 0 var(--radius) var(--radius) 0;
}

.overrideButton.standalone {
	border-bottom: 0;
	border-radius: var(--radius) var(--radius) 0 0;
}

.overrideButton.detached {
	border-radius: var(--radius);
}
</style>
