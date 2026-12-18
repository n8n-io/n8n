// Experiment cleanup (P-GROX-1970 manual workflow runs on its own)
import { flushPromises } from '@vue/test-utils';
import { nextTick, reactive } from 'vue';

import type { ArtifactThread } from '@/features/ai/instanceAi/artifactThread';

import { useManualWorkflowPublishOffer } from './useManualWorkflowPublishOffer';

const store = {
	isTreatment: true,
	trackPublishOfferShown: vi.fn(),
	trackPublishClicked: vi.fn(),
	handoffFor: vi.fn(
		(_workflowId: string): { surface: string; threadId?: string } | undefined => undefined,
	),
	bindHandoffThread: vi.fn(),
	forgetHandoff: vi.fn(),
};
vi.mock('@/experiments/manualWorkflowRunsOnItsOwn/stores/manualWorkflowRunsOnItsOwn.store', () => ({
	useManualWorkflowRunsOnItsOwnStore: () => store,
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: {} }),
}));

const manualTrigger = { type: 'n8n-nodes-base.manualTrigger' };
const scheduleTrigger = { type: 'n8n-nodes-base.scheduleTrigger' };
let workflow: {
	id: string;
	name: string;
	versionId: string;
	activeVersionId: string | null;
	nodes: object[];
};
const mockGetWorkflow = vi.fn(async () => workflow);
vi.mock('@/app/api/workflows', () => ({
	getWorkflow: async () => await mockGetWorkflow(),
}));

const mockPublish = vi.fn(async () => ({ success: true }));
vi.mock('@/app/composables/useWorkflowActivate', () => ({
	useWorkflowActivate: () => ({ publishWorkflow: mockPublish }),
}));

function createThread(
	entry: 'toast' | 'assistant' | null = 'toast',
	workflowIds: string[] = [],
	attachedWorkflowIds: string[] = [],
) {
	return reactive({
		id: 'thread-1',
		artifactTurns: attachedWorkflowIds.length
			? [
					{
						id: 'turn-1',
						role: 'user',
						isLive: false,
						toolCalls: [],
						attachments: attachedWorkflowIds.map((id) => ({ type: 'workflow', id })),
					},
				]
			: entry
				? [
						{
							id: 'turn-1',
							role: 'user',
							isLive: false,
							toolCalls: [],
							context: { source: 'manual-workflow-runs-on-its-own', workflowId: 'wf-1', entry },
						},
						{ id: 'turn-2', role: 'assistant', isLive: false, toolCalls: [] },
					]
				: [],
		producedArtifacts: new Map(
			workflowIds.map((id) => [id, { type: 'workflow', id, name: 'Weekly sales report' }]),
		),
		activeArtifactId: undefined as string | undefined,
		isStreaming: false,
		isSendingMessage: false,
		isAwaitingConfirmation: false,
	}) as unknown as ArtifactThread;
}

