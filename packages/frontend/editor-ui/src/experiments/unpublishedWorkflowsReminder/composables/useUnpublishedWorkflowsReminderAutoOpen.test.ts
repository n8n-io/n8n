// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import { defineComponent, h, nextTick, reactive } from 'vue';
import { render } from '@testing-library/vue';

import { VIEWS } from '@n8n/frontend-constants/views';
import { INSTANCE_AI_THREAD_VIEW, INSTANCE_AI_VIEW } from '@/features/ai/instanceAi/constants';

import { useUnpublishedWorkflowsReminderAutoOpen } from './useUnpublishedWorkflowsReminderAutoOpen';

const route = reactive<{ name: string | undefined; meta: { middleware?: string[] } }>({
	name: undefined,
	meta: {},
});
vi.mock('vue-router', () => ({ useRoute: () => route }));

const uiStore = reactive({ isAnyModalOpen: false });
vi.mock('@/app/stores/ui.store', () => ({ useUIStore: () => uiStore }));

const evaluate = vi.fn(async () => false);
const noteActivity = vi.fn();
const refreshCardStatuses = vi.fn(async () => {});
const store = reactive({
	canEvaluate: false,
	canLoadCardStatuses: true,
	isTracking: false,
	evaluate,
	noteActivity,
	refreshCardStatuses,
});
vi.mock('../stores/unpublishedWorkflowsReminder.store', () => ({
	useUnpublishedWorkflowsReminderStore: () => store,
}));

function mount() {
	render(
		defineComponent({
			setup() {
				useUnpublishedWorkflowsReminderAutoOpen();
				return () => h('div');
			},
		}),
	);
}

function land(name: string, middleware: string[] = ['authenticated']) {
	route.name = name;
	route.meta = { middleware };
}

describe('useUnpublishedWorkflowsReminderAutoOpen', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		store.canEvaluate = false;
		store.canLoadCardStatuses = true;
		store.isTracking = false;
		uiStore.isAnyModalOpen = false;
		land('', []);
	});

	it('refreshes the shown workflows on the workflows list only', async () => {
		land(VIEWS.WORKFLOW);
		mount();
		expect(refreshCardStatuses).not.toHaveBeenCalled();

		land(VIEWS.WORKFLOWS);
		await nextTick();
		expect(refreshCardStatuses).toHaveBeenCalledTimes(1);
	});

	it('loads the shown workflows once the store is ready, after a reload on the workflows list', async () => {
		// After a reload the flags and the Cloud plan load after the list opens.
		store.canLoadCardStatuses = false;
		land(VIEWS.WORKFLOWS);
		mount();
		expect(refreshCardStatuses).not.toHaveBeenCalled();

		store.canLoadCardStatuses = true;
		await nextTick();

		expect(refreshCardStatuses).toHaveBeenCalledTimes(1);
	});

	it.each([
		[VIEWS.WORKFLOWS, 'workflows_list'],
		[VIEWS.PROJECTS_WORKFLOWS, 'workflows_list'],
		[INSTANCE_AI_VIEW, 'assistant_home'],
		[INSTANCE_AI_THREAD_VIEW, 'assistant_thread'],
		[VIEWS.WORKFLOW, 'canvas'],
		[VIEWS.NEW_WORKFLOW, 'canvas'],
		[VIEWS.CREDENTIALS, 'other'],
	])('evaluates on the signed-in page %s as %s', (name, surface) => {
		land(name);
		store.canEvaluate = true;
		mount();

		expect(evaluate).toHaveBeenCalledWith(surface, expect.any(Function));
	});

	it('waits until the reminder can be evaluated', async () => {
		land(VIEWS.WORKFLOWS);
		mount();
		expect(evaluate).not.toHaveBeenCalled();

		store.canEvaluate = true;
		await nextTick();
		expect(evaluate).toHaveBeenCalledTimes(1);
	});

	it.each([
		['the sign-in page', VIEWS.SIGNIN, []],
		['the demo page', VIEWS.DEMO, ['authenticated']],
	])('does not evaluate on %s', (_, name, middleware) => {
		land(name, middleware);
		store.canEvaluate = true;
		mount();

		expect(evaluate).not.toHaveBeenCalled();
	});

	it('does not listen for users outside the experiment', () => {
		mount();
		document.dispatchEvent(new Event('pointerdown'));

		expect(noteActivity).not.toHaveBeenCalled();
	});
});
// EOF Experiment cleanup
