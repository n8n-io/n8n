<script lang="ts" setup>
import { Primitive } from 'reka-ui';
import { computed } from 'vue';

import type { IconSize } from '../../types';
import N8nIcon from '../N8nIcon';
import N8nText from '../N8nText';
import type { BadgeProps } from './Badge.type';

defineOptions({ name: 'N8nBadge' });

const props = withDefaults(defineProps<BadgeProps>(), {
	variant: 'outline',
	size: 'xsmall',
	clickable: false,
});

const effectiveIconSize = computed(function getEffectiveIconSize(): IconSize {
	switch (props.size) {
		case 'large':
		case 'xlarge':
			return 'xlarge';
		case 'xxxsmall':
		case 'xsmall':
		case 'xxsmall':
			return 'small';
		default:
			return 'medium';
	}
});
const effectiveTextSize = computed(function getEffectiveTextSize() {
	switch (props.size) {
		case 'large':
		case 'xlarge':
			return 'sm';
		case 'xxxsmall':
		case 'xsmall':
		case 'xxsmall':
			return '2xs';
		default:
			return 'xs';
	}
});
</script>

<template>
	<Primitive
		:as="props.clickable ? 'button' : 'span'"
		:type="props.clickable ? 'button' : undefined"
		:disabled="props.clickable ? props.disabled : undefined"
		:class="[
			'n8n-badge',
			$style.badge,
			$style[variant],
			$style[size],
			{ [$style.clickable]: props.clickable },
		]"
	>
		<N8nIcon
			v-if="props.leadingIcon"
			:class="$style.leadingIcon"
			:icon="props.leadingIcon"
			:size="effectiveIconSize"
		/>
		<slot name="leading" />
		<N8nText
			v-if="$slots.default"
			:class="[$style.label, { [$style.hasIcon]: props.leadingIcon || props.trailingIcon }]"
			:step="effectiveTextSize"
			bold
		>
			<slot></slot>
		</N8nText>
		<slot name="trailing" />
		<N8nIcon
			v-if="props.trailingIcon"
			:class="$style.trailingIcon"
			:icon="props.trailingIcon"
			:size="effectiveIconSize"
		/>
	</Primitive>
</template>

<style lang="scss" module>
@use '../../css/mixins/focus';
@use '../../css/mixins/utils';

.badge {
	display: inline-flex;
	align-items: center;
	white-space: nowrap;
	user-select: none;
	appearance: none;
	width: fit-content;

	--n8n-badge--background: light-dark(var(--color--neutral-200), var(--color--neutral-700));
	--n8n-badge--border-color: var(--n8n-badge--background);
	--n8n-badge--text-color: var(--text-color--subtle);
	--n8n-badge--height: var(--height--sm);
	--n8n-badge--padding-inline-start: var(--spacing--2xs);
	--n8n-badge--padding-inline-end: var(--spacing--2xs);
	--n8n-badge--gap: var(--spacing--4xs);
	--n8n-badge--radius: var(--radius--xs);

	border-radius: var(--n8n-badge--radius);
	gap: var(--n8n-badge--gap);
	background: var(--n8n-badge--background);
	border: 1px solid var(--n8n-badge--border-color);
	height: var(--n8n-badge--height);
	padding-inline: var(--n8n-badge--padding-inline-start) var(--n8n-badge--padding-inline-end);
	color: var(--n8n-badge--text-color);
}

.label {
	@include utils.utils-ellipsis;
}

.clickable {
	outline: none;
	cursor: pointer;

	&:not(:disabled):hover {
		background-color: color-mix(in srgb, var(--n8n-badge--background), black 5%);
	}

	&:not(:disabled):active {
		background-color: color-mix(in srgb, var(--n8n-badge--background), black 10%);
	}

	&:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	&:focus-visible {
		@include focus.focus-ring-with-border;
	}
}

