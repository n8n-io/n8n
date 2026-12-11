<script setup lang="ts">
// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
/**
 * Lists up to 3 unpublished workflows that the user already tested. A ready row opens the
 * publish modal on the canvas. The other rows open n8n Assistant on the workflow.
 */
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nIcon,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { onMounted, ref } from 'vue';
import { I18nT } from 'vue-i18n';

import TimeAgo from '@/app/components/TimeAgo.vue';
import { useUIStore } from '@/app/stores/ui.store';
import { UNPUBLISHED_WORKFLOWS_REMINDER_MODAL_KEY } from '@/experiments/unpublishedWorkflowsReminder/constants';
import { useUnpublishedWorkflowsReminderHandoff } from '@/experiments/unpublishedWorkflowsReminder/composables/useUnpublishedWorkflowsReminderHandoff';
import {
	UNPUBLISHED_WORKFLOWS_REMINDER_CTA_KEYS,
	UNPUBLISHED_WORKFLOWS_REMINDER_STATUS_ICONS,
	UNPUBLISHED_WORKFLOWS_REMINDER_STATUS_KEYS,
} from '@/experiments/unpublishedWorkflowsReminder/unpublishedWorkflowsReminder.utils';
import {
	useUnpublishedWorkflowsReminderStore,
	type UnpublishedWorkflowsReminderShownWorkflow,
} from '@/experiments/unpublishedWorkflowsReminder/stores/unpublishedWorkflowsReminder.store';

const i18n = useI18n();
const uiStore = useUIStore();
const store = useUnpublishedWorkflowsReminderStore();
const { continueWorkflow } = useUnpublishedWorkflowsReminderHandoff();

/** The row whose action is in progress. The modal stays open until it finishes. */
const startingId = ref<string>();

function close() {
	uiStore.closeModal(UNPUBLISHED_WORKFLOWS_REMINDER_MODAL_KEY);
}

async function onAction(workflow: UnpublishedWorkflowsReminderShownWorkflow) {
	if (startingId.value) return;
	startingId.value = workflow.id;
	try {
		await continueWorkflow(workflow, 'modal');
	} finally {
		close();
	}
}

/** Close button, Escape or a click outside. A row action closes the modal without this. */
function onOpenChange(open: boolean) {
	if (open || startingId.value) return;
	store.trackModalClosed();
	close();
}

/**
 * The modal opens by itself, so no row action is focused at first: a focus ring on the first
 * button reads as a preselected choice. Tab still moves into the dialog.
 */
function onOpenAutoFocus(event: Event) {
	event.preventDefault();
}

onMounted(() => {
	store.trackModalViewed();
});
</script>

<template>
	<N8nDialog
		:open="true"
		:header="i18n.baseText('experiments.unpublishedWorkflowsReminder.modal.title')"
		data-test-id="unpublished-workflows-reminder-modal"
		@update:open="onOpenChange"
		@open-auto-focus="onOpenAutoFocus"
	>
		<N8nDialogBody :class="$style.body">
			<N8nText tag="p" color="text-base">
				{{ i18n.baseText('experiments.unpublishedWorkflowsReminder.modal.description') }}
			</N8nText>
			<N8nSettingsRowGroup :class="$style.rows">
				<N8nSettingsRow
					v-for="workflow in store.modalWorkflows"
					:key="workflow.id"
					:title="workflow.name"
					:class="[$style.row, workflow.status === 'failed' && $style.failed]"
					data-test-id="unpublished-workflows-reminder-row"
				>
					<template #visual>
						<N8nIcon
							:icon="UNPUBLISHED_WORKFLOWS_REMINDER_STATUS_ICONS[workflow.status]"
							size="large"
						/>
					</template>
					<template #info>
						<N8nText bold color="text-dark" :class="$style.name">{{ workflow.name }}</N8nText>
						<N8nText size="small" color="text-light">
							<I18nT
								v-if="workflow.status === 'ready'"
								keypath="experiments.unpublishedWorkflowsReminder.status.readyTestedAt"
								scope="global"
							>
								<template #time><TimeAgo :date="workflow.testedAt" /></template>
							</I18nT>
							<template v-else>
								{{ i18n.baseText(UNPUBLISHED_WORKFLOWS_REMINDER_STATUS_KEYS[workflow.status]) }}
							</template>
						</N8nText>
					</template>
					<template #action>
						<N8nButton
							variant="outline"
							:icon="workflow.status === 'ready' ? undefined : 'n8n-assistant'"
							:loading="startingId === workflow.id"
							:disabled="startingId !== undefined && startingId !== workflow.id"
							data-test-id="unpublished-workflows-reminder-action"
							:data-attr="`unpublished-workflows-reminder-${workflow.status}`"
							@click="onAction(workflow)"
						>
							{{ i18n.baseText(UNPUBLISHED_WORKFLOWS_REMINDER_CTA_KEYS[workflow.status]) }}
						</N8nButton>
					</template>
				</N8nSettingsRow>
			</N8nSettingsRowGroup>
		</N8nDialogBody>
	</N8nDialog>
</template>

<style module lang="scss">
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.name {
	display: block;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

/* Rows sit flush in the dialog body, with full-width dividers and one above the first row. */
.body .rows {
	border: none;
	border-top: var(--border-width) solid var(--border-color--subtle);
	border-radius: 0;
	background: transparent;
	/* The group clips for its rounded corners. Without them, clipping only cuts the focus ring
	   of the buttons at the right edge. */
	overflow: visible;
}

.rows > .row {
	padding-inline: 0;
}

.row > [data-test-id='settings-row-divider'] {
	left: 0;
	right: 0;
}

/* Unpublished workflows stay neutral. Green would read as already published. The margin
   widens the row gap to 12px, as in the design. */
.row [data-test-id='settings-row-visual'] {
	margin-inline-end: var(--spacing--4xs);
	border-color: var(--border-color);
	border-radius: var(--radius--xs);
	background: var(--background--subtle);
	color: var(--text-color--subtle);
}

.failed [data-test-id='settings-row-visual'] {
	border-color: var(--border-color--danger);
	background: var(--background--danger);
	color: var(--icon-color--danger);
}
</style>
