<script setup lang="ts">
import { N8nIcon, N8nText, N8nTooltip } from '@n8n/design-system';
import type { IconName } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';
import { RouterLink, type RouteLocationRaw } from 'vue-router';

import type { ChipRestriction } from './AgentCapabilitiesSection.types';
import { chipRestrictionText } from './AgentCapabilitiesSection.utils';

const props = withDefaults(
	defineProps<{
		icon?: IconName;
		disabled?: boolean;
		highlighted?: boolean;
		deactivated?: boolean;
		variant?: 'default' | 'suggestion';
		active?: boolean;
		/** Marks the chip as having an unresolved configuration error (e.g. a missing credential). */
		invalid?: boolean;
		/** Human-readable reasons behind `invalid`, shown in a tooltip on the warning icon. */
		invalidReasons?: string[];
		/** Replaces the warning triangle on an `invalid` chip, drawn in the error colour. */
		invalidIcon?: IconName;
		/** Marks the chip as usable in preview but blocking publish (e.g. an unpublished workflow). */
		warning?: boolean;
		/** Human-readable reasons behind `warning`; ignored while `invalid` is set. */
		warningReasons?: string[];
		/** Set when a policy locks this chip. It outranks `invalid` and `warning`. */
		restriction?: ChipRestriction | null;
		clickable?: boolean;
		/** Renders the chip as a link to this route. `clickable` and `disabled` do not apply. */
		to?: RouteLocationRaw;
	}>(),
	{
		disabled: false,
		highlighted: false,
		deactivated: false,
		variant: 'default',
		active: false,
		invalid: false,
		invalidReasons: () => [],
		invalidIcon: undefined,
		warning: false,
		warningReasons: () => [],
		restriction: null,
		clickable: true,
		to: undefined,
	},
);

const tag = computed(() => {
	if (props.to !== undefined) return RouterLink;
	return props.clickable ? 'button' : 'span';
});
const isButton = computed(() => props.to === undefined && props.clickable);
// Pass `to` only to RouterLink. A `button` or `span` does not accept it.
const linkProps = computed(() => (props.to !== undefined ? { to: props.to } : {}));

const i18n = useI18n();
const reasons = computed(() => (props.invalid ? props.invalidReasons : props.warningReasons));
// A restricted chip carries the lock alone: the popover already states why it cannot run.
const showAlertIcon = computed(
	() => !props.deactivated && !props.restriction && (props.invalid || props.warning),
);
const restrictionText = computed(() =>
	props.restriction ? chipRestrictionText(props.restriction) : '',
);

defineSlots<{
	icon?: () => unknown;
	default?: () => unknown;
}>();

const emit = defineEmits<{
	click: [event: MouseEvent];
}>();
</script>

<template>
	<component
		:is="tag"
		v-bind="linkProps"
		:type="isButton ? 'button' : undefined"
		:class="[
			$style.chip,
			props.variant === 'suggestion' ? $style.suggestion : $style.default,
			{
				[$style.highlighted]: props.highlighted,
				[$style.active]: props.active,
				[$style.deactivated]: props.deactivated,
				[$style.restricted]: !!props.restriction,
				[$style.invalid]: props.invalid && !props.deactivated && !props.restriction,
				[$style.warning]:
					props.warning && !props.invalid && !props.deactivated && !props.restriction,
				[$style.nonClickable]: !props.to && !props.clickable,
			},
		]"
		:disabled="isButton ? props.disabled : undefined"
		:aria-description="
			props.deactivated ? i18n.baseText('agents.builder.capabilities.deactivated') : undefined
		"
		@click="emit('click', $event)"
	>
		<span v-if="props.icon || $slots.icon" :class="$style.iconWrapper">
			<slot name="icon">
				<N8nIcon
					v-if="props.icon"
					:icon="props.icon"
					:size="16"
					:class="[$style.icon, { [$style.suggestionIcon]: props.variant === 'suggestion' }]"
				/>
			</slot>
		</span>
		<N8nText size="small" color="text-dark" :class="$style.text">
			<slot />
		</N8nText>
		<!--
			A tooltip, not the node popover: the popover's trigger is focusable, and interactive
			content inside a button is invalid HTML and adds a tab stop that cannot activate the
			chip. The ticket asks for a tooltip with the scope line, which this is.
		-->
		<N8nTooltip v-if="props.restriction" placement="top">
			<!-- The lock explains the chip; it must not also open what the chip opens. -->
			<span :class="$style.lock" @click.stop>
				<N8nIcon
					icon="lock"
					size="xsmall"
					:class="$style.lockIcon"
					data-test-id="node-restricted-icon"
				/>
			</span>
			<template #content>{{ restrictionText }}</template>
		</N8nTooltip>
		<N8nTooltip v-if="showAlertIcon" :disabled="reasons.length === 0" placement="top">
			<N8nIcon
				:icon="props.invalid && props.invalidIcon ? props.invalidIcon : 'triangle-alert'"
				:size="14"
				:class="[
					$style.alertIcon,
					{
						[$style.warningIcon]: !props.invalid,
						[$style.errorIcon]: props.invalid && props.invalidIcon,
					},
				]"
				:data-testid="props.invalid ? 'agent-chip-invalid-icon' : 'agent-chip-warning-icon'"
			/>
			<template #content>
				<div v-for="reason in reasons" :key="reason">{{ reason }}</div>
			</template>
		</N8nTooltip>
	</component>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/_focus.scss' as focus;
