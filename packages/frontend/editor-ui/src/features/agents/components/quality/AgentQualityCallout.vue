<script setup lang="ts">
/**
 * The callout of an Improve table: one line that says what the column of the tried model means,
 * and what to do about it. Below the table, a notch on its top edge points up at that column; above
 * the table, a notch on its bottom edge points down at it. The notch sits in a layer with the same
 * columns as the table, so it stays over the middle of the column at any width. The landing, the
 * comparison and "Try a change" all use it. The parent sets the space between it and the table,
 * which must leave room for the notch.
 *
 * One row: the icon, the text with an optional muted subtitle under it, and the actions, centred on
 * the two lines.
 */
import { N8nIcon, N8nText, type IconName } from '@n8n/design-system';
import { computed } from 'vue';

const props = withDefaults(
	defineProps<{
		text: string;
		/** A smaller muted line under the text. */
		subtitle?: string;
		/** `sparkles` for a suggestion, `info` for a plain statement. */
		icon?: IconName;
		/** The `grid-template-columns` of the table above. */
		columns: string;
		/** The column the notch points at, from 1, or any `grid-column` value, such as a CSS variable. */
		notchColumn: number | string;
		/** The column gap of the table above. */
		gap?: string;
		/** The inline padding of the table above, when its columns do not start at its edge. */
		inset?: string;
		/** Where the callout sits from the table, so the notch points at it. */
		placement?: 'above' | 'below';
		/** A list hangs under it: the bottom corners go square, so the two read as one block. */
		attached?: boolean;
	}>(),
	{ icon: 'sparkles', gap: '0', inset: '0', placement: 'below' },
);

defineSlots<{
	/** On the trailing side of the first row: the decision, such as Apply. */
	actions?: () => unknown;
}>();

const notchLayer = computed(() => ({
	gridTemplateColumns: props.columns,
	columnGap: props.gap,
	paddingInline: props.inset,
}));
</script>

<template>
	<div
		:class="[
			$style.callout,
			{ [$style.above]: placement === 'above', [$style.attached]: attached },
		]"
		role="group"
		:aria-label="text"
		data-test-id="agent-quality-callout"
	>
		<div :class="$style.notchLayer" :style="notchLayer" aria-hidden="true">
			<span :class="$style.notch" :style="{ gridColumn: String(notchColumn) }" />
		</div>
		<div :class="$style.head">
			<span :class="$style.lead">
				<N8nIcon :icon="icon" size="large" :class="$style.icon" />
			</span>
			<span :class="$style.copy">
				<N8nText step="sm" color="text-dark" :class="$style.text">{{ text }}</N8nText>
				<N8nText
					v-if="subtitle"
					step="xs"
					color="text-light"
					:class="$style.subtitle"
					data-test-id="agent-quality-callout-subtitle"
					>{{ subtitle }}</N8nText
				>
			</span>
			<div v-if="$slots.actions" :class="$style.actions">
				<slot name="actions" />
			</div>
		</div>
	</div>
</template>

<style module lang="scss">
// The tint: the assistant highlight over the surface.
$tint: color-mix(in srgb, var(--assistant--color--highlight-1) 8%, var(--background--surface));
$edge: color-mix(in srgb, var(--assistant--color--highlight-1) 28%, var(--background--surface));
$notch: var(--spacing--xs);

.callout {
	--callout--gutter: var(--spacing--sm);
	--callout--lead: var(--height--3xs);

	position: relative;
	display: flex;
	flex-direction: column;
	border: var(--border-width) solid $edge;
	// The landing reads the same variable for the band over its fourth column.
	border-radius: var(--quality-callout--radius, var(--radius--xs));
	background: $tint;
	animation: callout-in var(--duration--snappy) var(--easing--ease-out-quint);
	transition:
		border-end-start-radius 200ms cubic-bezier(0.23, 1, 0.32, 1),
		border-end-end-radius 200ms cubic-bezier(0.23, 1, 0.32, 1);
}

// The list under it opens with the same ease, and the corners square as it does.
.attached {
	border-end-start-radius: 0;
	border-end-end-radius: 0;
}

// Covers the bar, with the columns of the table. Only the notch in it shows.
.notchLayer {
	position: absolute;
	inset: calc(-1 * var(--border-width));
	display: grid;
	pointer-events: none;
}

// A square turned on its corner, centred on the top border. Only its top two edges show.
.notch {
	grid-row: 1;
	justify-self: center;
	align-self: start;
	width: $notch;
	height: $notch;
	margin-top: calc(-1 * #{$notch} / 2);
	border-top: var(--border-width) solid $edge;
	border-left: var(--border-width) solid $edge;
	background: $tint;
	transform: rotate(45deg);
}

// Above the table, the notch sits on the bottom border and points down.
.above .notch {
	align-self: end;
	margin-top: 0;
	margin-bottom: calc(-1 * #{$notch} / 2);
	border: none;
	border-right: var(--border-width) solid $edge;
	border-bottom: var(--border-width) solid $edge;
}

// About 52px with a small button (12 + 28 + 12); taller with a subtitle.
.head {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	column-gap: var(--spacing--2xs);
	row-gap: var(--spacing--2xs);
	min-height: calc(var(--height--sm) + 2 * var(--spacing--xs));
	padding: var(--spacing--xs) var(--callout--gutter);
}

// The icon column, centred on the text.
.lead {
	display: grid;
	flex-shrink: 0;
	place-items: center;
	width: var(--callout--lead);
}

.icon {
	color: var(--assistant--color--highlight-1);
}

.copy {
	display: flex;
	flex: 1 1 12rem;
	flex-direction: column;
	min-width: 0;
}

.text {
	font-weight: var(--font-weight--bold);
	text-wrap: pretty;
}

.subtitle {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.actions {
	display: flex;
	flex-shrink: 0;
	align-items: center;
	gap: var(--spacing--2xs);
	margin-inline-start: auto;
}

// It settles in from just above, once, when it first shows.
@keyframes callout-in {
	from {
		opacity: 0;
		transform: translateY(calc(-1 * var(--spacing--4xs)));
	}
}

@keyframes callout-fade {
	from {
		opacity: 0;
	}
}

@media (prefers-reduced-motion: reduce) {
	.callout {
		animation-name: callout-fade;
		transition: none;
	}
}
</style>
