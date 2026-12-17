<script setup lang="ts">
import { computed, ref, useCssModule, watch } from 'vue';
import { useI18n } from '@n8n/i18n';
import { useCanvasNode } from '@/features/workflows/canvas/composables/useCanvasNode';
import { CanvasNodeRenderType } from '@/features/workflows/canvas/canvas.types';
import { useCanvas } from '@/features/workflows/canvas/composables/useCanvas';
import { useMenuTriggerTooltip } from '@/app/composables/useMenuTriggerTooltip';
import { useEditorContext } from '@/app/composables/useEditorContext';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { injectWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { useExperimentalNdvStore } from '@/features/workflows/canvas/experimental/experimentalNdv.store';
import { useFocusedNodesStore } from '@/features/ai/assistant/focusedNodes.store';
import { useIsNodeContextEnabled } from '@/features/ai/instanceAi/composables/useIsNodeContextEnabled';
import { useUnusableWorkflowCredentials } from '@/features/credentials/composables/useUnusableWorkflowCredentials';
import CanvasNodeStatusIcons from './render-types/parts/CanvasNodeStatusIcons.vue';

import {
	N8nDropdownMenu,
	N8nIconButton,
	N8nKeyboardShortcut,
	N8nTooltip,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import {
	isFocusHandoffAction,
	useCanvasMenuItems,
	type CanvasMenuAction,
} from '@/features/workflows/canvas/composables/useCanvasMenuItems';
import type { ActionDropdownItem } from '@/Interface';
import CanvasNodeStickyColorSelector from './toolbar/CanvasNodeStickyColorSelector.vue';

const emit = defineEmits<{
	delete: [];
	toggle: [];
	run: [];
	update: [parameters: Record<string, unknown>];
	'menu:action': [action: CanvasMenuAction];
	focus: [id: string];
	'add:ai': [id: string];
	'add-nodes-to-chat': [id: string];
}>();

const props = withDefaults(
	defineProps<{
		readOnly?: boolean;
		menuReadOnly?: boolean;
		canExecute?: boolean;
		showStatusIcons: boolean;
		itemsClass: string;
	}>(),
	{
		canExecute: false,
	},
);

const $style = useCssModule();
const i18n = useI18n();

const { isExecuting, isExperimentalNdvActive, viewport } = useCanvas();
const { id, isDisabled, isRestricted, render, name, isDeprecated } = useCanvasNode();
const menuOpen = defineModel<boolean>('menuOpen', { default: false });
const { isTooltipDisabled } = useMenuTriggerTooltip(menuOpen);
watch(
	() => [viewport.value.x, viewport.value.y, viewport.value.zoom],
	() => {
		menuOpen.value = false;
	},
);
const menuActions = useCanvasMenuItems(
	computed(() => [id.value]),
	undefined,
	computed(() => !!props.readOnly || !!props.menuReadOnly),
);
const menuItems = computed(() =>
	menuOpen.value
		? menuActions.value.map(
				(item): DropdownMenuItemProps<CanvasMenuAction, ActionDropdownItem<CanvasMenuAction>> => ({
					id: item.id,
					label: item.label,
					icon: item.icon ? { type: 'icon', value: item.icon } : undefined,
					iconSize: 'medium',
					disabled: item.disabled,
					divided: item.divided,
					testId: `canvas-node-menu-item-${item.id}`,
					suppressCloseAutoFocus: isFocusHandoffAction(item.id),
					data: item,
				}),
			)
		: [],
);

const workflowDocumentStore = injectWorkflowDocumentStore();
const nodeTypesStore = useNodeTypesStore();
const experimentalNdvStore = useExperimentalNdvStore();
const focusedNodesStore = useFocusedNodesStore();

// Per-editor host overrides — e.g. the Instance AI artifact preview supersedes
// the AI capabilities of its embedded editor, which must hide this entry point.
const { aiAssistant, aiBuilder, instanceAi } = useEditorContext();
const isNodeContextEnabled = useIsNodeContextEnabled();

const { reason: unusableCredentialReason } = useUnusableWorkflowCredentials(
	() => workflowDocumentStore?.value?.usedCredentials,
	() => workflowDocumentStore?.value?.allNodes,
);

const node = computed(() =>
	name.value ? workflowDocumentStore?.value?.getNodeByName(name.value) : null,
);
const isToolNode = computed(() => !!node.value && nodeTypesStore.isToolNode(node.value.type));

const nodeDisabledTitle = computed(() => {
	return isDisabled.value ? i18n.baseText('node.enable') : i18n.baseText('node.disable');
});

const executeNodeTooltip = computed(() => {
	if (unusableCredentialReason.value) return unusableCredentialReason.value;

	return isDisabled.value
		? i18n.baseText('ndv.execute.deactivated')
		: i18n.baseText('node.testStep');
});

const isStickyColorSelectorOpen = ref(false);
const isHovered = ref(false);

const classes = computed(() => ({
	[$style.canvasNodeToolbar]: true,
	[$style.readOnly]: props.readOnly,
	[$style.forceVisible]: isHovered.value || isStickyColorSelectorOpen.value || menuOpen.value,
	[$style.isExperimentalNdvActive]: isExperimentalNdvActive.value,
}));

const isExecuteNodeVisible = computed(() => {
	if (isRestricted.value) return false;

	if (props.readOnly && !props.canExecute) {
		return false;
	}

	if (isDeprecated.value) {
		return false;
	}

	// The agent node is a regular executable main-flow node (not a configuration
	// sub-node), so it always offers execute.
	if (render.value.type === CanvasNodeRenderType.Agent) {
		return true;
	}

	return (
		render.value.type === CanvasNodeRenderType.Default &&
		'configuration' in render.value.options &&
		(!render.value.options.configuration || isToolNode.value)
	);
});

const isDisableNodeVisible = computed(
	() =>
		!props.readOnly &&
		!isDeprecated.value &&
		!isRestricted.value &&
		(render.value.type === CanvasNodeRenderType.Default ||
			render.value.type === CanvasNodeRenderType.Agent),
);

const isDeleteNodeVisible = computed(() => !props.readOnly);

const isFocusNodeVisible = computed(() => experimentalNdvStore.isZoomedViewEnabled);

const isAddToChatVisible = computed(
	() => isNodeContextEnabled.value && render.value.type !== CanvasNodeRenderType.StickyNote,
);

// Feeds the builder side panel, so mirror the context menu's
// assistant-or-builder semantics on top of the focused-nodes experiment.
// Hidden when Instance AI supersedes the legacy builder/assistant.
const isAddToAiVisible = computed(
	() =>
		!props.readOnly &&
		focusedNodesStore.isFeatureEnabled &&
		(aiAssistant.value || aiBuilder.value) &&
		!instanceAi.value &&
		// The Instance AI add-to-chat button is the same sparkles affordance;
		// when it shows, don't render a second identical icon.
		!isAddToChatVisible.value,
);

const isStickyNoteChangeColorVisible = computed(
	() => !props.readOnly && render.value.type === CanvasNodeRenderType.StickyNote,
);

function executeNode() {
	emit('run');
}

function onToggleNode() {
	emit('toggle');
}

function onDeleteNode() {
	emit('delete');
}

function onChangeStickyColor(color: number | string) {
	emit('update', {
		color,
	});
}

function onMouseEnter() {
	isHovered.value = true;
}

function onMouseLeave() {
	isHovered.value = false;
}

function onFocusNode() {
	if (node.value) {
		emit('focus', node.value.id);
	}
}

function onAddToAi() {
	if (node.value) {
		emit('add:ai', node.value.id);
	}
}

function onAddToChat() {
	if (node.value) {
		emit('add-nodes-to-chat', node.value.id);
	}
}
</script>

<template>
	<div
		data-test-id="canvas-node-toolbar"
		:class="classes"
		@mouseenter="onMouseEnter"
		@mouseleave="onMouseLeave"
		@mousedown.stop
		@click.stop
	>
		<div :class="[$style.canvasNodeToolbarItems, itemsClass]">
			<N8nTooltip
				v-if="isExecuteNodeVisible"
				as-child
				placement="top"
				:content="executeNodeTooltip"
			>
				<template #content>{{ executeNodeTooltip }}</template>
				<N8nIconButton
					variant="ghost"
					data-test-id="execute-node-button"
					size="small"
					icon="node-play"
					:disabled="isExecuting || isDisabled || !!unusableCredentialReason"
					:focusable-when-disabled="!isExecuting && (isDisabled || !!unusableCredentialReason)"
					:aria-label="i18n.baseText('node.testStep')"
					@click.stop="executeNode"
				/>
			</N8nTooltip>
			<N8nTooltip v-if="isDisableNodeVisible" placement="top" :content="nodeDisabledTitle">
				<N8nIconButton
					variant="ghost"
					data-test-id="disable-node-button"
					size="small"
					icon="node-power"
					:aria-label="nodeDisabledTitle"
					@click.stop="onToggleNode"
				/>
			</N8nTooltip>
			<N8nTooltip
				v-if="isDeleteNodeVisible"
				placement="top"
				:content="i18n.baseText('node.delete')"
			>
				<N8nIconButton
					variant="ghost"
					data-test-id="delete-node-button"
					size="small"
					icon="node-trash"
					:aria-label="i18n.baseText('node.delete')"
					@click.stop="onDeleteNode"
				/>
			</N8nTooltip>
			<N8nIconButton
				v-if="isFocusNodeVisible"
				variant="ghost"
				size="small"
				icon="node-focus"
				:aria-label="i18n.baseText('node.focusNode')"
				@click.stop="onFocusNode"
			/>
			<CanvasNodeStickyColorSelector
				v-if="isStickyNoteChangeColorVisible"
				v-model:visible="isStickyColorSelectorOpen"
				@update="onChangeStickyColor"
			/>
			<N8nTooltip v-if="isAddToAiVisible" placement="top" :content="i18n.baseText('node.addToAi')">
				<N8nIconButton
					data-test-id="add-to-ai-button"
					variant="ghost"
					size="small"
					text
					icon="node-sparkle"
					:aria-label="i18n.baseText('node.addToAi')"
					@click.stop="onAddToAi"
				/>
			</N8nTooltip>
			<N8nTooltip
				v-if="isAddToChatVisible"
				placement="top"
				:content="i18n.baseText('node.addToChat')"
			>
				<N8nIconButton
					data-test-id="canvas-node-add-to-chat"
					variant="ghost"
					size="small"
					text
					icon="node-sparkle"
					:aria-label="i18n.baseText('node.addToChat')"
					@click.stop="onAddToChat"
				/>
			</N8nTooltip>
			<N8nDropdownMenu
				v-model="menuOpen"
				:items="menuItems"
				:modal="false"
				placement="bottom-end"
				content-test-id="canvas-node-menu"
				@select="emit('menu:action', $event)"
			>
				<template #trigger>
					<N8nTooltip
						placement="top"
						:content="i18n.baseText('node.moreActions')"
						:disabled="isTooltipDisabled"
						as-child
					>
						<N8nIconButton
							variant="ghost"
							data-test-id="overflow-node-button"
							size="small"
							icon="node-ellipsis"
							:aria-label="i18n.baseText('node.moreActions')"
						/>
					</N8nTooltip>
				</template>
				<template #item-trailing="{ item, ui }">
					<N8nKeyboardShortcut
						v-if="item.data?.shortcut"
						v-bind="item.data.shortcut"
						:class="ui.class"
					/>
				</template>
			</N8nDropdownMenu>
		</div>
		<CanvasNodeStatusIcons
			v-if="showStatusIcons"
			:class="$style.statusIcons"
			spinner-layout="static"
		/>
	</div>
</template>

<style lang="scss" module>
.canvasNodeToolbar {
	padding-bottom: var(--spacing--xs);
	display: flex;
	justify-content: center;
	width: 100%;
	cursor: default;
	pointer-events: none;

	&.isExperimentalNdvActive {
		justify-content: space-between;
		align-items: center;
		padding-bottom: var(--spacing--3xs);
		/* stylelint-disable-next-line @n8n/css-var-naming */
		zoom: var(--canvas-zoom-compensation-factor, 1);
		margin-bottom: var(--spacing--2xs);
	}
}

.canvasNodeToolbarItems {
	display: flex;
	align-items: center;
	justify-content: center;
	background-color: var(--canvas--color--background);
	border-radius: var(--radius);
	pointer-events: auto;

	:global(.button) {
		--button--color--text: var(--color--text--tint-1);
	}
}

.canvasNodeToolbar.forceVisible .canvasNodeToolbarItems {
	opacity: 1;
}

.statusIcons {
	margin-inline-end: var(--spacing--3xs);
}
</style>
