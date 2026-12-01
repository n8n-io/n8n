// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import { effectScope, nextTick, ref } from 'vue';

import { VIEWS } from '@/app/constants';
import { INSTANCE_AI_THREAD_VIEW } from '@/features/ai/instanceAi/constants';
import type { UnpublishedWorkflowsReminderShownWorkflow } from '@/experiments/unpublishedWorkflowsReminder/stores/unpublishedWorkflowsReminder.store';

import { useUnpublishedWorkflowsReminderHandoff } from './useUnpublishedWorkflowsReminderHandoff';

const currentRoute = ref<{ name: string; params: Record<string, string> }>({
	name: 'home',
	params: {},
});
const push = vi.fn();
vi.mock('vue-router', () => ({ useRouter: () => ({ push, currentRoute }) }));

vi.mock('@n8n/stores/users.store', () => ({
	useUsersStore: () => ({ currentUser: { id: 'user-1' } }),
}));

const loadThread = vi.fn();
vi.mock('@/features/ai/instanceAi/instanceAi.store', () => ({
	useInstanceAiStore: () => ({ loadThread }),
}));

const instanceAiSettings = { isAssistantAgentEnabled: false };
vi.mock('@/features/ai/instanceAi/instanceAiSettings.store', () => ({
	useInstanceAiSettingsStore: () => instanceAiSettings,
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: {} }),
}));

const getSystemAgentThread = vi.fn();
vi.mock('@/features/agents/composables/useAgentApi', () => ({
	getSystemAgentThread: async (...args: unknown[]) => await getSystemAgentThread(...args),
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (key: string) => key }),
}));

const assistantReady = ref(true);
vi.mock('@/features/ai/instanceAi/composables/useInstanceAiAvailability', () => ({
	useInstanceAiReady: () => assistantReady,
}));

const startThread = vi.fn(async () => {
	currentRoute.value = { name: INSTANCE_AI_THREAD_VIEW, params: { threadId: 'thread-1' } };
	return 'started';
});
vi.mock('@/features/ai/instanceAi/composables/useInstanceAiHandoff', () => ({
	ensurePersonalProjectId: vi.fn(async () => 'personal-project'),
	useInstanceAiHandoff: () => ({ startThread }),
}));

const emitNodeViewEvent = vi.fn();
vi.mock('@/app/event-bus', () => ({
	nodeViewEventBus: { emit: (event: string) => emitNodeViewEvent(event) },
}));

const trackWorkflowClicked = vi.fn();
vi.mock(
	'@/experiments/unpublishedWorkflowsReminder/stores/unpublishedWorkflowsReminder.store',
	() => ({
		useUnpublishedWorkflowsReminderStore: () => ({ trackWorkflowClicked }),
	}),
);

const workflow: UnpublishedWorkflowsReminderShownWorkflow = {
	id: 'wf-1',
	name: 'Invoice sync',
	status: 'manualOnly',
	updatedAt: '2026-11-20',
	testedAt: '2026-11-19T10:00:00.000Z',
	position: 1,
};

