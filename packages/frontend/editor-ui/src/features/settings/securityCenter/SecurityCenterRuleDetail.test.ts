import { createTestingPinia } from '@pinia/testing';
import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type { SecurityCenterRuleDetail } from '@n8n/api-types';
import * as securityCenterApi from '@n8n/rest-api-client/api/security-center';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { useBannersStore } from '@/features/shared/banners/banners.store';
import SecurityCenterRuleDetailView from './SecurityCenterRuleDetail.vue';

vi.mock('@n8n/rest-api-client/api/security-center', () => ({
	getSecurityRule: vi.fn(),
	fixSecurityRule: vi.fn(),
	refreshSecurityRules: vi.fn(),
}));

const { showError, showMessage } = vi.hoisted(() => ({
	showError: vi.fn(),
	showMessage: vi.fn(),
}));

vi.mock('@n8n/composables/useToast', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useToast: () => ({ showError, showMessage }),
}));

// The test renderer has no router. The workflow link needs `resolve` to build its URL.
vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useRouter: () => ({
		push: vi.fn(),
		resolve: vi.fn(() => ({ href: '/workflow/workflow-1' })),
	}),
}));

const publishedWorkflow = {
	id: 'workflow-1',
	name: 'Deploy script',
	active: true,
	isArchived: false,
	numberOfExecutions: 12,
	lastExecutedAt: '2026-12-01T00:00:00.000Z',
	lastUpdatedAt: '2026-11-01T00:00:00.000Z',
	homeProjectId: 'project-1',
	homeProjectName: 'Platform',
};

const draftWorkflow = {
	id: 'workflow-2',
	name: 'Old draft',
	active: false,
	isArchived: false,
	numberOfExecutions: 0,
	lastUpdatedAt: '2026-10-01T00:00:00.000Z',
};

const createDetail = (overrides: Partial<SecurityCenterRuleDetail> = {}) =>
	({
		ruleId: 'git-node',
		scope: 'workflow',
		title: 'Git node',
		description: 'The Git node can run commands on the host.',
		severity: 'high',
		state: 'actionRecommended',
		affectedWorkflowCount: 2,
		affectedWorkflows: [publishedWorkflow, draftWorkflow],
		scanFailed: false,
		fix: {
			description: 'Unpublishes the workflows and disables the Git node.',
			unpublishesWorkflows: true,
		},
		...overrides,
	}) satisfies SecurityCenterRuleDetail;

let rbacStore: ReturnType<typeof mockedStore<typeof useRBACStore>>;
let settingsStore: ReturnType<typeof mockedStore<typeof useSettingsStore>>;
let bannersStore: ReturnType<typeof mockedStore<typeof useBannersStore>>;
let renderComponent: ReturnType<typeof createComponentRenderer>;

