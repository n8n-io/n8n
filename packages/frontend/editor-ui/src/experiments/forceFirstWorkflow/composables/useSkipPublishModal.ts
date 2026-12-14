import { watch, type Ref } from 'vue';

import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import { WORKFLOW_PUBLISH_MODAL_KEY } from '@/app/constants';
import { useWorkflowActivate } from '@/app/composables/useWorkflowActivate';
import { useUIStore } from '@/app/stores/ui.store';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { getActivatableTriggerNodes } from '@/app/utils/nodeTypesUtils';
import { generateVersionLabelFromId } from '@/features/workflows/workflowHistory/utils';

/**
 * Publishes the workflow with the default version name when the publish dialog would open, so the
 * user does not have to confirm a version name in this flow. The Publish button of the canvas and
 * the Publish button of the flow both open the dialog, so one watcher covers both.
 *
 * The dialog stays when something blocks the publish. It shows the reason.
 */
export function useSkipPublishModal(workflowId: Ref<string | undefined>) {
	const i18n = useI18n();
	const toast = useToast();
	const uiStore = useUIStore();
	const workflowActivate = useWorkflowActivate();

	type WorkflowDocument = ReturnType<typeof useWorkflowDocumentStore>;

	/** The same conditions as the dialog uses to enable its Publish button. */
	function canPublish(document: WorkflowDocument) {
		const hasChanges = document.versionId !== document.activeVersion?.versionId;
		const isReattempt =
			document.publicationStatus === 'partial' || document.publicationStatus === 'failed';

		return (
			getActivatableTriggerNodes(document.workflowTriggerNodes).length > 0 &&
			!document.hasPublishBlockingIssues &&
			(hasChanges || isReattempt)
		);
	}

	async function publishWithDefaults(id: string, document: WorkflowDocument) {
		const versionId = document.versionId ?? '';
		const name = document.versionData?.name || generateVersionLabelFromId(versionId);
		const description = document.versionData?.description ?? '';

		try {
			const { success, errorHandled } = await workflowActivate.publishWorkflow(id, versionId, {
				name,
				description,
			});

			if (success) {
				document.setVersionData({ versionId, name, description });
			} else if (!errorHandled) {
				toast.showMessage({
					title: i18n.baseText('workflowActivator.showMessage.displayActivationError.title'),
					type: 'warning',
				});
			}
		} catch (error) {
			toast.showError(
				error,
				i18n.baseText('workflowActivator.showError.title', {
					interpolate: { newStateName: 'published' },
				}),
			);
		}
	}

	// A sync watcher closes the dialog in the same tick that it opens, so it never shows.
	watch(
		() => uiStore.modalsById[WORKFLOW_PUBLISH_MODAL_KEY]?.open === true,
		async (isOpen) => {
			const id = workflowId.value;
			if (!isOpen || !id) return;

			const document = useWorkflowDocumentStore(createWorkflowDocumentId(id));
			if (!canPublish(document)) return;

			uiStore.closeModal(WORKFLOW_PUBLISH_MODAL_KEY);
			await publishWithDefaults(id, document);
		},
		{ flush: 'sync' },
	);
}
