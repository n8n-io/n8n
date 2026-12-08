<script setup lang="ts">
/* eslint-disable vue/no-multiple-template-root */
import { computed, defineAsyncComponent, nextTick } from 'vue';
import { getMidCanvasPosition } from '@/app/utils/nodeViewUtils';
import {
	DEFAULT_STICKY_HEIGHT,
	DEFAULT_STICKY_WIDTH,
	isNodeCreatorOpenFromConnection,
	NODE_CREATOR_OPEN_SOURCES,
	STICKY_NODE_TYPE,
} from '@/app/constants';
import { useUIStore } from '@/app/stores/ui.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useEditorContext } from '@/app/composables/useEditorContext';
import { useInstanceAiEditorCapability } from '@/app/composables/useInstanceAiEditorCapability';
import { useFocusPanelStore } from '@/app/stores/focusPanel.store';
import type {
	AddedNodesAndConnections,
	NodeTypeSelectedPayload,
	ToggleNodeCreatorOptions,
} from '@/Interface';
import { useActions } from '../composables/useActions';
import { useNodeCreatorStore } from '../nodeCreator.store';
import KeyboardShortcutTooltip from '@/app/components/KeyboardShortcutTooltip.vue';
import NodeCreatorShortcutCoachmark from '../components/NodeCreatorShortcutCoachmark.vue';
import { useNodeCreatorShortcutCoachmark } from '../composables/useNodeCreatorShortcutCoachmark';
import { useI18n } from '@n8n/i18n';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useAssistantStore } from '@/features/ai/assistant/assistant.store';
import { useChatPanelStore } from '@/features/ai/assistant/chatPanel.store';

import { N8nIcon, N8nButton, N8nButtonList, N8nIconButton, N8nTooltip } from '@n8n/design-system';
import { useSetupPanelStore } from '@/features/setupPanel/setupPanel.store';
import { useWorkflowId } from '@/app/composables/useWorkflowId';
import { useSettingsStore } from '@n8n/stores/settings.store';
// Experiment cleanup (158_build_manually_by_default)
import AssistantButtonHighlight from '@/experiments/buildManuallyByDefault/components/AssistantButtonHighlight.vue';
// EOF Experiment cleanup

type Props = {
	nodeViewScale: number;
	createNodeActive?: boolean;
	focusPanelActive: boolean;
};

// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const LazyNodeCreator = defineAsyncComponent(
	async () => await import('../components/NodeCreator.vue'),
);

const props = withDefaults(defineProps<Props>(), {
	createNodeActive: false, // Determines if the node creator is open
});

const emit = defineEmits<{
	addNodes: [value: AddedNodesAndConnections];
	addEmptyGroup: [connectToLastInteractedNode: boolean];
	toggleNodeCreator: [value: ToggleNodeCreatorOptions];
	close: [];
}>();

const uiStore = useUIStore();
const nodeTypesStore = useNodeTypesStore();
const focusPanelStore = useFocusPanelStore();
const setupPanelStore = useSetupPanelStore();
const i18n = useI18n();
const telemetry = useTelemetry();
const assistantStore = useAssistantStore();
const chatPanelStore = useChatPanelStore();
const workflowId = useWorkflowId();
const settingsStore = useSettingsStore();
const nodeCreatorStore = useNodeCreatorStore();

const { getAddedNodesAndConnections } = useActions();
const { shouldShowCoachmark, onDismissCoachmark } = useNodeCreatorShortcutCoachmark();

const sidePanelTooltip = computed(() => {
	if (setupPanelStore.isFeatureEnabled) {
		return i18n.baseText('nodeView.openSidePanel');
	}
	return i18n.baseText('nodeView.openFocusPanel');
});

function openNodeCreator() {
	emit('toggleNodeCreator', {
		source: NODE_CREATOR_OPEN_SOURCES.ADD_NODE_BUTTON,
		createNodeActive: true,
	});
}

