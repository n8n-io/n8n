import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { screen, waitFor, within } from '@testing-library/vue';
import { defineComponent, h, ref, type PropType } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';
import WorkflowArchiveDialog from '@/app/components/WorkflowArchiveDialog.vue';

const mocks = vi.hoisted(() => ({ mcpServerUsageNotice: vi.fn() }));

vi.mock('@n8n/frontend-module-mcp-servers', () => ({
	mcpServerUsageNotice: mocks.mcpServerUsageNotice,
}));

type Workflow = { id: string; name: string; active: boolean };

const answer = vi.fn();

/** Calls `confirm` of the dialog, as the workflow card and the canvas header do. */
const Host = defineComponent({
	props: { workflow: { type: Object as PropType<Workflow>, required: true } },
	setup(props) {
		const dialog = ref<InstanceType<typeof WorkflowArchiveDialog>>();
		const ask = async () => answer(await dialog.value?.confirm(props.workflow));
		return () =>
			h('div', [
				h(WorkflowArchiveDialog, { ref: dialog }),
				h('button', { 'data-test-id': 'ask', onClick: ask }, 'Archive'),
			]);
	},
});

const renderHost = createComponentRenderer(Host);

const workflow = (active: boolean): Workflow => ({ id: 'wf-1', name: 'Campaign numbers', active });

async function ask(active: boolean) {
	const view = renderHost({ props: { workflow: workflow(active) }, pinia: createTestingPinia() });
	await userEvent.click(view.getByTestId('ask'));
	return view;
}

describe('WorkflowArchiveDialog', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.mcpServerUsageNotice.mockResolvedValue(null);
	});

	it('lets the archive start without a dialog when the workflow is not published and no server uses it', async () => {
		await ask(false);

		await waitFor(() => expect(answer).toHaveBeenCalledWith(true));
		expect(mocks.mcpServerUsageNotice).toHaveBeenCalledWith('workflow', 'wf-1');
		expect(screen.queryByTestId('workflow-archive-dialog')).not.toBeInTheDocument();
	});

	it('asks before the archive of a published workflow', async () => {
		await ask(true);

		const dialog = await screen.findByTestId('workflow-archive-dialog');
		expect(within(dialog).getByText('Archive "Campaign numbers"?')).toBeVisible();
		expect(
			within(dialog).getByText(
				'This workflow is published. If you archive it, it is unpublished. You can unarchive it later, but you must publish it again.',
			),
		).toBeVisible();
		expect(answer).not.toHaveBeenCalled();

		await userEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));

		await waitFor(() => expect(answer).toHaveBeenCalledWith(true));
	});

	it('lists the custom MCP servers that use the workflow, and keeps the workflow on cancel', async () => {
		mocks.mcpServerUsageNotice.mockResolvedValue(
			h('p', { 'data-test-id': 'usage-notice' }, 'Used by Sales tools'),
		);
		await ask(false);

		const dialog = await screen.findByTestId('workflow-archive-dialog');
		expect(within(dialog).getByText('You can unarchive the workflow later.')).toBeVisible();
		expect(within(dialog).getByTestId('usage-notice')).toHaveTextContent('Used by Sales tools');

		await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

		await waitFor(() => expect(answer).toHaveBeenCalledWith(false));
	});

	it('does not let the archive start when the dialog unmounts during the usage lookup', async () => {
		let finishLookup = () => {};
		mocks.mcpServerUsageNotice.mockReturnValue(
			new Promise<null>((resolve) => {
				finishLookup = () => resolve(null);
			}),
		);
		const view = await ask(false);

		view.unmount();
		finishLookup();

		await waitFor(() => expect(answer).toHaveBeenCalledWith(false));
	});

	it('cancels the archive when the dialog unmounts while it is open', async () => {
		const view = await ask(true);
		await screen.findByTestId('workflow-archive-dialog');

		view.unmount();

		await waitFor(() => expect(answer).toHaveBeenCalledWith(false));
	});
});