describe('SecurityCenterRuleDetail', () => {
	beforeEach(() => {
		renderComponent = createComponentRenderer(SecurityCenterRuleDetailView, {
			pinia: createTestingPinia(),
			global: {
				stubs: {
					// Render the dialog inline so it is queryable without the portal.
					Dialog: { template: '<div role="dialog"><slot /></div>' },
					DialogHeader: { template: '<div><slot /></div>' },
					DialogTitle: { template: '<h2><slot /></h2>' },
					DialogFooter: { template: '<div><slot /></div>' },
				},
			},
		});
		mockedStore(useRootStore).restApiContext = { baseUrl: 'http://localhost', pushRef: '' };
		rbacStore = mockedStore(useRBACStore);
		settingsStore = mockedStore(useSettingsStore);
		bannersStore = mockedStore(useBannersStore);
		rbacStore.hasScope.mockReturnValue(true);
		vi.mocked(securityCenterApi.getSecurityRule).mockResolvedValue(createDetail());
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it('should show the header, the how to fix text and the affected workflows', async () => {
		renderComponent({ props: { ruleId: 'git-node' } });

		expect(await screen.findByText('Git node')).toBeInTheDocument();
		expect(securityCenterApi.getSecurityRule).toHaveBeenCalledWith(expect.anything(), 'git-node');
		expect(screen.getByTestId('security-rule-severity-tag')).toHaveTextContent('High');
		expect(screen.getByTestId('security-rule-state')).toHaveTextContent('Action recommended');
		expect(screen.getByTestId('migration-rule-how-to-fix')).toHaveTextContent(
			'Unpublishes the workflows and disables the Git node.',
		);

		const links = screen.getAllByTestId('security-rule-workflow-link');
		expect(links.map((link) => link.textContent?.trim())).toEqual(['Deploy script', 'Old draft']);
		expect(screen.getByText('Platform')).toBeInTheDocument();
		expect(screen.getByText('Never')).toBeInTheDocument();
	});

	const workflowNames = () =>
		screen.getAllByTestId('security-rule-workflow-link').map((link) => link.textContent?.trim());

	it('should filter the workflows by name with the search', async () => {
		renderComponent({ props: { ruleId: 'git-node' } });
		await screen.findByText('Deploy script');

		await userEvent.type(screen.getByTestId('security-rule-search'), 'DRAFT');

		await waitFor(() => expect(workflowNames()).toEqual(['Old draft']));
	});

	it('should show the current sort and sort by the picked option', async () => {
		renderComponent({ props: { ruleId: 'git-node' } });
		await screen.findByText('Deploy script');
		const sort = screen.getByTestId('security-rule-sort');
		expect(sort).toHaveTextContent('Sort by most runs');

		await userEvent.click(sort);
		await userEvent.click(await screen.findByRole('option', { name: 'Sort by fewest runs' }));

		await waitFor(() => expect(workflowNames()).toEqual(['Old draft', 'Deploy script']));
	});

	it('should still fix all workflows when a search hides some of them', async () => {
		renderComponent({ props: { ruleId: 'git-node' } });
		await screen.findByText('Deploy script');
		await userEvent.type(screen.getByTestId('security-rule-search'), 'draft');
		await waitFor(() => expect(workflowNames()).toEqual(['Old draft']));

		await userEvent.click(screen.getByTestId('security-rule-fix-button'));

		expect(await screen.findByTestId('fix-security-rule-modal-list')).toHaveTextContent(
			'Deploy script',
		);
	});

	it('should show a message instead of the table when no workflow matches the search', async () => {
		renderComponent({ props: { ruleId: 'git-node' } });
		await screen.findByText('Deploy script');

		await userEvent.type(screen.getByTestId('security-rule-search'), 'nothing like this');

		expect(await screen.findByTestId('security-rule-no-search-results')).toBeInTheDocument();
		expect(screen.queryByTestId('security-rule-workflows')).not.toBeInTheDocument();
	});

	it('should show a message instead of the table when no workflow is affected', async () => {
		vi.mocked(securityCenterApi.getSecurityRule).mockResolvedValue(
			createDetail({ affectedWorkflowCount: 0, affectedWorkflows: [] }),
		);
		renderComponent({ props: { ruleId: 'git-node' } });

		expect(await screen.findByTestId('security-rule-no-workflows')).toBeInTheDocument();
		expect(screen.queryByTestId('security-rule-workflows')).not.toBeInTheDocument();
		expect(screen.queryByTestId('security-rule-search')).not.toBeInTheDocument();
		// The fix can still resolve the item with no workflow to change.
		expect(screen.getByTestId('security-rule-fix-button')).toBeInTheDocument();
	});

	it('should explain that OVERRIDE_SOFT_EXCLUDE keeps the node, with no Fix', async () => {
		vi.mocked(securityCenterApi.getSecurityRule).mockResolvedValue(
			createDetail({ state: 'keptByOverride', fix: undefined }),
		);
		renderComponent({ props: { ruleId: 'git-node' } });

		expect(await screen.findByTestId('security-rule-kept-by-nodes-include')).toHaveTextContent(
			'OVERRIDE_SOFT_EXCLUDE',
		);
		expect(screen.getByTestId('security-rule-state')).toHaveTextContent(
			'Allowed by OVERRIDE_SOFT_EXCLUDE',
		);
		expect(screen.queryByTestId('security-rule-fix-button')).not.toBeInTheDocument();
	});

	it('should list no workflows for an instance rule', async () => {
		vi.mocked(securityCenterApi.getSecurityRule).mockResolvedValue(
			createDetail({ scope: 'instance', affectedWorkflowCount: 0, affectedWorkflows: [] }),
		);
		renderComponent({ props: { ruleId: 'git-node' } });

		expect(await screen.findByText('Git node')).toBeInTheDocument();
		expect(screen.queryByTestId('security-rule-no-workflows')).not.toBeInTheDocument();
		expect(screen.queryByTestId('security-rule-workflows')).not.toBeInTheDocument();
		expect(screen.queryByTestId('security-rule-search')).not.toBeInTheDocument();
		expect(screen.getByTestId('security-rule-fix-button')).toBeInTheDocument();
	});

	it('should show the rule texts and a retry that scans again when the rule has no result', async () => {
		vi.mocked(securityCenterApi.getSecurityRule)
			.mockResolvedValueOnce(
				createDetail({
					state: 'pending',
					scanFailed: true,
					affectedWorkflowCount: 0,
					affectedWorkflows: [],
					fix: undefined,
				}),
			)
			.mockResolvedValueOnce(createDetail());
		renderComponent({ props: { ruleId: 'git-node' } });

		expect(await screen.findByTestId('security-rule-scan-failed')).toBeInTheDocument();
		expect(screen.getByText('Git node')).toBeInTheDocument();
		expect(screen.getByText('The Git node can run commands on the host.')).toBeInTheDocument();
		expect(screen.queryByTestId('security-rule-workflows')).not.toBeInTheDocument();
		expect(screen.queryByTestId('security-rule-fix-button')).not.toBeInTheDocument();

		await userEvent.click(screen.getByTestId('security-rule-retry'));

		expect(await screen.findByText('Deploy script')).toBeInTheDocument();
		expect(securityCenterApi.refreshSecurityRules).toHaveBeenCalledTimes(1);
		expect(securityCenterApi.getSecurityRule).toHaveBeenCalledTimes(2);
	});

	it('should show an error with a retry instead of a toast when the rule does not load', async () => {
		vi.mocked(securityCenterApi.getSecurityRule)
			.mockRejectedValueOnce(new Error('Network error'))
			.mockResolvedValueOnce(createDetail());
		renderComponent({ props: { ruleId: 'git-node' } });

		expect(await screen.findByTestId('security-rule-load-failed')).toBeInTheDocument();
		expect(showError).not.toHaveBeenCalled();

		await userEvent.click(screen.getByTestId('security-rule-retry'));

		expect(await screen.findByText('Deploy script')).toBeInTheDocument();
	});

	it('should hide Fix when the rule has no fix', async () => {
		vi.mocked(securityCenterApi.getSecurityRule).mockResolvedValue(
			createDetail({ state: 'resolvedByOwner', fix: undefined, affectedWorkflows: [] }),
		);
		renderComponent({ props: { ruleId: 'git-node' } });

		expect(await screen.findByText('Resolved by owner')).toBeInTheDocument();
		expect(screen.queryByTestId('security-rule-fix-button')).not.toBeInTheDocument();
		expect(screen.queryByTestId('migration-rule-how-to-fix')).not.toBeInTheDocument();
	});

	it('should hide Fix when the user cannot manage the Security Center', async () => {
		rbacStore.hasScope.mockImplementation((scope) => scope === 'securityCenter:list');
		renderComponent({ props: { ruleId: 'git-node' } });

		expect(await screen.findByText('Git node')).toBeInTheDocument();
		expect(screen.queryByTestId('security-rule-fix-button')).not.toBeInTheDocument();
	});

	it('should list only the published workflows in the confirmation', async () => {
		renderComponent({ props: { ruleId: 'git-node' } });

		await userEvent.click(await screen.findByTestId('security-rule-fix-button'));

		const list = await screen.findByTestId('fix-security-rule-modal-list');
		expect(within(list).getByText('Deploy script')).toBeInTheDocument();
		expect(within(list).queryByText('Old draft')).not.toBeInTheDocument();
		expect(screen.getByTestId('fix-security-rule-modal-note')).toHaveTextContent(
			'Running executions of this workflow can fail.',
		);
		expect(securityCenterApi.fixSecurityRule).not.toHaveBeenCalled();
	});

	it('should list every affected workflow for a fix that does not unpublish', async () => {
		vi.mocked(securityCenterApi.getSecurityRule).mockResolvedValue(
			createDetail({ fix: { description: 'Pretends to migrate.', unpublishesWorkflows: false } }),
		);
		renderComponent({ props: { ruleId: 'mock-migration' } });

		await userEvent.click(await screen.findByTestId('security-rule-fix-button'));

		const list = await screen.findByTestId('fix-security-rule-modal-list');
		expect(within(list).getByText('Deploy script')).toBeInTheDocument();
		expect(within(list).getByText('Old draft')).toBeInTheDocument();
		expect(screen.getByTestId('fix-security-rule-modal-note')).toHaveTextContent(
			'Fix changes 2 workflows.',
		);
	});

	it('should run the fix, then reload the rule and the banners', async () => {
		vi.mocked(securityCenterApi.fixSecurityRule).mockResolvedValue({
			fixed: true,
			fixedWorkflowIds: ['workflow-1'],
			failedWorkflowIds: [],
		});
		renderComponent({ props: { ruleId: 'git-node' } });

		await userEvent.click(await screen.findByTestId('security-rule-fix-button'));
		vi.mocked(securityCenterApi.getSecurityRule).mockResolvedValue(
			createDetail({ state: 'resolvedByOwner', fix: undefined }),
		);
		await userEvent.click(await screen.findByTestId('fix-security-rule-modal-confirm-button'));

		await waitFor(() => expect(screen.getByText('Resolved by owner')).toBeInTheDocument());
		expect(securityCenterApi.fixSecurityRule).toHaveBeenCalledWith(expect.anything(), 'git-node');
		expect(securityCenterApi.getSecurityRule).toHaveBeenCalledTimes(2);
		expect(settingsStore.getModuleSettings).toHaveBeenCalled();
		expect(bannersStore.loadSecurityRuleBanners).toHaveBeenCalled();
		expect(showMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
		expect(screen.queryByTestId('fix-security-rule-modal')).not.toBeInTheDocument();
		expect(screen.queryByTestId('security-rule-fix-button')).not.toBeInTheDocument();
	});

	it('should show an error with the failed count when an unpublish fails', async () => {
		vi.mocked(securityCenterApi.fixSecurityRule).mockResolvedValue({
			fixed: false,
			fixedWorkflowIds: [],
			failedWorkflowIds: ['workflow-1'],
		});
		renderComponent({ props: { ruleId: 'git-node' } });

		await userEvent.click(await screen.findByTestId('security-rule-fix-button'));
		await userEvent.click(await screen.findByTestId('fix-security-rule-modal-confirm-button'));

		await waitFor(() =>
			expect(showMessage).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'error', title: 'Could not unpublish 1 workflow' }),
			),
		);
		// The rule still needs action, so Fix stays.
		expect(await screen.findByTestId('security-rule-fix-button')).toBeInTheDocument();
	});
});
