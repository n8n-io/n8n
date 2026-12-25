<script lang="ts" setup>
import { useResizeObserver } from '@vueuse/core';
import type { ComponentPublicInstance } from 'vue';
import { computed, ref } from 'vue';

import { useI18n } from '../../composables/useI18n';
import type { IMenuItem } from '../../types';
import N8nBadge from '../N8nBadge';
import N8nCount from '../N8nCount';
import N8nIcon from '../N8nIcon';
import type { IconName } from '../N8nIcon/icons';
import N8nRoute from '../N8nRoute';
import N8nText from '../N8nText';
import N8nTooltip from '../N8nTooltip';
import PreviewBadge from '../PreviewBadge/PreviewBadge.vue';
import NewBadge from '../NewBadge/NewBadge.vue';

const props = defineProps<{
	item: IMenuItem;
	active?: boolean;
	/**
	 * What marks the item as current. `route`: the `active` prop or a route that matches the
	 * item's route. `manual`: only the `active` prop, for a caller that decides it itself.
	 */
	activeState?: 'route' | 'manual';
	empty?: boolean;
	compact?: boolean;
	level?: number;
	open?: boolean;
	ariaLabel?: string;
	/** Show positive counts as a badge, or a dot in compact mode. */
	count?: number;
	scrollLabelOnOverflow?: boolean;
}>();

// The click carries its event, so a trigger that wraps the item (as-child) can read it.
const emit = defineEmits<{
	click: [event: MouseEvent];
}>();

const menuItemTextViewport = ref<HTMLElement | null>(null);
const menuItemText = ref<ComponentPublicInstance | null>(null);
const labelOverflowDistance = ref(0);

// Observing the text too catches label changes, which do not resize the viewport.
useResizeObserver([menuItemTextViewport, menuItemText], () => {
	const viewport = menuItemTextViewport.value;
	labelOverflowDistance.value = viewport
		? Math.max(0, viewport.scrollWidth - viewport.clientWidth)
		: 0;
});

const isLabelOverflowing = computed(
	() => Boolean(props.scrollLabelOnOverflow) && labelOverflowDistance.value > 0,
);

const to = computed(() => {
	if (props.item.disabled) {
		return undefined;
	}

	if (props.item.route) {
		return props.item.route.to;
	}

	if (props.item.link) {
		return props.item.link.href;
	}

	return undefined;
});

const handleClick = (event: MouseEvent) => {
	if (props.item.disabled) {
		return;
	}
	emit('click', event);
};

const icon = computed<IconName | (string & {}) | undefined>(() => {
	if (typeof props.item.icon === 'object' && props.item.icon?.type === 'icon') {
		return props.item.icon.value;
	}

	if (typeof props.item.icon === 'string') {
		return props.item.icon;
	}

	return undefined;
});

const iconColor = computed(() => {
	// If the icon is a string, we use the default color
	if (typeof props.item.icon === 'string') {
		return undefined;
	}

	return props.item.icon?.color;
});

const { t } = useI18n();
const visibleCount = computed(() =>
	props.count !== undefined && props.count > 0 ? props.count : undefined,
);
const labelWithCount = computed(() =>
	visibleCount.value
		? t('menuItem.withCount', { label: props.item.label, count: String(visibleCount.value) })
		: props.item.label,
);

const tooltipDisabled = computed(() => {
	return !props.compact && !(props.item.disabled && props.item.disabledReason);
});

const tooltipContent = computed(() => {
	if (props.item.disabled && props.item.disabledReason) {
		return props.item.disabledReason;
	}

	if (props.compact) {
		return labelWithCount.value;
	}

	return undefined;
});

const tooltipPlacement = computed(() => {
	return props.item.disabled && props.item.disabledReason ? 'top' : 'right';
});
</script>

<template>
	<div :data-test-id="item.id" :class="$style.menuItemWrapper">
		<N8nTooltip :placement="tooltipPlacement" :disabled="tooltipDisabled" :show-after="600">
			<template #content>
				{{ tooltipContent }}
			</template>

			<N8nRoute
				:id="item.id"
				:to="to"
				role="menuitem"
				:class="[
					$style.menuItem,
					{
						[$style.active]: active,
						[$style.routeMatch]: (activeState ?? 'route') === 'route',
						[$style.compact]: compact,
						[$style.disabled]: item.disabled,
						[$style.clipOverflowLabel]: props.scrollLabelOnOverflow,
					},
				]"
				:aria-label="props.ariaLabel ?? labelWithCount"
				:aria-disabled="item.disabled"
				data-test-id="menu-item"
				@click="handleClick"
			>
				<div
					v-if="item.icon || $slots.icon"
					:class="[
						$style.menuItemIcon,
						{ [$style.notification]: item.notification || (compact && visibleCount) },
					]"
				>
					<slot name="icon">
						<N8nText
							v-if="item.icon && typeof item.icon === 'object' && item.icon.type === 'emoji'"
							:class="$style.menuItemEmoji"
							>{{ item.icon.value }}</N8nText
						>
						<N8nIcon
							v-else-if="icon"
							:color="iconColor"
							:icon="icon"
							:size="props.compact ? 'large' : undefined"
						/>
					</slot>
				</div>
				<div :class="$style.menuItemLabel">
					<div
						v-if="!compact"
						ref="menuItemTextViewport"
						:class="[
							$style.menuItemTextViewport,
							{
								[$style.scrollLabelOnOverflow]: props.scrollLabelOnOverflow,
								[$style.labelOverflowing]: isLabelOverflowing,
							},
						]"
						:style="
							isLabelOverflowing
								? { '--menu-item--label-overflow': labelOverflowDistance }
								: undefined
						"
					>
						<N8nText
							ref="menuItemText"
							:class="$style.menuItemText"
							:color="item.disabled ? 'text-light' : 'text-dark'"
						>
							{{ item.label }}
						</N8nText>
					</div>
					<N8nCount v-if="!compact && visibleCount" :count="visibleCount" />
					<PreviewBadge v-if="!compact && item.preview" />
					<NewBadge v-if="!compact && item.new" :class="$style.newBadge" />
					<N8nBadge
						v-if="!compact && item.creditsTag"
						size="xxsmall"
						:variant="item.creditsTagVariant ?? 'success'"
					>
						{{ item.creditsTag }}
					</N8nBadge>
				</div>
				<N8nIcon
					v-if="item.children && !compact"
					icon="chevron-right-12"
					:size="12"
					color="text-light"
				/>
			</N8nRoute>
		</N8nTooltip>
	</div>
