import { createTestingPinia } from '@pinia/testing';
import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type { SecurityCenterOverview, SecurityCenterRuleSummary } from '@n8n/api-types';
import * as securityCenterApi from '@n8n/rest-api-client/api/security-center';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { useBannersStore } from '@/features/shared/banners/banners.store';
import SecurityCenter from './SecurityCenter.vue';

vi.mock('@n8n/rest-api-client/api/security-center', () => ({
	getSecurityRules: vi.fn(),
	refreshSecurityRules: vi.fn(),
	exportSecurityRules: vi.fn(),
}));

const { showError, saveAs } = vi.hoisted(() => ({ showError: vi.fn(), saveAs: vi.fn() }));

vi.mock('file-saver', () => ({ saveAs }));

vi.mock('@n8n/composables/useToast', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useToast: () => ({ showError, showMessage: vi.fn() }),
}));

const gitRule: SecurityCenterRuleSummary = {
	ruleId: 'git-node',
	scope: 'workflow',
	title: 'Git node',
	description: 'The Git node can run commands on the host.',
	severity: 'high',
	state: 'actionRecommended',
	affectedWorkflowCount: 3,
};

const sshRule: SecurityCenterRuleSummary = {
	ruleId: 'ssh-node',
	scope: 'workflow',
	title: 'SSH node',
	description: 'The SSH node can reach other hosts.',
	severity: 'medium',
	state: 'resolvedByOwner',
	affectedWorkflowCount: 0,
};

const instanceRule: SecurityCenterRuleSummary = {
	ruleId: 'instance-setting',
	scope: 'instance',
	title: 'Instance setting',
	description: 'A setting of the instance is not safe.',
	severity: 'critical',
	state: 'actionRecommended',
	affectedWorkflowCount: 0,
};

const overview = (overrides: Partial<SecurityCenterOverview> = {}): SecurityCenterOverview => ({
	rules: [gitRule, sshRule, instanceRule],
	lastScannedAt: new Date().toISOString(),
	...overrides,
});

const renderComponent = createComponentRenderer(SecurityCenter, {
	pinia: createTestingPinia(),
});

let rbacStore: ReturnType<typeof mockedStore<typeof useRBACStore>>;

