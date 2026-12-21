import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore, waitAllPromises } from '@/__tests__/utils';
import { useConsentStore } from '@/app/stores/consent.store';
import type { IUser } from '@n8n/rest-api-client/api/users';
import { useUsersStore } from '@n8n/stores/users.store';
import OAuthConsentView from '@/app/views/OAuthConsentView.vue';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { within } from '@testing-library/vue';
import { nextTick } from 'vue';
// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
import type { ConsentDetailsPicker } from '@n8n/rest-api-client/api/consent';
// EOF Experiment cleanup

vi.mock('@n8n/rest-api-client/api/consent');

// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
const trial = vi.hoisted(() => ({ shouldShowConsentPrompt: false, trackPrompt: vi.fn() }));
vi.mock('@/experiments/surfaceMcpToTrialUsers/stores/mcpTrial.store', () => ({
	useMcpTrialStore: () => trial,
}));
// EOF Experiment cleanup

const mockShowError = vi.fn();
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: mockShowError, showMessage: vi.fn() }),
}));

/** The /authorize redirect puts the pending request's flow id in the page URL. */
const FLOW_ID = 'ktest00-0123456789abcdef01234567';

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRoute: () => ({ query: { flow: FLOW_ID } }),
}));

const renderComponent = createComponentRenderer(OAuthConsentView);

let locationHrefSpy: ReturnType<typeof vi.spyOn>;

