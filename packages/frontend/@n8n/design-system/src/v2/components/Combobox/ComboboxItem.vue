<script setup lang="ts">
import { computed, useCssModule } from 'vue';

import Icon from '@n8n/design-system/components/N8nIcon/Icon.vue';
import IconOrEmojiGlyph from '@n8n/design-system/components/N8nIcon/IconOrEmojiGlyph.vue';
import type { IconOrEmojiGlyphProps } from '../../../utils/iconOrEmoji';

import { defaultLeadingIconSize, defaultLeadingIconStrokeWidth } from '../../utils/fieldIconSize';
import type { ComboboxItemSlots, ComboboxOptionBase } from './Combobox.types';
import { ComboboxItem, ComboboxItemIndicator } from './reka-ui';

defineOptions({ inheritAttrs: false });

defineSlots<ComboboxItemSlots>();

const props = withDefaults(
	defineProps<
		ComboboxOptionBase & {
			/** Leading glyph size. The combobox sets this from the field size. */
			iconSize?: IconOrEmojiGlyphProps['size'];
			/** Leading glyph stroke width. The combobox sets this from the field size. */
			strokeWidth?: IconOrEmojiGlyphProps['strokeWidth'];
		}
	>(),
	{
		disabled: false,
		iconSize: defaultLeadingIconSize,
		strokeWidth: defaultLeadingIconStrokeWidth,
	},
);
const $style = useCssModule();

/** Reka filters against a single string — join base text with optional keywords. */
const filterText = computed(() =>
	[props.textValue ?? props.label, ...(props.keywords ?? [])].join(' '),
);

const leadingUi = computed(() => ({
	class: $style.itemLeading,
	size: props.iconSize,
	strokeWidth: props.strokeWidth,
}));
</script>

<template>
	<!-- @vue-expect-error Vize 0.715.0 checks this fallthrough attribute as a prop. Remove this line when the Vize pin goes up. -->
	<ComboboxItem
		v-if="props.value !== ''"
		:class="$style.root"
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

		<span :class="$style.itemText">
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

.itemLeading {
	flex-shrink: 0;
}

.itemText {
	flex: 1;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.itemIndicator,
.itemTrailing {
	margin-left: auto;
	flex-shrink: 0;
}
</style>
