<script setup lang="ts">
import { useId } from 'vue';
import { N8nButton, N8nIcon, N8nText, N8nTooltip } from '@n8n/design-system';

const props = withDefaults(
	defineProps<{
		label: string;
		itemCount: number;
		addLabel: string;
		addButtonTestId?: string;
		disabled?: boolean;
		/** Disables the add button and shows this reason in its tooltip. */
		addDisabledReason?: string;
		showLabel?: boolean;
	}>(),
	{
		addButtonTestId: undefined,
		disabled: false,
		addDisabledReason: undefined,
		showLabel: true,
	},
);

defineSlots<{
	default?: () => unknown;
	extra?: () => unknown;
	add?: () => unknown;
	/** Renders after the add button, for empty-state suggestions. */
	suggestions?: () => unknown;
}>();

const emit = defineEmits<{
	add: [];
}>();

const reasonId = useId();
</script>

<template>
	<div :class="$style.row">
		<N8nText v-if="props.showLabel && props.itemCount > 0" bold :class="$style.label">
			{{ props.label }}
		</N8nText>

		<div :class="$style.content">
			<div :class="$style.chips">
				<div :class="$style.existingChips" :inert="props.disabled || undefined">
					<slot />
				</div>

				<slot v-if="$slots.add" name="add" />
				<N8nTooltip
					v-else-if="props.itemCount > 0"
					as-child
					:content="props.addDisabledReason ?? props.addLabel"
					placement="top"
				>
					<N8nButton
						variant="ghost"
						size="medium"
						icon-only
						:aria-label="props.addLabel"
						:disabled="props.disabled || !!props.addDisabledReason"
						:aria-describedby="props.addDisabledReason ? reasonId : undefined"
						focusable-when-disabled
						:data-testid="props.addButtonTestId"
						@click="emit('add')"
					>
						<template #icon>
							<N8nIcon icon="plus" :size="16" color="text-light" />
						</template>
					</N8nButton>
				</N8nTooltip>

				<N8nTooltip
					v-else
					as-child
					:content="props.addDisabledReason"
					:disabled="!props.addDisabledReason"
					placement="top"
				>
					<N8nButton
						:class="$style.emptyAddButton"
						variant="ghost"
						size="medium"
						:disabled="props.disabled || !!props.addDisabledReason"
						:focusable-when-disabled="!!props.addDisabledReason"
						:aria-describedby="props.addDisabledReason ? reasonId : undefined"
						:data-testid="props.addButtonTestId"
						@click="emit('add')"
					>
						<template #icon>
							<N8nIcon icon="plus" :size="16" />
						</template>
						{{ props.addLabel }}
					</N8nButton>
				</N8nTooltip>

				<span v-if="props.addDisabledReason" :id="reasonId" :class="$style.srOnly">
					{{ props.addDisabledReason }}
				</span>

				<slot v-if="$slots.suggestions" name="suggestions" />
			</div>

			<div v-if="$slots.extra" :class="$style.extra" :inert="props.disabled || undefined">
				<slot name="extra" />
			</div>
		</div>
	</div>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/utils';

.row {
	display: flex;
	align-items: flex-start;
	gap: var(--spacing--2xs);
}

.label {
	opacity: var(--agent-row-label-opacity, 1);
	--n8n--row-label-width: max(7%, calc(var(--spacing--3xl) + var(--spacing--sm)));
	flex: 0 0 var(--n8n--row-label-width);
	line-height: var(--line-height--sm);
	margin-top: var(--spacing--3xs);
}

.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	min-width: 0;
}

.chips {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: var(--spacing--3xs);
	min-width: 0;
}

.existingChips {
	display: contents;
}

.emptyAddButton {
	--button--color: var(--text-color--subtler);
	margin-left: calc(-1 * var(--spacing--xs));
	margin-top: calc(-1 * var(--spacing--4xs));

	/** TODO: Consider making this style a generic N8nButton style. DS-652 **/
	&:hover {
		--button--color: var(--text-color);
		background-color: transparent;
	}
}

.extra {
	min-width: 0;
}

@media (max-width: 768px) {
	.row {
		flex-direction: column;
		gap: var(--spacing--xs);
	}

	.label {
		flex-basis: auto;
		line-height: var(--line-height--sm);
	}
}

@container agent-editor (max-width: 25rem) {
	.row {
		flex-direction: column;
		gap: var(--spacing--xs);
	}

	.label {
		flex-basis: auto;
		line-height: var(--line-height--sm);
	}
}

.srOnly {
	@include utils.utils-sr-only;
}
</style>
