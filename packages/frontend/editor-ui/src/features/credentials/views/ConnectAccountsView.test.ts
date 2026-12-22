import { createTestingPinia } from '@pinia/testing';
import { screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type { ICredentialType } from 'n8n-workflow';

import { createTestNode, createTestWorkflow, mockNodeTypeDescription } from '@/__tests__/mocks';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';

import ConnectAccountsView from './ConnectAccountsView.vue';

const { createAndAuthorize, credentialTypeRestriction } = vi.hoisted(() => ({
	createAndAuthorize: vi.fn(),
	credentialTypeRestriction: vi.fn(),
}));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useRoute: () => ({ params: { workflowId: 'wf-1' }, query: {} }),
}));
vi.mock('@/features/credentials/composables/useCredentialOAuth', () => ({
	useCredentialOAuth: () => ({
		canOAuthCredentialQuickConnect: (type: string) => type === 'slackOAuth2Api',
		isOAuthCredentialType: () => false,
		isGoogleOAuthType: () => false,
		createAndAuthorize,
		cancelAuthorize: vi.fn(),
	}),
}));
vi.mock('@n8n/frontend-module-type-availability-policies', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useTypeAvailability: () => ({ credentialTypeRestriction }),
}));
vi.mock('@/features/setupPanel/setupPanel.utils', () => ({
	getNodeCredentialTypes: (_provider: unknown, { name }: { name: string }) =>
		name === 'Slack' ? ['slackOAuth2Api'] : ['telegramApi'],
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
			'Finish signing in to Slack in the other window to continue.',
		);

		finishSignIn(null);
		await vi.waitFor(() => expect(other).not.toHaveAttribute('aria-disabled', 'true'));
		expect(screen.queryByRole('status')).not.toBeInTheDocument();
	});
});
