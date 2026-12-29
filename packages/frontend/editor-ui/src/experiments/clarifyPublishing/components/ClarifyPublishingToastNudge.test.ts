// Experiment cleanup (169_clarify_publishing)
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import userEvent from '@testing-library/user-event';
import { within } from '@testing-library/vue';
import { nextTick, reactive } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';
import { CLARIFY_PUBLISHING_EXPERIMENT } from '@/app/constants/experiments';
import { nodeViewEventBus } from '@/app/event-bus';
import { usePostHog } from '@/app/stores/posthog.store';
import { useClarifyPublishingStore } from '@/experiments/clarifyPublishing/stores/clarifyPublishing.store';
import ClarifyPublishingToastNudge from './ClarifyPublishingToastNudge.vue';

const WORKFLOW_ID = 'wf-1';
const route = reactive({ params: { workflowId: WORKFLOW_ID }, query: {} });

vi.mock('vue-router', () => ({
	useRouter: () => ({ push: vi.fn() }),
	useRoute: () => route,
}));

const renderComponent = createComponentRenderer(ClarifyPublishingToastNudge);

const TOAST = (extraClass: string, bottom: number) =>
	`<div class="el-notification content-toast ${extraClass}" style="bottom: ${bottom}px"><div class="el-notification__group"></div><i class="el-notification__closeBtn"></i></div>`;

let appRoot: HTMLElement | undefined;
let unmount: (() => void) | undefined;

interface Options {
	flag?: string;
	publishable?: boolean;
	ran?: boolean;
	workflowId?: string;
	publishedBefore?: boolean;
	toasts?: string;
}

async function setup({
	flag = 'variant-a',
	publishable = true,
	ran = true,
	workflowId = WORKFLOW_ID,
	publishedBefore = false,
	toasts = TOAST(`clarify-publishing-toast clarify-publishing-toast-for-${WORKFLOW_ID}`, 16),
}: Options = {}) {
	appRoot = document.createElement('div');
	appRoot.id = 'n8n-app';
	appRoot.innerHTML = toasts;
	// Element Plus removes a toast when its close button is clicked.
	appRoot.addEventListener('click', ({ target }) => {
		if (target instanceof HTMLElement && target.matches('.el-notification__closeBtn')) {
			target.closest('.el-notification')?.remove();
		}
	});
	document.body.append(appRoot);

	const pinia = createTestingPinia({ stubActions: false });
	setActivePinia(pinia);
	usePostHog().overrides = { [CLARIFY_PUBLISHING_EXPERIMENT.name]: { value: flag } };
	const store = useClarifyPublishingStore();
	store.publishedBefore = { [workflowId]: publishedBefore };

	unmount = renderComponent({ pinia }).unmount;

	store.setWorkflowPublishable(workflowId, publishable);
	if (ran) store.recordSuccessfulManualExecution(workflowId);
	await nextTick();

	return { root: within(appRoot), store };
}

