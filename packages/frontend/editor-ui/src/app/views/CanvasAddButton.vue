<script setup lang="ts">
import { computed } from 'vue';
import type { XYPosition } from '@/Interface';
import { useI18n } from '@n8n/i18n';

import { N8nIcon, N8nTooltip } from '@n8n/design-system';
export interface Props {
	showTooltip: boolean;
	position: XYPosition;
}

const i18n = useI18n();

const props = defineProps<Props>();

const containerCssVars = computed(() => ({
	'--trigger-placeholder--margin-left': `${props.position[0]}px`,
	'--trigger-placeholder--margin-top': `${props.position[1]}px`,
}));
</script>

<template>
	<div
		ref="container"
		:class="$style.canvasAddButton"
		:style="containerCssVars"
		data-test-id="canvas-add-button"
	>
		<N8nTooltip placement="top" :visible="showTooltip" :show-after="700">
			<button :class="$style.button" data-test-id="canvas-plus-button" @click="$emit('click')">
				<N8nIcon icon="plus" size="large" />
			</button>
			<template #content>
				{{ i18n.baseText('nodeView.canvasAddButton.addATriggerNodeBeforeExecuting') }}
			</template>
		</N8nTooltip>
		<p :class="$style.label" v-text="i18n.baseText('nodeView.canvasAddButton.addFirstStep')" />
	</div>
</template>

<style lang="scss" module>
.canvasAddButton {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	width: 100px;
	height: 100px;
	position: absolute;
	top: var(--trigger-placeholder--margin-top);
	left: var(--trigger-placeholder--margin-left);
	// We have to increase z-index to make sure it's higher than selecting box in NodeView
	// otherwise the clicks wouldn't register
	z-index: var(--canvas-add-button--z);

	&:hover .button svg path {
		fill: var(--color--primary);
	}
}

.button {
	background: light-dark(var(--color--neutral-white), var(--color--neutral-950));
	border: 2px dashed var(--border-color--stronger);
	border-radius: 8px;
	padding: 0;

	min-width: 100px;
	min-height: 100px;
	cursor: pointer;

	svg {
		width: 26px !important;
		height: 40px;
		path {
			fill: light-dark(var(--color--neutral-500), var(--color--neutral-400));
		}
	}
}

.label {
	width: max-content;
	font-weight: var(--font-weight--medium);
	font-size: var(--font-size--md);
	line-height: var(--line-height--xl);
	color: var(--text-color);
	margin-top: var(--spacing--2xs);
}
</style>
