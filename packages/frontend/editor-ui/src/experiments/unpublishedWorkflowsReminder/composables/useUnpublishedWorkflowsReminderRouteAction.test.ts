// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import { nextTick, reactive, ref } from 'vue';

import { UNPUBLISHED_WORKFLOWS_REMINDER_ROUTE_ACTION } from '@/experiments/unpublishedWorkflowsReminder/constants';

import { useUnpublishedWorkflowsReminderRouteAction } from './useUnpublishedWorkflowsReminderRouteAction';

const route = reactive<{ params: Record<string, string>; query: Record<string, string> }>({
	params: {},
	query: {},
});
const replace = vi.fn();
vi.mock('vue-router', () => ({
	useRoute: () => route,
	useRouter: () => ({ replace }),
}));

const emit = vi.fn();
vi.mock('@/app/event-bus', () => ({
	nodeViewEventBus: { emit: (event: string) => emit(event) },
}));

/** The workflow that the canvas holds, once it is loaded. */
const loadedWorkflowId = ref<string | undefined>();

function setUp(workflowId: string, action = UNPUBLISHED_WORKFLOWS_REMINDER_ROUTE_ACTION) {
	route.params = { workflowId };
	route.query = { action, other: 'kept' };
	return useUnpublishedWorkflowsReminderRouteAction((id) => loadedWorkflowId.value === id);
}

describe('useUnpublishedWorkflowsReminderRouteAction', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		loadedWorkflowId.value = undefined;
	});

	it('opens the publish modal for a loaded workflow and drops the action from the route', async () => {
		loadedWorkflowId.value = 'wf-1';

		setUp('wf-1').handleRouteAction();
		await nextTick();

		expect(emit).toHaveBeenCalledWith('publishWorkflow');
		expect(replace).toHaveBeenCalledWith({ query: { other: 'kept' } });
	});

	it('waits until the workflow is loaded before it opens the publish modal', async () => {
		loadedWorkflowId.value = 'wf-0';

		setUp('wf-1').handleRouteAction();
		await nextTick();
		expect(emit).not.toHaveBeenCalled();

		loadedWorkflowId.value = 'wf-1';
		await nextTick();
		await nextTick();

		expect(emit).toHaveBeenCalledWith('publishWorkflow');
	});

	it('does not publish when the user opens another workflow before this one loads', async () => {
		setUp('wf-1').handleRouteAction();
		route.params = { workflowId: 'wf-2' };
		await nextTick();
		loadedWorkflowId.value = 'wf-1';
		await nextTick();
		await nextTick();

		expect(emit).not.toHaveBeenCalled();
	});

	it('does nothing without the reminder action', async () => {
		loadedWorkflowId.value = 'wf-1';

		setUp('wf-1', 'addEvaluationNode').handleRouteAction();
		await nextTick();

		expect(emit).not.toHaveBeenCalled();
		expect(replace).not.toHaveBeenCalled();
	});
});
// EOF Experiment cleanup
