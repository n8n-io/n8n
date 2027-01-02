// Experiment cleanup (P-GROX-1970 manual workflow runs on its own)
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { createPinia, setActivePinia } from 'pinia';
import { ref } from 'vue';

import { MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT } from '@/app/constants/experiments';
import type { WorkflowDocumentId } from '@/app/stores/workflowDocument.store';
import {
	MANUAL_WORKFLOW_TOAST_CUSTOM_CLASS,
	MANUAL_WORKFLOW_TOAST_DURATION_MS,
} from '@/experiments/manualWorkflowRunsOnItsOwn/constants';

import { useManualWorkflowRunsOnItsOwnStore } from './manualWorkflowRunsOnItsOwn.store';

const FLAG = MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT.name;

const mockTrack = vi.fn();
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: mockTrack }),
}));

type ToastOptions = {
	onClose?: () => void;
	customClass?: string;
	duration?: number;
	showClose?: boolean;
};
const shownToasts: ToastOptions[] = [];
const mockClose = vi.fn();
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({
		showMessage: (options: ToastOptions) => {
			shownToasts.push(options);
			return {
				close: () => {
					mockClose();
					options.onClose?.();
				},
			};
		},
	}),
}));

let variant: string | undefined;
vi.mock('@/app/stores/posthog.store', () => ({
	usePostHog: () => ({ getVariant: (name: string) => (name === FLAG ? variant : undefined) }),
}));

const assistantReady = ref(true);
vi.mock('@/features/ai/instanceAi/composables/useInstanceAiAvailability', () => ({
	useInstanceAiReady: () => assistantReady,
}));

const usersStore = { currentUser: { id: 'user-1' }, userActivated: false };
vi.mock('@n8n/stores/users.store', () => ({
	useUsersStore: () => usersStore,
}));

const manualTrigger = { type: 'n8n-nodes-base.manualTrigger', name: 'When clicking Execute' };
const scheduleTrigger = { type: 'n8n-nodes-base.scheduleTrigger', name: 'Schedule' };
const slack = { type: 'n8n-nodes-base.slack', name: 'Slack' };
let document: { workflowId: string; name: string; active: boolean; allNodes: object[] };
vi.mock('@/app/stores/workflowDocument.store', () => ({
	useWorkflowDocumentStore: () => document,
}));

const DOCUMENT_ID: WorkflowDocumentId = 'wf-1@latest';

function exposures() {
	return mockTrack.mock.calls.filter(
		([event]) => event === TELEMETRY_EVENT.WORKFLOW.MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPOSED,
	);
}

