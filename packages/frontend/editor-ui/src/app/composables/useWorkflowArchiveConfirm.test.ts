import { render } from '@testing-library/vue';
import { h, type VNode } from 'vue';

import { useWorkflowArchiveConfirm } from '@/app/composables/useWorkflowArchiveConfirm';
import { MODAL_CANCEL, MODAL_CONFIRM } from '@/app/constants';

const mocks = vi.hoisted(() => ({ confirm: vi.fn(), mcpServerUsageNotice: vi.fn() }));

vi.mock('@n8n/frontend-module-mcp-servers', () => ({
	mcpServerUsageNotice: mocks.mcpServerUsageNotice,
}));

vi.mock('@/app/composables/useMessage', () => ({
	useMessage: () => ({ confirm: mocks.confirm }),
}));

const workflow = (active: boolean) => ({ id: 'wf-1', name: 'Campaign numbers', active });

describe('useWorkflowArchiveConfirm', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.mcpServerUsageNotice.mockResolvedValue(null);
		mocks.confirm.mockResolvedValue(MODAL_CONFIRM);
	});

	it('lets the archive start without a dialog when the workflow is not published and no server uses it', async () => {
		await expect(useWorkflowArchiveConfirm()(workflow(false))).resolves.toBe(true);

		expect(mocks.mcpServerUsageNotice).toHaveBeenCalledWith('workflow', 'wf-1');
		expect(mocks.confirm).not.toHaveBeenCalled();
	});

	it('asks before the archive of a published workflow', async () => {
		mocks.confirm.mockResolvedValue(MODAL_CANCEL);

		await expect(useWorkflowArchiveConfirm()(workflow(true))).resolves.toBe(false);

		expect(mocks.confirm).toHaveBeenCalledWith(
			"Are you sure that you want to archive 'Campaign numbers'?",
			'Archive Workflow?',
			expect.objectContaining({ type: 'warning', confirmButtonText: 'Yes, archive' }),
		);
	});

	it('asks before the archive of a workflow that a custom MCP server uses, and lists the servers', async () => {
		mocks.mcpServerUsageNotice.mockResolvedValue(
			h('ul', { 'data-test-id': 'usage-notice' }, 'Sales tools'),
		);

		await expect(useWorkflowArchiveConfirm()(workflow(false))).resolves.toBe(true);

		const message = mocks.confirm.mock.calls[0][0] as VNode;
		const { getByTestId, getByText } = render({ render: () => message });
		expect(getByText("Are you sure that you want to archive 'Campaign numbers'?")).toBeVisible();
		expect(getByTestId('usage-notice')).toHaveTextContent('Sales tools');
	});
});