describe('useUnpublishedWorkflowsReminderHandoff', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		assistantReady.value = true;
		currentRoute.value = { name: 'home', params: {} };
		loadThread.mockResolvedValue(undefined);
		instanceAiSettings.isAssistantAgentEnabled = false;
		localStorage.clear();
	});

	it('opens n8n Assistant with the prompt, the workflow and the unpublished workflows reminder context', async () => {
		await useUnpublishedWorkflowsReminderHandoff().continueWorkflow(workflow, 'modal');

		expect(trackWorkflowClicked).toHaveBeenCalledWith(workflow, 'modal', 'assistant', false);
		expect(startThread).toHaveBeenCalledWith(
			'personal-project',
			'experiments.unpublishedWorkflowsReminder.prompt.manualOnly',
			{ kind: 'prefill', prefillType: 'handoff_unpublished_workflows_reminder' },
			expect.objectContaining({ source: 'unpublished_workflows_reminder' }),
			[{ type: 'workflow', id: 'wf-1', name: 'Invoice sync' }],
			undefined,
			{
				context: {
					source: 'unpublished-workflows-reminder',
					workflowId: 'wf-1',
					status: 'manualOnly',
				},
			},
		);
		expect(push).not.toHaveBeenCalled();
	});

	it.each(['needsTest', 'failed'] as const)(
		'sends a %s workflow to the Assistant, not to the canvas',
		async (status) => {
			await useUnpublishedWorkflowsReminderHandoff().continueWorkflow(
				{ ...workflow, status },
				'modal',
			);

			expect(startThread).toHaveBeenCalledWith(
				'personal-project',
				`experiments.unpublishedWorkflowsReminder.prompt.${status}`,
				expect.anything(),
				expect.anything(),
				[{ type: 'workflow', id: 'wf-1', name: 'Invoice sync' }],
				undefined,
				{
					context: {
						source: 'unpublished-workflows-reminder',
						workflowId: 'wf-1',
						status,
					},
				},
			);
			expect(emitNodeViewEvent).not.toHaveBeenCalled();
		},
	);

	it('reopens the thread of an earlier click instead of starting a new one', async () => {
		const { continueWorkflow } = useUnpublishedWorkflowsReminderHandoff();
		await continueWorkflow(workflow, 'modal');
		await nextTick();
		vi.clearAllMocks();

		await continueWorkflow(workflow, 'workflows_list');

		expect(loadThread).toHaveBeenCalledWith('thread-1');
		expect(trackWorkflowClicked).toHaveBeenCalledWith(
			workflow,
			'workflows_list',
			'assistant',
			true,
		);
		expect(push).toHaveBeenCalledWith({
			name: INSTANCE_AI_THREAD_VIEW,
			params: { threadId: 'thread-1' },
		});
		expect(startThread).not.toHaveBeenCalled();
	});

	it('remembers the thread when the card button unmounts during the hand-off', async () => {
		const scope = effectScope();
		const handoff = scope.run(() => useUnpublishedWorkflowsReminderHandoff());
		startThread.mockImplementationOnce(async () => {
			// Leaving the workflows list unmounts the card that started the hand-off.
			scope.stop();
			currentRoute.value = { name: INSTANCE_AI_THREAD_VIEW, params: { threadId: 'thread-1' } };
			return 'started';
		});
		await handoff?.continueWorkflow(workflow, 'workflows_list');
		vi.clearAllMocks();

		await useUnpublishedWorkflowsReminderHandoff().continueWorkflow(workflow, 'workflows_list');

		expect(startThread).not.toHaveBeenCalled();
		expect(push).toHaveBeenCalledWith({
			name: INSTANCE_AI_THREAD_VIEW,
			params: { threadId: 'thread-1' },
		});
	});

	it('reopens an earlier thread that lives on the Assistant agent runtime', async () => {
		instanceAiSettings.isAssistantAgentEnabled = true;
		const { continueWorkflow } = useUnpublishedWorkflowsReminderHandoff();
		await continueWorkflow(workflow, 'modal');
		await nextTick();
		vi.clearAllMocks();
		loadThread.mockRejectedValue(new Error('Not found'));
		getSystemAgentThread.mockResolvedValue({ id: 'thread-1' });

		await continueWorkflow(workflow, 'workflows_list');

		expect(push).toHaveBeenCalledWith({
			name: INSTANCE_AI_THREAD_VIEW,
			params: { threadId: 'thread-1' },
		});
		expect(startThread).not.toHaveBeenCalled();
	});

	it('starts a new thread when the user deleted the earlier one', async () => {
		const { continueWorkflow } = useUnpublishedWorkflowsReminderHandoff();
		await continueWorkflow(workflow, 'modal');
		await nextTick();
		vi.clearAllMocks();
		loadThread.mockRejectedValue(new Error('Not found'));

		await continueWorkflow(workflow, 'workflows_list');

		expect(trackWorkflowClicked).toHaveBeenCalledWith(
			workflow,
			'workflows_list',
			'assistant',
			false,
		);
		expect(startThread).toHaveBeenCalledTimes(1);
	});

	it('opens a ready workflow on the canvas with the publish route action', async () => {
		const ready = { ...workflow, status: 'ready' as const };

		await useUnpublishedWorkflowsReminderHandoff().continueWorkflow(ready, 'modal');

		expect(trackWorkflowClicked).toHaveBeenCalledWith(ready, 'modal', 'publish');
		expect(push).toHaveBeenCalledWith({
			name: VIEWS.WORKFLOW,
			params: { workflowId: 'wf-1' },
			query: { action: 'unpublishedWorkflowsReminder' },
		});
		expect(emitNodeViewEvent).not.toHaveBeenCalled();
		expect(startThread).not.toHaveBeenCalled();
	});

	it('opens the publish modal directly when the canvas already shows the workflow', async () => {
		currentRoute.value = { name: VIEWS.WORKFLOW, params: { workflowId: 'wf-1' } };
		const ready = { ...workflow, status: 'ready' as const };

		await useUnpublishedWorkflowsReminderHandoff().continueWorkflow(ready, 'modal');

		expect(emitNodeViewEvent).toHaveBeenCalledWith('publishWorkflow');
		expect(push).not.toHaveBeenCalled();
	});

	it('opens the editor when the Assistant is not available', async () => {
		assistantReady.value = false;

		await useUnpublishedWorkflowsReminderHandoff().continueWorkflow(workflow, 'workflows_list');

		expect(trackWorkflowClicked).toHaveBeenCalledWith(workflow, 'workflows_list', 'editor', false);
		expect(push).toHaveBeenCalledWith({ name: VIEWS.WORKFLOW, params: { workflowId: 'wf-1' } });
		expect(startThread).not.toHaveBeenCalled();
	});
});
// EOF Experiment cleanup