describe('useManualWorkflowRunsOnItsOwnStore', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		localStorage.clear();
		mockTrack.mockClear();
		mockClose.mockClear();
		shownToasts.length = 0;
		variant = MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT.variant;
		assistantReady.value = true;
		usersStore.userActivated = false;
		document = {
			workflowId: 'wf-1',
			name: 'Weekly sales report',
			active: false,
			allNodes: [manualTrigger, slack],
		};
	});

	describe('success toast', () => {
		it('shows the offer to the treatment arm and counts the exposure', () => {
			const store = useManualWorkflowRunsOnItsOwnStore();

			expect(store.showSuccessToastWithOffer(DOCUMENT_ID, 'Workflow executed successfully')).toBe(
				true,
			);

			expect(shownToasts).toHaveLength(1);
			expect(shownToasts[0]).toMatchObject({
				customClass: MANUAL_WORKFLOW_TOAST_CUSTOM_CLASS,
				duration: MANUAL_WORKFLOW_TOAST_DURATION_MS,
				showClose: false,
			});
			expect(store.toastWorkflow).toEqual({ id: 'wf-1', name: 'Weekly sales report' });
			expect(exposures()).toEqual([
				[
					TELEMETRY_EVENT.WORKFLOW.MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPOSED,
					expect.objectContaining({
						surface: 'success_toast',
						workflow_id: 'wf-1',
						variant: 'variant',
						[`$feature/${FLAG}`]: 'variant',
						user_activated: false,
					}),
				],
			]);
		});

		it('reports whether the user was already activated at exposure', () => {
			usersStore.userActivated = true;
			const store = useManualWorkflowRunsOnItsOwnStore();

			store.showSuccessToastWithOffer(DOCUMENT_ID, 'title');

			expect(exposures()[0][1]).toMatchObject({ user_activated: true });
		});

		it('keeps the usual toast for control but counts the exposure', () => {
			variant = MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT.control;
			const store = useManualWorkflowRunsOnItsOwnStore();

			expect(store.showSuccessToastWithOffer(DOCUMENT_ID, 'title')).toBe(false);

			expect(shownToasts).toHaveLength(0);
			expect(exposures()).toHaveLength(1);
			expect(exposures()[0][1]).toMatchObject({ surface: 'success_toast', variant: 'control' });
		});

		it.each([
			['the workflow is published', { active: true }],
			['the workflow has a real trigger', { allNodes: [manualTrigger, scheduleTrigger, slack] }],
		])('offers nothing and counts no exposure when %s', (_label, change) => {
			Object.assign(document, change);
			const store = useManualWorkflowRunsOnItsOwnStore();

			expect(store.showSuccessToastWithOffer(DOCUMENT_ID, 'title')).toBe(false);
			expect(exposures()).toHaveLength(0);
		});

		it.each([
			['outside the experiment', () => (variant = undefined)],
			['without the Assistant', () => (assistantReady.value = false)],
		])('offers nothing and counts no exposure %s', (_label, setUp) => {
			setUp();
			const store = useManualWorkflowRunsOnItsOwnStore();

			expect(store.showSuccessToastWithOffer(DOCUMENT_ID, 'title')).toBe(false);
			expect(shownToasts).toHaveLength(0);
			expect(mockTrack).not.toHaveBeenCalled();
		});

		it('offers again after every run, also after the toast went away', () => {
			const store = useManualWorkflowRunsOnItsOwnStore();
			store.showSuccessToastWithOffer(DOCUMENT_ID, 'title');

			// The toast goes away by itself.
			shownToasts[0].onClose?.();

			expect(store.toastWorkflow).toBeNull();
			expect(store.showSuccessToastWithOffer(DOCUMENT_ID, 'title')).toBe(true);
			expect(shownToasts).toHaveLength(2);
			expect(mockTrack).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW.USER_DISMISSED_MANUAL_WORKFLOW_RUNS_ON_ITS_OWN,
				expect.anything(),
			);
		});

		it('keeps the newer offer when an older toast closes late', () => {
			const store = useManualWorkflowRunsOnItsOwnStore();
			store.showSuccessToastWithOffer(DOCUMENT_ID, 'title');
			const olderToast = shownToasts[0];
			store.showSuccessToastWithOffer(DOCUMENT_ID, 'title');

			olderToast.onClose?.();

			expect(store.toastWorkflow).toEqual({ id: 'wf-1', name: 'Weekly sales report' });
		});

		it('closes the toast after a click on the button and offers again on the next run', () => {
			const store = useManualWorkflowRunsOnItsOwnStore();
			store.showSuccessToastWithOffer(DOCUMENT_ID, 'title');

			store.closeToastAfterClick();

			expect(mockClose).toHaveBeenCalledOnce();
			expect(store.toastWorkflow).toBeNull();
			expect(mockTrack).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW.USER_DISMISSED_MANUAL_WORKFLOW_RUNS_ON_ITS_OWN,
				expect.anything(),
			);
			expect(store.showSuccessToastWithOffer(DOCUMENT_ID, 'title')).toBe(true);
		});
	});

	describe('Assistant offer', () => {
		it('stops offering for a workflow after one "Keep it manual"', () => {
			const store = useManualWorkflowRunsOnItsOwnStore();
			expect(store.isAssistantOfferDismissed('wf-1')).toBe(false);

			store.dismissAssistantOffer('wf-1', 'thread-1');

			expect(store.isAssistantOfferDismissed('wf-1')).toBe(true);
			expect(store.isAssistantOfferDismissed('wf-2')).toBe(false);
			expect(mockTrack).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW.USER_DISMISSED_MANUAL_WORKFLOW_RUNS_ON_ITS_OWN,
				expect.objectContaining({
					surface: 'assistant',
					workflow_id: 'wf-1',
					thread_id: 'thread-1',
				}),
			);
		});

		it('adds the thread to the Assistant events and leaves it out of the toast events', () => {
			variant = MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT.variant;
			const store = useManualWorkflowRunsOnItsOwnStore();

			store.trackExposed('assistant', 'wf-1', 'thread-1');
			store.trackClicked('success_toast', 'wf-2', 'assistant');

			expect(mockTrack).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW.MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPOSED,
				expect.objectContaining({ surface: 'assistant', thread_id: 'thread-1' }),
			);
			const clicked = mockTrack.mock.calls.find(
				([event]) =>
					event === TELEMETRY_EVENT.WORKFLOW.USER_CLICKED_MANUAL_WORKFLOW_RUNS_ON_ITS_OWN,
			);
			expect(clicked?.[1]).not.toHaveProperty('thread_id');
		});
	});

	describe('hand-offs for the Publish card', () => {
		it('remembers where the user handed a workflow to the Assistant, until the publish', () => {
			const store = useManualWorkflowRunsOnItsOwnStore();
			expect(store.handoffFor('wf-1')).toBeUndefined();

			store.rememberHandoff('wf-1', 'success_toast');
			store.rememberHandoff('wf-2', 'assistant', 'thread-2');

			expect(store.handoffFor('wf-1')).toEqual({ workflowId: 'wf-1', surface: 'success_toast' });
			expect(store.handoffFor('wf-2')).toEqual({
				workflowId: 'wf-2',
				surface: 'assistant',
				threadId: 'thread-2',
			});

			store.forgetHandoff('wf-1');

			expect(store.handoffFor('wf-1')).toBeUndefined();
			expect(store.handoffFor('wf-2')?.threadId).toBe('thread-2');
		});

		it('binds a canvas hand-off to the first thread only', () => {
			const store = useManualWorkflowRunsOnItsOwnStore();
			store.rememberHandoff('wf-1', 'success_toast');

			store.bindHandoffThread('wf-1', 'thread-1');
			store.bindHandoffThread('wf-1', 'thread-2');

			expect(store.handoffFor('wf-1')).toEqual({
				workflowId: 'wf-1',
				surface: 'success_toast',
				threadId: 'thread-1',
			});
		});

		it('replaces an older hand-off of the same workflow', () => {
			const store = useManualWorkflowRunsOnItsOwnStore();
			store.rememberHandoff('wf-1', 'success_toast', 'thread-1');

			store.rememberHandoff('wf-1', 'assistant', 'thread-2');

			expect(store.handoffFor('wf-1')).toEqual({
				workflowId: 'wf-1',
				surface: 'assistant',
				threadId: 'thread-2',
			});
		});

		it('keeps the hand-offs of each user apart', () => {
			useManualWorkflowRunsOnItsOwnStore().rememberHandoff('wf-1', 'assistant');

			usersStore.currentUser = { id: 'user-2' };
			setActivePinia(createPinia());

			expect(useManualWorkflowRunsOnItsOwnStore().handoffFor('wf-1')).toBeUndefined();
			usersStore.currentUser = { id: 'user-1' };
		});
	});
});
// EOF Experiment cleanup
