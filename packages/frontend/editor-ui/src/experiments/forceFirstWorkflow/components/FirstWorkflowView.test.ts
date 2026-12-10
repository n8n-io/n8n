import { createTestingPinia } from '@pinia/testing';
import { fireEvent, waitFor } from '@testing-library/vue';
import { defineComponent, h } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';
import { nodeViewEventBus } from '@/app/event-bus';
import { useWorkflowsStore } from '@/app/stores/workflows.store';

import FirstWorkflowView from './FirstWorkflowView.vue';

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({ replace: vi.fn() }),
}));

/** Stands in for the canvas: its buttons report the result of a test run. */
const CanvasStub = defineComponent({
	emits: ['tested', 'loaded', 'published'],
	setup(_, { emit }) {
		return () =>
			h('div', [
				h('button', {
					'data-test-id': 'canvas-test-passed',
					onClick: () => emit('tested', true),
				}),
				h('button', {
					'data-test-id': 'canvas-test-failed',
					onClick: () => emit('tested', false, 'The node failed'),
				}),
			]);
	},
});

const renderComponent = createComponentRenderer(FirstWorkflowView, {
	global: {
		stubs: {
			FirstWorkflowCanvas: CanvasStub,
			FirstWorkflowTopBar: true,
			FirstWorkflowFormatPreview: true,
		},
	},
});

function renderView() {
	const pinia = createTestingPinia();
	const workflowsStore = useWorkflowsStore(pinia);
	vi.mocked(workflowsStore.createNewWorkflow).mockResolvedValue({
		id: 'wf-1',
		versionId: 'v1',
	} as Awaited<ReturnType<typeof workflowsStore.createNewWorkflow>>);
	vi.mocked(workflowsStore.updateWorkflow).mockResolvedValue({
		versionId: 'v2',
		nodes: [],
		connections: {},
	} as unknown as Awaited<ReturnType<typeof workflowsStore.updateWorkflow>>);

	return { ...renderComponent({ pinia }), workflowsStore };
}

type View = ReturnType<typeof renderView>;

/** Answers the schedule and the mailbox with the recommended choices, and reaches the connect step. */
async function answerUpToTheMailbox({ getByTestId }: View) {
	await fireEvent.click(getByTestId('first-workflow-next'));
	await fireEvent.click(getByTestId('first-workflow-next'));
	await waitFor(() => expect(getByTestId('first-workflow-connect')).toBeInTheDocument());
}

/** Skips the mailbox, answers the format and the destination, and arrives at the test step. */
async function reachTheTest(view: View) {
	await answerUpToTheMailbox(view);
	await fireEvent.click(view.getByTestId('first-workflow-connect-skip'));
	await waitFor(() =>
		expect(view.getByTestId('first-workflow-option-priority')).toBeInTheDocument(),
	);

	await fireEvent.click(view.getByTestId('first-workflow-next'));
	await waitFor(() => expect(view.getByTestId('first-workflow-option-email')).toBeInTheDocument());

	await fireEvent.click(view.getByTestId('first-workflow-next'));
	await waitFor(() => expect(view.getByTestId('first-workflow-test-button')).toBeInTheDocument());
}

async function runTestWith(view: View, result: 'canvas-test-passed' | 'canvas-test-failed') {
	await fireEvent.click(view.getByTestId('first-workflow-test-button'));
	await fireEvent.click(view.getByTestId(result));
}

