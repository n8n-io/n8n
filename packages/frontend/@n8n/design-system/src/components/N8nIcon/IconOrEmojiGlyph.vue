<script setup lang="ts">
import { computed } from 'vue';

import type { IconColor, IconSize } from '../../types/icon';
import { isIconOrEmoji, type IconOrEmoji } from '../N8nIconPicker/types';
import Icon from './Icon.vue';
import { resolveIconSize } from './iconSize';

defineOptions({ name: 'IconOrEmojiGlyph' });

const props = withDefaults(
	defineProps<{
		/** An icon or an emoji. */
		icon: IconOrEmoji;
		/** Color used when the icon object does not set one. */
		color?: IconColor | (string & {});
		strokeWidth?: number;
		size?: IconSize | number;
		/**
		 * Lowers the emoji opacity. An emoji ignores the disabled text color.
		 * @default false
		 */
		disabled?: boolean;
	}>(),
	{
		disabled: false,
	},
);

const emoji = computed(() =>
	isIconOrEmoji(props.icon) && props.icon.type === 'emoji' ? props.icon.value : undefined,
);

const iconName = computed(() =>
	isIconOrEmoji(props.icon) && props.icon.type === 'icon' ? props.icon.value : undefined,
);

const iconColor = computed(() => {
	if (isIconOrEmoji(props.icon) && props.icon.type === 'icon' && props.icon.color) {
		return props.icon.color;
	}
	return props.color;
});

/**
 * Same box as `Icon` for this `size`.
 * An omitted size follows the parent font size.
 * Min and max lock the box, so a wide emoji cannot push the label.
 */
const emojiBox = computed(() => resolveIconSize(props.size));

// Inline `display` wins over a parent `display` class, so the emoji keeps this box.
const emojiStyle = computed(() => {
	const length = emojiBox.value;
	return {
		display: 'flex',
		alignItems: 'center',
		justifyContent: 'center',
		width: length,
		height: length,
		minWidth: length,
		maxWidth: length,
		fontSize: length,
		lineHeight: 'var(--line-height--xs)',
	};
});
</script>

<template>
	<span
		v-if="emoji"
		:class="[$style.emoji, props.disabled && $style.disabled]"
		:style="emojiStyle"
		aria-hidden="true"
	>
		{{ emoji }}
	</span>
	<Icon
		v-else-if="iconName"
		:icon="iconName"
		:color="iconColor"
		:stroke-width="strokeWidth"
		:size="size"
	/>
</template>

<style module lang="scss">
.emoji {
	flex-shrink: 0;
}

.disabled {
	opacity: 0.6;
}
</style>
