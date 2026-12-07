<script setup lang="ts">
import { computed, useCssModule } from 'vue';

import Icon from '@n8n/design-system/components/N8nIcon/Icon.vue';

import type { ComboboxItemOverflow, ComboboxItemSlots, ComboboxOptionBase } from './Combobox.types';
import { ComboboxItem, ComboboxItemIndicator } from './reka-ui';

defineOptions({ inheritAttrs: false });

defineSlots<ComboboxItemSlots>();

type ComboboxItemComponentProps = ComboboxOptionBase & {
	/**
	 * How the label fits when it is wider than the row.
	 * @defaultValue 'truncate'
	 */
	itemOverflow?: ComboboxItemOverflow;
};

const props = withDefaults(defineProps<ComboboxItemComponentProps>(), {
	itemOverflow: 'truncate',
});
const $style = useCssModule();

/** Reka filters against a single string — join base text with optional keywords. */
const filterText = computed(() =>
	[props.textValue ?? props.label, ...(props.keywords ?? [])].join(' '),
);
</script>

<template>
	<ComboboxItem
		v-if="props.value !== ''"
		:class="[$style.root, props.itemOverflow === 'wrap' && $style.rootWrap]"
		:disabled="props.disabled"
		:value="props.value"
		:text-value="filterText"
		:data-disabled="props.disabled || undefined"
		@mousedown.prevent
		@select="props.onSelect?.($event)"
	>
		<slot name="item-leading" :item="props" :ui="{ class: $style.itemLeading }">
			<Icon v-if="props.icon" :icon="props.icon" :class="$style.itemLeading" size="large" />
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
