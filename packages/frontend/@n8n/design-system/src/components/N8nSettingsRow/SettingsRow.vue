<script setup lang="ts">
import { computed, inject, provide, ref, watch, useId } from 'vue';

import { N8nItem, type ItemGroupElement, type ItemSize } from '../N8nItem';
import { itemGroupContextKey } from '../N8nItem/ItemGroup.context';
import N8nSettingsRowButton from '../N8nSettingsRowButton';
import N8nText from '../N8nText';

export type SettingsRowLayout = 'horizontal' | 'vertical' | 'custom';

export interface SettingsRowProps {
	/** Left title (text-dark, 14/medium). Optional when the `info` slot is used. */
	title?: string;
	/** Left description (text-light, 14/regular). Wraps and clamps to `maxDescriptionLines`. */
	description?: string;
	/** Arrangement of info vs action. `custom` hands the whole row to the default slot. */
	layout?: SettingsRowLayout;
	/** Row density. `small` is for a dense form in a dialog. The `custom` layout ignores it. */
	size?: ItemSize;
	/** Soft default 2; hard clamped to a maximum of 3 lines regardless of the value passed. */
	maxDescriptionLines?: number;
	/** Single-line ellipsis title. */
	truncateTitle?: boolean;
	/** Horizontal layout only: caps the action width (default 50%). `false` removes the cap. */
	actionMaxWidth?: string | false;
	/**
	 * Horizontal layout only: let the action grow to fill its available width up to
	 * `actionMaxWidth` (Figma "fill"). Default `false` hugs the action to its content (Figma
	 * "hug"). Pair with a slot child that is `width: 100%` so it visibly fills the slot.
	 */
	actionFill?: boolean;
	/** Bottom divider. The last row in a group auto-hides its divider via CSS. */
	showDivider?: boolean;
	/** Show the leading visual slot. Implicitly true when the `visual` slot is filled. */
	showVisual?: boolean;
	/**
	 * Enables the disclosure region (`#expanded` slot) that animates open/closed. Pair with
	 * `v-model` (`modelValue`): bind it to whatever control owns the state — a switch in the
	 * `#action` slot, a button, or the built-in chevron trigger.
	 */
	expandable?: boolean;
	/**
	 * Renders the built-in chevron disclosure trigger (the default affordance). Set `false`
	 * when an `#action` control (e.g. a switch) is the sole trigger.
	 */
	disclosure?: boolean;
	/** Built-in disclosure trigger label shown beside the chevron while collapsed. */
	expandLabel?: string;
	/** Built-in disclosure trigger label shown beside the chevron while expanded. */
	collapseLabel?: string;
	/** Shows a subtle hover background on the row. Implied by `clickable`. */
	hoverable?: boolean;
	/**
	 * Turns the whole row into a single clickable control: pointer cursor, hover and
	 * active states, `role="button"` + keyboard (Enter/Space), and emits `@click`. Pair it
	 * with a `N8nSettingsRowConfigure` affordance in the `#action` slot.
	 */
	clickable?: boolean;
	/**
	 * Marks the row as unavailable: mutes its content and blocks hover, click, keyboard,
	 * and disclosure activation.
	 */
	disabled?: boolean;
	/**
	 * Hides the `#action` slot until the row is hovered or contains keyboard focus. Use for
	 * secondary actions (e.g. "Log out"/"Revoke"). Revealed action clicks never bubble to a
	 * `clickable` row.
	 */
	revealActionsOnHover?: boolean;
}

defineOptions({ name: 'N8nSettingsRow' });

const props = withDefaults(defineProps<SettingsRowProps>(), {
	title: undefined,
	description: undefined,
	layout: 'horizontal',
	size: 'medium',
	maxDescriptionLines: 2,
	truncateTitle: true,
	actionMaxWidth: '50%',
	actionFill: false,
	showDivider: true,
	showVisual: false,
	expandable: false,
	disclosure: true,
	expandLabel: 'View more',
	collapseLabel: 'Show less',
	hoverable: false,
	clickable: false,
	disabled: false,
	revealActionsOnHover: false,
});

