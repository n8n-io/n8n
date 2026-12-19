<script setup lang="ts">
import KeyboardShortcutTooltip from '@/app/components/KeyboardShortcutTooltip.vue';
import { computed } from 'vue';
import { useI18n } from '@n8n/i18n';
import { N8nIconButton } from '@n8n/design-system';
import { getNodesBounds } from '@xyflow/vue';

import { useVueFlowTransformPaneTeleport } from '../../../composables/useVueFlowTransformPaneTeleport';
import { useCanvasNodeGroupActions } from '../../../composables/useCanvasNodeGroupActions';
import { isStickyCanvasNode } from '../../../composables/useCanvasLayout.guards';
import { useSelectionValidation } from '@/app/composables/useSelectionValidation';
import { useIsNodeContextEnabled } from '@/features/ai/instanceAi/composables/useIsNodeContextEnabled';
import type {
	BoundingBox,
	CanvasLayoutNode,
	CanvasNodeOrGroup,
} from '@/features/workflows/canvas/canvas.types';

const TOOLBAR_OFFSET_PX = 12;
const GROUP_NODES_SHORTCUT = { metaKey: true, keys: ['G'] };
const EXTRACT_WORKFLOW_SHORTCUT = { altKey: true, keys: ['X'] };

const props = withDefaults(
	defineProps<{
		selectedNodes: CanvasLayoutNode[];
		/**
		 * Full visual bounds of the selection (group frames included). Keeps the
		 * toolbar above the selection rectangle, which would otherwise cover it
		 * and swallow its clicks.
		 */
		selectionBounds?: BoundingBox;
		readOnly?: boolean;
	}>(),
	{
		selectionBounds: undefined,
		readOnly: false,
	},
);

const i18n = useI18n();
const { teleportTarget } = useVueFlowTransformPaneTeleport();
const { isSelectionExtractable, isSubworkflowConversionDisabled } = useSelectionValidation();
const { canGroup, groupSelection } = useCanvasNodeGroupActions(() => props.selectedNodes, {
	readOnly: () => props.readOnly,
});
const isNodeContextEnabled = useIsNodeContextEnabled();

const emit = defineEmits<{
	'group-created': [id: string];
	'extract-workflow': [ids: string[]];
	'add-nodes-to-chat': [ids: string[]];
}>();

const selectedNodeIds = computed(() => props.selectedNodes.map((node) => node.id));

const canExtractWorkflow = computed(
	() =>
		!props.readOnly &&
		!isSubworkflowConversionDisabled() &&
		isSelectionExtractable(selectedNodeIds.value).valid,
);

// Multi-select only: a single node's add-to-chat lives on its own hover
// toolbar (CanvasNodeToolbar). Showing it here too would duplicate that button
// and float the multi-selection toolbar over a lone node. Sticky notes alone
// give the Assistant no node context, as in the canvas context menu.
const showAddToChat = computed(
	() =>
		isNodeContextEnabled.value &&
		selectedNodeIds.value.length > 1 &&
		!props.selectedNodes.every(isStickyCanvasNode),
);

const isToolbarVisible = computed(
	() =>
		(canGroup.value || canExtractWorkflow.value || showAddToChat.value) &&
		selectedNodeIds.value.length > 1,
);

const addToChatLabel = computed(() =>
	i18n.baseText('canvas.selection.toolbar.addToChat', {
		adjustToNumber: props.selectedNodes.length,
		interpolate: { count: props.selectedNodes.length },
	}),
);

const extractWorkflowLabel = computed(() =>
	i18n.baseText('contextMenu.extract', {
		adjustToNumber: props.selectedNodes.length,
		interpolate: {
			subject: i18n.baseText('contextMenu.node', {
				adjustToNumber: props.selectedNodes.length,
				interpolate: { count: props.selectedNodes.length },
			}),
		},
	}),
);

const position = computed(() => {
	const rect = props.selectionBounds ?? getNodesBounds<CanvasNodeOrGroup>(props.selectedNodes);
	return {
		left: rect.x + rect.width / 2,
		top: rect.y - TOOLBAR_OFFSET_PX,
	};
});

function onGroupClick() {
	const group = groupSelection();
	if (group) emit('group-created', group.id);
}

function onExtractWorkflowClick() {
	emit('extract-workflow', selectedNodeIds.value);
}
</script>

<template>
	<Teleport :to="teleportTarget" :disabled="!teleportTarget">
		<div
			v-if="isToolbarVisible"
			:class="$style.toolbar"
			:style="{
				transform: `translate(${position.left}px, ${position.top}px) translate(-50%, -100%)`,
			}"
			data-test-id="canvas-selection-toolbar"
			@mousedown.stop
		>
			<KeyboardShortcutTooltip
				v-if="canGroup"
				placement="top"
				:label="i18n.baseText('canvas.selection.toolbar.group')"
				:shortcut="GROUP_NODES_SHORTCUT"
			>
				<N8nIconButton
					size="small"
					variant="ghost"
					icon="group-filled"
					icon-size="large"
					data-test-id="canvas-selection-toolbar-group"
					:aria-label="i18n.baseText('canvas.selection.toolbar.group')"
					@click.stop="onGroupClick"
				/>
			</KeyboardShortcutTooltip>
			<KeyboardShortcutTooltip
				v-if="canExtractWorkflow"
				placement="top"
				:label="extractWorkflowLabel"
				:shortcut="EXTRACT_WORKFLOW_SHORTCUT"
			>
				<N8nIconButton
					size="small"
					variant="ghost"
					icon="workflow-filled-12"
					icon-size="small"
					data-test-id="canvas-selection-toolbar-extract"
					:aria-label="extractWorkflowLabel"
					@click.stop="onExtractWorkflowClick"
				/>
			</KeyboardShortcutTooltip>
			<KeyboardShortcutTooltip v-if="showAddToChat" placement="top" :label="addToChatLabel">
				<N8nIconButton
					size="small"
					variant="ghost"
					icon="sparkles-filled"
					icon-size="large"
					data-test-id="canvas-selection-toolbar-add-to-chat"
					:aria-label="addToChatLabel"
					@click.stop="emit('add-nodes-to-chat', selectedNodeIds)"
				/>
			</KeyboardShortcutTooltip>
		</div>
	</Teleport>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/common/var';

.toolbar {
	position: absolute;
	top: 0;
	left: 0;
	// Matches the design-system $index-popper tier (var.scss) — sits above
	// vue-flow's elevated selected nodes so the per-node hover toolbar can't
	// occlude it.
	z-index: var.$index-popper;
	display: flex;
	align-items: center;
	justify-content: center;
	background-color: var(--canvas--color--background);
	border-radius: var(--radius);
	pointer-events: auto;
}
</style>
