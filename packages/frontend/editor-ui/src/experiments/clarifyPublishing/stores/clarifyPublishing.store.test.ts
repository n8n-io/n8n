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
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it.each([
		['variant-a', true],
		['control', false],
		[undefined, false],
		[true, false],
		['other', false],
	] as const)('enrolls only the variant-a arm (flag=%s)', (value, enabled) => {
		setFlag(value);

		expect(useClarifyPublishingStore().isVariantAEnabled).toBe(enabled);
	});

	it('is active only when enrolled, publishable and the workflow ran successfully', () => {
		const store = useClarifyPublishingStore();
		setFlag('variant-a');

		expect(store.isNudgeActive('wf-1', true)).toBe(false);

		store.recordSuccessfulManualExecution('wf-1');
		vi.advanceTimersByTime(1000);

		expect(store.isNudgeActive('wf-1', true)).toBe(true);
		expect(store.isNudgeActive('wf-1', false)).toBe(false);

		setFlag('control');

		expect(store.isNudgeActive('wf-1', true)).toBe(false);
	});

	it('keeps the run record per workflow', () => {
		const store = useClarifyPublishingStore();
		setFlag('variant-a');

		store.recordSuccessfulManualExecution('wf-1');
		vi.advanceTimersByTime(1000);

		expect(store.isNudgeActive('wf-2', true)).toBe(false);
	});

	it('waits one second after a run, and a repeated finish does not restart the wait', () => {
		const store = useClarifyPublishingStore();
		setFlag('variant-a');

		store.recordSuccessfulManualExecution('wf-1');
		vi.advanceTimersByTime(600);
		store.recordSuccessfulManualExecution('wf-1');
		vi.advanceTimersByTime(399);

		expect(store.isNudgeActive('wf-1', true)).toBe(false);

		vi.advanceTimersByTime(1);

		expect(store.isNudgeActive('wf-1', true)).toBe(true);
	});

	describe('success toast button', () => {
		it('is active for the workflow the header reports as publishable, once it has run', () => {
			const store = useClarifyPublishingStore();
			setFlag('variant-a');
			store.setWorkflowPublishable('wf-1', true);

			expect(store.isToastNudgeActive('wf-1')).toBe(false);

			store.recordSuccessfulManualExecution('wf-1');
			vi.advanceTimersByTime(1000);

			expect(store.isToastNudgeActive('wf-1')).toBe(true);
		});

		it('is inactive when the header does not report the workflow as publishable', () => {
			const store = useClarifyPublishingStore();
			setFlag('variant-a');
			store.recordSuccessfulManualExecution('wf-1');
			vi.advanceTimersByTime(1000);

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
			vi.advanceTimersByTime(1000);

			expect(store.isToastNudgeActive('wf-1')).toBe(false);
		});

		it('ignores a "not publishable" report about a workflow that is no longer the reported one', () => {
			const store = useClarifyPublishingStore();
			setFlag('variant-a');
			store.recordSuccessfulManualExecution('wf-2');
			vi.advanceTimersByTime(1000);
			store.setWorkflowPublishable('wf-1', true);
			store.setWorkflowPublishable('wf-2', true);
			store.setWorkflowPublishable('wf-1', false);

			expect(store.isToastNudgeActive('wf-2')).toBe(true);
		});
	});
});
// EOF Experiment cleanup
