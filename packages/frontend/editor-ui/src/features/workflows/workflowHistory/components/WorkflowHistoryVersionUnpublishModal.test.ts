import { flushPromises } from '@vue/test-utils';
import { createComponentRenderer } from '@/__tests__/render';
import { createTestingPinia } from '@pinia/testing';
import { createEventBus } from '@n8n/utils/event-bus';
import { WORKFLOW_HISTORY_VERSION_UNPUBLISH } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { AGENT_BUILDER_VIEW } from '@/features/agents/constants';
import { MCP_SERVER_VIEW } from '@n8n/frontend-module-mcp-servers';
import * as workflowDependenciesApi from '@/app/api/workflow-dependencies';
import WorkflowHistoryVersionUnpublishModal from './WorkflowHistoryVersionUnpublishModal.vue';

vi.mock('@/app/api/workflow-dependencies');

vi.mock('vue-router', () => ({
	useRouter: () => ({
		resolve: ({ name, params }: { name: string; params: Record<string, string> }) => ({
			href: `/${name}/${Object.values(params).join('/')}`,
		}),
	}),
	useRoute: () => ({}),
	RouterLink: vi.fn(),
}));

const AlertDialogStub = {
	props: ['title', 'description'],
	template: `
		<div role="alertdialog">
			<h2>{{ title }}</h2>
			<p>{{ description }}</p>
			<slot />
		</div>
	`,
};

const renderModal = (workflowId: string) =>
	createComponentRenderer(WorkflowHistoryVersionUnpublishModal)({
		props: {
			modalName: WORKFLOW_HISTORY_VERSION_UNPUBLISH,
			data: { workflowId, workflowName: 'Example workflow', eventBus: createEventBus() },
		},
		pinia: createTestingPinia(),
		global: { stubs: { AlertDialog: AlertDialogStub } },
	});

describe('WorkflowHistoryVersionUnpublishModal', () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	it('lists the dependents that run the published version and counts the ones the user cannot see', async () => {
		vi.mocked(workflowDependenciesApi.getResourceDependencies).mockResolvedValue({
			'wf-1': {
				dependencies: [
					{ type: 'credentialId', id: 'cred-1', name: 'Slack account' },
					{ type: 'workflowCall', id: 'sub-1', name: 'Sub-workflow' },
					{ type: 'workflowParent', id: 'parent-1', name: 'Order intake' },
					{ type: 'errorWorkflowParent', id: 'wf-9', name: 'Billing sync' },
					{ type: 'agentUsage', id: 'agent-1', name: 'Support agent', projectId: 'proj-1' },
					{
						type: 'mcpServerUsage',
						id: 'server-1',
						name: 'Sales tools',
						projectId: 'proj-1',
						versions: ['draft', 'published'],
					},
					// The workflow moved out of the project of this server, so it already refuses the tool.
					{
						type: 'mcpServerUsage',
						id: 'server-3',
						name: 'Old project server',
						projectId: 'proj-2',
						versions: ['draft', 'published'],
						moved: true,
					},
					// Only the server draft has the tool, and its preview runs the saved workflow.
					{
						type: 'mcpServerUsage',
						id: 'server-2',
						name: 'Draft assistant',
						projectId: 'proj-1',
						versions: ['draft'],
					},
				],
				inaccessibleCount: 4,
				inaccessibleAffectedCount: 2,
			},
		});

		const { findByTestId, getByText, queryByText } = renderModal('wf-1');
		const affected = await findByTestId('workflow-unpublish-affected-resources');

		expect(getByText('Order intake').closest('a')).toHaveAttribute(
			'href',
			`/${VIEWS.WORKFLOW}/parent-1`,
		);
		expect(getByText('Billing sync')).toBeInTheDocument();
		expect(getByText('Support agent').closest('a')).toHaveAttribute(
			'href',
			`/${AGENT_BUILDER_VIEW}/proj-1/agent-1`,
		);
		expect(getByText('Sales tools').closest('a')).toHaveAttribute(
			'href',
			`/${MCP_SERVER_VIEW}/proj-1/server-1`,
		);
		expect(queryByText('Draft assistant')).not.toBeInTheDocument();
		expect(queryByText('Old project server')).not.toBeInTheDocument();
		// This workflow's own dependencies keep working, so they stay out of the list
		expect(queryByText('Slack account')).not.toBeInTheDocument();
		expect(queryByText('Sub-workflow')).not.toBeInTheDocument();
		// 6 dependents in the counts, 4 visible: the 2 hidden credentials do not count
		expect(affected).toHaveTextContent('+2 not accessible to you');
		expect(affected).toHaveTextContent('Used by');
		expect(
			getByText('6 resources use this workflow and may be affected by unpublishing it.'),
		).toBeInTheDocument();
	});

	it('lists a workflow once when it both calls and uses the target as its error workflow', async () => {
		vi.mocked(workflowDependenciesApi.getResourceDependencies).mockResolvedValue({
			'wf-overlap': {
				dependencies: [
					{ type: 'workflowParent', id: 'parent-1', name: 'Order intake' },
					{ type: 'errorWorkflowParent', id: 'parent-1', name: 'Order intake' },
				],
				inaccessibleCount: 0,
				inaccessibleAffectedCount: 0,
			},
		});

		const { findByTestId, getAllByText, queryByText } = renderModal('wf-overlap');
		const affected = await findByTestId('workflow-unpublish-affected-resources');
		expect(getAllByText('Order intake')).toHaveLength(1);
		expect(affected).not.toHaveTextContent('not accessible to you');
		expect(
			queryByText('1 resource uses this workflow and may be affected by unpublishing it.'),
		).toBeInTheDocument();
	});

	it('shows only the generic warning when nothing runs the published version', async () => {
		vi.mocked(workflowDependenciesApi.getResourceDependencies).mockResolvedValue({
			'wf-2': {
				dependencies: [{ type: 'credentialId', id: 'cred-1', name: 'Slack account' }],
				inaccessibleCount: 1,
				inaccessibleAffectedCount: 0,
			},
		});

		const { queryByTestId, getByText } = renderModal('wf-2');
		await flushPromises();

		expect(getByText(/Unpublishing “Example workflow”/)).toBeInTheDocument();
		expect(queryByTestId('workflow-unpublish-affected-resources')).not.toBeInTheDocument();
	});
});
