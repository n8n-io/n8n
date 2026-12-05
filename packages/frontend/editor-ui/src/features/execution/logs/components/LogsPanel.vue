<script setup lang="ts">
import { nextTick, computed, useTemplateRef, ref } from 'vue';
import { useChatState } from '@/features/execution/logs/composables/useChatState';
import LogsOverviewPanel from '@/features/execution/logs/components/LogsOverviewPanel.vue';
import ChatMessagesPanel from '@/features/execution/logs/components/ChatMessagesPanel.vue';
import LogsDetailsPanel from '@/features/execution/logs/components/LogDetailsPanel.vue';
import LogsPanelActions from '@/features/execution/logs/components/LogsPanelActions.vue';
import { useLogsExecutionData } from '@/features/execution/logs/composables/useLogsExecutionData';
import { injectNDVStore } from '@/features/ndv/shared/ndv.store';
import { ndvEventBus } from '@/features/ndv/shared/ndv.eventBus';
import { useLogsSelection } from '@/features/execution/logs/composables/useLogsSelection';
import { useLogsTreeExpand } from '@/features/execution/logs/composables/useLogsTreeExpand';
import { type LogEntry, isNodeLog } from '@/features/execution/logs/logs.types';
import { useLogsStore } from '@/app/stores/logs.store';
import { useLogsPanelLayout } from '@/features/execution/logs/composables/useLogsPanelLayout';
import { type KeyMap } from '@/app/composables/useKeybindings';
import LogsViewKeyboardEventListener from './LogsViewKeyboardEventListener.vue';
import { injectWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';

import { N8nResizeWrapper } from '@n8n/design-system';
const props = withDefaults(defineProps<{ isReadOnly?: boolean }>(), { isReadOnly: false });

const container = useTemplateRef('container');
const logsContainer = useTemplateRef('logsContainer');
const popOutContainer = useTemplateRef('popOutContainer');
const popOutContent = useTemplateRef('popOutContent');

const logsStore = useLogsStore();
const ndvStore = injectNDVStore();
const workflowDocumentStore = injectWorkflowDocumentStore();
const workflowName = computed(() => workflowDocumentStore.value.name);

const {
	height,
	chatPanelWidth,
	overviewPanelWidth,
	canPopOut,
	isOpen,
	isPoppedOut,
	isCollapsingDetailsPanel,
	isOverviewPanelFullWidth,
	popOutWindow,
	resizer,
	chatPanelResizer,
	overviewPanelResizer,
	onResizeEnd,
	onToggleOpen,
	onPopOut,
} = useLogsPanelLayout(workflowName, popOutContainer, popOutContent, container, logsContainer);

const { currentSessionId, chatOptions, refreshSession, displayExecution } = useChatState(
	props.isReadOnly,
);

const { entries, execution, hasChat, latestNodeNameById, resetExecutionData, loadSubExecution } =
	useLogsExecutionData({ isEnabled: isOpen });
const { flatLogEntries, toggleExpanded } = useLogsTreeExpand(entries, loadSubExecution);
const { selected, select, selectNext, selectPrev } = useLogsSelection(
	execution,
	entries,
	flatLogEntries,
	toggleExpanded,
);

const inputTableColumnCollapsing = ref<{ nodeName: string; columnName: string }>();
const outputTableColumnCollapsing = ref<{ nodeName: string; columnName: string }>();

const selectedNode = computed(() =>
	selected.value && isNodeLog(selected.value) ? selected.value : undefined,
);
const isLogDetailsOpen = computed(() => isOpen.value && selected.value !== undefined);
const isLogDetailsVisuallyOpen = computed(
	() => isLogDetailsOpen.value && !isCollapsingDetailsPanel.value,
);
const logsPanelActionsProps = computed<InstanceType<typeof LogsPanelActions>['$props']>(() => ({
	isOpen: isOpen.value,
	isSyncSelectionEnabled: logsStore.isLogSelectionSyncedWithCanvas,
	showToggleButton: !isPoppedOut.value,
	showPopOutButton: canPopOut.value && !isPoppedOut.value,
	onPopOut,
	onToggleOpen,
	onToggleSyncSelection: logsStore.toggleLogSelectionSync,
}));
const inputCollapsingColumnName = computed(() =>
	inputTableColumnCollapsing.value?.nodeName === selectedNode.value?.node.name
		? (inputTableColumnCollapsing.value?.columnName ?? null)
		: null,
);
const outputCollapsingColumnName = computed(() =>
	outputTableColumnCollapsing.value?.nodeName === selectedNode.value?.node.name
		? (outputTableColumnCollapsing.value?.columnName ?? null)
		: null,
);

const keyMap = computed<KeyMap>(() => ({
	j: selectNext,
	k: selectPrev,
	Escape: () => select(undefined),
	// Keep the existing container-wide shortcuts as a fallback.
	ArrowDown: selectNext,
	ArrowUp: selectPrev,
	Space: () => selected.value && toggleExpanded(selected.value),
	Enter: () => selected.value && handleOpenNdv(selected.value),
	...(isPoppedOut.value
		? {
				// We need shortcuts for toggling input/output panel in the pop-out window only
				// because these are also implemented in the canvas
				i: () => logsStore.toggleInputOpen(),
				o: () => logsStore.toggleOutputOpen(),
			}
		: {}),
}));

function handleArrowNavigation(event: KeyboardEvent) {
	// Handle overview navigation before the event reaches the canvas's document-level shortcuts.
	if (event.key === 'ArrowDown') {
		selectNext();
	} else if (event.key === 'ArrowUp') {
		selectPrev();
	} else {
		return;
	}

	event.preventDefault();
	event.stopPropagation();
}

function handleResizeOverviewPanelEnd() {
	if (isOverviewPanelFullWidth.value) {
		select(undefined);
	}
}

function handleOpenNdv(treeNode: LogEntry) {
	if (!isNodeLog(treeNode)) {
		return;
	}

	ndvStore.value.setActiveNodeName(treeNode.node.name, 'logs_view');

	void nextTick(() => {
		const source = treeNode.runData?.source[0];
		const inputBranch = source?.previousNodeOutput ?? 0;

		ndvEventBus.emit('updateInputNodeName', source?.previousNode);
		ndvEventBus.emit('setInputBranchIndex', inputBranch);
		ndvStore.value.setOutputRunIndex(treeNode.runIndex);
	});
}

function handleChangeInputTableColumnCollapsing(columnName: string | null) {
	inputTableColumnCollapsing.value =
		columnName && selectedNode.value
			? { nodeName: selectedNode.value.node.name, columnName }
			: undefined;
}

function handleChangeOutputTableColumnCollapsing(columnName: string | null) {
	outputTableColumnCollapsing.value =
		columnName && selectedNode.value
			? { nodeName: selectedNode.value.node.name, columnName }
			: undefined;
}
</script>

<template>
	<div ref="popOutContainer" data-test-id="logs-panel">
		<!-- force re-create with key for shortcuts to work in pop-out window -->
		<LogsViewKeyboardEventListener
			:key="String(!!popOutWindow)"
			:key-map="keyMap"
			:container="container"
		/>
		<div ref="popOutContent" :class="[$style.popOutContent, isPoppedOut ? $style.poppedOut : '']">
			<N8nResizeWrapper
				:resizer="resizer"
				:supported-directions="['top']"
				:is-resizing-enabled="!isPoppedOut"
				:class="$style.resizeWrapper"
				:style="{ height: isOpen && !isPoppedOut ? `${height}px` : 'auto' }"
				@resizeend="onResizeEnd"
			>
				<div ref="container" :class="$style.container" tabindex="-1">
					<N8nResizeWrapper
						v-if="hasChat && (!props.isReadOnly || (chatOptions.messageHistory ?? []).length > 0)"
						:supported-directions="['right']"
						:is-resizing-enabled="isOpen"
						:resizer="chatPanelResizer"
						:style="{ width: `${chatPanelWidth}px` }"
						:class="$style.chat"
						:window="popOutWindow"
					>
						<ChatMessagesPanel
							:key="`canvas-chat-${currentSessionId}-${isReadOnly ? (execution?.id ?? 'none') : 'live'}${isPoppedOut ? '-pop-out' : ''}`"
							data-test-id="canvas-chat"
							:is-open="isOpen"
							:is-read-only="isReadOnly"
							:session-id="currentSessionId"
							:show-close-button="false"
							:is-new-logs-enabled="true"
							:is-header-clickable="!isPoppedOut"
							@close="onToggleOpen"
							@refresh-session="refreshSession"
							@display-execution="displayExecution"
							@click-header="onToggleOpen"
						/>
					</N8nResizeWrapper>
					<div ref="logsContainer" :class="$style.logsContainer">
						<N8nResizeWrapper
							:class="$style.overviewResizer"
							:resizer="overviewPanelResizer"
							:style="{ width: isLogDetailsVisuallyOpen ? `${overviewPanelWidth}px` : '' }"
							:supported-directions="['right']"
							:is-resizing-enabled="isLogDetailsOpen"
							:window="popOutWindow"
							@resizeend="handleResizeOverviewPanelEnd"
						>
							<LogsOverviewPanel
								:class="$style.logsOverview"
								:is-open="isOpen"
								:is-read-only="isReadOnly"
								:is-compact="isLogDetailsVisuallyOpen"
								:selected="selected"
								:execution="execution"
								:entries="entries"
								:latest-node-info="latestNodeNameById"
								:flat-log-entries="flatLogEntries"
								:is-header-clickable="!isPoppedOut"
								@keydown="handleArrowNavigation"
								@click-header="onToggleOpen"
								@select="select"
								@clear-execution-data="resetExecutionData"
								@toggle-expanded="toggleExpanded"
								@open-ndv="handleOpenNdv"
							>
								<template #actions>
									<LogsPanelActions
										v-if="!isLogDetailsVisuallyOpen"
										v-bind="logsPanelActionsProps"
									/>
								</template>
							</LogsOverviewPanel>
						</N8nResizeWrapper>
						<LogsDetailsPanel
							v-if="isLogDetailsVisuallyOpen && selected"
							:class="$style.logDetails"
							:is-open="isOpen"
							:log-entry="selected"
							:window="popOutWindow"
							:latest-info="selectedNode ? latestNodeNameById[selectedNode.node.id] : undefined"
							:panels="logsStore.detailsState"
							:collapsing-input-table-column-name="inputCollapsingColumnName"
							:collapsing-output-table-column-name="outputCollapsingColumnName"
							:is-header-clickable="!isPoppedOut"
							@click-header="onToggleOpen"
							@toggle-input-open="logsStore.toggleInputOpen"
							@toggle-output-open="logsStore.toggleOutputOpen"
							@collapsing-input-table-column-changed="handleChangeInputTableColumnCollapsing"
							@collapsing-output-table-column-changed="handleChangeOutputTableColumnCollapsing"
						>
							<template #actions>
								<LogsPanelActions v-if="isLogDetailsVisuallyOpen" v-bind="logsPanelActionsProps" />
							</template>
						</LogsDetailsPanel>
					</div>
				</div>
			</N8nResizeWrapper>
		</div>
	</div>
</template>

<style lang="scss" module>
.popOutContent {
	height: 100%;
	position: relative;
	overflow: hidden;
}

.resizeWrapper {
	height: 100%;
	min-height: 0;
	flex-basis: 0;
	border-top: var(--border);
	background-color: light-dark(var(--color--neutral-50), var(--color--neutral-950));

	.poppedOut & {
		border-top: none;
	}
}

.container {
	--logs-panel--header-height: var(--height--lg);

	height: 100%;
	display: flex;
	flex-grow: 1;

	& > *:not(:last-child) {
		border-right: var(--border);
	}
}

.chat {
	flex-shrink: 0;
}

.logsContainer {
	width: 0;
	flex-grow: 1;
	display: flex;
	align-items: stretch;

	& > *:not(:last-child) {
		border-right: var(--border);
	}
}

.overviewResizer {
	flex-grow: 0;
	flex-shrink: 0;

	&:last-child {
		flex-grow: 1;
	}
}

.logsOverview {
	height: 100%;
}

.logsDetails {
	width: 0;
	flex-grow: 1;
}
</style>