describe('useManualWorkflowPublishOffer', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		store.handoffFor.mockImplementation(() => undefined);
		store.isTreatment = true;
		workflow = {
			id: 'wf-1',
			name: 'Weekly sales report',
			versionId: 'v-2',
			activeVersionId: null,
			nodes: [scheduleTrigger],
		};
	});

	it('offers to publish when the Assistant replaced the manual trigger', async () => {
		const { offer } = useManualWorkflowPublishOffer(createThread('toast'));
		await flushPromises();

		expect(offer.value).toEqual({
			id: 'wf-1',
			name: 'Weekly sales report',
			surface: 'success_toast',
		});
		expect(store.trackPublishOfferShown).toHaveBeenCalledWith('success_toast', 'wf-1', 'thread-1');
	});

	it('offers from a hand-off of this thread that the browser remembers', async () => {
		store.handoffFor.mockImplementation((workflowId) =>
			workflowId === 'wf-1' ? { surface: 'assistant', threadId: 'thread-1' } : undefined,
		);
		const { offer } = useManualWorkflowPublishOffer(createThread(null, ['wf-1']));
		await flushPromises();

		expect(offer.value).toEqual({ id: 'wf-1', name: 'Weekly sales report', surface: 'assistant' });
		expect(store.bindHandoffThread).not.toHaveBeenCalled();
	});

	it('does not offer in another thread than the one of the hand-off', async () => {
		store.handoffFor.mockImplementation(() => ({ surface: 'assistant', threadId: 'thread-9' }));
		const { offer } = useManualWorkflowPublishOffer(createThread(null, ['wf-1'], ['wf-1']));
		await flushPromises();

		expect(offer.value).toBeNull();
		expect(mockGetWorkflow).not.toHaveBeenCalled();
	});

	it('binds a canvas hand-off to the thread whose message attaches the workflow', async () => {
		store.handoffFor.mockImplementation(() => ({ surface: 'success_toast' }));
		const { offer } = useManualWorkflowPublishOffer(createThread(null, ['wf-1'], ['wf-1']));
		await flushPromises();

		expect(store.bindHandoffThread).toHaveBeenCalledWith('wf-1', 'thread-1');
		expect(offer.value?.surface).toBe('success_toast');
	});

	it('does not offer for a canvas hand-off in a thread that does not attach the workflow', async () => {
		store.handoffFor.mockImplementation(() => ({ surface: 'success_toast' }));
		const { offer } = useManualWorkflowPublishOffer(createThread(null, ['wf-1']));
		await flushPromises();

		expect(offer.value).toBeNull();
		expect(store.bindHandoffThread).not.toHaveBeenCalled();
	});

	it('does not offer for a workflow of the thread that the user did not hand off', async () => {
		const thread = createThread(null, ['wf-1']);
		const { offer } = useManualWorkflowPublishOffer(thread);
		await flushPromises();

		expect(offer.value).toBeNull();
		expect(mockGetWorkflow).not.toHaveBeenCalled();
	});

	it('does not offer while the workflow still has only a manual trigger', async () => {
		workflow.nodes = [manualTrigger];
		const { offer } = useManualWorkflowPublishOffer(createThread());
		await flushPromises();

		expect(offer.value).toBeNull();
		expect(store.trackPublishOfferShown).not.toHaveBeenCalled();
	});

	it('does not offer for a published workflow', async () => {
		workflow.activeVersionId = 'v-1';
		const { offer } = useManualWorkflowPublishOffer(createThread());
		await flushPromises();

		expect(offer.value).toBeNull();
	});

	it('does not offer in a thread that the experiment did not start', async () => {
		const { offer } = useManualWorkflowPublishOffer(createThread(null));
		await flushPromises();

		expect(offer.value).toBeNull();
		expect(mockGetWorkflow).not.toHaveBeenCalled();
	});

	it('does not offer in control', async () => {
		store.isTreatment = false;
		const { offer } = useManualWorkflowPublishOffer(createThread());
		await flushPromises();

		expect(offer.value).toBeNull();
	});

	it('checks again when the Assistant stops working', async () => {
		workflow.nodes = [manualTrigger];
		const thread = createThread('assistant');
		const { offer } = useManualWorkflowPublishOffer(thread);
		await flushPromises();
		expect(offer.value).toBeNull();

		thread.isStreaming = true;
		await nextTick();
		workflow.nodes = [scheduleTrigger];
		thread.isStreaming = false;
		await flushPromises();

		expect(offer.value?.surface).toBe('assistant');
	});

	it('hides the offer while the Assistant works', async () => {
		const thread = createThread();
		const { offer } = useManualWorkflowPublishOffer(thread);
		await flushPromises();

		thread.isStreaming = true;
		await nextTick();

		expect(offer.value).toBeNull();
	});

	it('publishes the latest version on click and hides the offer', async () => {
		const { offer, publish } = useManualWorkflowPublishOffer(createThread());
		await flushPromises();

		await publish();

		expect(mockPublish).toHaveBeenCalledWith('wf-1', 'v-2');
		expect(store.trackPublishClicked).toHaveBeenCalledWith(
			'success_toast',
			'wf-1',
			true,
			'thread-1',
		);
		expect(store.forgetHandoff).toHaveBeenCalledWith('wf-1');
		expect(offer.value).toBeNull();
	});

	it('keeps the offer when the publish fails', async () => {
		mockPublish.mockResolvedValueOnce({ success: false });
		const { offer, publish } = useManualWorkflowPublishOffer(createThread());
		await flushPromises();

		await publish();

		expect(store.trackPublishClicked).toHaveBeenCalledWith(
			'success_toast',
			'wf-1',
			false,
			'thread-1',
		);
		expect(offer.value?.id).toBe('wf-1');
	});
});
// EOF Experiment cleanup
