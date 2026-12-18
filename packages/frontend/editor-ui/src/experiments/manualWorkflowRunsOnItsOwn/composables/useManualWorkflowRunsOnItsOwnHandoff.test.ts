// Experiment cleanup (P-GROX-1970 manual workflow runs on its own)
import { useManualWorkflowRunsOnItsOwnHandoff } from './useManualWorkflowRunsOnItsOwnHandoff';

const store = {
	trackClicked: vi.fn(),
	rememberHandoff: vi.fn(),
	bindHandoffThread: vi.fn(),
};
vi.mock('@/experiments/manualWorkflowRunsOnItsOwn/stores/manualWorkflowRunsOnItsOwn.store', () => ({
	useManualWorkflowRunsOnItsOwnStore: () => store,
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (key: string) => key }),
}));

const route = { params: {} as Record<string, string> };
vi.mock('vue-router', () => ({
	useRouter: () => ({ currentRoute: { value: route } }),
}));

const mockOpenWorkflow = vi.fn(async () => {});
vi.mock('@/features/ai/instanceAi/composables/useInstanceAiHandoffCapability', () => ({
	useInstanceAiHandoffCapability: () => ({ openWorkflow: mockOpenWorkflow }),
}));

const workflow = { id: 'wf-1', name: 'Weekly sales report' };

describe('useManualWorkflowRunsOnItsOwnHandoff', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		route.params = {};
	});

	it('remembers the hand-off and binds it to the thread that the hand-off opened', async () => {
		mockOpenWorkflow.mockImplementationOnce(async () => {
			route.params = { threadId: 'thread-1' };
		});

		await useManualWorkflowRunsOnItsOwnHandoff().openFromCanvas(workflow);

		expect(store.trackClicked).toHaveBeenCalledWith('success_toast', 'wf-1', 'assistant');
		expect(store.rememberHandoff).toHaveBeenCalledWith('wf-1', 'success_toast');
		expect(mockOpenWorkflow).toHaveBeenCalledWith(
			'manual_workflow_runs_on_its_own',
			expect.objectContaining({
				context: { source: 'manual-workflow-runs-on-its-own', workflowId: 'wf-1', entry: 'toast' },
			}),
		);
		expect(store.bindHandoffThread).toHaveBeenCalledWith('wf-1', 'thread-1');
	});

	it('binds no thread when the hand-off did not open one', async () => {
		await useManualWorkflowRunsOnItsOwnHandoff().openFromCanvas(workflow);

		expect(store.bindHandoffThread).not.toHaveBeenCalled();
	});
});
// EOF Experiment cleanup