</template>

<style lang="scss" module>
@use '../../css/mixins/_focus.scss';
@use '../../css/mixins/mixins' as scroll-mask;
@use '../../css/mixins/motion' as motion;

.menuItemWrapper {
	position: relative;
	width: 100%;
	max-width: 100%;
	margin-bottom: var(--spacing--5xs);
}

.menuItem {
	display: flex;
	align-items: center;
	justify-content: center;
	// Match the height of items with icons (24px icon + 2 * 4px padding), so
	// icon-less items (e.g. modal sidebar tabs) don't render shorter.
	height: var(--spacing--xl);
	padding: var(--spacing--4xs);
	gap: var(--spacing--4xs);
	color: var(--text-color);
	border-radius: var(--radius);
	border: 1px solid transparent;
	min-width: 0;
	width: 100%;
	position: relative;

	&:hover:not(.disabled) .menuItemIcon {
		color: var(--color--text--shade-1);
	}

	// Alpha fills stay visible on any surface, including the gray app sidebar.
	&.routeMatch:global(.router-link-active),
	&.active {
		background-color: var(--background--active);
	}

	&:hover:not(.active):not(.routeMatch:global(.router-link-active)):not(.disabled) {
		background-color: var(--background--hover);
		color: var(--color--text--shade-1);
	}

	&.compact {
		gap: 0;
		border-radius: var(--radius--full);
		height: var(--height--sm);
		width: var(--height--sm);
		margin-inline: auto;

		.menuItemLabel {
			display: none;
		}
	}
}

.menuItem:focus-visible {
	@include focus.focus-ring-with-border;
	outline-offset: -1px;
}

.menuItem.disabled {
	cursor: not-allowed;
}

.clipOverflowLabel {
	overflow: hidden;
}

.menuItemTextViewport {
	flex: 1;
	min-width: 0;
	white-space: nowrap;
	text-overflow: ellipsis;
	overflow: hidden;
}

.menuItemText {
	display: block;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	line-height: var(--font-size--lg);
	min-width: 0;
}

.scrollLabelOnOverflow {
	// In px per second. The duration follows the overflow distance, so every label
	// scrolls at the same pace whatever its length.
	--menu-item--label-scroll-speed: 70;
	container-type: inline-size;
	margin-inline-end: calc(var(--spacing--4xs) * -1);

	.menuItemText {
		display: inline-block;
		overflow: visible;
		max-width: none;
		transition: transform 0s linear;
		@include motion.reduced-motion;
	}
}

.labelOverflowing {
	@include scroll-mask.scroll-mask(right);
}

@media (hover: hover) and (pointer: fine) {
	.menuItem:hover .scrollLabelOnOverflow.labelOverflowing {
		text-overflow: clip;
		animation: revealLeftOverflowFade 0s var(--duration--base) forwards;
		@include motion.reduced-motion;

		.menuItemText {
			transform: translateX(min(0px, calc(-100% + 100cqi)));
			transition-duration: calc(
				var(--menu-item--label-overflow, 0) / var(--menu-item--label-scroll-speed) * 1s
			);
			transition-delay: var(--duration--base);
			transition-timing-function: linear;
		}
	}
}

@media (prefers-reduced-motion: reduce) {
	.menuItem:hover .scrollLabelOnOverflow.labelOverflowing {
		@include scroll-mask.scroll-mask(right);

		.menuItemText {
			transform: none;
		}
	}
}

@keyframes revealLeftOverflowFade {
	to {
		@include scroll-mask.scroll-mask(x);
	}
}

.menuItemText * {
	color: var(--color--text);
}

.menuItemIcon {
	position: relative;
	// A menu can quiet its icons below the label. The icon follows the label by default.
	color: var(--n8n-menu-item--icon-color, inherit);
	width: var(--spacing--lg);
	height: var(--spacing--lg);
	min-width: var(--spacing--lg);
	display: flex;
	align-items: center;
	justify-content: center;

	&.notification::after {
		content: '';
		position: absolute;
		top: 0;
		right: 0;
		width: var(--spacing--4xs);
		height: var(--spacing--4xs);
		background-color: var(--color--danger);
		border-radius: 50%;
	}
}

.menuItemEmoji {
	font-size: var(--spacing--sm);
	line-height: 1;
}

.menuItem.active {
	.menuItemIcon {
		color: var(--color--text--shade-1);
	}
}

// A menu can quiet the labels of its other rows. Hover and the current row keep the full color.
.menuItem:not(.active):not(.routeMatch:global(.router-link-active)):not(.disabled):not(:hover)
	.menuItemText {
	color: var(--n8n-menu-item--label-color, var(--text-color));
}

.menuItemLabel {
	display: flex;
	align-items: center;
	flex-direction: row;
	gap: var(--spacing--3xs);
	flex: 1;
	min-width: 0;
}

.menuItem .newBadge {
	flex-shrink: 0;
}
</style>