.xxxsmall {
	/* The height follows the label: no height token fits a tab counter. */
	--n8n-badge--height: auto;
	--n8n-badge--padding-inline-start: var(--spacing--4xs);
	--n8n-badge--padding-inline-end: var(--spacing--4xs);
	--n8n-badge--radius: var(--radius--2xs);

	padding-block: var(--spacing--5xs);
	/* Equal-width digits keep a single-digit count close to square. */
	font-variant-numeric: tabular-nums;

	.label {
		line-height: var(--line-height--xs);
	}
}

.xxsmall {
	--n8n-badge--height: var(--height--2xs);
	--n8n-badge--padding-inline-start: var(--spacing--2xs);
	--n8n-badge--padding-inline-end: var(--spacing--2xs);
	--n8n-badge--radius: var(--radius--2xs);
}

.xsmall {
	--n8n-badge--height: var(--height--xs);
	--n8n-badge--padding-inline-start: var(--spacing--2xs);
	--n8n-badge--padding-inline-end: var(--spacing--2xs);
	--n8n-badge--radius: var(--radius--2xs);
}

.small {
	--n8n-badge--height: var(--height--sm);
	--n8n-badge--padding-inline-start: var(--spacing--2xs);
	--n8n-badge--padding-inline-end: var(--spacing--2xs);
}

.medium {
	--n8n-badge--height: var(--height--md);
	--n8n-badge--padding-inline-start: var(--spacing--xs);
	--n8n-badge--padding-inline-end: var(--spacing--xs);
}

.large {
	--n8n-badge--height: var(--height--lg);
	--n8n-badge--padding-inline-start: var(--spacing--sm);
	--n8n-badge--padding-inline-end: var(--spacing--sm);
}

.xlarge {
	--n8n-badge--height: var(--height--xl);
	--n8n-badge--padding-inline-start: var(--spacing--sm);
	--n8n-badge--padding-inline-end: var(--spacing--sm);
	--n8n-badge--radius: var(--radius--sm);
}

.filled {
	--n8n-badge--background: light-dark(var(--color--neutral-200), var(--color--neutral-700));
	--n8n-badge--border-color: var(--n8n-badge--background);
	--n8n-badge--text-color: var(--text-color--subtle);
}

.primary {
	--n8n-badge--background: var(--background--brand);
	--n8n-badge--text-color: var(--color--neutral-black);
	box-shadow: var(--shadow--xs);
}

.secondary {
	--n8n-badge--background: var(--color--purple-200);
	--n8n-badge--text-color: var(--color--purple-900);
}

.subtle {
	--n8n-badge--background: var(--background--surface);
	--n8n-badge--border-color: var(--border-color);
	--n8n-badge--text-color: var(--text-color--subtle);
	box-shadow: var(--shadow--xs);
}

.outline {
	--n8n-badge--background: transparent;
	--n8n-badge--border-color: var(--border-color);
	--n8n-badge--text-color: var(--text-color);
}

.ghost {
	--n8n-badge--background: transparent;
	--n8n-badge--border-color: transparent;
	--n8n-badge--text-color: var(--text-color);
}

.warning {
	--n8n-badge--background: var(--color--yellow-200);
	--n8n-badge--text-color: var(--color--yellow-900);
}

.danger {
	--n8n-badge--background: var(--color--red-200);
	--n8n-badge--text-color: var(--color--red-900);
}

.success {
	--n8n-badge--background: var(--color--green-200);
	--n8n-badge--text-color: var(--color--green-900);
}

.info {
	--n8n-badge--background: var(--color--blue-200);
	--n8n-badge--text-color: var(--color--blue-900);
}

.leadingIcon,
.trailingIcon {
	flex-shrink: 0;
	opacity: 0.9;
}

.leadingIcon + .label {
	margin-inline-end: calc(var(--n8n-badge--padding-inline-end) * 0.2);
}

.label + .trailingIcon {
	margin-inline-start: calc(var(--n8n-badge--padding-inline-start) * 0.2);
}

/* At small sizes the capitals sit above the middle of the icon. A label without an icon stays put. */
.xxxsmall .hasIcon,
.xxsmall .hasIcon,
.xsmall .hasIcon {
	transform: translateY(1px);
}
</style>
