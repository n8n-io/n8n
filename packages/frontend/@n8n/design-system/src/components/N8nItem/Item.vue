<script setup lang="ts">
import { useResizeObserver } from '@vueuse/core';
import { computed, inject, ref, watch } from 'vue';

import type { ItemProps, ItemSlots } from './Item.types';
import { itemGroupContextKey } from './ItemGroup.context';
import N8nText from '../N8nText';
import N8nTooltip from '../N8nTooltip';

defineOptions({ name: 'N8nItem' });

const props = withDefaults(defineProps<ItemProps>(), {
	title: undefined,
	description: undefined,
	descriptionLines: 2,
	orientation: 'horizontal',
	stackBelow: 'default',
	size: 'medium',
	actionsVisibility: 'always',
});

const slots = defineSlots<ItemSlots>();

/** The title keeps one type style in every item, so rows in a group read as one list. */
const titleTextProps = { bold: true, step: 'sm', color: 'text-dark' } as const;

/** The description keeps one type style in every item, so rows in a group read as one list. */
const descriptionTextProps = { step: 'sm', color: 'text-light' } as const;

const group = inject(itemGroupContextKey, null);
const tag = computed(() => (group?.as.value === 'ul' ? 'li' : 'div'));

/** `auto` uses the horizontal layout and adds the rules that stack it in a narrow item. */
const orientationClasses = computed(() => {
	if (props.orientation !== 'auto') return [props.orientation];
	return props.stackBelow === 'compact'
		? ['horizontal', 'auto', 'autoCompact']
		: ['horizontal', 'auto', 'autoDefault'];
});

const hasTitle = computed(() => Boolean(slots.title ?? props.title));
const hasDescription = computed(() => Boolean(slots.description ?? props.description));
const hasContent = computed(() => Boolean(slots.content) || hasTitle.value || hasDescription.value);

const descriptionLines = computed(() => Math.min(Math.max(props.descriptionLines, 1), 3));

const descriptionRef = ref<HTMLElement>();
const isDescriptionTruncated = ref(false);
const descriptionText = ref('');

function measureDescription() {
	const el = descriptionRef.value;
	descriptionText.value = props.description ?? el?.textContent?.trim() ?? '';
	/** Line clamp keeps clientHeight at N lines. The 1px tolerance covers sub-pixel rounding. */
	isDescriptionTruncated.value = el ? el.scrollHeight - el.clientHeight > 1 : false;
}

useResizeObserver(descriptionRef, measureDescription);

watch(() => [descriptionRef.value, props.description, descriptionLines.value], measureDescription, {
	flush: 'post',
	immediate: true,
});
</script>

<template>
	<component
		:is="tag"
		:class="[$style.item, ...orientationClasses.map((name) => $style[name]), $style[size]]"
		:data-orientation="orientation"
		:data-stack-below="orientation === 'auto' ? stackBelow : undefined"
		data-item
	>
		<slot v-if="slots.default" />
		<template v-else>
			<div v-if="slots.media" :class="$style.media" data-test-id="item-media">
				<slot name="media" />
			</div>
			<div v-if="hasContent" :class="$style.content" data-test-id="item-content">
				<slot v-if="slots.content" name="content" />
				<div v-else-if="hasTitle" :class="$style.title" data-item-title data-test-id="item-title">
					<slot name="title">
						<N8nText v-bind="titleTextProps">{{ title }}</N8nText>
					</slot>
				</div>
				<N8nTooltip
					v-if="!slots.content && hasDescription"
					:content="descriptionText"
					:disabled="!isDescriptionTruncated"
					placement="top"
				>
					<div
						ref="descriptionRef"
						:class="$style.description"
						:style="{ '--item--description-lines': descriptionLines }"
						:data-truncated="isDescriptionTruncated || undefined"
						data-test-id="item-description"
					>
						<slot name="description">
							<N8nText v-bind="descriptionTextProps">{{ description }}</N8nText>
						</slot>
					</div>
				</N8nTooltip>
			</div>
			<div
				v-if="slots.actions"
				:class="[$style.actions, { [$style.actionsOnHover]: actionsVisibility === 'hover' }]"
				:data-visibility="actionsVisibility"
				data-test-id="item-actions"
			>
				<slot name="actions" />
			</div>
		</template>
	</component>
</template>

<style lang="scss" module>
@use '../../css/mixins/focus';
@use '../../css/mixins/utils';

.item {
	position: relative;
	display: flex;
	width: 100%;
	box-sizing: border-box;
	padding-inline: var(--n8n-item--spacing-inline, var(--spacing--sm));
}