const emit = defineEmits<{
	click: [event: MouseEvent | KeyboardEvent];
}>();

// Declared rather than inferred from `useSlots()`: `slots` is read by a computed
// that the template renders, so inferring it is circular and the compiler falls
// back to `any` (TS7022), which publishes untyped slots for this component.
const slots = defineSlots<{
	default?: () => unknown;
	visual?: () => unknown;
	info?: () => unknown;
	action?: () => unknown;
	/** Hint or error below the action. The title stays level with the action. The `custom` layout ignores it. */
	note?: () => unknown;
	expanded?: () => unknown;
}>();

/** A group that draws dividers owns them. The row draws its own divider only outside one. */
const group = inject(itemGroupContextKey, null);
const showOwnDivider = computed(() => props.showDivider && !group?.ownsDividers.value);

/*
 * Rows in the expanded region are not direct children of the group, so the group cannot draw
 * their dividers. Reset the context so those rows draw their own.
 */
provide(itemGroupContextKey, {
	as: computed((): ItemGroupElement => 'div'),
	ownsDividers: computed(() => false),
});

// Stable, per-instance id so the disclosure trigger can `aria-controls` its region.
const expandRegionId = `settings-row-expand-${useId()}`;

// `defineModel` keeps the row working uncontrolled (built-in chevron) while still honouring a
// bound `v-model` or an `#action` control that drives the state.
const expanded = defineModel<boolean>({ default: false });
const isExpanded = computed(() => props.expandable && expanded.value);

// Mount the `#expanded` slot lazily: collapsed rows skip rendering their hidden (often heavy)
// content until first opened, then keep it mounted so the collapse animation has content to clip.
const hasExpandedOnce = ref(isExpanded.value);
watch(isExpanded, (value) => {
	if (value) hasExpandedOnce.value = true;
});

const disclosureLabel = computed(() =>
	isExpanded.value ? props.collapseLabel : props.expandLabel,
);

function toggleExpanded(event: MouseEvent) {
	event.stopPropagation();
	if (props.disabled) {
		return;
	}
	expanded.value = !expanded.value;
}

/** N8nItem accepts 1 to 3 lines. Values outside that range clamp to the nearest end. */
const descriptionLines = computed<1 | 2 | 3>(() => {
	if (props.maxDescriptionLines <= 1) return 1;
	if (props.maxDescriptionLines >= 3) return 3;
	return 2;
});

const showVisualSlot = computed(() => props.showVisual || Boolean(slots.visual));
const showDisclosure = computed(() => props.expandable && props.disclosure);
const isUntitled = computed(() => !props.title && !props.description && !slots.info);
const hasActions = computed(() => Boolean(slots.action) || showDisclosure.value);

/** Maps the settings action-width props to the N8nItem CSS variables. */
const itemStyle = computed(() => {
	if (props.layout !== 'horizontal') {
		return undefined;
	}
	const maxWidth = props.actionMaxWidth === false ? 'none' : props.actionMaxWidth;
	return {
		'--n8n-item--actions-max-width': maxWidth,
		/** A filled action takes 40%, so the text keeps enough room for a one-line description. */
		'--n8n-item--actions-width': props.actionFill ? '40%' : 'auto',
	};
});

const isInteractive = computed(() => props.clickable && !props.disabled);

const interactiveAttrs = computed(() =>
	props.clickable
		? {
				role: 'button',
				tabindex: props.disabled ? undefined : 0,
				'aria-label': props.title || undefined,
				'aria-disabled': props.disabled || undefined,
			}
		: {},
);

// A clickable row must not hijack activations meant for a nested interactive control (a button,
// link, or input placed in a slot): those would otherwise bubble to the row's handlers and fire
// the row click on top of the control's own action. Clicks on the row's non-interactive content
// (title, description, the presentational N8nSettingsRowConfigure) still activate the row.
function isFromNestedInteractive(event: Event): boolean {
	const { target, currentTarget } = event;
	if (!(target instanceof Element) || !(currentTarget instanceof Element)) {
		return false;
	}
	const interactive = target.closest('button, a[href], input, select, textarea, [tabindex]');
	return interactive !== null && interactive !== currentTarget;
}

