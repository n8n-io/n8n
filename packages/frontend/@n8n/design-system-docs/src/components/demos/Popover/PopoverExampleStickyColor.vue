<script setup lang="ts">
import { ref } from 'vue';
import { N8nIconButton, N8nPopover, N8nText } from '@n8n/design-system';

const open = ref(false);
const selected = ref(1);

const colors = [1, 2, 3, 4, 5, 6, 7];

/** Applies the color, then closes the popover. */
function changeColor(color: number) {
	selected.value = color;
	open.value = false;
}
</script>

<template>
	<div
		:class="$style.sticky"
		:style="{ backgroundColor: `var(--sticky--color--background--variant-${selected})` }"
	>
		<div :class="$style.toolbar">
			<N8nPopover
				v-model:open="open"
				side="top"
				align="center"
				width="auto"
				:enable-scrolling="false"
			>
				<template #trigger>
					<N8nIconButton variant="ghost" size="small" icon="palette" aria-label="Change color" />
				</template>
				<template #content>
					<div :class="$style.colors">
						<!-- Each native button is a swatch filled with its own sticky note color. -->
						<button
							v-for="color in colors"
							:key="color"
							type="button"
							:class="[$style.color, { [$style.selected]: color === selected }]"
							:style="{
								backgroundColor: `var(--sticky--color--background--variant-${color})`,
								borderColor: `var(--sticky--border-color--variant-${color})`,
							}"
							:aria-label="`Color ${color}`"
							:aria-pressed="color === selected"
							@click="changeColor(color)"
						/>
					</div>
				</template>
			</N8nPopover>
		</div>
		<N8nText tag="p" step="sm" color="text-base" :class="$style.text">
			Add API keys to the credentials before you run this workflow.
		</N8nText>
	</div>
</template>

<style module>
.sticky {
	width: 240px;
	padding: var(--spacing--xs);
	border-radius: var(--radius);
}

.toolbar {
	display: flex;
	justify-content: flex-end;
}

.text {
	margin: 0;
}

.colors {
	display: flex;
	gap: var(--spacing--2xs);
	padding: var(--spacing--2xs);
}

.color {
	width: var(--spacing--lg);
	height: var(--spacing--lg);
	border: var(--border-width) solid;
	border-radius: 50%;
	cursor: pointer;
}

.selected {
	box-shadow: 0 0 0 var(--spacing--5xs) var(--border-color--stronger);
}
</style>
