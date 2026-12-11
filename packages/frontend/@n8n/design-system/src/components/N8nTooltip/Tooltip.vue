<script setup lang="ts">
import { useZIndex } from 'element-plus';
import {
	injectTooltipProviderContext,
	Slot,
	TooltipProvider,
	TooltipContent,
	TooltipPortal,
	TooltipRoot,
	TooltipTrigger,
} from 'reka-ui';
import { computed, ref, useAttrs, watch } from 'vue';

import type { N8nTooltipProps } from './Tooltip.types';
import { useInjectTooltipAppendTo } from '../../composables/useTooltipAppendTo';
import { n8nHtml as vN8nHtml } from '../../directives';
import N8nButton from '../N8nButton';

defineOptions({
	name: 'N8nTooltip',
	inheritAttrs: false,
});

/**
 * Reuse the app provider so moving between tooltips skips the opening delay.
 * Without a parent provider, add one for standalone use, such as tests and stories.
 * Slot passes the tooltip through without adding a provider or a DOM element.
 */
const parentProvider = injectTooltipProviderContext(null);
const providerComponent = parentProvider ? Slot : TooltipProvider;

const attrs = useAttrs();

const props = withDefaults(defineProps<N8nTooltipProps>(), {
	asChild: false,
	placement: 'top',
	showAfter: 700,
	enterable: true,
	teleported: true,
	offset: 8,
	buttons: () => [],
	justifyButtons: 'flex-end',
	avoidCollisions: true,
});

const emit = defineEmits<{
	/** Emitted when the tooltip starts to open */
	'before-show': [];
	/** Emitted when the tooltip closes */
	hide: [];
}>();

// Get append-to target from composable, defaulting to body for proper z-index stacking
const injectedAppendTo = useInjectTooltipAppendTo();
const appendTo = computed(() => injectedAppendTo.value ?? 'body');

type Side = 'top' | 'bottom' | 'left' | 'right';
type Align = 'start' | 'end' | 'center';

const VALID_SIDES: Side[] = ['top', 'bottom', 'left', 'right'];
const VALID_ALIGNS: Align[] = ['start', 'end', 'center'];

const isSide = (value: string): value is Side => VALID_SIDES.includes(value as Side);
const isAlign = (value: string): value is Align => VALID_ALIGNS.includes(value as Align);

const placementParts = computed(() => {
	const [sideValue, alignValue] = props.placement.split('-');
	return {
		side: isSide(sideValue) ? sideValue : 'top',
		align: isAlign(alignValue) ? alignValue : 'center',
	};
});

// Reka UI handles enterable behavior via disableHoverableContent prop
const disableHoverableContent = computed(() => !props.enterable);

// Handle controlled visibility
const isOpen = ref(false);
const { nextZIndex } = useZIndex();
const zIndex = ref<number>();

// Emit on every open state change, from user interaction or from the `visible` prop.
// Consumers use these events to lazy-load the tooltip content.
// Register before the `visible` watcher so that a tooltip mounted open also emits.
watch(isOpen, (open, wasOpen) => {
	if (open === wasOpen) return;
	if (open) {
		emit('before-show');
	} else {
		emit('hide');
	}
});

watch(
	() => props.visible,
	(newVisible) => {
		if (newVisible !== undefined) {
			isOpen.value = newVisible;
		}
	},
	{ immediate: true },
);

watch(
	isOpen,
	(open) => {
		// Allocate on each open so tooltips stay above Element Plus menus.
		if (open) zIndex.value = nextZIndex();
	},
	{ immediate: true },
);

// Determine if we're in controlled mode
const isControlled = computed(() => props.visible !== undefined);

const handleOpenChange = (open: boolean) => {
	isOpen.value = open;
};

const handleTriggerPointerMove = (event: PointerEvent) => {
	if (parentProvider && !props.disabled && !isOpen.value && event.pointerType !== 'touch') {
		// A sibling trigger ends pointer transit before reka checks it in the bubble phase.
		parentProvider.isPointerInTransitRef.value = false;
	}
};
</script>

<template>
	<component :is="providerComponent">
		<TooltipRoot
			:disabled="disabled"
			:delay-duration="showAfter"
			:open="isControlled ? isOpen : undefined"
			:disable-hoverable-content="disableHoverableContent"
			@update:open="handleOpenChange"
		>
			<TooltipTrigger
				v-if="asChild"
				as-child
				v-bind="attrs"
				:class="{ [$style.disabledTrigger]: disabled && !asChild }"
				@pointermove.capture="handleTriggerPointerMove"
			>
				<slot />
			</TooltipTrigger>
			<TooltipTrigger
				v-else
				as="span"
				:class="{ [$style.disabledTrigger]: disabled }"
				@pointermove.capture="handleTriggerPointerMove"
			>
				<slot />
			</TooltipTrigger>
			<TooltipPortal :to="teleported ? appendTo : undefined" :disabled="!teleported">
				<TooltipContent
					data-test-id="tooltip-content"
					:class="['n8n-tooltip', contentClass]"
					:style="{ '--tooltip--z': zIndex }"
					:side="placementParts.side"
					:align="placementParts.align"
					:side-offset="offset"
					:avoid-collisions="avoidCollisions"
					:collision-padding="8"
				>
					<slot name="content">
						<span v-n8n-html="content ?? ''" />
					</slot>
					<div
						v-if="buttons.length"
						:class="$style.buttons"
						:style="{ justifyContent: justifyButtons }"
					>
						<N8nButton
							v-for="button in buttons"
							:key="button.attrs.label"
							v-bind="{ ...button.attrs, ...button.listeners }"
						/>
					</div>
				</TooltipContent>
			</TooltipPortal>
		</TooltipRoot>
	</component>
</template>

<style lang="scss" module>
.buttons {
	display: flex;
	align-items: center;
	margin-top: var(--spacing--sm);
	gap: var(--spacing--2xs);
}

.disabledTrigger {
	pointer-events: none;

	> * {
		pointer-events: auto;
	}
}

// Global styles for teleported tooltip content
:global(.n8n-tooltip) {
	z-index: var(--tooltip--z);
	max-width: 180px;
	padding: var(--spacing--4xs) var(--spacing--3xs);
	min-height: var(--height--sm);
	max-height: var(--reka-tooltip-content-available-height);
	font-size: var(--font-size--xs);
	font-weight: var(--font-weight--medium);
	line-height: var(--line-height--md);
	border-radius: var(--radius--xs);
	background: var(--color--neutral-black);
	color: var(--color--neutral-100);
	box-shadow: var(--shadow--sm);
	overflow-wrap: anywhere;
	display: flex;
	align-items: center;
	justify-content: center;
	flex-direction: column;
	transform-origin: var(--reka-tooltip-content-transform-origin);
	text-wrap: pretty;

	svg {
		fill: currentColor;
		opacity: 0.7;
	}

	a:not([class]) {
		color: inherit;
		text-decoration: underline;
	}
}

:global(.n8n-tooltip[data-state='closed']) {
	animation: none;
}
:global(.n8n-tooltip[data-state='instant-open']) {
	animation: none;
	transition: none;
}
</style>