.horizontal {
	flex-direction: row;
	align-items: center;
	column-gap: var(--n8n-item--spacing-inline, var(--spacing--sm));
}

/* The item is its own size container. The `@container` query after `.horizontal .actions` stacks it. */
.auto {
	flex-wrap: wrap;
	container: n8n-item / inline-size;
}

.vertical {
	flex-direction: column;
	gap: var(--spacing--4xs);
	padding-block-end: var(--spacing--sm);
}

.medium.horizontal {
	min-height: var(--height--4xl);
}

.small.horizontal {
	min-height: var(--height--2xl);
}

.small.vertical {
	gap: var(--spacing--3xs);
	padding-block: var(--spacing--xs);
}

.media {
	flex: 0 0 auto;
	display: flex;
	align-items: center;
	justify-content: center;
	color: var(--text-color--subtle);
}

.content {
	display: flex;
	flex-direction: column;
	gap: 0;
	flex: 1 0 0;
	min-width: 0;
	padding-block: var(--n8n-item--spacing-block, var(--spacing--xs));
	text-wrap: balance;
}

.small .content {
	padding-block: var(--n8n-item--spacing-block, var(--spacing--2xs));
}

.vertical .content {
	flex: 0 0 auto;
}

.small.vertical .content {
	padding-block: var(--n8n-item--spacing-block, 0);
}

.title {
	display: block;
	@include utils.utils-ellipsis;
}

.description {
	display: -webkit-box;
	-webkit-box-orient: vertical;
	-webkit-line-clamp: var(--item--description-lines, 2);
	overflow: hidden;
	/* An unbreakable value (an ID, a URL) would otherwise run past the box and get clipped. */
	overflow-wrap: anywhere;
}

.actions {
	/* Actions sit above the stretched title target, so their clicks never reach it. */
	position: relative;
	z-index: 1;
	display: flex;
	align-items: center;
	justify-content: flex-end;
	min-width: 0;
}

/* The auto margin keeps the actions at the end when the item has no content. */
.horizontal .actions {
	margin-inline-start: auto;
	flex: 0 0 var(--n8n-item--actions-width, auto);
	max-width: var(--n8n-item--actions-max-width, 50%);
}

.vertical .actions {
	width: 100%;
	justify-content: flex-start;
}

/*
 * Narrow `auto` item: the actions take their own line below the media and the content. The query
 * comes after `.horizontal .actions`, so it wins at the same specificity.
 * 34.5rem fits a 16rem label, a 17.5rem control and the gap.
 */
@container n8n-item (width < 34.5rem) {
	.autoDefault > .actions {
		flex-basis: 100%;
		max-width: 100%;
		justify-content: flex-start;
		padding-block-end: var(--spacing--xs);
	}
}

/* Compact `auto` item: keeps compact actions beside the content down to 25rem (400px). */
@container n8n-item (width < 25rem) {
	.autoCompact > .content {
		padding-block-end: var(--spacing--2xs);
	}

	.autoCompact > .actions {
		flex-basis: 100%;
		max-width: 100%;
		justify-content: flex-start;
		padding-block-end: var(--spacing--sm);
	}
}

.actionsOnHover {
	opacity: 0;
	transition: opacity var(--duration--snappy) var(--easing--ease-out);
}

.item:hover .actionsOnHover,
.item:focus-within .actionsOnHover {
	opacity: 1;
}

/*
 * Stretched target: a link or a button in the title covers the whole item, so a click anywhere
 * on the item activates it. The item itself gets no role, tabindex or key handler.
 */
.title :is(a[href], button) {
	all: unset;
	cursor: pointer;

	&::after {
		content: '';
		position: absolute;
		inset: 0;
	}
}

.item:has(.title :is(a[href], button)) {
	&:hover {
		background-color: var(--background--hover);
	}

	&:active {
		background-color: var(--background--active);
	}

	&:has(.title :is(a[href], button):focus-visible) {
		@include focus.focus-ring;
		/* An inset ring, so the clipped overflow of a group does not cut it off. */
		outline-offset: calc(-1 * var(--focus--border-width));
	}
}

/* Actions with no control of their own, such as a value label, pass clicks to the stretched target. */
.item:has(.title :is(a[href], button))
	.actions:not(:has(a[href], button, input, select, textarea, [tabindex])) {
	pointer-events: none;
}

/* A clamped description sits above the stretched target, so its tooltip can open. */
.description[data-truncated] {
	position: relative;
	z-index: 1;
}
</style>