@use '@n8n/design-system/css/mixins/motion';
.chip {
	--agent-chip--base: light-dark(var(--background--surface), var(--background--subtle));
	--agent-chip--background: var(--agent-chip--base);

	display: inline-flex;
	align-items: center;
	gap: var(--spacing--2xs);
	height: var(--height--md);
	padding: var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius--full);
	background: var(--agent-chip--background);
	box-shadow: var(--shadow--xs);
	font-family: inherit;
	cursor: pointer;

	&:focus-visible {
		@include focus.focus-ring-with-border;
	}
}

a.chip {
	color: inherit;
	text-decoration: none;
}

.default:not(:disabled):not(.deactivated):hover {
	--agent-chip--background: var(--background--hover);
}

.highlighted {
	position: relative;
	overflow: hidden;
	border-color: transparent;
	// The hover color is translucent, so an opaque base keeps the border gradient out of the fill.
	background:
		linear-gradient(var(--agent-chip--background), var(--agent-chip--background)) padding-box,
		linear-gradient(var(--agent-chip--base), var(--agent-chip--base)) padding-box,
		var(--assistant--color--highlight-gradient) border-box;

	// A light tint of the border gradient.
	&::before,
	&::after {
		content: '';
		position: absolute;
		inset: 0;
		pointer-events: none;
	}

	&::before {
		background: var(--assistant--color--highlight-gradient);
		opacity: 0.12;
	}

	// A light band that moves across the chip.
	&::after {
		background: linear-gradient(
			105deg,
			transparent 40%,
			var(--color--white-alpha-200) 50%,
			transparent 60%
		);
		background-size: 200% 100%;
		animation: shimmer calc(var(--duration--slowest) * 2) var(--easing--ease-in-out) 2;

		@include motion.reduced-motion;
	}
}

.chip:disabled {
	cursor: not-allowed;
	opacity: 0.6;
}

.invalid {
	border-color: var(--canvas-node--border-color--error, var(--color--danger));
}

.deactivated {
	opacity: 0.5;
}

.lock {
	display: inline-flex;
	align-items: center;
	flex-shrink: 0;
}

.lockIcon {
	color: var(--color--text--tint-1);
}

// Matches the dimming of a restricted row in the tool pickers.
.restricted {
	// `.iconWrapper` too: a tool chip supplies its node icon through the slot, so it has no `.icon`.
	.iconWrapper,
	.text {
		opacity: 0.45;
	}
}

.warning {
	border-color: var(--color--warning);
}

.alertIcon {
	display: block;
	flex-shrink: 0;
}

.warningIcon {
	color: var(--color--warning);
}

.errorIcon {
	color: var(--color--danger);
}

.nonClickable {
	pointer-events: none;
}

.suggestion {
	gap: var(--spacing--4xs);
	height: auto;
	padding: var(--spacing--3xs) var(--spacing--xs);
	color: var(--text-color--subtle);
	font-family: var(--font-family);
	font-size: var(--font-size--2xs);
	line-height: var(--line-height--sm);
	animation: suggestionSlideIn 0.3s cubic-bezier(0.16, 1, 0.3, 1) both;
	transition:
		border-color 0.15s ease,
		background-color 0.15s ease,
		color 0.15s ease,
		box-shadow 0.15s ease,
		transform 0.15s ease;
}

.suggestion:not(:disabled):hover,
.suggestion:not(:disabled):focus-visible,
.suggestion.active:not(:disabled) {
	color: color-mix(in srgb, var(--background--brand) 68%, var(--text-color));
	border-color: color-mix(in srgb, var(--background--brand) 28%, var(--border-color--subtle));
	background: color-mix(in srgb, var(--background--brand) 12%, var(--background--hover));
	box-shadow: var(--shadow--xs);
	transform: translateY(-1px);
	outline-color: var(--focus--border-color);
}

.suggestion:not(:disabled):active {
	transform: translateY(0);
	box-shadow: none;
}

.iconWrapper {
	display: inline-flex;
	align-items: center;
	flex-shrink: 0;
}

.icon {
	color: var(--text-color--subtler);
}

.suggestionIcon {
	opacity: 0.7;
	flex-shrink: 0;
	transition: opacity 0.15s ease;
}

.suggestion:not(:disabled):hover .suggestionIcon,
.suggestion:not(:disabled):focus-visible .suggestionIcon,
.suggestion.active:not(:disabled) .suggestionIcon {
	opacity: 1;
}

.text {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
	padding-right: var(--spacing--4xs);
}

.suggestion .text {
	color: inherit;
	font-size: var(--font-size--2xs);
	font-weight: var(--font-weight--normal);
	line-height: var(--line-height--sm);
	padding-right: 0;
}

@keyframes suggestionSlideIn {
	from {
		opacity: 0;
		transform: translateY(6px);
	}

	to {
		opacity: 1;
		transform: translateY(0);
	}
}
</style>
