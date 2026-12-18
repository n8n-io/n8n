<script setup lang="ts">
/**
 * The Cost filter of the model picker: a slider for the highest input price a model
 * can have. Its last stop is any price, which is the filter turned off.
 */
import { N8nButton, N8nIcon, N8nPopover, N8nSlider, type SliderValue } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import { formatCost, MODEL_PICKER_COST_STOPS } from './modelPicker.utils';

/** Highest input price in USD for each million tokens. `Infinity` lists every price. */
const maxInputCost = defineModel<number>({ required: true });

const i18n = useI18n();

const lastStop = MODEL_PICKER_COST_STOPS.length - 1;
const stop = computed(() => {
	const index = MODEL_PICKER_COST_STOPS.indexOf(maxInputCost.value);
	return index === -1 ? lastStop : index;
});
const isSet = computed(() => stop.value !== lastStop);

function price(cost: number): string {
	if (cost === Infinity) return i18n.baseText('agents.modelPicker.cost.any');
	if (cost === 0) return i18n.baseText('agents.modelPicker.cost.free');
	return i18n.baseText('agents.modelPicker.cost.price', {
		interpolate: { price: formatCost(cost) },
	});
}

function onUpdate([index]: SliderValue) {
	maxInputCost.value = MODEL_PICKER_COST_STOPS[index] ?? Infinity;
}
</script>

<template>
	<!-- Not teleported: the popover stays in the stacking context of the dialog, above it. -->
	<N8nPopover
		side="bottom"
		align="end"
		:teleported="false"
		:enable-scrolling="false"
		width="calc(var(--spacing--5xl) + var(--spacing--3xl))"
	>
		<template #trigger>
			<N8nButton variant="outline" data-testid="agent-model-picker-cost">
				{{
					isSet
						? maxInputCost === 0
							? i18n.baseText('agents.modelPicker.cost.free')
							: i18n.baseText('agents.modelPicker.cost.upTo', {
									interpolate: { price: formatCost(maxInputCost) },
								})
						: i18n.baseText('agents.modelPicker.filter.cost')
				}}
				<N8nIcon icon="chevron-down" size="small" />
			</N8nButton>
		</template>
		<template #content>
			<div :class="$style.content">
				<!-- One value for each stop. With eleven stops, the slider's markers fall on them. -->
				<N8nSlider
					:model-value="[stop]"
					:min-value="0"
					:max-value="lastStop"
					:step="1"
					size="small"
					:label="i18n.baseText('agents.modelPicker.cost.label')"
					:format-value="(index) => price(MODEL_PICKER_COST_STOPS[index] ?? Infinity)"
					data-testid="agent-model-picker-cost-slider"
					@update:model-value="onUpdate"
				/>
				<!-- A ghost reset at the foot of the popover, shown while the filter is set, as in the Agent sessions filter. -->
				<N8nButton
					v-if="isSet"
					variant="ghost"
					size="small"
					:class="$style.clear"
					data-testid="agent-model-picker-cost-clear"
					@click="maxInputCost = Infinity"
				>
					{{ i18n.baseText('agents.modelPicker.filter.clear') }}
				</N8nButton>
			</div>
		</template>
	</N8nPopover>
</template>

<style module lang="scss">
.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	padding: var(--spacing--sm);
}

.clear {
	align-self: flex-start;
}
</style>
