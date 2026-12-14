// Experiment cleanup (169_clarify_publishing)
import { createPinia, setActivePinia } from 'pinia';

import { CLARIFY_PUBLISHING_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { useClarifyPublishingI18n } from './useClarifyPublishingI18n';

function setFlag(value: string | undefined) {
	usePostHog().overrides =
		value === undefined ? {} : { [CLARIFY_PUBLISHING_EXPERIMENT.name]: { value } };
}

describe('useClarifyPublishingI18n', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
	});

	afterEach(() => {
		setFlag(undefined);
	});

	it.each([['control'], ['variant-a'], [undefined]])('keeps the regular wording for %s', (flag) => {
		setFlag(flag);
		const i18n = useClarifyPublishingI18n();

		expect(i18n.baseText('workflows.publish')).toBe('Publish');
		expect(i18n.baseText('workflows.unpublish')).toBe('Unpublish');
		expect(i18n.baseText('generic.published')).toBe('Published');
		expect(i18n.baseText('activationModal.workflowPublished')).toBe('Workflow published');
	});

	it('uses the Enable wording for variant-b', () => {
		setFlag('variant-b');
		const i18n = useClarifyPublishingI18n();

		expect(i18n.baseText('workflows.publish')).toBe('Enable');
		expect(i18n.baseText('workflows.unpublish')).toBe('Disable');
		expect(i18n.baseText('generic.published')).toBe('Enabled');
		expect(i18n.baseText('workflowHistory.item.active')).toBe('Enabled');
		expect(i18n.baseText('workflows.publishModal.title')).toBe('Enable workflow');
		expect(i18n.baseText('workflows.publishModal.noChanges')).toBe('No changes to enable');
		expect(i18n.baseText('activationModal.workflowPublished')).toBe('Workflow enabled');
	});

	it('shares one variant key between surfaces that use the same word', () => {
		setFlag('variant-b');
		const i18n = useClarifyPublishingI18n();

		expect(i18n.baseText('workflows.unpublish')).toBe(
			i18n.baseText('workflowHistory.action.unpublish.modal.button.unpublish'),
		);
		expect(i18n.baseText('generic.published')).toBe(i18n.baseText('workflowHistory.item.active'));
	});

	it('uses the Enable wording across the version history', () => {
		setFlag('variant-b');
		const i18n = useClarifyPublishingI18n();

		expect(i18n.baseText('workflowHistory.item.actions.unpublish')).toBe('Disable workflow');
		expect(i18n.baseText('workflowHistory.item.actions.publish')).toBe('Enable version');
		expect(i18n.baseText('workflowHistory.tab.publishTimeline')).toBe('Enable Timeline');
		expect(i18n.baseText('workflowHistory.item.active')).toBe('Enabled');
		expect(i18n.baseText('workflowHistory.publishTimeline.event.activated')).toBe('Enabled');
		expect(i18n.baseText('workflowHistory.publishTimeline.event.deactivated')).toBe('Disabled');
		expect(
			i18n.baseText('workflowHistory.publishTimeline.event.activatedVersion', {
				interpolate: { version: 'v2' },
			}),
		).toBe('Enabled v2');
		expect(
			i18n.baseText('workflowHistory.publishTimeline.event.deactivatedVersion', {
				interpolate: { version: 'v2' },
			}),
		).toBe('Disabled v2');
	});

	it('keeps the regular version history wording outside variant-b', () => {
		setFlag('control');
		const i18n = useClarifyPublishingI18n();

		expect(i18n.baseText('workflowHistory.item.actions.unpublish')).toBe('Unpublish workflow');
		expect(i18n.baseText('workflowHistory.tab.publishTimeline')).toBe('Publish Timeline');
	});

	it('uses the Enable wording on the workflows list', () => {
		setFlag('variant-b');
		const i18n = useClarifyPublishingI18n();

		expect(i18n.baseText('menuActions.publish')).toBe('Enable');
		expect(i18n.baseText('menuActions.unpublish')).toBe('Disable');
		expect(i18n.baseText('workflows.published')).toBe('Enabled');
		expect(i18n.baseText('workflows.filters.status.active')).toBe('Enabled');
		expect(i18n.baseText('workflows.filters.status.deactivated')).toBe('Disabled');
		expect(i18n.baseText('workflows.publicationStatus.partial')).toBe('Partial enable');
		expect(i18n.baseText('workflows.publicationStatus.failed')).toBe('Failed enable');
	});

	it('keeps the regular wording on the workflows list outside variant-b', () => {
		setFlag('control');
		const i18n = useClarifyPublishingI18n();

		expect(i18n.baseText('menuActions.publish')).toBe('Publish');
		expect(i18n.baseText('workflows.published')).toBe('Published');
		expect(i18n.baseText('workflows.filters.status.deactivated')).toBe('Unpublished');
	});

	it('passes interpolation and plural options through', () => {
		setFlag('variant-b');
		const i18n = useClarifyPublishingI18n();

		expect(
			i18n.baseText('workflowHistory.action.unpublish.modal.description', {
				interpolate: { workflowName: 'My flow' },
			}),
		).toContain('My flow');
		expect(
			i18n.baseText('workflowHistory.action.unpublish.modal.affected', {
				adjustToNumber: 2,
				interpolate: { count: '2' },
			}),
		).toContain('2 resources');
	});

	it('leaves keys without a variant wording alone', () => {
		setFlag('variant-b');
		const i18n = useClarifyPublishingI18n();

		expect(i18n.baseText('generic.dontShowAgain')).toBe("Don't show again");
	});

	it('exposes the other members of the i18n instance', () => {
		const i18n = useClarifyPublishingI18n();

		expect(typeof i18n.exists).toBe('function');
	});
});
// EOF Experiment cleanup
