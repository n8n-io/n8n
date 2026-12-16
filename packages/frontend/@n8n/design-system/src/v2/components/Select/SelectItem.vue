<script setup lang="ts">
// Aliased: this SFC is itself named `SelectItem`, so an unaliased import leaves
// `<SelectItem>` in the template ambiguous with the component's own
// self-reference. Runtime always picked reka-ui's, but the type checker resolved
// it to this component's own props during declaration emit.
import { SelectItem as RekaSelectItem, SelectItemIndicator, SelectItemText } from 'reka-ui';
import { computed, useCssModule } from 'vue';

import type { SelectItemOverflow, SelectItemSlots, SelectOptionBase } from './Select.types';
import Icon from '../../../components/N8nIcon/Icon.vue';
import IconOrEmojiGlyph from '../../../components/N8nIcon/IconOrEmojiGlyph.vue';
import type { IconOrEmojiGlyphProps } from '../../../utils/iconOrEmoji';
import { defaultLeadingIconSize, defaultLeadingIconStrokeWidth } from '../../utils/fieldIconSize';

defineOptions({ inheritAttrs: false });

type SelectItemComponentProps = SelectOptionBase & {
	class?: string | Record<string, boolean> | Array<string | Record<string, boolean>>;
	/** Leading glyph stroke width. The select sets this from the field size. */
	strokeWidth?: IconOrEmojiGlyphProps['strokeWidth'];
	/** Leading glyph size. The select sets this from the field size. */
	iconSize?: IconOrEmojiGlyphProps['size'];
	/**
	 * How the label fits when it is wider than the row.
	 * @default 'truncate'
	 */
	itemOverflow?: SelectItemOverflow;
};

const props = withDefaults(defineProps<SelectItemComponentProps>(), {
	disabled: false,
	iconSize: defaultLeadingIconSize,
	strokeWidth: defaultLeadingIconStrokeWidth,
	itemOverflow: 'truncate',
});
defineSlots<SelectItemSlots>();
const $style = useCssModule();

const leadingProps = computed(() => ({
	class: $style.itemLeading,
	strokeWidth: props.strokeWidth,
	size: props.iconSize,
}));

const trailingProps = computed(() => ({
	class: $style.itemTrailing,
	strokeWidth: props.strokeWidth,
}));

const typeaheadText = computed(() => props.textValue ?? props.label);
</script>

<template>
	<!-- @vue-expect-error Vize 0.715.0 checks this fallthrough attribute as a prop. Remove this line when the Vize pin goes up. -->
	<RekaSelectItem
		data-test-id="select-item"
		:disabled="props.disabled"
		:value="props.value"
		:text-value="typeaheadText"
		:class="props.class"
		@select="props.onSelect?.($event)"
	>
		<slot name="item-leading" :item="props" :ui="leadingProps">
			<IconOrEmojiGlyph
				v-if="props.icon"
				:icon="props.icon"
				color="text-base"
				:disabled="props.disabled"
				v-bind="leadingProps"
			/>
		</slot>

		<SelectItemText
			:class="[$style.itemText, props.itemOverflow === 'truncate' && $style.itemTextTruncate]"
			:data-overflow="props.itemOverflow"
		>
			<slot name="item-label" :item="props">
				{{ props.label }}
			</slot>
		</SelectItemText>

		<slot name="item-trailing" :item="props" :ui="trailingProps" />
		<SelectItemIndicator as-child>
			<Icon icon="check" color="text-light" :class="$style.itemIndicator" />
		</SelectItemIndicator>
	</RekaSelectItem>
</template>

<style lang="scss" module>
@use '../../../css/mixins/utils';

.itemLeading {
	flex-shrink: 0;
	margin-top: var(--spacing--5xs);
}

.itemText {
	flex-grow: 1;
	min-width: 0;
	overflow-wrap: break-word;
	line-height: var(--line-height--lg);
}

.itemTextTruncate {
	@include utils.utils-ellipsis;
}

.itemIndicator,
.itemTrailing {
	margin-left: auto;
	flex-shrink: 0;
}

.itemIndicator {
	margin-top: var(--spacing--5xs);
}

.itemTrailing {
	align-self: center;
}
</style>
