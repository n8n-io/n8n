<script setup lang="ts">
import { N8nIcon, N8nText, N8nTooltip } from '@n8n/design-system';
import { computed } from 'vue';
import type { AgentTriggerListItemProps } from './AgentTriggerListItem.types';

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<AgentTriggerListItemProps>(), {
	title: undefined,
	source: undefined,
	as: 'button',
	alert: undefined,
	disabled: false,
});

defineSlots<{
	/** Replaces the `title` text, for example the count that opens the hover card */
	title?: () => unknown;
	/** After the title and source, for example the "Suggested" badge or the live dot */
	status?: () => unknown;
	/** At the end of the row, for example a switch or the open icon */
	end?: () => unknown;
}>();

const elementAttrs = computed(() =>
	props.as === 'button' ? { type: 'button', disabled: props.disabled } : {},
);
</script>

<template>
	<div :class="$style.row">
		<!-- Raw element: N8nButton does not fit a full-width, multi-column list row with an end slot -->
		<component
			:is="props.as"
			:class="[
				$style.main,
				{ [$style.invalid]: props.alert?.level === 'error', [$style.hasEnd]: $slots.end },
			]"
			v-bind="{ ...elementAttrs, ...$attrs }"
		>
			<N8nIcon :icon="props.icon" :size="16" :class="$style.icon" />
			<span :class="$style.text">
				<slot name="title">
					<N8nText :class="$style.title" size="medium" bold color="text-dark">
						{{ props.title }}
					</N8nText>
				</slot>
				<N8nText v-if="props.source" :class="$style.source" size="medium" bold color="text-light">
					{{ props.source }}
				</N8nText>
				<slot name="status" />
			</span>
			<N8nTooltip v-if="props.alert" placement="top">
				<N8nIcon
					:icon="props.alert.icon ?? 'triangle-alert'"
					:size="14"
					:class="props.alert.level === 'error' ? $style.errorIcon : $style.warningIcon"
					data-testid="agent-trigger-list-item-alert"
				/>
				<template #content>
					<div v-for="reason in props.alert.reasons" :key="reason">{{ reason }}</div>
				</template>
			</N8nTooltip>
		</component>
		<div v-if="$slots.end" :class="$style.end">
			<slot name="end" />
		</div>
	</div>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/_focus.scss' as focus;
@use '@n8n/design-system/css/mixins/utils';

.row {
	position: relative;
	flex: 1;
	min-width: 0;
}

.main {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	width: 100%;
	height: var(--height--md);
	padding: 0 var(--spacing--xs);
	border-radius: var(--radius);
	text-align: start;
	user-select: none;
	opacity: var(--trigger-list-item--opacity, 1);
}

/**
 * The end slot sits over the row, so the main element keeps room for it.
 * The default width fits a switch. Set `--trigger-list-item--end-width` for other content.
 */
.hasEnd {
	padding-inline-end: calc(
		var(--spacing--xs) + var(--trigger-list-item--end-width, var(--spacing--xl)) +
			var(--spacing--sm)
	);
}

button.main,
a.main {
	border: none;
	background: transparent;
	cursor: pointer;

	&:not(:disabled):hover {
		background-color: var(--background--hover);
	}

	&:focus-visible {
		@include focus.focus-ring;
	}

	&:disabled {
		cursor: not-allowed;
		opacity: 0.6;
	}
}

a.main {
	color: inherit;
	text-decoration: none;
}

/** Sits over the end of the row, so a switch is not inside the button. */
.end {
	position: absolute;
	inset-block: 0;
	inset-inline-end: var(--spacing--xs);
	display: flex;
	align-items: center;
	pointer-events: none;

	> * {
		pointer-events: auto;
	}
}

.icon {
	flex-shrink: 0;
}

.text {
	display: flex;
	flex: 1;
	gap: var(--spacing--4xs);
	min-width: 0;
	overflow: hidden;
}

.title,
.source {
	@include utils.utils-ellipsis;
	min-width: 0;
}

.title {
	flex-shrink: 1;
}

.source {
	flex-shrink: 2;
}

.invalid .title {
	/** Overrides the N8nText color for rows with errors. */
	color: var(--color--danger);
}

.errorIcon {
	flex-shrink: 0;
	color: var(--color--danger);
}

.warningIcon {
	flex-shrink: 0;
	color: var(--color--warning);
}
</style>