function onActivate(event: MouseEvent) {
	if (isInteractive.value && !isFromNestedInteractive(event)) {
		emit('click', event);
	}
}

function onKeydown(event: KeyboardEvent) {
	if (!isInteractive.value) {
		return;
	}
	// Key events only activate the row when the row itself is focused. When focus sits on a
	// nested control, Enter/Space belongs to that control (and preventDefault would break it).
	if (event.target !== event.currentTarget) {
		return;
	}
	if (event.key === 'Enter' || event.key === ' ') {
		event.preventDefault();
		emit('click', event);
	}
}

function onActionClick(event: MouseEvent) {
	// Revealed actions never bubble to a clickable row.
	if (props.revealActionsOnHover) {
		event.stopPropagation();
	}
}
</script>

<template>
	<div
		:class="[
			$style.row,
			{
				[$style.hoverable]: hoverable && !disabled,
				[$style.clickable]: isInteractive,
				[$style.disabled]: disabled,
			},
		]"
		:data-layout="layout"
		:data-hoverable="(hoverable || clickable) && !disabled ? '' : undefined"
		:data-disabled="disabled ? '' : undefined"
		:data-divider="showDivider ? undefined : 'none'"
		data-item
		v-bind="interactiveAttrs"
		@click="onActivate"
		@keydown="onKeydown"
	>
		<N8nItem v-if="layout === 'custom'" orientation="vertical" :class="$style.custom">
			<slot />
		</N8nItem>
		<N8nItem
			v-else
			:orientation="layout"
			:size="size"
			:class="[{ [$style.untitled]: isUntitled, [$style.withNote]: slots.note }, $style[size]]"
			:title="title"
			:description="description"
			:description-lines="descriptionLines"
			:actions-visibility="revealActionsOnHover ? 'hover' : 'always'"
			:style="itemStyle"
		>
			<template v-if="showVisualSlot" #media>
				<div :class="$style.visual" data-test-id="settings-row-visual">
					<slot name="visual" />
				</div>
			</template>
			<template v-if="slots.info" #content>
				<slot name="info" />
			</template>
			<template v-if="disabled && title" #title>
				<N8nText bold step="sm" color="text-xlight">{{ title }}</N8nText>
			</template>
			<template v-if="disabled && description" #description>
				<N8nText step="sm" color="text-xlight">{{ description }}</N8nText>
			</template>
			<template v-if="hasActions" #actions>
				<div v-if="slots.action" :class="$style.action" @click="onActionClick">
					<slot name="action" />
				</div>
				<N8nSettingsRowButton
					v-if="showDisclosure"
					:class="$style.disclosure"
					:disabled="disabled"
					:expanded="isExpanded"
					:aria-controls="expandRegionId"
					:aria-label="title ? `Toggle ${title}` : 'Toggle details'"
					@click="toggleExpanded"
				>
					<N8nText
						v-if="disclosureLabel"
						:class="$style.disclosureLabel"
						step="2xs"
						color="text-base"
					>
						{{ disclosureLabel }}
					</N8nText>
				</N8nSettingsRowButton>
			</template>
		</N8nItem>
		<N8nItem
			v-if="slots.note && layout !== 'custom'"
			:orientation="layout"
			:size="size"
			:class="[$style.note, $style[size]]"
			:style="itemStyle"
		>
			<template #actions>
				<div :class="$style.noteContent"><slot name="note" /></div>
			</template>
		</N8nItem>

		<div
			v-if="expandable"
			:id="expandRegionId"
			:class="$style.expandRegion"
			:data-expanded="isExpanded"
			role="region"
		>
			<div :class="$style.expandInner">
				<div :class="$style.expandContent">
					<slot v-if="hasExpandedOnce" name="expanded" />
				</div>
			</div>
		</div>

		<span
			v-if="showOwnDivider"
			:class="$style.divider"
			data-test-id="settings-row-divider"
			aria-hidden="true"
		/>
	</div>
