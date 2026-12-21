// Experiment cleanup (P-GROX-1970 manual workflow runs on its own)
import { flushPromises } from '@vue/test-utils';
import { reactive } from 'vue';

import type { ArtifactThread } from '@/features/ai/instanceAi/artifactThread';

import { useManualWorkflowScheduleOffer } from './useManualWorkflowScheduleOffer';

const store = {
	currentVariant: 'variant' as string | null,
	isTreatment: true,
	trackExposed: vi.fn(),
	trackClicked: vi.fn(),
	rememberHandoff: vi.fn(),
	isAssistantOfferDismissed: vi.fn(() => false),
	dismissAssistantOffer: vi.fn(),
};
vi.mock('@/experiments/manualWorkflowRunsOnItsOwn/stores/manualWorkflowRunsOnItsOwn.store', () => ({
	useManualWorkflowRunsOnItsOwnStore: () => store,
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (key: string) => key }),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: {}, pushRef: 'push-1' }),
}));

vi.mock('@/app/api/workflows', () => ({
	getWorkflow: async () => ({
		id: 'wf-1',
		name: 'Weekly sales report',
		activeVersionId: null,
		nodes: [{ type: 'n8n-nodes-base.manualTrigger' }, { type: 'n8n-nodes-base.set' }],
	}),
}));

function createThread() {
	return reactive({
		id: 'thread-1',
		producedArtifactOrigins: new Map([['wf-1', 'built']]),
		isStreaming: false,
		isSendingMessage: false,
		isAwaitingConfirmation: false,
		sendMessage: vi.fn(async () => true),
	}) as unknown as ArtifactThread & { sendMessage: ReturnType<typeof vi.fn> };
}

describe('useManualWorkflowScheduleOffer', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		store.isTreatment = true;
	});

	it('offers to schedule a manual workflow that the Assistant built after the user ran it', async () => {
		const { offer, onWorkflowSucceeded } = useManualWorkflowScheduleOffer(createThread());

		await onWorkflowSucceeded('wf-1', true);

		expect(store.trackExposed).toHaveBeenCalledWith('assistant', 'wf-1', 'thread-1');
		expect(offer.value).toEqual({ id: 'wf-1', name: 'Weekly sales report' });
	});

	it('sends the prompt through the host send when one is given, not through the thread', async () => {
		const thread = createThread();
		const send = vi.fn(async () => true);
		const { offer, onWorkflowSucceeded, accept } = useManualWorkflowScheduleOffer(thread, {
			send,
		});
		await onWorkflowSucceeded('wf-1', true);

		await accept();

		expect(send).toHaveBeenCalledWith(
			'experiments.manualWorkflowRunsOnItsOwn.assistant.prompt',
			expect.objectContaining({
				handoffContext: {
					source: 'manual-workflow-runs-on-its-own',
					workflowId: 'wf-1',
					entry: 'assistant',
				},
			}),
		);
		expect(thread.sendMessage).not.toHaveBeenCalled();
		expect(store.trackClicked).toHaveBeenCalledWith('assistant', 'wf-1', 'assistant', 'thread-1');
		expect(store.rememberHandoff).toHaveBeenCalledWith('wf-1', 'assistant', 'thread-1');
		expect(offer.value).toBeNull();
	});

	it('offers again and tracks no click when the prompt did not go out', async () => {
		const send = vi.fn(async () => false);
		const { offer, onWorkflowSucceeded, accept } = useManualWorkflowScheduleOffer(createThread(), {
			send,
		});
		await onWorkflowSucceeded('wf-1', true);

		await accept();

		expect(offer.value?.id).toBe('wf-1');
		expect(store.trackClicked).not.toHaveBeenCalled();
		expect(store.rememberHandoff).not.toHaveBeenCalled();
	});

	it('hides the offer when a later run of the same workflow fails', async () => {
		const { offer, onWorkflowSucceeded, onWorkflowFailed } = useManualWorkflowScheduleOffer(
			createThread(),
		);
		await onWorkflowSucceeded('wf-1', true);

		onWorkflowFailed('wf-2');
		expect(offer.value?.id).toBe('wf-1');

		onWorkflowFailed('wf-1');
		expect(offer.value).toBeNull();
	});

	it('does not offer for a run that the Assistant started', async () => {
		const { offer, onWorkflowSucceeded } = useManualWorkflowScheduleOffer(createThread());
		await onWorkflowSucceeded('wf-1', false);
		await flushPromises();

		expect(offer.value).toBeNull();
	});
});
// EOF Experiment cleanup
