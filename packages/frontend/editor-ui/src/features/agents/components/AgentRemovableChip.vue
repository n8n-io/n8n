<script setup lang="ts">
import { N8nIconButton, N8nTooltip } from '@n8n/design-system';
import type { IconName } from '@n8n/design-system';
import { computed, useAttrs } from 'vue';

import AgentChipButton from './AgentChipButton.vue';

// A wrapping tooltip passes its focus handlers and `aria-describedby`; they must reach the
// focusable chip, not the wrapper. The class stays on the wrapper for layout.
defineOptions({ inheritAttrs: false });

const props = withDefaults(
	defineProps<{
		name: string;
		/** Tooltip of the x button, such as "Remove from agent" or "Delete file". */
		actionLabel: string;
		/** Names the item, such as "Remove Billing", because a page can hold many x buttons. */
		actionAriaLabel: string;
		icon?: IconName;
		disabled?: boolean;
		/** Hides the x while the chip stays usable, for a user who can open the item but not change it. */
		removable?: boolean;
		invalid?: boolean;
		invalidReasons?: string[];
		warning?: boolean;
		warningReasons?: string[];
		/** Set on the chip. The remove button gets `<testId>-remove`. */
		testId?: string;
	}>(),
	{
		icon: undefined,
		disabled: false,
		removable: true,
		invalid: false,
		invalidReasons: () => [],
		warning: false,
		warningReasons: () => [],
		testId: undefined,
	},
);

const emit = defineEmits<{ open: []; remove: [] }>();

const showAction = computed(() => props.removable && !props.disabled);
const attrs = useAttrs();
const chipAttrs = computed(() => {
	const { class: _class, ...rest } = attrs;
	return rest;
});
</script>

<template>
	<div :class="[$style.removableChip, { [$style.removable]: showAction }, attrs.class]">
		<AgentChipButton
			v-bind="chipAttrs"
			:icon="props.icon"
			:disabled="props.disabled"
			:invalid="props.invalid"
			:invalid-reasons="props.invalidReasons"
			:warning="props.warning"
			:warning-reasons="props.warningReasons"
			:class="$style.chip"
			:data-testid="props.testId"
			@click="emit('open')"
		>
			{{ props.name }}
		</AgentChipButton>
		<!-- A sibling of the chip, because a button cannot hold another button. -->
		<span v-if="showAction" :class="$style.remove">
			<N8nTooltip :content="props.actionLabel" placement="top" as-child>
				<N8nIconButton
					icon="x"
					variant="solid"
					size="xsmall"
					:class="$style.removeButton"
					:aria-label="props.actionAriaLabel"
					:data-testid="props.testId ? `${props.testId}-remove` : undefined"
					@click="emit('remove')"
				/>
			</N8nTooltip>
		</span>
	</div>
</template>

<style module lang="scss">
.removableChip {
	position: relative;
	display: inline-flex;
	min-width: 0;
	max-width: 100%;
}

.chip {
	width: 100%;
}

// A badge on the top-right corner, so showing it does not move the chips after it.
// The z-index keeps the part outside the chip above the next chip.
.remove {
	position: absolute;
	top: calc(-1 * var(--spacing--2xs));
	right: calc(-1 * var(--spacing--3xs));
	z-index: 1;
	display: flex;
	opacity: 0;
}

// Three classes, so the height wins over the button's own size class.
.removable .remove .removeButton {
	--button--height: var(--height--2xs);
}

// Not `:focus-within`: a modal returns focus to the chip after a mouse click, and the x
// then stays while the user hovers other chips. This matches the chip's focus ring.
.removable:hover .remove,
.removable:has(:focus-visible) .remove {
	opacity: 1;
}

// A touch screen has no hover, and the x is the only remove action on the chip.
@media (hover: none) {
	.removable .remove {
		opacity: 1;
	}
}
</style>