describe('FirstWorkflowView', () => {
	it('asks the questions in the order of the workflow, and connects the mailbox right after the provider', async () => {
		const view = renderView();

		// The schedule comes first, like the trigger of the workflow.
		expect(view.getByText('Question 1 of 4')).toBeInTheDocument();
		await answerUpToTheMailbox(view);

		expect(view.queryByTestId('first-workflow-question')).not.toBeInTheDocument();

		await fireEvent.click(view.getByTestId('first-workflow-connect-skip'));

		// The format is next, then the destination.
		await waitFor(() => expect(view.getByText('Question 3 of 4')).toBeInTheDocument());
		expect(view.getByTestId('first-workflow-option-priority')).toBeInTheDocument();
	});

	it('adds a node to the workflow with each answer', async () => {
		const { workflowsStore, getByTestId } = renderView();
		const savedNodeTypes = () =>
			vi
				.mocked(workflowsStore.updateWorkflow)
				.mock.calls.at(-1)?.[1]
				.nodes?.map((node) => node.type);

		// The schedule answers first, and it adds the trigger.
		await fireEvent.click(getByTestId('first-workflow-next'));
		await waitFor(() => expect(savedNodeTypes()).toEqual(['n8n-nodes-base.scheduleTrigger']));

		// The mailbox adds the node that reads the inbox.
		await fireEvent.click(getByTestId('first-workflow-next'));
		await waitFor(() =>
			expect(savedNodeTypes()).toEqual(['n8n-nodes-base.scheduleTrigger', 'n8n-nodes-base.gmail']),
		);
		await fireEvent.click(getByTestId('first-workflow-connect-skip'));

		// The format adds the digest node.
		await waitFor(() => expect(getByTestId('first-workflow-option-priority')).toBeInTheDocument());
		await fireEvent.click(getByTestId('first-workflow-next'));
		await waitFor(() =>
			expect(savedNodeTypes()).toEqual([
				'n8n-nodes-base.scheduleTrigger',
				'n8n-nodes-base.gmail',
				'n8n-nodes-base.set',
			]),
		);

		// The destination adds the node that sends it.
		await waitFor(() => expect(getByTestId('first-workflow-option-email')).toBeInTheDocument());
		await fireEvent.click(getByTestId('first-workflow-next'));
		await waitFor(() =>
			expect(savedNodeTypes()).toEqual([
				'n8n-nodes-base.scheduleTrigger',
				'n8n-nodes-base.gmail',
				'n8n-nodes-base.set',
				'n8n-nodes-base.gmail',
			]),
		);
	});

	it('records what the user pressed in the chat as their answer', async () => {
		const view = renderView();
		await answerUpToTheMailbox(view);

		// The connect card is gone after the skip, so the only text left is the user's message.
		await fireEvent.click(view.getByTestId('first-workflow-connect-skip'));

		await waitFor(() => expect(view.getByText('Skip for now')).toBeInTheDocument());
		expect(view.getByText('Gmail')).toBeInTheDocument();
	});

	it('goes back from the mailbox step to the provider question', async () => {
		const view = renderView();
		await answerUpToTheMailbox(view);

		await fireEvent.click(view.getByTestId('first-workflow-back'));

		await waitFor(() =>
			expect(view.getByTestId('first-workflow-option-gmail')).toBeInTheDocument(),
		);
		expect(view.queryByTestId('first-workflow-connect')).not.toBeInTheDocument();
	});

	it('does not move forward from the provider question before the mailbox is dealt with', async () => {
		const view = renderView();
		await answerUpToTheMailbox(view);
		await fireEvent.click(view.getByTestId('first-workflow-back'));
		await waitFor(() =>
			expect(view.getByTestId('first-workflow-option-gmail')).toBeInTheDocument(),
		);

		expect(view.getByTestId('first-workflow-following')).toBeDisabled();
	});

	describe('the test step', () => {
		it('offers to test and to edit, and not yet to publish', async () => {
			const view = renderView();
			await reachTheTest(view);

			expect(view.getByTestId('first-workflow-test-button')).toHaveTextContent('Test workflow');
			expect(view.getByTestId('first-workflow-edit')).toBeInTheDocument();
			expect(view.queryByTestId('first-workflow-publish')).not.toBeInTheDocument();
		});

		it('offers Publish and Edit after a passed test, and no second test', async () => {
			const view = renderView();
			await reachTheTest(view);

			await runTestWith(view, 'canvas-test-passed');

			await waitFor(() => expect(view.getByTestId('first-workflow-publish')).toBeInTheDocument());
			expect(view.getByTestId('first-workflow-edit')).toBeInTheDocument();
			expect(view.queryByTestId('first-workflow-test-button')).not.toBeInTheDocument();
			// The test button is gone, so this is the user's message in the chat.
			expect(view.getByText('Test workflow')).toBeInTheDocument();
		});

		it('offers only Edit after a failed test', async () => {
			const view = renderView();
			await reachTheTest(view);

			await runTestWith(view, 'canvas-test-failed');

			await waitFor(() => expect(view.getByTestId('first-workflow-edit')).toBeInTheDocument());
			expect(view.queryByTestId('first-workflow-test-button')).not.toBeInTheDocument();
			expect(view.queryByTestId('first-workflow-publish')).not.toBeInTheDocument();
		});

		it('runs the publish of the canvas', async () => {
			const emit = vi.spyOn(nodeViewEventBus, 'emit');
			const view = renderView();
			await reachTheTest(view);
			await runTestWith(view, 'canvas-test-passed');

			await fireEvent.click(await view.findByTestId('first-workflow-publish'));

			expect(emit).toHaveBeenCalledWith('publishWorkflow');
		});

		it('goes back to the destination question with Edit, and tests fresh afterwards', async () => {
			const view = renderView();
			await reachTheTest(view);
			await runTestWith(view, 'canvas-test-passed');

			await fireEvent.click(await view.findByTestId('first-workflow-edit'));

			await waitFor(() =>
				expect(view.getByTestId('first-workflow-option-slack')).toBeInTheDocument(),
			);
			expect(view.queryByTestId('first-workflow-publish')).not.toBeInTheDocument();

			await fireEvent.click(view.getByTestId('first-workflow-next'));

			await waitFor(() =>
				expect(view.getByTestId('first-workflow-test-button')).toBeInTheDocument(),
			);
			expect(view.queryByTestId('first-workflow-publish')).not.toBeInTheDocument();
		});
	});
});
