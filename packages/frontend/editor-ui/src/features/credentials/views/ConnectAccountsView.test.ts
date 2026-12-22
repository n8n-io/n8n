import { createTestingPinia } from '@pinia/testing';
import { screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type { ICredentialType } from 'n8n-workflow';

import { createTestNode, createTestWorkflow, mockNodeTypeDescription } from '@/__tests__/mocks';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { getWorkflow } from '@/app/api/workflows';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';

import ConnectAccountsView from './ConnectAccountsView.vue';

const { createAndAuthorize, cancelAuthorize, credentialTypeRestriction, query } = vi.hoisted(
	() => ({
		query: {} as Record<string, string>,
		createAndAuthorize: vi.fn(),
		cancelAuthorize: vi.fn(),
		credentialTypeRestriction: vi.fn(),
	}),
);

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useRoute: () => ({ params: { workflowId: 'wf-1' }, query }),
}));
vi.mock('@/app/api/workflows', async (importOriginal) => ({
	...(await importOriginal<object>()),
	getWorkflow: vi.fn(),
}));
vi.mock('@/features/credentials/composables/useCredentialOAuth', () => ({
	useCredentialOAuth: () => ({
		canOAuthCredentialQuickConnect: (type: string) => type === 'slackOAuth2Api',
		isOAuthCredentialType: () => false,
		isGoogleOAuthType: () => false,
		createAndAuthorize,
		cancelAuthorize,
	}),
}));
vi.mock('@n8n/frontend-module-type-availability-policies', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useTypeAvailability: () => ({ credentialTypeRestriction }),
}));
vi.mock('@/features/setupPanel/setupPanel.utils', () => ({
	getNodeCredentialTypes: (_provider: unknown, { name }: { name: string }) =>
		name.startsWith('Slack') ? ['slackOAuth2Api'] : ['telegramApi'],
	getNodeParametersIssues: () => ({}),
}));

const displayNames: Record<string, string> = {
	slackOAuth2Api: 'Slack OAuth2 API',
	telegramApi: 'Telegram API',
};

const renderComponent = createComponentRenderer(ConnectAccountsView);

