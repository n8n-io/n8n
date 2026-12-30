<script setup lang="ts">
import { computed, inject, useCssModule } from 'vue';

import Icon from '@n8n/design-system/components/N8nIcon/Icon.vue';
import IconOrEmojiGlyph from '@n8n/design-system/components/N8nIcon/IconOrEmojiGlyph.vue';
import type { IconOrEmojiGlyphProps } from '../../../utils/iconOrEmoji';

import { defaultLeadingIconSize, defaultLeadingIconStrokeWidth } from '../../utils/fieldIconSize';
import { ComboboxSearchTermKey } from './Combobox.context';
import type { ComboboxItemOverflow, ComboboxItemSlots, ComboboxOptionBase } from './Combobox.types';
import { ComboboxItem, ComboboxItemIndicator } from './reka-ui';

defineOptions({ inheritAttrs: false });

defineSlots<ComboboxItemSlots>();

const props = withDefaults(
	defineProps<
		ComboboxOptionBase & {
			/** Leading glyph size. The combobox sets this from the field size. */
			iconSize?: IconOrEmojiGlyphProps['size'];
			/**
			 * How the label fits when it is wider than the row.
			 * @default 'truncate'
			 */
			itemOverflow?: ComboboxItemOverflow;
			/** Leading glyph stroke width. The combobox sets this from the field size. */
			strokeWidth?: IconOrEmojiGlyphProps['strokeWidth'];
		}
	>(),
	{
		disabled: false,
		alwaysVisible: false,
		iconSize: defaultLeadingIconSize,
		itemOverflow: 'truncate',
		strokeWidth: defaultLeadingIconStrokeWidth,
	},
);
const $style = useCssModule();
const searchTerm = inject(ComboboxSearchTermKey, undefined);

/** Reka filters against a single string — join base text with optional keywords. */
const filterText = computed(() => {
	const base = [props.textValue ?? props.label, ...(props.keywords ?? [])].join(' ');
	const search = searchTerm?.value ?? '';
	// Reka records item text on mount. Include the current search so this item still matches.
	if (props.alwaysVisible && search) return `${base} ${search}`;
	return base;
});

const leadingUi = computed(() => ({
	class: $style.itemLeading,
	size: props.iconSize,
	strokeWidth: props.strokeWidth,
}));
</script>

<template>
	<ComboboxItem
		v-if="props.value !== ''"
		:key="props.alwaysVisible ? filterText : props.value"
		:class="[$style.root, props.itemOverflow === 'wrap' && $style.rootWrap]"
		:disabled="props.disabled"
		:value="props.value"
		:text-value="filterText"
		:data-disabled="props.disabled || undefined"
		@mousedown.prevent
		@select="props.onSelect?.($event)"
	>
		<slot name="item-leading" :item="props" :ui="leadingUi">
			<IconOrEmojiGlyph
				v-if="props.icon"
				:icon="props.icon"
				:class="$style.itemLeading"
				:disabled="props.disabled"
				:size="props.iconSize"
				:stroke-width="props.strokeWidth"
			/>
		</slot>

		<span
			:class="[
				$style.itemText,
				props.itemOverflow === 'truncate' ? $style.itemTextTruncate : $style.itemTextWrap,
			]"
			:data-overflow="props.itemOverflow"
		>
			<slot name="item-label" :item="props">
				{{ props.label }}
			</slot>
		</span>

		<slot name="item-trailing" :item="props" :ui="{ class: $style.itemTrailing }" />

		<ComboboxItemIndicator as-child>
			<Icon icon="check" :class="$style.itemIndicator" />
		</ComboboxItemIndicator>
	</ComboboxItem>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/floating-item' as floating-item;
@use '@n8n/design-system/css/mixins/utils';

.root {
	@include floating-item.floating-item;

	width: 100%;
	min-width: 0;
	color: var(--text-color);

	&:not([data-disabled]) {
		&[data-highlighted] {
			background-color: var(--background--hover);
			cursor: pointer;
		}

		&:hover {
			cursor: pointer;
		}
	}

	&[data-disabled] {
		color: var(--text-color--disabled);
		cursor: not-allowed;
	}
}

.rootWrap {
	align-items: flex-start;
	height: auto;
	white-space: normal;
}

.itemLeading {
	flex-shrink: 0;
}

.itemText {
	flex: 1;
	min-width: 0;
}

.itemTextTruncate {
	@include utils.utils-ellipsis;
}

.itemTextWrap {
	overflow: visible;
	text-overflow: clip;
	white-space: normal;
	overflow-wrap: anywhere;
}

.itemIndicator,
.itemTrailing {
	margin-left: auto;
	flex-shrink: 0;
}
</style>
