// Experiment cleanup (169_clarify_publishing)
import { createPinia, setActivePinia } from 'pinia';

import { CLARIFY_PUBLISHING_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { useClarifyPublishingStore } from './clarifyPublishing.store';

function setFlag(value: string | boolean | undefined) {
	usePostHog().overrides =
		value === undefined ? {} : { [CLARIFY_PUBLISHING_EXPERIMENT.name]: { value } };
}

describe('clarifyPublishing store', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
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
		expect(store.isStylingEnabled).toBe(isA || isB);
	});

	it('styles the button in variant-b too, but keeps the success toast button for variant-a', () => {
		const store = useClarifyPublishingStore();
		setFlag('variant-b');
		store.setWorkflowPublishable('wf-1', true);
		store.recordSuccessfulManualExecution('wf-1');

		expect(store.isNudgeActive('wf-1', true)).toBe(true);
		expect(store.isToastNudgeActive('wf-1')).toBe(false);
	});

	it('is active only when enrolled, publishable and the workflow ran successfully', () => {
		const store = useClarifyPublishingStore();
		setFlag('variant-a');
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
		store.setWorkflowPublishable('wf-1', true);

		store.recordSuccessfulManualExecution('wf-1');

		expect(store.isNudgeActive('wf-1', true)).toBe(true);
		expect(store.isToastNudgeActive('wf-1')).toBe(true);
	});

	it('keeps the run record per workflow', () => {
		const store = useClarifyPublishingStore();
		setFlag('variant-a');
		store.setWorkflowPublishable('wf-1', true);

		store.recordSuccessfulManualExecution('wf-1');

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

	describe('success toast button', () => {
		it('is active for the workflow the header reports as publishable, once it has run', () => {
			const store = useClarifyPublishingStore();
			setFlag('variant-a');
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
			store.setWorkflowPublishable('wf-1', true);
			store.setWorkflowPublishable('wf-2', true);
			store.recordSuccessfulManualExecution('wf-2');
			store.setWorkflowPublishable('wf-1', false);

			expect(store.isToastNudgeActive('wf-2')).toBe(true);
		});
	});
});
// EOF Experiment cleanup
