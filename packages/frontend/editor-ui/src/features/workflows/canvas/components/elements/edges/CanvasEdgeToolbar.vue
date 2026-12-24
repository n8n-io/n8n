<script lang="ts" setup>
import { useI18n } from '@n8n/i18n';
import { computed, useCssModule } from 'vue';
import type { NodeConnectionType } from 'n8n-workflow';
import { isHitlToolType, NodeConnectionTypes } from 'n8n-workflow';

import { N8nIconButton } from '@n8n/design-system';
import { AGENT_NODE_TYPE, AGENT_TOOL_NODE_TYPE } from '@/app/constants';
import CanvasEdgeTooltip from './CanvasEdgeTooltip.vue';
import {
	isCanvasGroupNode,
	type CanvasNodeOrGroup,
} from '@/features/workflows/canvas/canvas.types';

const emit = defineEmits<{
	add: [];
	delete: [];
}>();

const props = defineProps<{
	type: NodeConnectionType;
	targetNode: CanvasNodeOrGroup;
	sourceNode: CanvasNodeOrGroup;
}>();

const $style = useCssModule();

const i18n = useI18n();

const classes = computed(() => ({
	[$style.canvasEdgeToolbar]: true,
}));

// A group node has no node type
function getNodeType(node: CanvasNodeOrGroup) {
	return isCanvasGroupNode(node) ? undefined : node.data.type;
}

const isAddButtonVisible = computed(() => {
	const isMainConnection = props.type === NodeConnectionTypes.Main;
	const targetNodeType = getNodeType(props.targetNode);
	const isToolConnectionToAgent =
		props.type === NodeConnectionTypes.AiTool &&
		(targetNodeType === AGENT_NODE_TYPE || targetNodeType === AGENT_TOOL_NODE_TYPE) &&
		!isHitlToolType(getNodeType(props.sourceNode));
	return isMainConnection || isToolConnectionToAgent;
});

function onAdd() {
	emit('add');
}

function onDelete() {
	emit('delete');
}
</script>

<template>
	<div :class="classes" data-test-id="canvas-edge-toolbar">
		<CanvasEdgeTooltip
			v-if="isAddButtonVisible"
			:content="
				type === NodeConnectionTypes.AiTool
					? i18n.baseText('node.add-human-review-step')
					: i18n.baseText('node.add')
			"
		>
			<N8nIconButton
				variant="outline"
				class="canvas-edge-toolbar-button"
				data-test-id="add-connection-button"
				size="small"
				icon-size="medium"
				icon="plus"
				:aria-label="i18n.baseText('node.addNode')"
				@click="onAdd"
			/>
		</CanvasEdgeTooltip>
		<CanvasEdgeTooltip :content="i18n.baseText('node.delete')">
			<N8nIconButton
				variant="outline"
				data-test-id="delete-connection-button"
				class="canvas-edge-toolbar-button"
				size="small"
				icon-size="medium"
				icon="trash-2"
				:aria-label="i18n.baseText('node.deleteConnection')"
				@click="onDelete"
			/>
		</CanvasEdgeTooltip>
	</div>
</template>

<style lang="scss" module>
.canvasEdgeToolbar {
	display: flex;
	justify-content: center;
	align-items: center;
	gap: var(--spacing--2xs);
	pointer-events: all;
	padding: var(--spacing--2xs);
	/* stylelint-disable-next-line @n8n/css-var-naming */
	transform: scale(var(--canvas-zoom-compensation-factor, 1));
}
</style>

<style lang="scss">
.canvas-edge-toolbar-button {
	border-width: 0;
	--button--color--text: light-dark(var(--color--neutral-700), var(--color--neutral-250));
	--button--color--text--hover: light-dark(var(--color--neutral-850), var(--color--neutral-150));
	--button--color--background: light-dark(var(--color--neutral-200), var(--color--neutral-850));
	--button--color--background--hover: light-dark(
		var(--color--neutral-250),
		var(--color--neutral-800)
	);
}
</style>
