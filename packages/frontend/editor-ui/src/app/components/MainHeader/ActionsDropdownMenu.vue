<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, ref, useCssModule, useTemplateRef } from 'vue';
import { N8nDropdownMenu, N8nIconButton } from '@n8n/design-system';
import WorkflowProductionChecklist from '@/app/components/WorkflowProductionChecklist.vue';
import HintPopover from '@/app/components/HintPopover.vue';
import type { WorkflowDataUpdate } from '@n8n/rest-api-client';
import { useToast } from '@n8n/composables/useToast';
import { useStorage } from '@n8n/composables/useStorage';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useI18n } from '@n8n/i18n';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { LOCAL_STORAGE_REVIEW_WITH_ASSISTANT_HINT_DISMISSED } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useRoute, useRouter } from 'vue-router';
import type { PermissionsRecord } from '@n8n/permissions';
import type { IWorkflowDb } from '@/Interface';
import { nodeViewEventBus } from '@/app/event-bus';
import type { FolderShortInfo } from '@/features/core/folders/folders.types';
import { injectWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { useMcpJsonNudgeTrigger } from '@/experiments/mcpJsonNudge/composables/useMcpJsonNudgeTrigger';
import { useWorkflowMenuActions } from '@/app/composables/useWorkflowMenuActions';
import { useEditorContext } from '@/app/composables/useEditorContext';
import { useInstanceAiEditorCapability } from '@/app/composables/useInstanceAiEditorCapability';
import { useInstanceAiReady } from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';

const props = defineProps<{
	workflowPermissions: PermissionsRecord['workflow'];
	isNewWorkflow: boolean;
	isArchived: IWorkflowDb['isArchived'];
	id: IWorkflowDb['id'];
	name: IWorkflowDb['name'];
	tags: readonly string[];
	currentFolder?: FolderShortInfo;
}>();

const importFileRef = ref<HTMLInputElement | undefined>();
const productionChecklistRef =
	useTemplateRef<InstanceType<typeof WorkflowProductionChecklist>>('productionChecklist');
const toast = useToast();
const locale = useI18n();
const route = useRoute();
const router = useRouter();
const $style = useCssModule();
const workflowDocumentStore = injectWorkflowDocumentStore();
const mcpJsonNudgeTrigger = useMcpJsonNudgeTrigger();
const workflowTelemetry = useTelemetry();
const { instanceAi } = useEditorContext();
const instanceAiReady = useInstanceAiReady();
const instanceAiCapability = useInstanceAiEditorCapability();
const isWorkflowMenuOpen = ref(false);
const reviewHintDismissed = useStorage(LOCAL_STORAGE_REVIEW_WITH_ASSISTANT_HINT_DISMISSED);

// Only the editor host provides `openWorkflow`, so the entry point hides inside the Assistant.
const showReviewWithAssistant = computed(
	() =>
		instanceAi.value &&
		instanceAiReady.value &&
		!!instanceAiCapability.openWorkflow &&
		!props.isArchived,
);

const onExecutionsTab = computed(() => {
	return [
		VIEWS.EXECUTION_HOME.toString(),
		VIEWS.WORKFLOW_EXECUTIONS.toString(),
		VIEWS.EXECUTION_PREVIEW,
	].includes((route.name as string) || '');
});

const {
	workflowMenuItems,
	openDescriptionAndTagsModal,
	onWorkflowMenuToggle,
	onWorkflowMenuSelect,
} = useWorkflowMenuActions({
	target: () => ({
		id: props.id,
		name: props.name,
		tags: props.tags,
		isArchived: props.isArchived,
		isNewWorkflow: props.isNewWorkflow,
		workflowPermissions: props.workflowPermissions,
		currentFolder: props.currentFolder,
	}),
	onExecutionsTab,
	showReviewWithAssistant,
	onReviewWithAssistant: reviewWithAssistant,
	hasProductionChecklistActions: () => Boolean(productionChecklistRef.value?.hasActions),
	getWorkflowDocumentStore: () => workflowDocumentStore?.value,
	onRename: () => nodeViewEventBus.emit('renameWorkflow'),
	onImportFromFile: () => nodeViewEventBus.emit('importWorkflowFromFile'),
	onOpenProductionChecklist: () => {
		// Open after the dropdown unmounts so the floating layers do not overlap.
		requestAnimationFrame(() => productionChecklistRef.value?.open());
	},
	onArchive: () => nodeViewEventBus.emit('archiveWorkflow'),
	onUnarchive: () => nodeViewEventBus.emit('unarchiveWorkflow'),
	onDelete: () => nodeViewEventBus.emit('deleteWorkflow'),
	onTransferred: async () => {
		await router.push({ name: VIEWS.WORKFLOWS });
	},
});

let isHandingOff = false;

async function reviewWithAssistant() {
	// The hand-off saves the workflow first, so a second click must not start a second thread.
	if (isHandingOff) return;
	isHandingOff = true;
	// Using the item is enough: the hint must not point to it again.
	reviewHintDismissed.value = 'true';
	workflowTelemetry.track(TELEMETRY_EVENT.INSTANCE_AI.USER_CLICKED_REVIEW_WITH_ASSISTANT, {
		source: 'workflow_menu',
		workflow_id: props.id,
	});
	try {
		await instanceAiCapability.openWorkflow?.('workflow_menu', {
			message:
				'Review this workflow and list what I could improve, such as the logic, error handling and settings. Do not change anything until I say so.',
			prefillType: 'handoff_workflow_review',
		});
	} finally {
		isHandingOff = false;
	}
}

function handleFileImport() {
	const inputRef = importFileRef.value;
	if (inputRef?.files && inputRef.files.length !== 0) {
		const reader = new FileReader();
		reader.onload = () => {
			let workflowData: WorkflowDataUpdate;
			try {
				workflowData = JSON.parse(reader.result as string);
			} catch (error) {
				toast.showMessage({
					title: locale.baseText('mainSidebar.showMessage.handleFileImport.title'),
					message: locale.baseText('mainSidebar.showMessage.handleFileImport.message'),
					type: 'error',
				});
				return;
			} finally {
				reader.onload = null;
				inputRef.value = '';
			}

			// Gate here, at the emitter: NodeView's 'importWorkflowData' handler is shared with
			// the AI builder's version restore, which must not nudge.
			void mcpJsonNudgeTrigger.gate('import_file', () =>
				nodeViewEventBus.emit('importWorkflowData', {
					data: workflowData,
					warnRestrictedNodes: true,
				}),
			);
		};
		reader.readAsText(inputRef.files[0]);
	}
}

onMounted(() => {
	nodeViewEventBus.on('addTag', openDescriptionAndTagsModal);
});

onBeforeUnmount(() => {
	nodeViewEventBus.off('addTag', openDescriptionAndTagsModal);
});

defineExpose({
	importFileRef,
});
</script>
<template>
	<div :class="[$style.group]">
		<input
			ref="importFileRef"
			:class="$style.hiddenInput"
			type="file"
			data-test-id="workflow-import-input"
			@change="handleFileImport()"
		/>
		<!-- The zero-size anchor pins the checklist popover (start-aligned, no offset)
		 to the canvas top-left corner, 16px in from the header's bottom-left edge. -->
		<span :class="$style.checklistAnchor">
			<WorkflowProductionChecklist
				v-if="!isNewWorkflow"
				ref="productionChecklist"
				hide-trigger
				:disable-auto-open="onExecutionsTab"
			/>
		</span>
		<!-- The dropdown root renders no element, so a span anchors the hint. A comment inside the slot would become the anchor. -->
		<HintPopover
			:storage-key="LOCAL_STORAGE_REVIEW_WITH_ASSISTANT_HINT_DISMISSED"
			:active="showReviewWithAssistant && !isNewWorkflow && !isWorkflowMenuOpen"
			:title="locale.baseText('menuActions.reviewWithAssistant.hint.title')"
			:body="locale.baseText('menuActions.reviewWithAssistant.hint.body')"
			test-id="review-with-assistant-hint"
		>
			<span :class="$style.hintTarget">
				<!-- sub-menu-max-height: ~12 rows of 32px; a longer submenu (e.g. dependencies) scrolls -->
				<N8nDropdownMenu
					v-model="isWorkflowMenuOpen"
					:items="workflowMenuItems"
					data-test-id="workflow-menu"
					content-test-id="workflow-menu"
					extra-popper-class="ignore-key-press-canvas"
					placement="bottom-start"
					max-height="var(--reka-dropdown-menu-content-available-height)"
					:sub-menu-max-height="384"
					@select="onWorkflowMenuSelect"
					@update:model-value="onWorkflowMenuToggle"
				>
					<template #trigger>
						<N8nIconButton
							variant="ghost"
							size="medium"
							icon="ellipsis"
							icon-size="large"
							:aria-label="locale.baseText('node.moreActions')"
						/>
					</template>
				</N8nDropdownMenu>
			</span>
		</HintPopover>
	</div>
</template>
<style lang="scss" module>
.group {
	display: flex;
}
.checklistAnchor {
	position: absolute;
	top: calc(100% + var(--spacing--sm));
	left: var(--spacing--sm);
}
.hiddenInput {
	display: none;
}
.hintTarget {
	display: flex;
}
</style>