</template>

<style lang="scss" module>
@use '../../css/mixins/focus';
@use '../../css/mixins/motion';

// The expand/collapse motion: the shared settings-surface blur motion, whose
// canonical duration/easing live in the motion mixins.
$expand-duration: motion.$blur-motion-duration;
$expand-easing: motion.$blur-motion-easing;

.row {
	position: relative;
	width: 100%;
	box-sizing: border-box;
}

.hoverable:hover,
.clickable:hover {
	background-color: var(--background--hover);
}

.clickable {
	cursor: pointer;
}

.clickable:active {
	background-color: var(--background--active);
}

.clickable:focus-visible {
	@include focus.focus-ring;
	outline-offset: calc(-1 * var(--focus--border-width));
}

.disabled {
	cursor: not-allowed;

	.visual {
		color: var(--text-color--disabled);
	}
}

/* The custom layout keeps the full padding of the old settings row. */
.custom {
	padding-block-start: var(--spacing--sm);
}

.row > .untitled {
	padding-block: var(--spacing--xs);
}

.row > .untitled.small[data-orientation='horizontal'] {
	padding-block: var(--spacing--2xs);
}

.row > .withNote[data-orientation='vertical'] {
	padding-block-end: 0;
}

.row > .note[data-orientation='horizontal'] {
	min-height: 0;
	padding-block-end: var(--spacing--xs);
}

.row > .note.medium[data-orientation='horizontal'] {
	margin-block-start: calc(-1 * var(--spacing--2xs));
}

.row > .note[data-orientation='vertical'] {
	padding-block-start: var(--spacing--4xs);
}

.noteContent {
	flex: 1;
	min-width: 0;
}

.visual {
	display: flex;
	align-items: center;
	justify-content: center;
	width: var(--spacing--xl);
	height: var(--spacing--xl);
	border: var(--border-width, 1px) solid var(--border-color--subtle);
	border-radius: var(--radius--2xs);
	overflow: clip;
	color: var(--text-color--subtle);
}

.action {
	display: contents;
}

.disclosure {
	margin-inline-start: var(--spacing--2xs);
}

.disclosureLabel {
	white-space: nowrap;
}

/*
 * Animated reveal: the grid 0fr→1fr technique animates real height without `height: auto`,
 * paired with an opacity fade and a subtle blur. The revealed content reads as continuation
 * rows of the same group, flush to the parent's edges.
 */
.expandRegion {
	display: grid;
	grid-template-rows: 0fr;
	opacity: 0;
	filter: blur(4px);
	transition:
		grid-template-rows $expand-duration $expand-easing,
		opacity $expand-duration $expand-easing,
		filter $expand-duration $expand-easing;
}

.expandRegion[data-expanded='true'] {
	grid-template-rows: 1fr;
	opacity: 1;
	/* `none`, not `blur(0)`: a non-none filter would keep a stacking context (and typically a
	 * compositing surface) permanently active on every open row. `blur(4px) → none` still
	 * animates — the missing side interpolates as the identity filter. */
	filter: none;
}

.expandInner {
	min-height: 0;
	overflow: hidden;
}

// Flush continuation rows: a full-width top separator between the header and the first revealed row.
.expandContent {
	position: relative;
}

.expandContent::before {
	content: '';
	position: absolute;
	inset-block-start: 0;
	inset-inline: 0;
	height: var(--border-width);
	background: var(--border-color--subtle);
}

@media (prefers-reduced-motion: reduce) {
	// Drop the blur and the height animation; keep only a simple, quick fade.
	.expandRegion {
		filter: none;
		transition: opacity $expand-duration linear;
	}
}

.divider {
	position: absolute;
	bottom: 0;
	inset-inline: 0;
	height: var(--border-width);
	background: var(--border-color--subtle);
}
</style>
