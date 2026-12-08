<script setup lang="ts">
import type { SlotCodeDiffProps } from '@n8n/frontend-module-sdk';

import { useUIStore } from '@/app/stores/ui.store';
import { CodeDiff } from 'v-code-diff';

const uiStore = useUIStore();

const props = withDefaults(
	defineProps<
		SlotCodeDiffProps & {
			outputFormat?: 'side-by-side' | 'line-by-line';
			language?: string;
			/** The number of unchanged lines to show around each change. */
			context?: number;
			hideStat?: boolean;
			hideHeader?: boolean;
			forceInlineComparison?: boolean;
			diffStyle?: 'word' | 'char';
			theme?: 'light' | 'dark';
		}
	>(),
	{
		outputFormat: 'line-by-line',
		language: 'json',
		hideHeader: true,
		diffStyle: 'word',
		theme: undefined,
	},
);
</script>

<template>
	<CodeDiff v-bind="props" :class="$style.codeDiff" :theme="props.theme || uiStore.appliedTheme" />
</template>

<style lang="scss" module>
/* Diff colors are now centralized in @n8n/design-system tokens */

.codeDiff {
	&:global(.code-diff-view) {
		height: 100%;
		margin: 0;
		border: none;
		border-radius: 0;

		:global(.blob-num) {
			display: none;
		}

		&:global([theme='dark']) {
			/* stylelint-disable-next-line @n8n/css-var-naming */
			--fgColor-default: var(--text-color);
			/* stylelint-disable-next-line @n8n/css-var-naming */
			--bgColor-default: light-dark(var(--color--neutral-50), var(--color--neutral-950));
			/* stylelint-disable-next-line @n8n/css-var-naming */
			--color-fg-subtle: var(--text-color--subtler); // Muted text

			// deletions
			--diff--blob--deletion-num--color--background: var(--diff--color--deleted--light);
			--diff--blob--deletion-num--color--text: light-dark(
				var(--color--neutral-white),
				var(--color--neutral-800)
			);
			--diff--color--danger--emphasis: var(--diff--color--deleted);

			// insertions
			--diff--blob--addition-num--color--text: light-dark(
				var(--color--neutral-white),
				var(--color--neutral-800)
			);
			--diff--blob--addition-num--color--background: var(--diff--color--new--light);
			--diff--color--success--emphasis: var(--diff--color--new);

			--diff--blob--hunk-num--color--background: light-dark(
				var(--color--neutral-200),
				var(--color--neutral-600)
			);
			:global(.blob-code-hunk) {
				background-color: var(--diff--blob--hunk-num--color--background);
			}
		}
	}
}
</style>