function addStickyNote() {
	if (document.activeElement) {
		(document.activeElement as HTMLElement).blur();
	}

	const offset: [number, number] = [...uiStore.nodeViewOffsetPosition];

	const position = getMidCanvasPosition(props.nodeViewScale, offset);
	position[0] -= DEFAULT_STICKY_WIDTH / 2;
	position[1] -= DEFAULT_STICKY_HEIGHT / 2;

	emit('addNodes', getAddedNodesAndConnections([{ type: STICKY_NODE_TYPE, position }]));
}

function addEmptyGroup() {
	if (document.activeElement) {
		(document.activeElement as HTMLElement).blur();
	}

	emit('addEmptyGroup', isNodeCreatorOpenFromConnection(nodeCreatorStore.openSource));
}

function closeNodeCreator(hasAddedNodes = false) {
	if (props.createNodeActive) {
		emit('toggleNodeCreator', { createNodeActive: false, hasAddedNodes });
	}
	emit('close');
}

function nodeTypeSelected(value: NodeTypeSelectedPayload[]) {
	emit('addNodes', getAddedNodesAndConnections(value));
	closeNodeCreator(true);
}

function emptyGroupSelected() {
	addEmptyGroup();
	closeNodeCreator(true);
}

function toggleFocusPanel() {
	focusPanelStore.toggleFocusPanel();

	telemetry.track(
		focusPanelStore.focusPanelActive ? 'User opened focus panel' : 'User closed focus panel',
		{
			source: 'canvasButton',
			parameters: focusPanelStore.focusedNodeParametersInTelemetryFormat,
		},
	);
}

const { aiAssistant, aiBuilder, instanceAi } = useEditorContext();
const instanceAiCapability = useInstanceAiEditorCapability();

// Instance AI supersedes the in-editor builder: when its feature is on, the new
// button hands the current workflow off to a thread. The behavior is the host's
// (WorkflowLayout vs the artifact); this component never branches on context.
async function onInstanceAiCanvasActionClick() {
	await instanceAiCapability.openWorkflow?.('canvas_action_button');
}

async function onAskAssistantButtonClick() {
	// Open builder when available in this editor, otherwise the assistant.
	if (aiBuilder.value) {
		await chatPanelStore.toggle({ mode: 'builder' });
	} else {
		await chatPanelStore.toggle({ mode: 'assistant' });
	}
	if (chatPanelStore.isOpen) {
		assistantStore.trackUserOpenedAssistant({
			source: 'canvas',
			task: 'placeholder',
			has_existing_session: !assistantStore.isSessionEnded,
			workflowId: workflowId.value,
		});
	}
}

function openCommandBar(event: MouseEvent) {
	event.stopPropagation();

	void nextTick(() => {
		const keyboardEvent = new KeyboardEvent('keydown', {
			key: 'k',
			code: 'KeyK',
			metaKey: true,
			bubbles: true,
			cancelable: true,
		});
		document.dispatchEvent(keyboardEvent);
	});
}
</script>

