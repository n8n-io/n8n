import { createTestingPinia } from '@pinia/testing';
import { fireEvent, waitFor } from '@testing-library/vue';

import { createComponentRenderer } from '@/__tests__/render';
import { useWorkflowsStore } from '@/app/stores/workflows.store';

import FirstWorkflowView from './FirstWorkflowView.vue';

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({ replace: vi.fn() }),
}));

const renderComponent = createComponentRenderer(FirstWorkflowView, {
	global: {
		stubs: {
			FirstWorkflowCanvas: true,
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

	return renderComponent({ pinia });
}

type View = ReturnType<typeof renderView>;

/** Answers the first three questions with the recommended choices, and skips the mailbox. */
async function answerUpToTheMailbox({ getByTestId }: View) {
	await fireEvent.click(getByTestId('first-workflow-next'));
	await fireEvent.click(getByTestId('first-workflow-next'));
	await fireEvent.click(getByTestId('first-workflow-next'));
	await waitFor(() => expect(getByTestId('first-workflow-connect')).toBeInTheDocument());
}

describe('FirstWorkflowView', () => {
	it('connects the mailbox right after the provider, before the destination', async () => {
		const view = renderView();
		await answerUpToTheMailbox(view);

		expect(view.queryByTestId('first-workflow-question')).not.toBeInTheDocument();

		await fireEvent.click(view.getByTestId('first-workflow-connect-skip'));

		await waitFor(() => expect(view.getByTestId('first-workflow-question')).toBeInTheDocument());
		expect(view.getByTestId('first-workflow-option-slack')).toBeInTheDocument();
	});

	it('goes back from the test to the destination question', async () => {
		const view = renderView();
		await answerUpToTheMailbox(view);
		await fireEvent.click(view.getByTestId('first-workflow-connect-skip'));
		await waitFor(() =>
			expect(view.getByTestId('first-workflow-option-email')).toBeInTheDocument(),
		);

		await fireEvent.click(view.getByTestId('first-workflow-next'));
		await waitFor(() => expect(view.getByTestId('first-workflow-test-button')).toBeInTheDocument());

		await fireEvent.click(view.getByTestId('first-workflow-back'));

		await waitFor(() =>
			expect(view.getByTestId('first-workflow-option-slack')).toBeInTheDocument(),
		);
		expect(view.queryByTestId('first-workflow-test-button')).not.toBeInTheDocument();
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
});
