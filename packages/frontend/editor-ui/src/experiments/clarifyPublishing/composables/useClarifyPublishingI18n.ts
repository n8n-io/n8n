// Experiment cleanup (169_clarify_publishing)
import { useI18n, type BaseTextKey } from '@n8n/i18n';

import { useClarifyPublishingStore } from '../stores/clarifyPublishing.store';

/**
 * The "Enable" wording of `variant-b`: each regular text key maps to one variant key.
 * A variant key is the single source of its wording. Keys that name the same word on
 * several surfaces map to the same variant key, so a change here reaches all of them:
 * - `publish` (Enable): header button, version menu item, publish modal button.
 * - `published` (Enabled): header button when published, header tooltip.
 * - `unpublish` (Disable): version menu item, disable confirmation button.
 */
const VARIANT_B_WORDING: Partial<Record<BaseTextKey, BaseTextKey>> = {
	// Publish
	'workflows.publish': 'workflows.publish.clarifyPublishing.variantB.publish',
	// Published
	'generic.published': 'workflows.publish.clarifyPublishing.variantB.published',
	'workflowHistory.item.active': 'workflows.publish.clarifyPublishing.variantB.published',
	// Publishing…
	'workflows.publish.publishing': 'workflows.publish.clarifyPublishing.variantB.publishing',
	// Unpublish
	'workflows.unpublish': 'workflows.publish.clarifyPublishing.variantB.unpublish',
	'workflowHistory.action.unpublish.modal.button.unpublish':
		'workflows.publish.clarifyPublishing.variantB.unpublish',
	// Publish modal
	'workflows.publishModal.title': 'workflows.publish.clarifyPublishing.variantB.modalTitle',
	'workflows.publishModal.noChanges': 'workflows.publish.clarifyPublishing.variantB.noChanges',
	'workflows.publishModal.changes': 'workflows.publish.clarifyPublishing.variantB.newChanges',
	'workflows.publishModal.reattempt': 'workflows.publish.clarifyPublishing.variantB.reattempt',
	'workflows.publishModal.noTriggerMessage':
		'workflows.publish.clarifyPublishing.variantB.noTriggerMessage',
	// "Workflow published" modal
	'activationModal.workflowPublished':
		'workflows.publish.clarifyPublishing.variantB.workflowPublished',
	// Tooltips of the header button
	'workflows.publish.partial.tooltip':
		'workflows.publish.clarifyPublishing.variantB.partialTooltip',
	'workflows.publish.failed.tooltip': 'workflows.publish.clarifyPublishing.variantB.failedTooltip',
	'workflows.publish.unsaved': 'workflows.publish.clarifyPublishing.variantB.unsavedTooltip',
	'workflows.publish.permissionDenied':
		'workflows.publish.clarifyPublishing.variantB.permissionDenied',
	'workflows.unpublish.permissionDenied':
		'workflows.publish.clarifyPublishing.variantB.unpublishPermissionDenied',
	'workflows.unpublish.notPublished': 'workflows.publish.clarifyPublishing.variantB.notPublished',
	// Disable confirmation and result
	'workflowHistory.action.unpublish.modal.title':
		'workflows.publish.clarifyPublishing.variantB.unpublishModalTitle',
	'workflowHistory.action.unpublish.modal.description':
		'workflows.publish.clarifyPublishing.variantB.unpublishModalDescription',
	'workflowHistory.action.unpublish.modal.affected':
		'workflows.publish.clarifyPublishing.variantB.unpublishModalAffected',
	'workflowHistory.action.unpublish.success.title':
		'workflows.publish.clarifyPublishing.variantB.unpublishSuccess',
	// Version history: actions, tabs, labels and the publish timeline
	'workflowHistory.action.unpublish.notAvailable':
		'workflows.publish.clarifyPublishing.variantB.unpublishNotAvailable',
	'workflowHistory.item.actions.publish':
		'workflows.publish.clarifyPublishing.variantB.historyActionPublish',
	'workflowHistory.item.actions.unpublish':
		'workflows.publish.clarifyPublishing.variantB.historyActionUnpublish',
	'workflowHistory.tab.publishTimeline':
		'workflows.publish.clarifyPublishing.variantB.historyTabTimeline',
	'workflowHistory.item.publishedAtLabel':
		'workflows.publish.clarifyPublishing.variantB.historyEnabledAtLabel',
	'workflowHistory.item.publishedBy':
		'workflows.publish.clarifyPublishing.variantB.historyEnabledBy',
	'workflowHistory.publishModal.title':
		'workflows.publish.clarifyPublishing.variantB.historyPublishModalTitle',
	'workflowHistory.publishTimeline.empty':
		'workflows.publish.clarifyPublishing.variantB.timelineEmpty',
	'workflowHistory.publishTimeline.event.activatedVersion':
		'workflows.publish.clarifyPublishing.variantB.timelineEnabledVersion',
	'workflowHistory.publishTimeline.event.activatedDeletedVersion':
		'workflows.publish.clarifyPublishing.variantB.timelineEnabledDeletedVersion',
	'workflowHistory.publishTimeline.event.activatedDeletedVersion.tooltip':
		'workflows.publish.clarifyPublishing.variantB.timelineEnabledDeletedVersionTooltip',
	'workflowHistory.publishTimeline.event.deactivated':
		'workflows.publish.clarifyPublishing.variantB.disabled',
	'workflowHistory.publishTimeline.event.deactivatedVersion':
		'workflows.publish.clarifyPublishing.variantB.timelineDisabledVersion',
	'workflowHistory.publishTimeline.deletedVersionsDisclaimer.tooltip':
		'workflows.publish.clarifyPublishing.variantB.timelineDisclaimerTooltip',
	'workflowHistory.publishTimeline.event.activated':
		'workflows.publish.clarifyPublishing.variantB.published',
	'workflows.published': 'workflows.publish.clarifyPublishing.variantB.published',
	// Workflows list: card menu, status pill and status filter
	'menuActions.publish': 'workflows.publish.clarifyPublishing.variantB.publish',
	'menuActions.unpublish': 'workflows.publish.clarifyPublishing.variantB.unpublish',
	'workflows.publicationStatus.partial':
		'workflows.publish.clarifyPublishing.variantB.partialPublish',
	'workflows.publicationStatus.failed':
		'workflows.publish.clarifyPublishing.variantB.failedPublish',
	'workflows.item.publish.notAvailable':
		'workflows.publish.clarifyPublishing.variantB.noVersionToPublish',
	'workflows.filters.status.active': 'workflows.publish.clarifyPublishing.variantB.published',
	'workflows.filters.status.deactivated': 'workflows.publish.clarifyPublishing.variantB.disabled',
};

/**
 * `useI18n()`, with the publish wording replaced for `variant-b`. Every other key and
 * every other member is passed through. Use it in the components that show the wording.
 */
export function useClarifyPublishingI18n(): ReturnType<typeof useI18n> {
	const i18n = useI18n();
	const clarifyPublishingStore = useClarifyPublishingStore();

	const baseText: typeof i18n.baseText = (key, options) => {
		const variantKey = clarifyPublishingStore.isVariantBEnabled
			? VARIANT_B_WORDING[key]
			: undefined;
		return i18n.baseText(variantKey ?? key, options);
	};

	return new Proxy(i18n, {
		get(target, property) {
			if (property === 'baseText') return baseText;
			const value: unknown = Reflect.get(target, property, target);
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});
}
// EOF Experiment cleanup