<template>
	<!-- The host can show content above the toolbar. It stays while the node creator is open. -->
	<div :class="$style.toolbarColumn" data-test-id="canvas-toolbar-column">
		<slot name="above-toolbar" />
		<N8nButtonList
			v-if="!createNodeActive"
			orientation="vertical"
			variant="toolbar"
			:class="$style.nodeButtonsWrapper"
		>
			<NodeCreatorShortcutCoachmark :visible="shouldShowCoachmark" @dismiss="onDismissCoachmark">
				<KeyboardShortcutTooltip
					:label="i18n.baseText('nodeView.openNodesPanel')"
					:shortcut="{ keys: ['N'] }"
					placement="left"
				>
					<N8nIconButton
						variant="ghost"
						size="large"
						icon="plus"
						:aria-label="i18n.baseText('nodeView.openNodesPanel')"
						data-test-id="node-creator-plus-button"
						@click="openNodeCreator"
					/>
				</KeyboardShortcutTooltip>
			</NodeCreatorShortcutCoachmark>
			<KeyboardShortcutTooltip
				v-if="!settingsStore.isCanvasOnly"
				:label="i18n.baseText('nodeView.openCommandBar')"
				:shortcut="{ keys: ['k'], metaKey: true }"
				placement="left"
			>
				<N8nIconButton
					variant="ghost"
					size="large"
					icon="search"
					:aria-label="i18n.baseText('nodeView.openCommandBar')"
					data-test-id="command-bar-button"
					@click="openCommandBar"
				/>
			</KeyboardShortcutTooltip>
			<KeyboardShortcutTooltip
				v-if="!nodeTypesStore.isNodeTypeUnavailable(STICKY_NODE_TYPE)"
				:label="i18n.baseText('nodeView.addStickyHint')"
				:shortcut="{ keys: ['s'], shiftKey: true }"
				placement="left"
			>
				<N8nIconButton
					variant="ghost"
					size="large"
					icon="sticky-note"
					:aria-label="i18n.baseText('nodeView.addStickyHint')"
					data-test-id="add-sticky-button"
					@click="addStickyNote"
				/>
			</KeyboardShortcutTooltip>
			<KeyboardShortcutTooltip
				:label="sidePanelTooltip"
				:shortcut="{ keys: ['f'], shiftKey: true }"
				placement="left"
			>
				<N8nIconButton
					variant="ghost"
					size="large"
					icon="panel-right"
					:aria-label="sidePanelTooltip"
					:active="focusPanelActive"
					data-test-id="toggle-focus-panel-button"
					@click="toggleFocusPanel"
				/>
			</KeyboardShortcutTooltip>
			<!-- Instance AI hand-off (mimics the assistant button) — shown when the
			Instance AI feature is on and the host provides the workflow action.
			Clicking hands the current workflow off to a new Instance AI thread. -->
			<!-- Experiment cleanup (158_build_manually_by_default): remove the AssistantButtonHighlight wrapper, its slot props and the `visible` binding, and keep the tooltip. -->
			<AssistantButtonHighlight
				v-if="
					chatPanelStore.isEditableCanvasView && instanceAi && !!instanceAiCapability.openWorkflow
				"
				v-slot="{ tipVisible, tipContent }"
			>
				<N8nTooltip
					placement="left"
					:content="tipContent ?? i18n.baseText('aiAssistant.openInAssistant')"
					:visible="tipVisible"
				>
					<N8nIconButton
						variant="ghost"
						size="large"
						icon="n8n-assistant"
						:aria-label="i18n.baseText('aiAssistant.openInAssistant')"
						data-test-id="instance-ai-canvas-action-button"
						@click="onInstanceAiCanvasActionClick"
					/>
				</N8nTooltip>
			</AssistantButtonHighlight>
			<!-- Legacy assistant/builder button — only while Instance AI is off. -->
			<N8nTooltip
				v-if="chatPanelStore.isEditableCanvasView && (aiAssistant || aiBuilder) && !instanceAi"
				placement="left"
			>
				<template #content> {{ i18n.baseText('aiAssistant.tooltip') }}</template>
				<N8nButton
					variant="ghost"
					iconOnly
					size="large"
					:aria-label="i18n.baseText('aiAssistant.tooltip')"
					:class="$style.icon"
					data-test-id="ask-assistant-canvas-action-button"
					@click="onAskAssistantButtonClick"
				>
					<template #default>
						<div>
							<N8nIcon icon="n8n-assistant" :size="18" />
						</div>
					</template>
				</N8nButton>
			</N8nTooltip>
		</N8nButtonList>
	</div>
	<Suspense>
		<LazyNodeCreator
			:active="createNodeActive"
			@node-type-selected="nodeTypeSelected"
			@empty-group-selected="emptyGroupSelected"
			@close-node-creator="closeNodeCreator"
		/>
	</Suspense>
</template>

<style lang="scss" module>
.toolbarColumn {
	position: absolute;
	top: var(--spacing--sm);
	right: var(--spacing--sm);
	display: flex;
	flex-direction: column;
	align-items: flex-end;
	gap: var(--spacing--2xs);
}

.nodeButtonsWrapper {
	background: var(--background--surface);
	border: var(--border);
	box-shadow: var(--shadow--xs);
	border-radius: var(--radius--full);
	padding: var(--spacing--5xs);
	gap: var(--spacing--5xs);
	pointer-events: all !important;
}

.icon {
	display: inline-flex;
	justify-content: center;
	align-items: center;

	svg {
		display: block;
	}
}
</style>
