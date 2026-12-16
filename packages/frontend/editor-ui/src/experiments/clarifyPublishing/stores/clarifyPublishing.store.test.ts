// Experiment cleanup (169_clarify_publishing)
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';

import { CLARIFY_PUBLISHING_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { useClarifyPublishingStore } from './clarifyPublishing.store';

function setFlag(value: string | boolean | undefined) {
	usePostHog().overrides =
		value === undefined ? {} : { [CLARIFY_PUBLISHING_EXPERIMENT.name]: { value } };
}

const mockGetPublishTimeline = vi.fn();
const trackMock = vi.hoisted(() => vi.fn());

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackMock }),
}));

vi.mock('@/features/workflows/workflowHistory/workflowHistory.store', () => ({
	useWorkflowHistoryStore: () => ({ getPublishTimeline: mockGetPublishTimeline }),
}));

describe('clarifyPublishing store', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		mockGetPublishTimeline.mockReset().mockResolvedValue([]);
		trackMock.mockReset();
	});

	it.each([
		['variant-a', true],
		['control', false],
		[undefined, false],
		[true, false],
		['other', false],
	] as const)('reports variant-a enrollment (flag=%s)', (value, enabled) => {
		setFlag(value);

		expect(useClarifyPublishingStore().isVariantAEnabled).toBe(enabled);
	});

	it.each([
		['variant-a', true, false],
		['variant-b', false, true],
		['control', false, false],
		[undefined, false, false],
	] as const)('tells the two arms apart (flag=%s)', (value, isA, isB) => {
		setFlag(value);
		const store = useClarifyPublishingStore();

		expect(store.isVariantAEnabled).toBe(isA);
		expect(store.isVariantBEnabled).toBe(isB);
	});

	it('keeps the styling and the toast button out of variant-b', () => {
		const store = useClarifyPublishingStore();
		setFlag('variant-b');
		store.publishedBefore = { 'wf-1': false };
		store.setWorkflowPublishable('wf-1', true);
		store.recordSuccessfulManualExecution('wf-1');

		expect(store.hasSuccessfulManualExecution('wf-1')).toBe(true);
		expect(store.isNudgeActive('wf-1', true)).toBe(false);
		expect(store.isToastNudgeActive('wf-1')).toBe(false);
	});

	it('is active only when enrolled, publishable and the workflow ran successfully', () => {
		const store = useClarifyPublishingStore();
		setFlag('variant-a');
		store.publishedBefore = { 'wf-1': false, 'wf-2': false };
		store.setWorkflowPublishable('wf-1', true);

		expect(store.isNudgeActive('wf-1', true)).toBe(false);

		store.recordSuccessfulManualExecution('wf-1');

		expect(store.isNudgeActive('wf-1', true)).toBe(true);
		expect(store.isNudgeActive('wf-1', false)).toBe(false);

		setFlag('control');

		expect(store.isNudgeActive('wf-1', true)).toBe(false);
	});

	it('shows the state right after the run, without a delay', () => {
		const store = useClarifyPublishingStore();
		setFlag('variant-a');
		store.publishedBefore = { 'wf-1': false, 'wf-2': false };
		store.setWorkflowPublishable('wf-1', true);

		store.recordSuccessfulManualExecution('wf-1');

		expect(store.isNudgeActive('wf-1', true)).toBe(true);
		expect(store.isToastNudgeActive('wf-1')).toBe(true);
	});

	it('keeps the run record per workflow', () => {
		const store = useClarifyPublishingStore();
		setFlag('variant-a');
		store.publishedBefore = { 'wf-1': false, 'wf-2': false };
		store.setWorkflowPublishable('wf-1', true);

		store.recordSuccessfulManualExecution('wf-1');

		expect(store.isNudgeActive('wf-1', true)).toBe(true);
		expect(store.isNudgeActive('wf-2', true)).toBe(false);
	});

	describe('runs of a workflow that is not publishable yet', () => {
		it('do not count, even when the workflow becomes publishable afterwards', () => {
			const store = useClarifyPublishingStore();
			setFlag('variant-a');

			// A run with a single node: the header does not report the workflow as publishable.
			store.recordSuccessfulManualExecution('wf-1');
			// The user adds a node: the workflow is publishable now, without a new run.
			store.setWorkflowPublishable('wf-1', true);

			expect(store.hasSuccessfulManualExecution('wf-1')).toBe(false);
			expect(store.isNudgeActive('wf-1', true)).toBe(false);
			expect(store.isToastNudgeActive('wf-1')).toBe(false);
		});

		it('count again with a new run once the workflow is publishable', () => {
			const store = useClarifyPublishingStore();
			setFlag('variant-a');
			store.publishedBefore = { 'wf-1': false, 'wf-2': false };

			store.recordSuccessfulManualExecution('wf-1');
			store.setWorkflowPublishable('wf-1', true);
			store.recordSuccessfulManualExecution('wf-1');

			expect(store.isNudgeActive('wf-1', true)).toBe(true);
		});

		it('do not count when another workflow is the publishable one', () => {
			const store = useClarifyPublishingStore();
			setFlag('variant-a');
			store.setWorkflowPublishable('wf-2', true);

			store.recordSuccessfulManualExecution('wf-1');

			expect(store.hasSuccessfulManualExecution('wf-1')).toBe(false);
		});
	});

	describe('first publish only', () => {
		const arrange = (store: ReturnType<typeof useClarifyPublishingStore>) => {
			setFlag('variant-a');
			store.setWorkflowPublishable('wf-1', true);
			store.recordSuccessfulManualExecution('wf-1');
		};

		it('stays hidden while it is unknown whether the workflow was published', () => {
			const store = useClarifyPublishingStore();
			arrange(store);

			expect(store.isNudgeActive('wf-1', true)).toBe(false);
			expect(store.isToastNudgeActive('wf-1')).toBe(false);
		});

		it('shows once the history is empty', async () => {
			const store = useClarifyPublishingStore();
			arrange(store);

			await store.loadPublishHistory('wf-1');

			expect(mockGetPublishTimeline).toHaveBeenCalledWith('wf-1', { take: 1 });
			expect(store.isNudgeActive('wf-1', true)).toBe(true);
			expect(store.isToastNudgeActive('wf-1')).toBe(true);
		});

		it.each([['activated'], ['deactivated']])(
			'stays hidden when the history has a %s event',
			async (event) => {
				mockGetPublishTimeline.mockResolvedValue([{ event }]);
				const store = useClarifyPublishingStore();
				arrange(store);

				await store.loadPublishHistory('wf-1');

				expect(store.publishedBefore['wf-1']).toBe(true);
				expect(store.isNudgeActive('wf-1', true)).toBe(false);
				expect(store.isToastNudgeActive('wf-1')).toBe(false);
			},
		);

		it('stays unknown, and hidden, when the request fails', async () => {
			mockGetPublishTimeline.mockRejectedValue(new Error('offline'));
			const store = useClarifyPublishingStore();
			arrange(store);

			await store.loadPublishHistory('wf-1');

			expect(store.publishedBefore['wf-1']).toBeUndefined();
			expect(store.isNudgeActive('wf-1', true)).toBe(false);
		});

		it('asks once for parallel calls', async () => {
			const store = useClarifyPublishingStore();

			await Promise.all([store.loadPublishHistory('wf-1'), store.loadPublishHistory('wf-1')]);

			expect(mockGetPublishTimeline).toHaveBeenCalledTimes(1);
		});

		it('does not ask again once the workflow is known to be published before', async () => {
			mockGetPublishTimeline.mockResolvedValue([{ event: 'activated' }]);
			const store = useClarifyPublishingStore();

			await store.loadPublishHistory('wf-1');
			await store.loadPublishHistory('wf-1');

			expect(mockGetPublishTimeline).toHaveBeenCalledTimes(1);
		});

		it('asks again for a workflow that was never published, and hides it meanwhile', async () => {
			const store = useClarifyPublishingStore();
			arrange(store);
			await store.loadPublishHistory('wf-1');
			expect(store.isNudgeActive('wf-1', true)).toBe(true);

			// The workflow is published and unpublished outside the header, e.g. from the list.
			let resolve: (events: unknown[]) => void = () => {};
			mockGetPublishTimeline.mockReturnValue(
				new Promise((r) => {
					resolve = r;
				}),
			);
			const loading = store.loadPublishHistory('wf-1');

			expect(store.isNudgeActive('wf-1', true)).toBe(false);

			resolve([{ event: 'deactivated' }]);
			await loading;

			expect(mockGetPublishTimeline).toHaveBeenCalledTimes(2);
			expect(store.publishedBefore['wf-1']).toBe(true);
			expect(store.isNudgeActive('wf-1', true)).toBe(false);
		});

		it('hides it at once when the workflow gets published', async () => {
			const store = useClarifyPublishingStore();
			arrange(store);
			await store.loadPublishHistory('wf-1');
			expect(store.isNudgeActive('wf-1', true)).toBe(true);

			store.markPublished('wf-1');

			expect(store.isNudgeActive('wf-1', true)).toBe(false);
			expect(store.isToastNudgeActive('wf-1')).toBe(false);
		});

		it('keeps a publish seen during the request', async () => {
			let resolve: (events: unknown[]) => void = () => {};
			mockGetPublishTimeline.mockReturnValue(
				new Promise((r) => {
					resolve = r;
				}),
			);
			const store = useClarifyPublishingStore();

			const loading = store.loadPublishHistory('wf-1');
			store.markPublished('wf-1');
			resolve([]);
			await loading;

			expect(store.publishedBefore['wf-1']).toBe(true);
		});
	});

	describe('success toast button', () => {
		it('is active for the workflow the header reports as publishable, once it has run', () => {
			const store = useClarifyPublishingStore();
			setFlag('variant-a');
			store.publishedBefore = { 'wf-1': false, 'wf-2': false };
			store.setWorkflowPublishable('wf-1', true);

			expect(store.isToastNudgeActive('wf-1')).toBe(false);

			store.recordSuccessfulManualExecution('wf-1');

			expect(store.isToastNudgeActive('wf-1')).toBe(true);
		});

		it('is inactive when the header does not report the workflow as publishable', () => {
			const store = useClarifyPublishingStore();
			setFlag('variant-a');
			store.recordSuccessfulManualExecution('wf-1');

			expect(store.isToastNudgeActive('wf-1')).toBe(false);

			store.setWorkflowPublishable('wf-1', true);
			store.setWorkflowPublishable('wf-1', false);

			expect(store.isToastNudgeActive('wf-1')).toBe(false);
		});

		it('is inactive outside the variant-a arm', () => {
			const store = useClarifyPublishingStore();
			setFlag('control');
			store.setWorkflowPublishable('wf-1', true);
			store.recordSuccessfulManualExecution('wf-1');

			expect(store.isToastNudgeActive('wf-1')).toBe(false);
		});

		it('ignores a "not publishable" report about a workflow that is no longer the reported one', () => {
			const store = useClarifyPublishingStore();
			setFlag('variant-a');
			store.publishedBefore = { 'wf-1': false, 'wf-2': false };
			store.setWorkflowPublishable('wf-1', true);
			store.setWorkflowPublishable('wf-2', true);
			store.recordSuccessfulManualExecution('wf-2');
			store.setWorkflowPublishable('wf-1', false);

			expect(store.isToastNudgeActive('wf-2')).toBe(true);
		});

		it('reports a click on the button', () => {
			setFlag('variant-a');

			useClarifyPublishingStore().trackToastPublishClick('wf-1');

			expect(trackMock).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.WORKFLOW.USER_CLICKED_SUCCESS_TOAST_PUBLISH_WORKFLOW,
				{
					workflow_id: 'wf-1',
					variant: 'variant-a',
					'$feature/169_clarify_publishing': 'variant-a',
				},
			);
		});

		it.each([['control'], ['variant-b'], [undefined]] as const)(
			'reports no click outside the variant-a arm (flag=%s)',
			(flag) => {
				setFlag(flag);

				useClarifyPublishingStore().trackToastPublishClick('wf-1');

				expect(trackMock).not.toHaveBeenCalled();
			},
		);
	});

	describe('exposure', () => {
		const meetFirstPublishCriteria = (
			store: ReturnType<typeof useClarifyPublishingStore>,
			workflowId: string,
		) => {
			store.publishedBefore = { ...store.publishedBefore, [workflowId]: false };
			store.setWorkflowPublishable(workflowId, true);
			store.recordSuccessfulManualExecution(workflowId);
		};

		it.each([['variant-a'], ['control']] as const)(
			'reports the first-publish criteria once for %s, when the last condition is met',
			async (flag) => {
				setFlag(flag);
				const store = useClarifyPublishingStore();
				// It is not known yet whether the workflow was published before.
				store.setWorkflowPublishable('wf-1', true);
				store.recordSuccessfulManualExecution('wf-1');
				await nextTick();
				expect(trackMock).not.toHaveBeenCalled();

				store.publishedBefore = { 'wf-1': false };
				await nextTick();
				meetFirstPublishCriteria(store, 'wf-2');
				await nextTick();

				expect(trackMock).toHaveBeenCalledExactlyOnceWith(
					TELEMETRY_EVENT.WORKFLOW.CLARIFY_PUBLISHING_EXPOSED,
					{
						criteria: 'first_publish',
						workflow_id: 'wf-1',
						variant: flag,
						'$feature/169_clarify_publishing': flag,
					},
				);
			},
		);

		it.each([['variant-b'], [undefined], [true]] as const)(
			'does not report the first-publish criteria for %s',
			async (flag) => {
				setFlag(flag);
				meetFirstPublishCriteria(useClarifyPublishingStore(), 'wf-1');
				await nextTick();

				expect(trackMock).not.toHaveBeenCalled();
			},
		);

		it.each([['variant-b'], ['control']] as const)(
			'reports the wording criteria once for %s, when a surface shows the wording',
			async (flag) => {
				setFlag(flag);
				const store = useClarifyPublishingStore();
				await nextTick();
				expect(trackMock).not.toHaveBeenCalled();

				store.reportWordingShown();
				await nextTick();
				store.reportWordingShown();
				await nextTick();

				expect(trackMock).toHaveBeenCalledExactlyOnceWith(
					TELEMETRY_EVENT.WORKFLOW.CLARIFY_PUBLISHING_EXPOSED,
					{
						criteria: 'wording',
						variant: flag,
						'$feature/169_clarify_publishing': flag,
					},
				);
			},
		);

		it.each([['variant-a'], [undefined], [true]] as const)(
			'does not report the wording criteria for %s',
			async (flag) => {
				setFlag(flag);
				useClarifyPublishingStore().reportWordingShown();
				await nextTick();

				expect(trackMock).not.toHaveBeenCalled();
			},
		);

		it('reports both criteria for control, which is the baseline of both variants', async () => {
			setFlag('control');
			const store = useClarifyPublishingStore();

			store.reportWordingShown();
			meetFirstPublishCriteria(store, 'wf-1');
			await nextTick();

			expect(trackMock).toHaveBeenCalledTimes(2);
			expect(trackMock).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW.CLARIFY_PUBLISHING_EXPOSED,
				expect.objectContaining({ criteria: 'first_publish', variant: 'control' }),
			);
			expect(trackMock).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW.CLARIFY_PUBLISHING_EXPOSED,
				expect.objectContaining({ criteria: 'wording', variant: 'control' }),
			);
		});

		it('reports criteria that were met before the flag loaded, once the variant arrives', async () => {
			const store = useClarifyPublishingStore();
			store.reportWordingShown();
			await nextTick();
			expect(trackMock).not.toHaveBeenCalled();

			setFlag('variant-b');
			await nextTick();

			expect(trackMock).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.WORKFLOW.CLARIFY_PUBLISHING_EXPOSED,
				{
					criteria: 'wording',
					variant: 'variant-b',
					'$feature/169_clarify_publishing': 'variant-b',
				},
			);
		});
	});
});
// EOF Experiment cleanup
