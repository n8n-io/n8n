<script setup lang="ts">
import { N8nIconButton, N8nTooltip } from '@n8n/design-system';
import type { IconName } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import AgentChipButton from './AgentChipButton.vue';

const props = withDefaults(
	defineProps<{
		name: string;
		/** Tooltip of the remove button. */
		removeLabel: string;
		icon?: IconName;
		disabled?: boolean;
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
		invalid: false,
		invalidReasons: () => [],
		warning: false,
		warningReasons: () => [],
		testId: undefined,
	},
);

const emit = defineEmits<{ open: []; remove: [] }>();

const i18n = useI18n();
</script>

<template>
	<div :class="[$style.removableChip, { [$style.removable]: !props.disabled }]">
		<AgentChipButton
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
		<span v-if="!props.disabled" :class="$style.remove">
			<N8nTooltip :content="props.removeLabel" placement="top" as-child>
				<N8nIconButton
					icon="x"
					variant="ghost"
					size="small"
					:aria-label="
						i18n.baseText('agents.pillField.remove', { interpolate: { name: props.name } })
					"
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

// Covers the end of the chip, so showing the button does not move the chips after it.
// The button's hover background is translucent, so this layer keeps the label from showing through.
.remove {
	position: absolute;
	top: 50%;
	right: var(--spacing--4xs);
	display: flex;
	transform: translateY(-50%);
	border-radius: var(--radius--full);
	background: light-dark(var(--background--surface), var(--background--subtle));
	opacity: 0;
}

.removable:hover .remove,
.removable:focus-within .remove {
	opacity: 1;
}

// A touch screen has no hover, and the x is the only remove action on the chip.
// The chip reserves the width of the button, so the x sits after the label.
@media (hover: none) {
	.removable .remove {
		opacity: 1;
	}

	.removable .chip {
		padding-right: calc(var(--height--sm) + var(--spacing--4xs));
	}
}
</style>