describe('ConnectAccountsView', () => {
	let credentialsStore: ReturnType<typeof mockedStore<typeof useCredentialsStore>>;

	beforeEach(() => {
		delete query.user;
		cancelAuthorize.mockReset();
		createAndAuthorize.mockReset();
		credentialTypeRestriction.mockReset().mockReturnValue(null);

		createTestingPinia();
		const nodeTypesStore = mockedStore(useNodeTypesStore);
		nodeTypesStore.allNodeTypes = [mockNodeTypeDescription()];
		nodeTypesStore.loadNodeTypesIfNotLoaded.mockResolvedValue(undefined);
		const workflow = createTestWorkflow({
			id: 'wf-1',
			name: 'Daily agenda',
			nodes: [createTestNode({ name: 'Slack' }), createTestNode({ name: 'Telegram' })],
		});
		const workflowsListStore = mockedStore(useWorkflowsListStore);
		workflowsListStore.fetchWorkflow.mockResolvedValue(workflow);
		workflowsListStore.getWorkflowById = vi.fn().mockReturnValue(workflow);
		credentialsStore = mockedStore(useCredentialsStore);
		credentialsStore.fetchCredentialTypes.mockResolvedValue(undefined);
		credentialsStore.fetchUsableCredentials.mockResolvedValue([]);
		credentialsStore.getUsableCredentialsForScope = vi.fn().mockReturnValue({});
		credentialsStore.getCredentialTypeByName = vi.fn(
			(type: string) => ({ name: type, displayName: displayNames[type] }) as ICredentialType,
		);
	});

	it('shows an error when the credentials cannot load, and lists the accounts after a retry', async () => {
		credentialsStore.fetchUsableCredentials.mockRejectedValue(new Error('boom'));
		renderComponent();

		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load this workflow");

		credentialsStore.fetchUsableCredentials.mockResolvedValue([]);
		await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

		expect(await screen.findAllByRole('listitem')).toHaveLength(2);
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
	});

	it('lists a restricted account last, without a way to connect it', async () => {
		credentialTypeRestriction.mockImplementation((name: string) =>
			name === 'slackOAuth2Api' ? { name, available: false, scope: 'instance' } : null,
		);
		renderComponent();

		const [first, last] = await screen.findAllByRole('listitem');

		expect(first).toHaveTextContent('Telegram');
		expect(within(first).getByRole('button', { name: 'Enter details' })).toBeEnabled();
		expect(last).toHaveTextContent('Slack');
		expect(within(last).queryByRole('button')).not.toBeInTheDocument();
		expect(within(last).getByTestId('node-restricted-icon')).toBeInTheDocument();
	});

	it('explains why the other accounts wait while a sign-in is open', async () => {
		let finishSignIn = (_credential: null) => {};
		createAndAuthorize.mockReturnValue(
			new Promise<null>((resolve) => {
				finishSignIn = resolve;
			}),
		);
		renderComponent();
		await userEvent.click(await screen.findByRole('button', { name: /Connect$/ }));

		const other = screen.getByRole('button', { name: 'Enter details' });
		expect(other).toHaveAttribute('aria-disabled', 'true');
		expect(other).toHaveAccessibleDescription(
			'Finish signing in to Slack in the other window. If you closed it, select the Slack button again.',
		);

		finishSignIn(null);
		await vi.waitFor(() => expect(other).not.toHaveAttribute('aria-disabled', 'true'));
		expect(screen.queryByRole('status')).not.toBeInTheDocument();
	});

	it('opens the sign-in window again, or cancels it, while it waits', async () => {
		const reopen = vi.fn();
		createAndAuthorize.mockImplementation(async (_type, _nodeType, { onAuthorizationStarted }) => {
			onAuthorizationStarted(reopen);
			return await new Promise(() => {});
		});
		renderComponent();
		const button = await screen.findByRole('button', { name: /Connect$/ });

		await userEvent.click(button);
		await userEvent.click(button);

		expect(reopen).toHaveBeenCalledTimes(1);
		expect(createAndAuthorize).toHaveBeenCalledTimes(1);

		await userEvent.click(screen.getByRole('button', { name: 'Cancel sign-in' }));
		expect(cancelAuthorize).toHaveBeenCalled();
	});

	it('does not load the workflow for a different user', async () => {
		query.user = 'someone-else';
		renderComponent();

		expect(await screen.findByTestId('connect-accounts-wrong-user')).toBeInTheDocument();
		expect(screen.queryAllByRole('listitem')).toHaveLength(0);
		expect(mockedStore(useWorkflowsListStore).getWorkflowById).not.toHaveBeenCalled();
	});

	it('replaces a deleted account, and keeps an account of someone else', async () => {
		const myAccount = { id: 'c-mine', name: 'My Slack', type: 'slackOAuth2Api' };
		const slackNode = (name: string, id: string) =>
			createTestNode({ name, credentials: { slackOAuth2Api: { id, name: id } } });
		const workflow = {
			...createTestWorkflow({
				id: 'wf-1',
				nodes: [slackNode('Slack summary', 'c-deleted'), slackNode('Slack alerts', 'c-colleague')],
			}),
			// The server does not list a deleted credential.
			usedCredentials: [
				{
					id: 'c-colleague',
					name: 'c-colleague',
					credentialType: 'slackOAuth2Api',
					currentUserCanUse: false,
				},
			],
		};
		mockedStore(useWorkflowsListStore).fetchWorkflow.mockResolvedValue(workflow);
		vi.mocked(getWorkflow).mockResolvedValue({ ...workflow, checksum: 'sum-1' } as never);
		credentialsStore.getCredentialById = vi.fn().mockReturnValue(myAccount);
		createAndAuthorize.mockResolvedValue(myAccount);
		const { updateWorkflow } = mockedStore(useWorkflowsStore);
		renderComponent();

		const row = await screen.findByRole('listitem');
		expect(row).toHaveTextContent('Used by Slack summary');
		expect(row).toHaveTextContent('Slack alerts uses "c-colleague", which isn\'t shared with you.');
		await userEvent.click(within(row).getByRole('button', { name: /Connect$/ }));

		await vi.waitFor(() => expect(updateWorkflow).toHaveBeenCalledTimes(1));
		const { nodes = [] } = updateWorkflow.mock.calls[0][1];
		expect(nodes.map(({ credentials }) => credentials?.slackOAuth2Api.id)).toEqual([
			'c-mine',
			'c-colleague',
		]);
	});

	it('does not ask for an account that a node does not require', async () => {
		mockedStore(useNodeTypesStore).getNodeType = vi.fn().mockReturnValue({
			credentials: [{ name: 'telegramApi', required: false }, { name: 'slackOAuth2Api' }],
		});
		renderComponent();

		expect(await screen.findAllByRole('listitem')).toHaveLength(1);
		expect(screen.getByRole('listitem')).toHaveTextContent('Slack');
	});

	it('uses the form for an HTTP Request node, which one-click accounts block', async () => {
		mockedStore(useWorkflowsListStore).fetchWorkflow.mockResolvedValue(
			createTestWorkflow({
				id: 'wf-1',
				nodes: [createTestNode({ name: 'Slack API call', type: 'n8n-nodes-base.httpRequest' })],
			}),
		);
		const { openNewCredential } = mockedStore(useUIStore);
		renderComponent();

		await userEvent.click(await screen.findByRole('button', { name: 'Enter details' }));

		expect(openNewCredential).toHaveBeenCalled();
		expect(createAndAuthorize).not.toHaveBeenCalled();
	});

	it('reads the accounts again when the form closes', async () => {
		const uiStore = mockedStore(useUIStore);
		uiStore.modalsById = { editCredential: { open: true } };
		renderComponent();
		await screen.findAllByRole('listitem');
		credentialsStore.fetchUsableCredentials.mockClear();

		uiStore.modalsById = { editCredential: { open: false } };

		await vi.waitFor(() => expect(credentialsStore.fetchUsableCredentials).toHaveBeenCalled());
	});

	it('attaches a new account only to the nodes that need one', async () => {
		const teamAccount = { id: 'c-team', name: 'Team Slack', type: 'slackOAuth2Api' };
		const myAccount = { id: 'c-mine', name: 'My Slack', type: 'slackOAuth2Api' };
		const workflow = createTestWorkflow({
			id: 'wf-1',
			versionId: 'v1',
			nodes: [
				createTestNode({ name: 'Slack' }),
				createTestNode({
					name: 'Slack alerts',
					credentials: { slackOAuth2Api: { id: 'c-team', name: 'Team Slack' } },
				}),
			],
		});
		mockedStore(useWorkflowsListStore).fetchWorkflow.mockResolvedValue(workflow);
		vi.mocked(getWorkflow).mockResolvedValue({ ...workflow, checksum: 'sum-1' } as never);
		credentialsStore.getUsableCredentialsForScope = vi
			.fn()
			.mockReturnValue({ 'c-team': teamAccount });
		credentialsStore.getCredentialById = vi.fn().mockReturnValue(myAccount);
		createAndAuthorize.mockResolvedValue(myAccount);
		const { updateWorkflow } = mockedStore(useWorkflowsStore);
		renderComponent();

		await userEvent.click(await screen.findByRole('button', { name: /Connect$/ }));

		await vi.waitFor(() => expect(updateWorkflow).toHaveBeenCalledTimes(1));
		expect(updateWorkflow).toHaveBeenCalledWith('wf-1', {
			nodes: [
				expect.objectContaining({
					name: 'Slack',
					credentials: { slackOAuth2Api: { id: 'c-mine', name: 'My Slack' } },
				}),
				expect.objectContaining({
					name: 'Slack alerts',
					credentials: { slackOAuth2Api: { id: 'c-team', name: 'Team Slack' } },
				}),
			],
			versionId: 'v1',
			expectedChecksum: 'sum-1',
		});
	});

	it('does not show an account as connected when its test failed, and reopens its details', async () => {
		mockedStore(useWorkflowsListStore).fetchWorkflow.mockResolvedValue(
			createTestWorkflow({
				id: 'wf-1',
				nodes: [
					createTestNode({
						name: 'Telegram',
						credentials: { telegramApi: { id: 'c-bot', name: 'Bot' } },
					}),
				],
			}),
		);
		credentialsStore.getUsableCredentialsForScope = vi
			.fn()
			.mockReturnValue({ 'c-bot': { id: 'c-bot', name: 'Bot', type: 'telegramApi' } });
		credentialsStore.credentialTestResults = new Map([['c-bot', 'error']]);
		const { openExistingCredential } = mockedStore(useUIStore);
		renderComponent();

		await userEvent.click(await screen.findByRole('button', { name: 'Check details' }));

		expect(openExistingCredential).toHaveBeenCalledWith('c-bot', expect.anything());
		expect(screen.queryByText('Connected')).not.toBeInTheDocument();

		credentialsStore.credentialTestResults = new Map([['c-bot', 'success']]);
		expect(await screen.findByText('Connected')).toBeInTheDocument();
	});
});
