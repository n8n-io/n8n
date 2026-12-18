// Experiment cleanup (P-GROX-1970 manual workflow runs on its own)
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { createPinia, setActivePinia } from 'pinia';
import { ref } from 'vue';

import { MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT } from '@/app/constants/experiments';
import type { WorkflowDocumentId } from '@/app/stores/workflowDocument.store';
import {
	MANUAL_WORKFLOW_TOAST_CLASS,
	MANUAL_WORKFLOW_TOAST_CUSTOM_CLASS,
} from '@/experiments/manualWorkflowRunsOnItsOwn/constants';

import { useManualWorkflowRunsOnItsOwnStore } from './manualWorkflowRunsOnItsOwn.store';

const FLAG = MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT.name;

const mockTrack = vi.fn();
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: mockTrack }),
}));

type ToastOptions = { onClose?: () => void; customClass?: string; duration?: number };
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
				duration: 0,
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

		function clickCloseButton() {
			const toastElement = window.document.createElement('div');
			toastElement.className = `el-notification ${MANUAL_WORKFLOW_TOAST_CLASS}`;
			const closeButton = window.document.createElement('i');
			closeButton.className = 'el-notification__closeBtn';
			toastElement.append(closeButton);
			window.document.body.append(toastElement);
			closeButton.click();
			toastElement.remove();
		}

		it('stops offering for a workflow after the user closes the toast with X', () => {
			const store = useManualWorkflowRunsOnItsOwnStore();
			store.showSuccessToastWithOffer(DOCUMENT_ID, 'title');

			clickCloseButton();
			shownToasts[0].onClose?.();

			expect(store.toastWorkflow).toBeNull();
			expect(mockTrack).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW.USER_DISMISSED_MANUAL_WORKFLOW_RUNS_ON_ITS_OWN,
				expect.objectContaining({ surface: 'success_toast', workflow_id: 'wf-1' }),
			);
			expect(store.showSuccessToastWithOffer(DOCUMENT_ID, 'title')).toBe(false);
			expect(shownToasts).toHaveLength(1);
		});

		it('offers again after the next run closes the toast', () => {
			const store = useManualWorkflowRunsOnItsOwnStore();
			store.showSuccessToastWithOffer(DOCUMENT_ID, 'title');

			// A new run closes all sticky toasts before it starts.
			shownToasts[0].onClose?.();

			expect(mockTrack).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW.USER_DISMISSED_MANUAL_WORKFLOW_RUNS_ON_ITS_OWN,
				expect.anything(),
			);
			expect(store.showSuccessToastWithOffer(DOCUMENT_ID, 'title')).toBe(true);
			expect(shownToasts).toHaveLength(2);
		});

		it('keeps the newer offer when an older toast closes late', () => {
			const store = useManualWorkflowRunsOnItsOwnStore();
			store.showSuccessToastWithOffer(DOCUMENT_ID, 'title');
			const olderToast = shownToasts[0];
			store.showSuccessToastWithOffer(DOCUMENT_ID, 'title');

			olderToast.onClose?.();

			expect(store.toastWorkflow).toEqual({ id: 'wf-1', name: 'Weekly sales report' });
			expect(store.showSuccessToastWithOffer(DOCUMENT_ID, 'title')).toBe(true);
		});

		it('does not count a click on the button as a dismissal', () => {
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
});
// EOF Experiment cleanup