describe('OAuthConsentView', () => {
	let consentStore: ReturnType<typeof mockedStore<typeof useConsentStore>>;

	beforeEach(() => {
		mockShowError.mockReset();
		createTestingPinia({ stubActions: false });
		consentStore = mockedStore(useConsentStore);

		const details = {
			clientName: 'Test MCP Client',
			clientId: 'test-client-id',
			redirectUri: 'https://legitimate-client.com/callback',
			scopes: [],
		};
		consentStore.consentDetails = details;
		consentStore.fetchConsentDetails.mockImplementation(async () => {
			consentStore.consentDetails = details;
			return details;
		});
		consentStore.isLoading = false;
		consentStore.error = null;

		locationHrefSpy = vi.spyOn(window, 'location', 'get').mockReturnValue({
			...window.location,
			href: '',
		} as Location);

		Object.defineProperty(window, 'location', {
			writable: true,
			value: { href: '' },
		});
	});

	afterEach(() => {
		locationHrefSpy?.mockRestore();
	});

	// The URL is the only place the flow id comes from, so the screen has to read
	// and show the request the /authorize redirect named.
	it('should load the flow named in the URL', async () => {
		renderComponent();
		await waitAllPromises();

		expect(consentStore.fetchConsentDetails).toHaveBeenCalledWith(FLOW_ID);
	});

	it('should show the workflow name and hide the permission list when a resource is named', async () => {
		consentStore.consentDetails = {
			clientName: 'Test MCP Client',
			clientId: 'test-client-id',
			resourceName: 'My Workflow',
			scopes: [],
		};
		consentStore.fetchConsentDetails.mockResolvedValue(consentStore.consentDetails);

		const { getByText, queryByText } = renderComponent();
		await waitAllPromises();

		expect(getByText('Test MCP Client requests access to workflow My Workflow')).toBeVisible();
		expect(queryByText('Get a list of your workflows')).toBeNull();
	});

	it('should show a neutral heading and the scope picker when a named resource advertises scopes', async () => {
		consentStore.consentDetails = {
			clientName: 'Test MCP Client',
			clientId: 'test-client-id',
			resourceName: 'n8n public API',
			scopes: ['workflow:list', 'workflow:create'],
		};
		consentStore.fetchConsentDetails.mockResolvedValue(consentStore.consentDetails);

		const { getByText, getByTestId, queryByText } = renderComponent();
		await waitAllPromises();

		expect(getByText('Test MCP Client requests access to n8n public API')).toBeVisible();
		expect(getByText(/Choose what Test MCP Client is allowed to do/)).toBeVisible();
		expect(getByTestId('consent-scopes')).toBeVisible();
		expect(queryByText(/access this workflow on your behalf/)).toBeNull();
	});

	it('should show the generic heading and permission list when no resource is named', async () => {
		consentStore.fetchConsentDetails.mockResolvedValue(consentStore.consentDetails!);

		const { getByText } = renderComponent();
		await waitAllPromises();

		expect(getByText('Test MCP Client wants access to your n8n instance')).toBeVisible();
		expect(getByText('Get a list of your workflows')).toBeVisible();
	});

	it('should show the dedicated error and a Close action when the resource is unavailable', async () => {
		consentStore.error = 'Authorization target is no longer available';
		consentStore.errorCode = 'resource_unavailable';
		consentStore.fetchConsentDetails.mockResolvedValue(consentStore.consentDetails!);

		const { getByTestId, queryByTestId } = renderComponent();
		await waitAllPromises();

		expect(getByTestId('consent-error-notice')).toHaveTextContent(
			'This authorization can no longer be completed because the target is no longer available.',
		);
		// No grant controls on a rejected request — only a way out.
		expect(queryByTestId('consent-deny-button')).toBeNull();
		expect(queryByTestId('consent-allow-button')).toBeNull();
		expect(getByTestId('consent-close-button')).toBeVisible();
	});

	it('should redirect to home page when Close is clicked on the error screen', async () => {
		consentStore.error = 'Authorization target is no longer available';
		consentStore.errorCode = 'resource_unavailable';
		consentStore.fetchConsentDetails.mockResolvedValue(consentStore.consentDetails!);

		const { getByTestId } = renderComponent();
		await waitAllPromises();

		await userEvent.click(getByTestId('consent-close-button'));
		await waitAllPromises();

		expect(consentStore.approveConsent).not.toHaveBeenCalled();
		expect(window.location.href).toBe(window.BASE_PATH ?? '/');
	});

	it('should not render the instance consent layout when the resource is unavailable', async () => {
		consentStore.error = 'Authorization target is no longer available';
		consentStore.errorCode = 'resource_unavailable';
		consentStore.fetchConsentDetails.mockResolvedValue(consentStore.consentDetails!);

		const { queryByText } = renderComponent();
		await waitAllPromises();

		// A rejected request must not present the broad instance permission grant.
		expect(queryByText('Test MCP Client wants access to your n8n instance')).toBeNull();
		expect(queryByText('Get a list of your workflows')).toBeNull();
	});

	it('should redirect immediately without showing the picker or a success message when the server auto-approves', async () => {
		// The visitor never clicked anything here — a "success" message would be
		// confusing for something they didn't consciously trigger, so this must render
		// the same blank state as the initial fetch, not the manual-approve success screen.
		const redirectUrl = 'https://legitimate-client.com/callback?code=reused';
		consentStore.fetchConsentDetails.mockResolvedValue({
			autoApproved: true,
			redirectUrl,
		} as never);

		const { queryByTestId, getByTestId } = renderComponent();
		await waitAllPromises();

		expect(consentStore.approveConsent).not.toHaveBeenCalled();
		expect(queryByTestId('consent-allow-button')).toBeNull();
		expect(queryByTestId('consent-deny-button')).toBeNull();
		expect(queryByTestId('consent-success-screen')).toBeNull();
		expect(getByTestId('consent-loading')).toBeVisible();
		expect(window.location.href).toBe(redirectUrl);
	});

	it('should not flash the generic instance-wide picker while the details fetch is pending', async () => {
		// Before the fetch resolves, `consentDetails` is still null (its initial state,
		// and its value on a fetch error too), so the template must not fall through to
		// the generic/default-resource copy — that's not known to be correct yet.
		consentStore.consentDetails = null;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		let resolveFetch!: (value: any) => void;
		consentStore.fetchConsentDetails.mockImplementation(
			async () =>
				// eslint-disable-next-line @typescript-eslint/no-explicit-any
				await new Promise<any>((resolve) => {
					resolveFetch = resolve;
				}),
		);

		const { queryByTestId, getByTestId, queryByText } = renderComponent();
		await nextTick();

		expect(queryByTestId('consent-content')).toBeNull();
		expect(queryByText('Test MCP Client wants access to your n8n instance')).toBeNull();
		expect(getByTestId('consent-loading')).toBeVisible();

		// The real store assigns `consentDetails` as part of resolving the fetch;
		// mirror that so the template's store-bound `clientDetails` picks it up too.
		const resolvedDetails = {
			clientName: 'Test MCP Client',
			clientId: 'test-client-id',
			scopes: [],
		};
		consentStore.consentDetails = resolvedDetails;
		resolveFetch(resolvedDetails);
		await waitAllPromises();

		expect(queryByTestId('consent-loading')).toBeNull();
		expect(getByTestId('consent-content')).toBeVisible();
	});

	it('should redirect to home page when deny is clicked', async () => {
		consentStore.approveConsent.mockResolvedValue({
			status: 'denied',
			redirectUrl: 'https://malicious-site.com',
		});

		const { getByTestId } = renderComponent();
		await waitAllPromises();

		const denyButton = getByTestId('consent-deny-button');
		await userEvent.click(denyButton);
		await waitAllPromises();

		expect(consentStore.approveConsent).toHaveBeenCalledWith(FLOW_ID, false);
		expect(window.location.href).toBe(window.BASE_PATH ?? '/');
	});

	it('should redirect to client redirect URL when allow is clicked', async () => {
		const redirectUrl = 'https://legitimate-client.com/callback?code=abc';
		consentStore.approveConsent.mockResolvedValue({
			status: 'approved',
			redirectUrl,
		});

		const { getByTestId, getByLabelText } = renderComponent();
		await waitAllPromises();

		await userEvent.click(getByLabelText('I recognize and trust this URL'));

		const allowButton = getByTestId('consent-allow-button');
		await userEvent.click(allowButton);
		await waitAllPromises();

		expect(consentStore.approveConsent).toHaveBeenCalledWith(FLOW_ID, true, undefined);
		expect(window.location.href).toBe(redirectUrl);
	});

	it('should disable the allow button until the redirect URL is acknowledged', async () => {
		const { getByTestId, getByLabelText } = renderComponent();
		await waitAllPromises();

		const allowButton = getByTestId('consent-allow-button');
		expect(allowButton).toHaveAttribute('aria-disabled', 'true');
		expect(allowButton).not.toBeDisabled();

		await userEvent.click(getByLabelText('I recognize and trust this URL'));
		expect(allowButton).not.toHaveAttribute('aria-disabled');

		expect(allowButton).not.toBeDisabled();
	});

	it('should show the redirect URL inside the redirect callout', async () => {
		const { getByTestId } = renderComponent();
		await waitAllPromises();

		expect(getByTestId('consent-redirect-warning')).toBeVisible();
		expect(getByTestId('consent-redirect-uri')).toHaveTextContent(
			'https://legitimate-client.com/callback',
		);
	});

	it('should render the trust checkbox outside the redirect callout', async () => {
		const { getByTestId } = renderComponent();
		await waitAllPromises();

		expect(getByTestId('consent-redirect-warning')).not.toContainElement(
			getByTestId('consent-redirect-confirm'),
		);
	});

	describe('client icon', () => {
		it('should render the generic MCP icon for a client whose name matches a known brand', async () => {
			const details = { clientName: 'Claude Code', clientId: 'c1', scopes: [] };
			consentStore.consentDetails = details;
			consentStore.fetchConsentDetails.mockImplementation(async () => {
				consentStore.consentDetails = details;
				return details;
			});

			const { getByTestId } = renderComponent();
			await waitAllPromises();

			expect(getByTestId('consent-client-icon')).toHaveAttribute('data-icon', 'mcp');
		});

		it('should render the icon supplied by the resource for a third-party client', async () => {
			const details = {
				clientName: 'Test MCP Client',
				clientId: 'c1',
				scopes: [],
				uiHints: { icon: 'square-pen' },
			};
			consentStore.consentDetails = details;
			consentStore.fetchConsentDetails.mockImplementation(async () => {
				consentStore.consentDetails = details;
				return details;
			});

			const { getByTestId } = renderComponent();
			await waitAllPromises();

			expect(getByTestId('consent-client-icon')).toHaveAttribute('data-icon', 'square-pen');
		});

		it('should fall back to the generic MCP icon when the resource hint is blank', async () => {
			const details = {
				clientName: 'Test MCP Client',
				clientId: 'c1',
				scopes: [],
				uiHints: { icon: '' },
			};
			consentStore.consentDetails = details;
			consentStore.fetchConsentDetails.mockImplementation(async () => {
				consentStore.consentDetails = details;
				return details;
			});

			const { getByTestId } = renderComponent();
			await waitAllPromises();

			expect(getByTestId('consent-client-icon')).toHaveAttribute('data-icon', 'mcp');
		});
	});

	describe('first-party consent', () => {
		const firstPartyDetails = {
			clientName: 'My Form',
			clientId: 'c1',
			redirectUri: 'https://instance.example/form/abc',
			resourceName: 'Feedback workflow',
			scopes: [],
			isFirstParty: true,
			uiHints: { icon: 'square-pen', consentType: 'form' },
		};

		beforeEach(() => {
			consentStore.consentDetails = firstPartyDetails;
			consentStore.fetchConsentDetails.mockImplementation(async () => {
				consentStore.consentDetails = firstPartyDetails;
				return firstPartyDetails;
			});
		});

		it('should hide the trust checkbox and enable Allow without acknowledgement', async () => {
			const { getByTestId, queryByTestId } = renderComponent();
			await waitAllPromises();

			expect(queryByTestId('consent-redirect-confirm')).toBeNull();
			expect(getByTestId('consent-allow-button')).not.toBeDisabled();
		});

		it('should not show the redirect URL or the redirect callout', async () => {
			const { queryByTestId } = renderComponent();
			await waitAllPromises();

			expect(queryByTestId('consent-redirect-warning')).toBeNull();
			expect(queryByTestId('consent-redirect-uri')).toBeNull();
		});

		it('should render the first-party heading and resource-driven description', async () => {
			const { getByText } = renderComponent();
			await waitAllPromises();

			expect(getByText('"Feedback workflow" wants to run using your n8n login')).toBeVisible();
			expect(
				getByText(
					'Running this form executes its workflow using your account and any connected credentials. Only continue if you trust the creator of this form.',
				),
			).toBeVisible();
		});

		it('should show app sign-in copy with a credential warning and an app icon without workflow permissions', async () => {
			consentStore.consentDetails = {
				clientName: 'Sales dashboard',
				clientId: 'app-client',
				redirectUri: 'https://sales.apps.example.com/_n8n/auth/app-id/callback',
				resourceName: 'Sales dashboard',
				scopes: [],
				isFirstParty: true,
				uiHints: { icon: 'app-window', consentType: 'app' },
			};
			consentStore.fetchConsentDetails.mockResolvedValue(consentStore.consentDetails);

			const { getByRole, getByText, getByTestId, queryByText, queryByTestId } = renderComponent();
			await waitAllPromises();

			expect(getByRole('heading', { name: 'Sign in to "Sales dashboard"' })).toBeVisible();
			expect(
				getByText(
					'This app runs as you. It may use your connected accounts, run workflows and agents, and change data tables. Only continue if you trust its creator.',
				),
			).toBeVisible();
			expect(getByRole('button', { name: 'Continue to app' })).toBeEnabled();
			expect(getByTestId('consent-client-icon')).toHaveAttribute('data-icon', 'app-window');
			expect(queryByText(/executes its workflow/)).toBeNull();
			expect(queryByText('Get a list of your workflows')).toBeNull();
			expect(queryByTestId('consent-redirect-confirm')).toBeNull();
		});
	});

	describe('custom MCP server', () => {
		const serverDetails = {
			clientName: 'Claude Code',
			clientId: 'claude-code',
			redirectUri: 'http://localhost:3000/callback',
			resourceName: 'Sales tools',
			scopes: [],
			uiHints: { icon: 'mcp', consentType: 'mcp-server' },
		};

		beforeEach(() => {
			mockedStore(useUsersStore).currentUser = {
				id: 'u1',
				firstName: 'Maya',
				lastName: 'Lopez',
				fullName: 'Maya Lopez',
				email: 'maya@example.com',
			} as IUser;
			consentStore.consentDetails = serverDetails;
			consentStore.fetchConsentDetails.mockResolvedValue(serverDetails);
		});

		it('uses the wording for a server and names the account that signed in', async () => {
			const { getByRole, getByText, queryByText } = renderComponent();
			await waitAllPromises();

			expect(
				getByRole('heading', { name: 'Claude Code wants to connect to Sales tools' }),
			).toBeVisible();
			expect(
				getByText('Claude Code can see the tools of this MCP server and use them on your behalf.'),
			).toBeVisible();
			expect(getByText('Signed in as Maya Lopez (maya@example.com)')).toBeVisible();
			expect(queryByText(/requests access to workflow/)).toBeNull();
			expect(getByRole('button', { name: 'Cancel' })).toBeVisible();
			expect(getByRole('button', { name: 'Allow' })).toBeVisible();
		});

		it('names the account by its email when the person has no name', async () => {
			mockedStore(useUsersStore).currentUser = {
				id: 'u1',
				email: 'maya@example.com',
			} as IUser;

			const { getByText } = renderComponent();
			await waitAllPromises();

			expect(getByText('Signed in as maya@example.com')).toBeVisible();
		});

		it.each([
			[
				'not_member',
				'You cannot connect to Sales tools',
				'Only members of the Sales project can connect to this MCP server. Ask an admin of the project to add you, then connect again.',
			],
			[
				'no_connect_scope',
				'You cannot connect to Sales tools',
				'Your role in the Sales project cannot connect to this MCP server. Ask an admin of the project for a role that can connect.',
			],
			[
				'no_preview_access',
				"You don't have access to the test URL of Sales tools.",
				'Use the production URL. To use the test URL, you need edit access to the server. Or a server editor must let project members use the test URL, and you need permission to run workflows.',
			],
			[
				'blocked',
				'Your access to Sales tools is blocked',
				'A builder of the Sales project blocked your access to this MCP server. Ask an admin of the project to restore it.',
			],
		])('shows the refusal screen for the reason %s', async (reason, heading, description) => {
			consentStore.error = 'You do not have sufficient permissions to authorize this request';
			consentStore.errorCode = 'forbidden';
			consentStore.refusal = {
				reason,
				projectName: 'Sales',
				resourceName: 'Sales tools',
				uiHints: { icon: 'mcp', consentType: 'mcp-server' },
			};

			const { getByRole, getByText, getByTestId, queryByTestId } = renderComponent();
			await waitAllPromises();

			expect(getByRole('heading', { name: heading })).toBeVisible();
			expect(getByText(description)).toBeVisible();
			expect(getByText('Signed in as Maya Lopez (maya@example.com)')).toBeVisible();
			expect(getByTestId('consent-close-button')).toHaveTextContent('Go to n8n');
			expect(queryByTestId('consent-error-notice')).toBeNull();
			expect(queryByTestId('consent-allow-button')).toBeNull();
		});

		it('shows no project name for a server in a personal project', async () => {
			consentStore.error = 'You do not have sufficient permissions to authorize this request';
			consentStore.errorCode = 'forbidden';
			consentStore.refusal = {
				reason: 'not_member',
				resourceName: 'Sales tools',
				uiHints: { icon: 'mcp', consentType: 'mcp-server' },
			};

			const { getByText } = renderComponent();
			await waitAllPromises();

			expect(
				getByText(
					'This MCP server is in a personal project. Only the owner of the project can connect to it.',
				),
			).toBeVisible();
		});

		it('shows no toast and no spinner on the refusal screen', async () => {
			const refusal = {
				reason: 'not_member',
				projectName: 'Sales',
				resourceName: 'Sales tools',
				uiHints: { icon: 'mcp', consentType: 'mcp-server' },
			};
			consentStore.fetchConsentDetails.mockImplementation(async () => {
				consentStore.error = 'You do not have sufficient permissions to authorize this request';
				consentStore.errorCode = 'forbidden';
				consentStore.refusal = refusal;
				throw new Error('You do not have sufficient permissions to authorize this request');
			});

			const { getByTestId, queryByTestId } = renderComponent();
			await waitAllPromises();

			expect(getByTestId('consent-refusal')).toBeVisible();
			expect(mockShowError).not.toHaveBeenCalled();
			expect(queryByTestId('consent-connector-spinner')).toBeNull();
		});
	});

	// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
	describe('first prompt', () => {
		const details = {
			clientName: 'Example AI',
			clientId: 'external-client',
			redirectUri: 'https://example.com/callback',
			uiHints: { consentType: 'instance-mcp' },
			scopes: ['workflow:read', 'workflow:write', 'workflow:execute'],
			scopeTools: {
				'workflow:read': ['search_workflows'],
				'workflow:write': ['create_workflow_from_code', 'publish_workflow'],
				'workflow:execute': ['test_workflow'],
			},
		};

		beforeEach(() => {
			trial.shouldShowConsentPrompt = true;
			consentStore.consentDetails = details;
			consentStore.fetchConsentDetails.mockResolvedValue(details);
		});

		afterEach(() => {
			trial.shouldShowConsentPrompt = false;
		});

		it('offers a first prompt only for a selection that can build, test, and publish', async () => {
			const { getByTestId, getByRole, queryByRole } = renderComponent();
			await waitAllPromises();

			expect(getByRole('button', { name: 'Copy prompt' })).toBeVisible();
			await userEvent.click(getByTestId('scopes-mode-read-only'));
			expect(queryByRole('button', { name: 'Copy prompt' })).toBeNull();
			await userEvent.click(getByTestId('scopes-mode-all'));
			expect(getByRole('button', { name: 'Copy prompt' })).toBeVisible();
			expect(getByTestId('consent-allow-button')).toHaveAttribute('aria-disabled', 'true');
		});

		it('keeps copying separate from acknowledging the redirect and granting access', async () => {
			const user = userEvent.setup();
			const { getByRole, getByTestId } = renderComponent();
			await waitAllPromises();

			await user.click(getByRole('button', { name: 'Copy prompt' }));

			expect(getByRole('button', { name: 'Copied' })).toBeVisible();
			expect(getByTestId('consent-allow-button')).toHaveAttribute('aria-disabled', 'true');
			expect(getByTestId('scopes-count')).toHaveTextContent('3 of 3 scopes selected');
			expect(consentStore.approveConsent).not.toHaveBeenCalled();
		});

		it('keeps the regular consent screen outside the treatment', async () => {
			trial.shouldShowConsentPrompt = false;
			const { queryByRole, getByTestId } = renderComponent();
			await waitAllPromises();

			expect(getByTestId('consent-scopes')).toBeVisible();
			expect(queryByRole('button', { name: 'Copy prompt' })).toBeNull();
		});

		it.each<[string, Partial<ConsentDetailsPicker>]>([
			['a custom MCP server', { uiHints: { consentType: 'mcp-server' } }],
			['an app', { uiHints: { consentType: 'app' }, isFirstParty: true }],
			['an unidentified resource', { uiHints: undefined }],
			['a first-party client', { isFirstParty: true }],
			['a previous grant without test access', { previousScopes: ['workflow:write'] }],
			[
				'a grant without the builder',
				{
					scopeTools: {
						...details.scopeTools,
						'workflow:write': ['publish_workflow'],
					},
				},
			],
			[
				'a grant without publishing',
				{
					scopeTools: {
						...details.scopeTools,
						'workflow:write': ['create_workflow_from_code'],
					},
				},
			],
		])('omits the first prompt for %s', async (_, overrides) => {
			const request = { ...details, ...overrides };
			consentStore.consentDetails = request;
			consentStore.fetchConsentDetails.mockResolvedValue(request);
			const { queryByRole, getByTestId } = renderComponent();
			await waitAllPromises();

			expect(getByTestId('consent-content')).toBeVisible();
			expect(queryByRole('button', { name: 'Copy prompt' })).toBeNull();
		});
	});
	// EOF Experiment cleanup

	describe('scope selection', () => {
		const scopedDetails = {
			clientName: 'Test MCP Client',
			clientId: 'test-client-id',
			redirectUri: 'https://legitimate-client.com/callback',
			scopes: ['workflow:read', 'workflow:write', 'execution:read'],
		};

		beforeEach(() => {
			consentStore.consentDetails = scopedDetails;
			consentStore.fetchConsentDetails.mockImplementation(async () => {
				consentStore.consentDetails = scopedDetails;
				return scopedDetails;
			});
		});

		it('should render the scope picker instead of the static permission list', async () => {
			const { getByTestId, queryByText } = renderComponent();
			await waitAllPromises();

			expect(getByTestId('consent-scopes')).toBeVisible();
			expect(queryByText('Get a list of your workflows')).toBeNull();
		});

		it('should preselect all scopes on a first-time consent', async () => {
			const { getByTestId } = renderComponent();
			await waitAllPromises();

			expect(getByTestId('scopes-count')).toHaveTextContent('3 of 3 scopes selected');
		});

		it('should preselect the scopes from the previous grant', async () => {
			const requestedDetails = { ...scopedDetails, previousScopes: ['workflow:read'] };
			consentStore.consentDetails = requestedDetails;
			consentStore.fetchConsentDetails.mockImplementation(async () => {
				consentStore.consentDetails = requestedDetails;
				return requestedDetails;
			});

			const { getByTestId } = renderComponent();
			await waitAllPromises();

			expect(getByTestId('scopes-count')).toHaveTextContent('1 of 3 scopes selected');
		});

		it('should send the selected scopes on approval', async () => {
			consentStore.approveConsent.mockResolvedValue({
				status: 'approved',
				redirectUrl: 'https://legitimate-client.com/callback?code=abc',
			});

			const { getByTestId, getByLabelText } = renderComponent();
			await waitAllPromises();

			await userEvent.click(getByLabelText('I recognize and trust this URL'));
			await userEvent.click(getByTestId('consent-allow-button'));
			await waitAllPromises();

			expect(consentStore.approveConsent).toHaveBeenCalledWith(FLOW_ID, true, [
				'workflow:read',
				'workflow:write',
				'execution:read',
			]);
		});

		it('should keep a custom scope selection when the trust checkbox is toggled', async () => {
			const { getByTestId, getByLabelText } = renderComponent();
			await waitAllPromises();

			await userEvent.click(getByTestId('scopes-mode-custom'));
			await userEvent.click(getByTestId('scope-group-executions'));
			expect(getByTestId('scopes-count')).toHaveTextContent('1 of 3 scopes selected');

			await userEvent.click(getByLabelText('I recognize and trust this URL'));

			expect(getByTestId('scopes-count')).toHaveTextContent('1 of 3 scopes selected');
			expect(getByTestId('scopes-mode-custom')).toBeChecked();
		});

		it('should show a tool count pill per scope group when scope tools are provided', async () => {
			const detailsWithTools = {
				...scopedDetails,
				scopeTools: {
					'workflow:read': ['search_workflows', 'get_workflow_details'],
					'workflow:write': ['update_workflow', 'search_workflows'],
					'execution:read': ['get_workflow_execution'],
				},
			};
			consentStore.consentDetails = detailsWithTools;
			consentStore.fetchConsentDetails.mockImplementation(async () => {
				consentStore.consentDetails = detailsWithTools;
				return detailsWithTools;
			});

			const { getByTestId } = renderComponent();
			await waitAllPromises();

			await userEvent.click(getByTestId('scopes-tree-toggle'));

			// workflows group tools are deduplicated across its scopes
			expect(getByTestId('scope-group-tools-workflows')).toHaveTextContent('3 tools');
			// a single tool uses the singular form (not "1 tools")
			expect(getByTestId('scope-group-tools-executions')).toHaveTextContent(/1 tool\b/);
		});

		it('should not render tool pills when scope tools are absent', async () => {
			const { getByTestId, queryByTestId } = renderComponent();
			await waitAllPromises();

			await userEvent.click(getByTestId('scopes-tree-toggle'));

			expect(queryByTestId('scope-group-tools-workflows')).not.toBeInTheDocument();
		});

		it('should open the tools popover on keyboard focus and link it to the pill', async () => {
			const detailsWithTools = {
				...scopedDetails,
				scopeTools: {
					'workflow:read': ['search_workflows', 'get_workflow_details'],
					'workflow:write': ['update_workflow', 'search_workflows'],
					'execution:read': ['get_workflow_execution'],
				},
			};
			consentStore.consentDetails = detailsWithTools;
			consentStore.fetchConsentDetails.mockImplementation(async () => {
				consentStore.consentDetails = detailsWithTools;
				return detailsWithTools;
			});

			const { getByTestId, queryByTestId } = renderComponent();
			await waitAllPromises();

			await userEvent.click(getByTestId('scopes-tree-toggle'));

			const pill = getByTestId('scope-group-tools-workflows');
			expect(pill).toHaveAttribute('tabindex', '0');

			pill.focus();
			await waitAllPromises();

			const popover = getByTestId('scope-group-tools-popover-workflows');
			expect(popover).toBeInTheDocument();

			// The trigger is described by a hidden role="tooltip" node holding the
			// flattened popover text — this is what a screen reader announces.
			const describedBy = pill.getAttribute('aria-describedby');
			expect(describedBy).toBeTruthy();
			const description = document.getElementById(describedBy as string);
			expect(description).toHaveAttribute('role', 'tooltip');
			expect(description).toHaveTextContent('3 of 3 tools enabled');

			pill.blur();
			await waitAllPromises();

			expect(queryByTestId('scope-group-tools-popover-workflows')).not.toBeInTheDocument();
		});

		it('should expose per-tool enabled state as text in the tools popover', async () => {
			const detailsWithTools = {
				...scopedDetails,
				scopeTools: {
					'workflow:read': ['search_workflows', 'get_workflow_details'],
					'workflow:write': ['update_workflow', 'search_workflows'],
					'execution:read': ['get_workflow_execution'],
				},
			};
			consentStore.consentDetails = detailsWithTools;
			consentStore.fetchConsentDetails.mockImplementation(async () => {
				consentStore.consentDetails = detailsWithTools;
				return detailsWithTools;
			});

			const { getByTestId } = renderComponent();
			await waitAllPromises();

			await userEvent.click(getByTestId('scopes-mode-custom'));
			await userEvent.click(getByTestId('scope-group-executions'));

			const workflowsPill = getByTestId('scope-group-tools-workflows');
			workflowsPill.focus();
			await waitAllPromises();

			const workflowsPopover = getByTestId('scope-group-tools-popover-workflows');
			expect(workflowsPopover).toHaveTextContent('0 of 3 tools enabled');
			expect(within(workflowsPopover).getAllByText('not enabled')).toHaveLength(3);

			workflowsPill.blur();
			await waitAllPromises();

			const executionsPill = getByTestId('scope-group-tools-executions');
			executionsPill.focus();
			await waitAllPromises();

			const executionsPopover = getByTestId('scope-group-tools-popover-executions');
			expect(executionsPopover).toHaveTextContent('1 of 1 tools enabled');
			expect(within(executionsPopover).getAllByText('enabled')).toHaveLength(1);
		});

		it('should disable Allow when no scopes are selected', async () => {
			const { getByTestId, getByLabelText } = renderComponent();
			await waitAllPromises();

			await userEvent.click(getByLabelText('I recognize and trust this URL'));
			expect(getByTestId('consent-allow-button')).not.toBeDisabled();

			// Custom mode starts with an empty selection
			await userEvent.click(getByTestId('scopes-mode-custom'));

			expect(getByTestId('consent-allow-button')).toHaveAttribute('aria-disabled', 'true');
		});
	});
});
