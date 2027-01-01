<script setup lang="ts">
import { N8nCallout, type CalloutTheme, type IconName } from '@n8n/design-system';

/**
 * A callout as a strip across the top of the skill editor, for a notice about the whole skill:
 * where it comes from, why it is read-only, or what is wrong with it. Every notice of the
 * editor uses this wrapper, so they share the strip props and the one style override.
 */

// The props that make a callout a strip. They stay fixed, so each notice looks the same.
const STRIP_PROPS = {
	// A strip runs to the edges of the editor, so it has no corners to round.
	roundCorners: false,
	// The header divider is above the strip, so only the bottom needs a line.
	onlyBottomBorder: true,
	// The small size of the icons in the modal header.
	iconSize: 'small',
} as const;

withDefaults(
	defineProps<{
		/** The callout theme. `info` gives information. `warning` and `danger` ask the user to act. */
		theme?: CalloutTheme;
		/** The icon before the content. Absent gives the icon of the theme. */
		icon?: IconName;
	}>(),
	{ theme: 'info', icon: undefined },
);

defineSlots<{
	/** The notice. Text, links and small controls go in one row and wrap. */
	default(): unknown;
	/** Controls at the end of the strip, such as a button. */
	actions?(): unknown;
}>();
</script>

<template>
	<N8nCallout v-bind="STRIP_PROPS" :theme="theme" :icon="icon" :class="$style.strip">
		<span :class="$style.content"><slot /></span>
		<template v-if="$slots.actions" #trailingContent>
			<div :class="$style.actions"><slot name="actions" /></div>
		</template>
	</N8nCallout>
</template>

<style module lang="scss">
/* The overrides, in one place. The inline inset is the inset of the modal header, so the icon is
   in line with the title row. The minimum height gives a notice with text only the height of a
   notice with a button. */
.strip {
	min-height: var(--spacing--2xl);
	padding: var(--spacing--2xs) var(--spacing--lg);
}

/* A link takes the text color of the notice, and not the purple of a callout link. Its underline
   still marks it as a link. The class is doubled, so the rule wins over the rule of the callout. */
.strip.strip a {
	color: inherit;
}

/* Text and small controls, such as the version selects, sit in one row. */
.content {
	display: inline-flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--2xs);
}

.actions {
	display: flex;
	flex-shrink: 0;
	align-items: center;
	gap: var(--spacing--2xs);
}

@media (max-width: 480px) {
	.strip {
		flex-direction: column;
		align-items: stretch;
		gap: var(--spacing--2xs);
		padding-inline: var(--spacing--md);
	}

	.actions {
		flex-wrap: wrap;
		justify-content: flex-end;
	}
}
</style>
