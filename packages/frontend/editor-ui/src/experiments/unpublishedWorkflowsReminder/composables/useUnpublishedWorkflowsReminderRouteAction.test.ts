// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import { effectScope, nextTick, reactive, ref } from 'vue';

import { UNPUBLISHED_WORKFLOWS_REMINDER_ROUTE_ACTION } from '@/experiments/unpublishedWorkflowsReminder/constants';

import { useUnpublishedWorkflowsReminderRouteAction } from './useUnpublishedWorkflowsReminderRouteAction';

const route = reactive<{ params: Record<string, string>; query: Record<string, string> }>({
	params: {},
	query: {},
});
const replace = vi.fn(({ query }: { query: Record<string, string> }) => {
	route.query = query;
});
vi.mock('vue-router', () => ({
	useRoute: () => route,
	useRouter: () => ({ replace }),
}));

const openPublishModal = vi.fn();
vi.mock('@/app/event-bus', () => ({
	nodeViewEventBus: { emit: (event: string) => openPublishModal(event) },
}));

/** The workflow that the canvas holds, once it is loaded. */
const loadedWorkflowId = ref<string | undefined>();

const useRouteAction = () =>
	useUnpublishedWorkflowsReminderRouteAction((id) => loadedWorkflowId.value === id);

function setUp(workflowId: string, action = UNPUBLISHED_WORKFLOWS_REMINDER_ROUTE_ACTION) {
	route.params = { workflowId };
	route.query = { action, other: 'kept' };
	return useRouteAction();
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

		expect(openPublishModal).toHaveBeenCalledWith('publishWorkflow');
		expect(replace).toHaveBeenCalledWith({ query: { other: 'kept' } });
	});

	it('waits until the workflow is loaded before it opens the publish modal', async () => {
		loadedWorkflowId.value = 'wf-0';

		setUp('wf-1').handleRouteAction();
		await nextTick();
		expect(openPublishModal).not.toHaveBeenCalled();

		loadedWorkflowId.value = 'wf-1';
		await nextTick();
		await nextTick();

		expect(openPublishModal).toHaveBeenCalledWith('publishWorkflow');
	});

	it('does not publish when the user opens another workflow before this one loads', async () => {
		setUp('wf-1').handleRouteAction();
		route.params = { workflowId: 'wf-2' };
		await nextTick();
		loadedWorkflowId.value = 'wf-1';
		await nextTick();
		await nextTick();

		expect(openPublishModal).not.toHaveBeenCalled();
	});

	it('opens the publish modal once after switching from workflow A to workflow B', async () => {
		loadedWorkflowId.value = 'workflow-a';
		const canvas = effectScope();
		// Canvas A closes while workflow B loads.
		canvas.run(() => setUp('workflow-b'))?.handleRouteAction();
		canvas.stop();
		loadedWorkflowId.value = 'workflow-b';
		await nextTick();
		await nextTick();

		expect(openPublishModal).not.toHaveBeenCalled();

		useRouteAction().handleRouteAction();
		await nextTick();

		expect(openPublishModal).toHaveBeenCalledTimes(1);
		expect(route.query).toEqual({ other: 'kept' });
	});

	it('does nothing without the reminder action', async () => {
		loadedWorkflowId.value = 'wf-1';

		setUp('wf-1', 'addEvaluationNode').handleRouteAction();
		await nextTick();

		expect(openPublishModal).not.toHaveBeenCalled();
		expect(replace).not.toHaveBeenCalled();
	});
});
// EOF Experiment cleanup
