// Experiment cleanup (169_clarify_publishing)
import { createPinia, setActivePinia } from 'pinia';

import { CLARIFY_PUBLISHING_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { useClarifyPublishingStore } from '@/experiments/clarifyPublishing/stores/clarifyPublishing.store';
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

	it('tells the store that a surface shows the wording, for the exposure', () => {
		const reportWordingShown = vi.spyOn(useClarifyPublishingStore(), 'reportWordingShown');

		useClarifyPublishingI18n();

		expect(reportWordingShown).toHaveBeenCalledTimes(1);
	});

	it('uses the Turn on wording for variant-b', () => {
		setFlag('variant-b');
		const i18n = useClarifyPublishingI18n();

		expect(i18n.baseText('workflows.publish')).toBe('Turn on');
		expect(i18n.baseText('workflows.unpublish')).toBe('Turn off');
		expect(i18n.baseText('generic.published')).toBe('On');
		expect(i18n.baseText('workflowHistory.item.active')).toBe('On');
		expect(i18n.baseText('workflows.publishModal.title')).toBe('Turn on workflow');
		expect(i18n.baseText('workflows.publishModal.noChanges')).toBe('No changes to turn on');
		expect(i18n.baseText('activationModal.workflowPublished')).toBe('Workflow turned on');
	});

	it('shares one variant key between surfaces that use the same word', () => {
		setFlag('variant-b');
		const i18n = useClarifyPublishingI18n();

		expect(i18n.baseText('workflows.unpublish')).toBe(
			i18n.baseText('workflowHistory.action.unpublish.modal.button.unpublish'),
		);
		expect(i18n.baseText('generic.published')).toBe(i18n.baseText('workflowHistory.item.active'));
	});

	it('uses the Turn on wording across the version history', () => {
		setFlag('variant-b');
		const i18n = useClarifyPublishingI18n();

		expect(i18n.baseText('workflowHistory.item.actions.unpublish')).toBe('Turn off workflow');
		expect(i18n.baseText('workflowHistory.item.actions.publish')).toBe('Turn on version');
		expect(i18n.baseText('workflowHistory.tab.publishTimeline')).toBe('On/Off Timeline');
		expect(i18n.baseText('workflowHistory.item.active')).toBe('On');
		expect(i18n.baseText('workflowHistory.publishTimeline.event.activated')).toBe('Turned on');
		expect(i18n.baseText('workflowHistory.publishTimeline.event.deactivated')).toBe('Turned off');
		expect(
			i18n.baseText('workflowHistory.publishTimeline.event.activatedVersion', {
				interpolate: { version: 'v2' },
			}),
		).toBe('Turned on v2');
		expect(
			i18n.baseText('workflowHistory.publishTimeline.event.deactivatedVersion', {
				interpolate: { version: 'v2' },
			}),
		).toBe('Turned off v2');
	});

	it('keeps the regular version history wording outside variant-b', () => {
		setFlag('control');
		const i18n = useClarifyPublishingI18n();

		expect(i18n.baseText('workflowHistory.item.actions.unpublish')).toBe('Unpublish workflow');
		expect(i18n.baseText('workflowHistory.tab.publishTimeline')).toBe('Publish Timeline');
	});

	it('uses the Turn on wording on the workflows list', () => {
		setFlag('variant-b');
		const i18n = useClarifyPublishingI18n();

		expect(i18n.baseText('menuActions.publish')).toBe('Turn on');
		expect(i18n.baseText('menuActions.unpublish')).toBe('Turn off');
		expect(i18n.baseText('workflows.published')).toBe('On');
		expect(i18n.baseText('workflows.filters.status.active')).toBe('On');
		expect(i18n.baseText('workflows.filters.status.deactivated')).toBe('Off');
		expect(i18n.baseText('workflows.publicationStatus.partial')).toBe('Partly on');
		expect(i18n.baseText('workflows.publicationStatus.failed')).toBe('Failed to turn on');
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