describe('ClarifyPublishingToastNudge', () => {
	afterEach(() => {
		route.params.workflowId = WORKFLOW_ID;
		unmount?.();
		unmount = undefined;
		appRoot?.remove();
		appRoot = undefined;
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('injects a "Publish workflow" button into the marked success toast', async () => {
		const { root } = await setup();

		const button = root.getByTestId('clarify-publishing-toast-action');

		expect(button).toHaveTextContent('Publish workflow');
		expect(button.closest('.el-notification')).toBe(appRoot?.firstElementChild);
	});

	it('uses the solid button, without colour overrides or a border animation', async () => {
		const { root } = await setup();

		const button = root.getByTestId('clarify-publishing-toast-action');

		expect(button.className).toMatch(/solid/);
		expect(button.className).not.toMatch(/brand|success|destructive|outline/);
		expect(appRoot?.querySelector('svg')).toBeNull();
		expect(button.getAttribute('style') ?? '').not.toMatch(/--button--/);
	});

	it('opens the publish flow of the header and reports the click when the button is clicked', async () => {
		const emit = vi.spyOn(nodeViewEventBus, 'emit');
		const { root, store } = await setup();
		const trackClick = vi.spyOn(store, 'trackToastPublishClick');

		await userEvent.click(root.getByTestId('clarify-publishing-toast-action'));

		expect(emit).toHaveBeenCalledWith('publishWorkflow');
		expect(trackClick).toHaveBeenCalledExactlyOnceWith(WORKFLOW_ID);
	});

	it.each<[string, Options]>([
		['the control arm', { flag: 'control' }],
		['the variant-b arm', { flag: 'variant-b' }],
		['a workflow that was published before', { publishedBefore: true }],
		['a workflow that is not ready to publish', { publishable: false }],
		['a workflow that has not run successfully', { ran: false }],
		['another workflow being the one that ran', { workflowId: 'other-workflow' }],
	])('does not inject the button for %s', async (_label, options) => {
		const { root } = await setup(options);

		expect(root.queryByTestId('clarify-publishing-toast-action')).toBeNull();
	});

	it('removes the button when navigating to another workflow while the toast is still shown', async () => {
		const { root, store } = await setup();
		expect(root.getByTestId('clarify-publishing-toast-action')).toBeTruthy();

		// Even when the destination workflow is also eligible, the lingering toast of wf-1 must not keep the button.
		store.publishedBefore = { ...store.publishedBefore, 'wf-2': false };
		store.setWorkflowPublishable('wf-2', true);
		store.recordSuccessfulManualExecution('wf-2');
		route.params.workflowId = 'wf-2';
		await nextTick();

		expect(root.queryByTestId('clarify-publishing-toast-action')).toBeNull();
	});

	it('does not put the button into a toast of another workflow', async () => {
		const { root } = await setup({
			toasts: TOAST('clarify-publishing-toast clarify-publishing-toast-for-other-workflow', 16),
		});

		expect(root.queryByTestId('clarify-publishing-toast-action')).toBeNull();
	});

	it('puts the button into the toast of the current workflow, even below a toast of another one', async () => {
		const { root } = await setup({
			toasts:
				TOAST('clarify-publishing-toast clarify-publishing-toast-for-other-workflow', 88) +
				TOAST(`clarify-publishing-toast clarify-publishing-toast-for-${WORKFLOW_ID}`, 16),
		});

		const button = root.getByTestId('clarify-publishing-toast-action');

		expect(button.closest('.el-notification')?.className).toContain(
			`clarify-publishing-toast-for-${WORKFLOW_ID}`,
		);
	});

	it('leaves toasts without the marker alone, such as the error toast', async () => {
		const { root } = await setup({
			toasts: TOAST('workflow-error-nudge-toast', 16) + TOAST('', 72),
		});

		expect(root.queryByTestId('clarify-publishing-toast-action')).toBeNull();
	});

	it('removes the button when the workflow is no longer ready to publish', async () => {
		const { root, store } = await setup();
		expect(root.getByTestId('clarify-publishing-toast-action')).toBeTruthy();

		store.setWorkflowPublishable(WORKFLOW_ID, false);
		await nextTick();

		expect(root.queryByTestId('clarify-publishing-toast-action')).toBeNull();
		expect(appRoot?.querySelectorAll('.el-notification')).toHaveLength(1);
	});

	it('closes the toast of the current workflow when the workflow gets published', async () => {
		const { store } = await setup({
			toasts:
				TOAST('clarify-publishing-toast clarify-publishing-toast-for-other-workflow', 88) +
				TOAST(`clarify-publishing-toast clarify-publishing-toast-for-${WORKFLOW_ID}`, 16),
		});

		store.markPublished(WORKFLOW_ID);
		await nextTick();

		const openToasts = [...(appRoot?.querySelectorAll('.el-notification') ?? [])];
		expect(openToasts.map((toast) => toast.className)).toEqual([
			'el-notification content-toast clarify-publishing-toast clarify-publishing-toast-for-other-workflow',
		]);
	});

	it('closes the toast when the publish removes the button first', async () => {
		const { store } = await setup();

		// The header reports "not ready to publish" while the publish runs, before the published version arrives.
		store.setWorkflowPublishable(WORKFLOW_ID, false);
		await nextTick();
		store.markPublished(WORKFLOW_ID);
		await nextTick();

		expect(appRoot?.querySelectorAll('.el-notification')).toHaveLength(0);
	});

	it('moves the button to the next success toast', async () => {
		const { root } = await setup();
		expect(root.getAllByTestId('clarify-publishing-toast-action')).toHaveLength(1);

		appRoot?.replaceChildren();
		appRoot?.insertAdjacentHTML(
			'beforeend',
			TOAST(`clarify-publishing-toast clarify-publishing-toast-for-${WORKFLOW_ID}`, 16),
		);
		await vi.waitFor(() =>
			expect(root.getAllByTestId('clarify-publishing-toast-action')).toHaveLength(1),
		);

		expect(root.getByTestId('clarify-publishing-toast-action').closest('.el-notification')).toBe(
			appRoot?.firstElementChild,
		);
	});
});
// EOF Experiment cleanup