describe('SecurityCenter', () => {
	beforeEach(() => {
		mockedStore(useRootStore).restApiContext = { baseUrl: 'http://localhost', pushRef: '' };
		rbacStore = mockedStore(useRBACStore);
		rbacStore.hasScope.mockReturnValue(true);
		vi.mocked(securityCenterApi.getSecurityRules).mockResolvedValue(overview());
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it('should show one row for each workflow rule with its severity, state and count', async () => {
		renderComponent();

		const gitRow = await screen.findByTestId('security-center-rule-git-node');
		expect(within(gitRow).getByText('Git node')).toBeInTheDocument();
		expect(within(gitRow).getByTestId('security-rule-severity-tag')).toHaveTextContent('High');
		// An item that needs action shows no state line.
		expect(within(gitRow).queryByTestId('security-center-rule-state')).not.toBeInTheDocument();
		expect(within(gitRow).getByTestId('security-center-rule-count')).toHaveTextContent(
			'3 workflows',
		);

		const sshRow = screen.getByTestId('security-center-rule-ssh-node');
		expect(within(sshRow).getByTestId('security-rule-severity-tag')).toHaveTextContent('Medium');
		expect(within(sshRow).getByTestId('security-center-rule-state')).toHaveTextContent(
			'Resolved by owner',
		);
		expect(screen.queryByTestId('security-center-rule-instance-setting')).not.toBeInTheDocument();
	});

	it('should split the rules into a workflow tab and an instance tab with counts', async () => {
		renderComponent();
		await screen.findByTestId('security-center-rule-git-node');

		// Each tab counts the items that need action.
		expect(screen.getByRole('tab', { name: /Workflow issues/ })).toHaveTextContent('1');
		await userEvent.click(screen.getByRole('tab', { name: /Instance issues/ }));

		const instanceRow = await screen.findByTestId('security-center-rule-instance-setting');
		// An instance rule has no workflow count.
		expect(within(instanceRow).getByTestId('security-center-rule-count')).not.toHaveTextContent(
			'workflow',
		);
		expect(screen.queryByTestId('security-center-rule-git-node')).not.toBeInTheDocument();
	});

	it('should show the state of an item that OVERRIDE_SOFT_EXCLUDE keeps, and not count it', async () => {
		vi.mocked(securityCenterApi.getSecurityRules).mockResolvedValue(
			overview({ rules: [{ ...gitRule, state: 'keptByOverride' }] }),
		);
		renderComponent();

		const gitRow = await screen.findByTestId('security-center-rule-git-node');
		expect(within(gitRow).getByTestId('security-center-rule-state')).toHaveTextContent(
			'Allowed by OVERRIDE_SOFT_EXCLUDE',
		);
		expect(screen.getByRole('tab', { name: /Workflow issues/ })).not.toHaveTextContent(/\d/);
	});

	it('should open the instance tab when only instance rules are listed', async () => {
		vi.mocked(securityCenterApi.getSecurityRules).mockResolvedValue(
			overview({ rules: [instanceRule] }),
		);
		renderComponent();

		expect(await screen.findByTestId('security-center-rule-instance-setting')).toBeInTheDocument();
	});

	it('should show a happy empty state with an icon for a tab without rules', async () => {
		vi.mocked(securityCenterApi.getSecurityRules).mockResolvedValue(overview({ rules: [gitRule] }));
		renderComponent();
		await screen.findByTestId('security-center-rule-git-node');

		await userEvent.click(screen.getByRole('tab', { name: /Instance issues/ }));

		const empty = await screen.findByTestId('security-center-empty-instance');
		expect(empty).toHaveTextContent('No instance issues found');
		expect(empty).toHaveTextContent('Your instance passes every security check.');
		expect(empty.querySelector('svg')).toBeInTheDocument();
	});

	it('should show when the rules were last scanned', async () => {
		renderComponent();

		expect(await screen.findByTestId('security-center-last-updated')).toHaveTextContent(
			/Last updated/,
		);
	});

	it('should say so when the rules were never scanned', async () => {
		vi.mocked(securityCenterApi.getSecurityRules).mockResolvedValue(
			overview({ lastScannedAt: undefined }),
		);
		renderComponent();

		expect(await screen.findByTestId('security-center-last-updated')).toHaveTextContent(
			'Never updated',
		);
	});

	it('should refresh the rules and then reload the banners', async () => {
		const settingsStore = mockedStore(useSettingsStore);
		const bannersStore = mockedStore(useBannersStore);
		vi.mocked(securityCenterApi.refreshSecurityRules).mockResolvedValue(
			overview({ rules: [sshRule] }),
		);
		renderComponent();
		await screen.findByTestId('security-center-rule-git-node');

		await userEvent.click(screen.getByTestId('security-center-refresh'));

		await waitFor(() =>
			expect(screen.queryByTestId('security-center-rule-git-node')).not.toBeInTheDocument(),
		);
		expect(screen.getByTestId('security-center-rule-ssh-node')).toBeInTheDocument();
		expect(settingsStore.getModuleSettings).toHaveBeenCalled();
		expect(bannersStore.loadSecurityRuleBanners).toHaveBeenCalled();
	});

	it('should hide Refresh from a user who cannot manage the Security Center', async () => {
		rbacStore.hasScope.mockImplementation((scope) => scope === 'securityCenter:list');
		renderComponent();
		await screen.findByTestId('security-center-rule-git-node');

		expect(screen.queryByTestId('security-center-refresh')).not.toBeInTheDocument();
		expect(screen.getByTestId('security-center-export')).toBeInTheDocument();
	});

	it('should download the file that the server names', async () => {
		const blob = new Blob(['csv']);
		vi.mocked(securityCenterApi.exportSecurityRules).mockResolvedValue({
			blob,
			filename: 'security-center-2026-12-09.csv',
		});
		renderComponent();
		await screen.findByTestId('security-center-rule-git-node');

		await userEvent.click(screen.getByTestId('security-center-export'));

		await waitFor(() =>
			expect(saveAs).toHaveBeenCalledWith(blob, 'security-center-2026-12-09.csv'),
		);
	});

	it('should show an error when the export fails', async () => {
		const error = new Error('Export failed');
		vi.mocked(securityCenterApi.exportSecurityRules).mockRejectedValue(error);
		renderComponent();
		await screen.findByTestId('security-center-rule-git-node');

		await userEvent.click(screen.getByTestId('security-center-export'));

		await waitFor(() =>
			expect(showError).toHaveBeenCalledWith(error, 'Could not export the Security Center'),
		);
	});

	it('should link the header to the security docs', async () => {
		renderComponent();

		const docsLink = await screen.findByRole('link', { name: /documentation/i });
		expect(docsLink).toHaveAttribute(
			'href',
			'https://docs.n8n.io/deploy/host-n8n/configure-n8n/security',
		);
	});

	it('should show an error with a retry instead of the empty state when the rules do not load', async () => {
		vi.mocked(securityCenterApi.getSecurityRules)
			.mockRejectedValueOnce(new Error('Request failed'))
			.mockResolvedValueOnce(overview());
		renderComponent();

		expect(await screen.findByTestId('security-center-load-failed')).toBeInTheDocument();
		expect(screen.queryByTestId('security-center-empty-workflow')).not.toBeInTheDocument();
		expect(showError).not.toHaveBeenCalled();

		await userEvent.click(screen.getByTestId('security-center-retry'));

		expect(await screen.findByTestId('security-center-rule-git-node')).toBeInTheDocument();
	});

	it('should keep the rules and show a toast when a refresh fails', async () => {
		const error = new Error('Request failed');
		vi.mocked(securityCenterApi.refreshSecurityRules).mockRejectedValue(error);
		renderComponent();
		await screen.findByTestId('security-center-rule-git-node');

		await userEvent.click(screen.getByTestId('security-center-refresh'));

		await vi.waitFor(() => expect(showError).toHaveBeenCalledWith(error, expect.any(String)));
		expect(screen.getByTestId('security-center-rule-git-node')).toBeInTheDocument();
		expect(screen.queryByTestId('security-center-load-failed')).not.toBeInTheDocument();
	});
});
