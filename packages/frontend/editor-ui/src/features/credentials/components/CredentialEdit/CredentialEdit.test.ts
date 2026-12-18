import { usePostHog } from '@/app/stores/posthog.store';
import { createComponentRenderer } from '@/__tests__/render';
import CredentialEdit from './CredentialEdit.vue';
import { createTestingPinia } from '@pinia/testing';
import { getActivePinia, setActivePinia } from 'pinia';
import { CREDENTIAL_EDIT_MODAL_KEY } from '../../credentials.constants';
import { STORES } from '@n8n/stores';
import { useSettingsStore } from '@n8n/stores/settings.store';
import {
	retry,
	mockedStore,
	hoverTooltipTrigger,
	getTooltip,
	waitAllPromises,
} from '@/__tests__/utils';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { mockRestrictedCredentialTypes } from '@n8n/frontend-module-type-availability-policies/__tests__/mocks';
import { useTypeAvailabilityPoliciesStore } from '@n8n/frontend-module-type-availability-policies';
import { useCredentialsStore } from '../../credentials.store';
import { useExternalSecretsStore } from '@/features/integrations/externalSecrets.ee/externalSecrets.ee.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { Project } from '@/features/collaboration/projects/projects.types';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useUIStore } from '@/app/stores/ui.store';
import type { NewCredentialsModal } from '@/Interface';
import type { ICredentialsResponse } from '../../credentials.types';
import { within, waitFor, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type { ICredentialType, INode, INodeTypeDescription } from 'n8n-workflow';
import type { Scope } from '@n8n/permissions';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { reactive, ref } from 'vue';
import { CREDENTIAL_DESCRIPTION_MAX_LENGTH } from '@n8n/api-types';
import { TEMPLATED_CUSTOM_AUTH_CREDENTIAL_TYPE } from '../../templatedAuth.utils';
import { getCredentialOptions } from '../../credentials.api';
import { getResourceDependencyCounts } from '@/app/api/workflow-dependencies';

vi.mock('@/app/api/workflow-dependencies', () => ({
	getResourceDependencyCounts: vi.fn().mockResolvedValue({}),
	getResourceDependencies: vi.fn().mockResolvedValue({}),
	getFolderDependencies: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../credentials.api', async (importOriginal) => ({
	...(await importOriginal<object>()),
	getCredentialOptions: vi.fn(),
}));

const { isAgentUi, getAgentCredentialHelp } = vi.hoisted(() => ({
	isAgentUi: { value: false },
	getAgentCredentialHelp: vi.fn(),
}));
vi.mock('@/features/agents/composables/useAgentAssistantCredentialHelp', () => ({
	useAgentAssistantCredentialHelp: () => ({ isAgentUi, getCredentialHelp: getAgentCredentialHelp }),
}));

const { confirmMock, routerCurrentRouteMock, routerReplaceMock } = vi.hoisted(() => ({
	confirmMock: vi.fn(),
	routerCurrentRouteMock: { value: { query: {} } },
	routerReplaceMock: vi.fn(),
}));
const {
	aiGatewayBalance,
	aiGatewayEnabled,
	fetchGatewayConfigMock,
	fetchGatewayWalletMock,
	saveAfterGatewayToggleMock,
	toastShowMessageMock,
} = vi.hoisted(() => ({
	aiGatewayBalance: { value: 1 },
	aiGatewayEnabled: { value: false },
	fetchGatewayConfigMock: vi.fn(),
	fetchGatewayWalletMock: vi.fn(),
	saveAfterGatewayToggleMock: vi.fn(),
	toastShowMessageMock: vi.fn(),
}));

vi.mock('vue-router', async () => ({
	...(await vi.importActual('vue-router')),
	useRouter: vi.fn(() => ({
		currentRoute: routerCurrentRouteMock,
		replace: routerReplaceMock,
	})),
	useRoute: () => ({
		params: {},
		query: {},
		path: '',
	}),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({
		showError: vi.fn(),
		showMessage: toastShowMessageMock,
	}),
}));

const telemetryTrackMock = vi.hoisted(() => vi.fn());
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: telemetryTrackMock }),
}));

vi.mock('@/app/composables/useAiGateway', () => ({
	useAiGateway: () => ({
		isEnabled: aiGatewayEnabled,
		balance: aiGatewayBalance,
		creditsLabelKey: { value: 'generic.freeCredits' },
		fetchConfig: fetchGatewayConfigMock,
		fetchWallet: fetchGatewayWalletMock,
		saveAfterToggle: saveAfterGatewayToggleMock,
	}),
}));

vi.mock('@/app/composables/useMessage', () => ({
	useMessage: () => ({ confirm: confirmMock }),
}));

vi.mock('@/features/resolvers/composables/usePrivateCredentials', async () => {
	const { ref } = await vi.importActual<typeof import('vue')>('vue');
	return { usePrivateCredentials: () => ({ isEnabled: ref(true) }) };
});

// N8nDialog (reka-ui) doesn't render its portalled content in jsdom, so stub the
// type-to-confirm dialog with a plain element that surfaces its title + message.
vi.mock('./TypeToConfirmDialog.vue', () => ({
	default: {
		name: 'TypeToConfirmDialog',
		props: ['open', 'title', 'message', 'confirmLabel', 'confirmKeyword', 'loading'],
		emits: ['confirm', 'update:open'],
		template:
			'<div v-if="open" data-test-id="credential-type-to-confirm-dialog">{{ title }} {{ message }}</div>',
	},
}));

// N8nDropdownMenu (reka-ui) doesn't render its portalled menu items in jsdom, so stub the
// auth-mode selector with plain buttons that emit the same event.
vi.mock('./CredentialModeSelector.vue', () => ({
	default: {
		name: 'CredentialModeSelector',
		props: [
			'credentialType',
			'useCustomOauth',
			'showManagedOauthOptions',
			'quickConnectAvailable',
			'isQuickConnectMode',
			'contextNode',
		],
		emits: ['update:authType'],
		template: `
			<div data-test-id="credential-mode-selector-stub">
				<button
					data-test-id="select-service-account-auth"
					@click="$emit('update:authType', { type: 'serviceAccount' })"
				>Service Account</button>
				<button
					data-test-id="select-managed-oauth-auth"
					@click="$emit('update:authType', { type: 'oAuth2' })"
				>Managed OAuth</button>
				<button
					data-test-id="select-custom-oauth-auth"
					@click="$emit('update:authType', { type: 'oAuth2', customOauth: true })"
				>Custom OAuth</button>
			</div>
		`,
	},
}));

const oAuth2Api: ICredentialType = {
	name: 'oAuth2Api',
	displayName: 'OAuth2 API',
	documentationUrl: 'httpRequest',
	genericAuth: true,
	properties: [
		{
			displayName: 'Grant Type',
			name: 'grantType',
			type: 'options',
			options: [
				{
					name: 'Authorization Code',
					value: 'authorizationCode',
				},
				{
					name: 'Client Credentials',
					value: 'clientCredentials',
				},
				{
					name: 'PKCE',
					value: 'pkce',
				},
			],
			default: 'authorizationCode',
		},
		{
			displayName: 'Authorization URL',
			name: 'authUrl',
			type: 'string',
			displayOptions: {
				show: {
					grantType: ['authorizationCode', 'pkce'],
				},
			},
			default: '',
			required: true,
		},
		{
			displayName: 'Access Token URL',
			name: 'accessTokenUrl',
			type: 'string',
			default: '',
			required: true,
		},
		{
			displayName: 'Client ID',
			name: 'clientId',
			type: 'string',
			default: '',
			required: true,
		},
		{
			displayName: 'Client Secret',
			name: 'clientSecret',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
			required: true,
		},
		{
			displayName: 'Scope',
			name: 'scope',
			type: 'string',
			default: '',
		},
		{
			displayName: 'Auth URI Query Parameters',
			name: 'authQueryParameters',
			type: 'string',
			displayOptions: {
				show: {
					grantType: ['authorizationCode', 'pkce'],
				},
			},
			default: '',
			description:
				'For some services additional query parameters have to be set which can be defined here',
			placeholder: 'access_type=offline',
		},
		{
			displayName: 'Authentication',
			name: 'authentication',
			type: 'options',
			options: [
				{
					name: 'Body',
					value: 'body',
					description: 'Send credentials in body',
				},
				{
					name: 'Header',
					value: 'header',
					description: 'Send credentials as Basic Auth header',
				},
			],
			default: 'header',
		},
		{
			displayName: 'Ignore SSL Issues (Insecure)',
			name: 'ignoreSSLIssues',
			type: 'boolean',
			default: false,
			doNotInherit: true,
		},
	],
	iconUrl: 'icons/n8n-nodes-base/dist/nodes/GraphQL/graphql.png',
	supportedNodes: ['n8n-nodes-base.graphql', 'n8n-nodes-base.httpRequest'],
};

const googleOAuth2Api: ICredentialType = {
	name: 'googleOAuth2Api',
	extends: ['oAuth2Api'],
	displayName: 'Google OAuth2 API',
	documentationUrl: 'google/oauth-generic',
	properties: [
		{
			displayName: 'Grant Type',
			name: 'grantType',
			type: 'hidden',
			default: 'authorizationCode',
		},
		{
			displayName: 'Authorization URL',
			name: 'authUrl',
			type: 'hidden',
			default: 'https://accounts.google.com/o/oauth2/v2/auth',
		},
		{
			displayName: 'Access Token URL',
			name: 'accessTokenUrl',
			type: 'hidden',
			default: 'https://oauth2.googleapis.com/token',
		},
		{
			displayName: 'Auth URI Query Parameters',
			name: 'authQueryParameters',
			type: 'hidden',
			default: 'access_type=offline&prompt=consent',
		},
		{
			displayName: 'Authentication',
			name: 'authentication',
			type: 'hidden',
			default: 'body',
		},
	],
	iconUrl: 'icons/n8n-nodes-base/dist/credentials/icons/Google.svg',
	supportedNodes: [],
};

const googleBigQueryOAuth2Api: ICredentialType = {
	name: 'googleBigQueryOAuth2Api',
	extends: ['googleOAuth2Api'],
	displayName: 'Google BigQuery OAuth2 API',
	documentationUrl: 'google/oauth-single-service',
	properties: [
		{
			displayName: 'Scope',
			name: 'scope',
			type: 'hidden',
			default:
				'https://www.googleapis.com/auth/bigquery https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/drive',
		},
	],
	iconUrl: 'icons/n8n-nodes-base/dist/nodes/Google/BigQuery/googleBigQuery.svg',
	supportedNodes: ['n8n-nodes-base.googleBigQuery'],
};

const renderComponent = createComponentRenderer(CredentialEdit, {
	pinia: createTestingPinia({
		initialState: {
			[STORES.UI]: {
				modalStateById: {
					[CREDENTIAL_EDIT_MODAL_KEY]: { open: true },
				},
			},
			[STORES.SETTINGS]: {
				settings: {
					enterprise: {
						sharing: true,
						externalSecrets: false,
					},
					templates: {
						host: '',
					},
				},
			},
		},
	}),
});

let broadcastMessageListener: ((event: MessageEvent) => void) | undefined;

class BroadcastChannelMock {
	constructor(public readonly name: string) {}

	addEventListener(_event: 'message', listener: (event: MessageEvent) => void) {
		broadcastMessageListener = listener;
	}

	removeEventListener = vi.fn();

	close = vi.fn();
}

const createCredentialResponse = (
	overrides: Partial<ICredentialsResponse> = {},
): ICredentialsResponse =>
	({
		id: 'cred-1',
		name: 'Test API account',
		type: 'testApi',
		isManaged: false,
		sharedWithProjects: [],
		scopes: ['credential:update'],
		...overrides,
	}) as ICredentialsResponse;

describe('CredentialEdit', () => {
	beforeEach(() => {
		broadcastMessageListener = undefined;
		isAgentUi.value = false;
		getAgentCredentialHelp.mockReset();
		routerCurrentRouteMock.value = { query: {} };
		aiGatewayBalance.value = 1;
		aiGatewayEnabled.value = false;
		fetchGatewayConfigMock.mockResolvedValue(undefined);
		fetchGatewayWalletMock.mockResolvedValue(undefined);
		saveAfterGatewayToggleMock.mockResolvedValue(true);

		const externalSecretsStore = mockedStore(useExternalSecretsStore);
		externalSecretsStore.fetchSecretsForProject.mockResolvedValue(undefined);
	});

	afterEach(() => {
		vi.clearAllMocks();
		vi.unstubAllGlobals();
	});

	test('closes through the dialog shell', async () => {
		const uiStore = mockedStore(useUIStore);
		const { getByTestId } = renderComponent({
			props: { modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'new' },
		});

		await retry(() => expect(getByTestId('editCredential-modal')).toBeInTheDocument());
		await userEvent.click(getByTestId('dialog-close-button'));

		await waitFor(() => expect(uiStore.closeModal).toHaveBeenCalledWith(CREDENTIAL_EDIT_MODAL_KEY));
	});

	test('shows the save button when credentialId is null', async () => {
		const pinia = createTestingPinia({
			initialState: {
				[STORES.UI]: {
					modalStateById: {
						[CREDENTIAL_EDIT_MODAL_KEY]: { open: true },
					},
				},
				[STORES.SETTINGS]: {
					settings: {
						enterprise: {
							sharing: true,
							externalSecrets: false,
						},
						templates: {
							host: '',
						},
					},
				},
				[STORES.PROJECTS]: {
					personalProject: {
						id: 'personal-project',
						type: 'personal',
						scopes: ['credential:create', 'credential:read'],
					},
				},
			},
		});

		const credStore = useCredentialsStore(pinia);
		credStore.state.credentialTypes = {
			testApi: {
				name: 'testApi',
				displayName: 'Test API',
				properties: [],
			} as ICredentialType,
		};

		const { queryByTestId } = renderComponent({
			props: {
				activeId: 'testApi',
				modalName: CREDENTIAL_EDIT_MODAL_KEY,
				mode: 'new',
			},
			pinia,
		});
		await retry(() => expect(queryByTestId('credential-save-button')).toBeInTheDocument());
	});

	test('defaults a new credential to quick connect mode on node-less surfaces', async () => {
		const pinia = createTestingPinia({
			initialState: {
				[STORES.UI]: {
					modalStateById: {
						[CREDENTIAL_EDIT_MODAL_KEY]: { open: true },
					},
				},
				[STORES.SETTINGS]: {
					settings: {
						enterprise: { sharing: true, externalSecrets: false },
						templates: { host: '' },
					},
				},
				[STORES.PROJECTS]: {
					personalProject: {
						id: 'personal-project',
						type: 'personal',
						scopes: ['credential:create', 'credential:read'],
					},
				},
			},
		});

		const settingsStore = mockedStore(useSettingsStore);
		settingsStore.moduleSettings['quick-connect'] = {
			options: [
				{
					packageName: '@n8n/n8n-nodes-langchain',
					credentialType: 'pineconeApi',
					text: 'Connect to Pinecone in one click',
					quickConnectType: 'pinecone',
					config: { integrationId: 'test-integration-id' },
				},
			],
		};

		const credStore = useCredentialsStore(pinia);
		credStore.state.credentialTypes = {
			pineconeApi: {
				name: 'pineconeApi',
				displayName: 'Pinecone API',
				properties: [{ displayName: 'API Key', name: 'apiKey', type: 'string', default: '' }],
			} as ICredentialType,
		};

		const { getByTestId } = renderComponent({
			props: {
				activeId: 'pineconeApi',
				modalName: CREDENTIAL_EDIT_MODAL_KEY,
				mode: 'new',
			},
			pinia,
		});

		await retry(() => expect(getByTestId('quick-connect-modal-button')).toBeInTheDocument());
	});

	test('keeps manual mode for a new credential when no quick connect option is configured', async () => {
		const pinia = createTestingPinia({
			initialState: {
				[STORES.UI]: {
					modalStateById: {
						[CREDENTIAL_EDIT_MODAL_KEY]: { open: true },
					},
				},
				[STORES.SETTINGS]: {
					settings: {
						enterprise: { sharing: true, externalSecrets: false },
						templates: { host: '' },
					},
				},
				[STORES.PROJECTS]: {
					personalProject: {
						id: 'personal-project',
						type: 'personal',
						scopes: ['credential:create', 'credential:read'],
					},
				},
			},
		});

		const credStore = useCredentialsStore(pinia);
		credStore.state.credentialTypes = {
			pineconeApi: {
				name: 'pineconeApi',
				displayName: 'Pinecone API',
				properties: [{ displayName: 'API Key', name: 'apiKey', type: 'string', default: '' }],
			} as ICredentialType,
		};

		const { queryByTestId } = renderComponent({
			props: {
				activeId: 'pineconeApi',
				modalName: CREDENTIAL_EDIT_MODAL_KEY,
				mode: 'new',
			},
			pinia,
		});

		await retry(() => expect(queryByTestId('quick-connect-modal-button')).not.toBeInTheDocument());
	});

	test('hides the save button when credentialId exists and there are no unsaved changes', async () => {
		const { queryByTestId } = renderComponent({
			props: {
				activeId: '123', // credentialId will be set to this value in edit mode
				modalName: CREDENTIAL_EDIT_MODAL_KEY,
				mode: 'edit',
			},
		});
		await retry(() => expect(queryByTestId('credential-save-button')).not.toBeInTheDocument());
	});

	test('shows all tabs for an unmanaged credential', async () => {
		const credentialsStore = useCredentialsStore();

		credentialsStore.state.credentials = {
			'123': {
				isManaged: false,
			} as ICredentialsResponse,
		};

		const { queryByText } = renderComponent({
			props: {
				activeId: '123', // credentialId will be set to this value in edit mode
				modalName: CREDENTIAL_EDIT_MODAL_KEY,
				mode: 'edit',
			},
		});

		await retry(() => expect(queryByText('Details')).toBeInTheDocument());
		await retry(() => expect(queryByText('Connection')).toBeInTheDocument());
		await retry(() => expect(queryByText('Sharing')).toBeInTheDocument());
	});

	test('opens on the tab the modal state asks for', async () => {
		// createTestingPinia makes its pinia the active one; the tests after this one
		// read stores from the renderer's pinia, so hand it back afterwards.
		const rendererPinia = getActivePinia();
		const pinia = createTestingPinia({
			initialState: {
				[STORES.UI]: {
					modalStateById: {
						[CREDENTIAL_EDIT_MODAL_KEY]: { open: true, initialTab: 'sharing' },
					},
				},
				[STORES.SETTINGS]: {
					settings: {
						enterprise: { sharing: true, externalSecrets: false },
						templates: { host: '' },
					},
				},
			},
		});
		const credentialsStore = mockedStore(useCredentialsStore);
		credentialsStore.state.credentialTypes = {
			testApi: { name: 'testApi', displayName: 'Test API', properties: [] } as ICredentialType,
		};
		credentialsStore.getCredentialData.mockResolvedValueOnce({
			id: '123',
			name: 'Test API account',
			type: 'testApi',
			data: {},
			isManaged: false,
			sharedWithProjects: [],
			scopes: ['credential:share'],
			createdAt: '',
			updatedAt: '',
		});

		const { findByTestId } = renderComponent({
			props: { activeId: '123', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'edit' },
			pinia,
			global: {
				stubs: { CredentialSharing: { template: '<div data-test-id="credential-sharing-tab" />' } },
			},
		});

		try {
			expect(await findByTestId('credential-sharing-tab')).toBeInTheDocument();
		} finally {
			if (rendererPinia) setActivePinia(rendererPinia);
		}
	});

	test('shows Connection and Details for a managed credential', async () => {
		mockedStore(usePostHog).isFeatureEnabled.mockReturnValue(true);
		const credentialsStore = useCredentialsStore();

		credentialsStore.state.credentials = {
			'123': {
				isManaged: true,
			} as ICredentialsResponse,
		};

		const { queryByText } = renderComponent({
			props: {
				activeId: '123', // credentialId will be set to this value in edit mode
				modalName: CREDENTIAL_EDIT_MODAL_KEY,
				mode: 'edit',
			},
		});

		await retry(() => expect(queryByText('Details')).toBeInTheDocument());
		await retry(() => expect(queryByText('Connection')).toBeInTheDocument());
		await retry(() => expect(queryByText('Sharing')).not.toBeInTheDocument());
	});

	test.each([
		{
			case: 'valid credential',
			data: {
				clientId: 'client_id',
				clientSecret: '__n8n_EMPTY_VALUE_7b1af746-3729-4c60-9b9b-e08eb29e58da',
			},
		},
		{
			case: 'malformed credential from source-control',
			data: {
				grantType: '',
				authUrl: '',
				accessTokenUrl: '',
				clientId: 'client_id',
				clientSecret: '__n8n_EMPTY_VALUE_7b1af746-3729-4c60-9b9b-e08eb29e58da',
				scope: '',
				authQueryParameters: '',
				authentication: '',
			},
		},
	])('should show Sign in with Google for $case data', async ({ data }) => {
		const credentialsStore = mockedStore(useCredentialsStore);
		credentialsStore.getCredentialData.mockResolvedValueOnce({
			// @ts-expect-error data is decrypted
			data,
			createdAt: '2025-05-13T10:45:45.588Z',
			updatedAt: '2025-05-15T12:36:01.826Z',
			id: '6ufuMkOc7bb3LyGV',
			name: 'Google BigQuery account',
			type: 'googleBigQueryOAuth2Api',
			isManaged: false,
			sharedWithProjects: [],
			scopes: ['credential:update'],
			oauthTokenData: false,
		});

		credentialsStore.state.credentialTypes = {
			[oAuth2Api.name]: oAuth2Api,
			[googleOAuth2Api.name]: googleOAuth2Api,
			[googleBigQueryOAuth2Api.name]: googleBigQueryOAuth2Api,
		};

		const { getByTestId } = renderComponent({
			props: {
				activeId: '6ufuMkOc7bb3LyGV',
				modalName: CREDENTIAL_EDIT_MODAL_KEY,
				mode: 'edit',
			},
		});
		await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
		await retry(() => expect(getByTestId('credential-edit-dialog')).toBeInTheDocument());

		await retry(() =>
			expect(
				within(getByTestId('credential-edit-dialog')).getAllByLabelText('Sign in with Google')
					.length,
			).toBeGreaterThan(0),
		);
	});

	describe('credential types in edit mode', () => {
		// createTestingPinia makes its pinia the active one; the tests after these ones
		// read stores from the renderer's pinia, so hand it back afterwards.
		let rendererPinia: ReturnType<typeof getActivePinia>;

		beforeEach(() => {
			rendererPinia = getActivePinia();
		});

		afterEach(() => {
			if (rendererPinia) setActivePinia(rendererPinia);
		});

		const typeWithDefault = {
			name: 'defaultsApi',
			displayName: 'Defaults API',
			properties: [{ displayName: 'Region', name: 'region', type: 'string', default: 'eu' }],
		} as ICredentialType;

		const setupStores = () => {
			const pinia = createTestingPinia({
				initialState: {
					[STORES.UI]: {
						modalStateById: { [CREDENTIAL_EDIT_MODAL_KEY]: { open: true } },
					},
					[STORES.SETTINGS]: {
						settings: {
							enterprise: { sharing: true, externalSecrets: false },
							templates: { host: '' },
						},
					},
				},
			});
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.getCredentialData.mockResolvedValue(
				createCredentialResponse({ id: 'cred-defaults', type: typeWithDefault.name }),
			);
			return { credentialsStore, pinia };
		};

		test('loads the credential only after the credential types are in the store', async () => {
			const { credentialsStore, pinia } = setupStores();
			const { promise, resolve } = Promise.withResolvers<void>();
			credentialsStore.fetchCredentialTypes.mockReturnValueOnce(promise);

			renderComponent({
				props: { activeId: 'cred-defaults', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'edit' },
				pinia,
			});

			await retry(() => expect(credentialsStore.fetchCredentialTypes).toHaveBeenCalledWith(false));
			expect(credentialsStore.getCredentialData).not.toHaveBeenCalled();

			credentialsStore.state.credentialTypes = { [typeWithDefault.name]: typeWithDefault };
			resolve();

			await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
			await retry(() => expect(screen.getByDisplayValue('eu')).toBeInTheDocument());
		});

		test('does not load the credential when the modal closes while the types load', async () => {
			const { credentialsStore, pinia } = setupStores();
			const { promise, resolve } = Promise.withResolvers<void>();
			credentialsStore.fetchCredentialTypes.mockReturnValueOnce(promise);

			renderComponent({
				props: { activeId: 'cred-defaults', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'edit' },
				pinia,
			});
			await retry(() => expect(credentialsStore.fetchCredentialTypes).toHaveBeenCalledWith(false));

			mockedStore(useUIStore).modalsById = {
				[CREDENTIAL_EDIT_MODAL_KEY]: { open: false },
			} as never;
			resolve();
			await new Promise((r) => setTimeout(r, 0));

			expect(credentialsStore.getCredentialData).not.toHaveBeenCalled();
		});

		test('still loads the credential when the credential types fail to load', async () => {
			vi.spyOn(console, 'error').mockImplementation(() => {});
			const { credentialsStore, pinia } = setupStores();
			credentialsStore.fetchCredentialTypes.mockRejectedValueOnce(new Error('credential types'));
			const onInitializeError = vi.fn();
			mockedStore(useUIStore).modalsById = {
				[CREDENTIAL_EDIT_MODAL_KEY]: { open: true, showAuthSelector: false, onInitializeError },
			} as never;

			renderComponent({
				props: { activeId: 'cred-defaults', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'edit' },
				pinia,
			});

			await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
			expect(onInitializeError).not.toHaveBeenCalled();
		});
	});

	describe('dependency pill', () => {
		const emptyCounts = {
			agentUsage: 0,
			credentialId: 0,
			dataTableId: 0,
			errorWorkflow: 0,
			errorWorkflowParent: 0,
			workflowCall: 0,
			workflowParent: 0,
		};

		const loadCredential = (id: string) => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.getCredentialData.mockResolvedValueOnce({
				id,
				name: 'Test credential',
				type: 'testApi',
				data: {},
				isManaged: false,
				sharedWithProjects: [],
				scopes: ['credential:read'],
				createdAt: '2025-05-13T10:45:45.588Z',
				updatedAt: '2025-05-15T12:36:01.826Z',
			});
		};

		test('shows the pill when workflows use the credential', async () => {
			vi.mocked(getResourceDependencyCounts).mockResolvedValueOnce({
				'cred-used': { ...emptyCounts, credentialId: 2 },
			});

			loadCredential('cred-used');
			const { findByTestId } = renderComponent({
				props: { activeId: 'cred-used', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'edit' },
			});

			expect(await findByTestId('credential-edit-dependents')).toHaveTextContent('2');
			expect(getResourceDependencyCounts).toHaveBeenCalledWith(
				expect.anything(),
				['cred-used'],
				'credential',
			);
		});

		test('hides the pill when nothing uses the credential', async () => {
			loadCredential('cred-unused');
			const { getByTestId, queryByTestId } = renderComponent({
				props: { activeId: 'cred-unused', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'edit' },
			});

			await retry(() => expect(getByTestId('credential-edit-dialog')).toBeInTheDocument());
			await waitFor(() =>
				expect(getResourceDependencyCounts).toHaveBeenCalledWith(
					expect.anything(),
					['cred-unused'],
					'credential',
				),
			);
			expect(queryByTestId('credential-edit-dependents')).not.toBeInTheDocument();
		});

		test('does not fetch dependencies for a new credential', async () => {
			const { getByTestId } = renderComponent({
				props: { modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'new' },
			});

			await retry(() => expect(getByTestId('editCredential-modal')).toBeInTheDocument());
			expect(getResourceDependencyCounts).not.toHaveBeenCalled();
		});
	});

	describe('external secrets', () => {
		it('should fetch secrets on mount', async () => {
			const externalSecretsStore = mockedStore(useExternalSecretsStore);
			const projectsStore = mockedStore(useProjectsStore);
			projectsStore.personalProject = {
				id: 'personal-project',
				name: 'Personal',
				type: 'personal',
				icon: null,
				createdAt: '',
				updatedAt: '',
				relations: [],
				scopes: [],
				rolesManaged: false,
			};

			renderComponent({
				props: { modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'new' },
			});

			await waitFor(() => {
				expect(externalSecretsStore.fetchSecretsForProject).toHaveBeenCalledTimes(1);
				expect(externalSecretsStore.fetchSecretsForProject).toHaveBeenCalledWith(
					'personal-project',
				);
			});
		});

		it('should not block modal mount when secrets fetch fails', async () => {
			const externalSecretsStore = mockedStore(useExternalSecretsStore);
			externalSecretsStore.fetchSecretsForProject.mockRejectedValue(new Error('Network error'));

			const projectsStore = mockedStore(useProjectsStore);
			projectsStore.personalProject = {
				id: 'personal-project',
				name: 'Personal',
				type: 'personal',
				icon: null,
				createdAt: '',
				updatedAt: '',
				relations: [],
				scopes: [],
				rolesManaged: false,
			};

			const { getByTestId } = renderComponent({
				props: { modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'new' },
			});

			await waitFor(() => {
				expect(getByTestId('credential-edit-dialog')).toBeInTheDocument();
			});
		});

		it('should stop loading when credential loading fails', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.getCredentialData.mockRejectedValueOnce(new Error('Failed to load'));

			const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

			const { getByTestId } = renderComponent({
				props: {
					activeId: 'missing-credential',
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'edit',
				},
			});

			try {
				await waitFor(() => {
					expect(credentialsStore.getCredentialData).toHaveBeenCalled();
					expect(getByTestId('credential-edit-dialog')).toBeInTheDocument();
				});
			} finally {
				consoleErrorSpy.mockRestore();
			}
		});
	});

	describe('managed credential scope hiding', () => {
		const discordOAuth2Api: ICredentialType = {
			name: 'discordOAuth2Api',
			extends: ['oAuth2Api'],
			displayName: 'Discord OAuth2 API',
			documentationUrl: 'discord',
			properties: [
				{
					displayName: 'Custom Scopes',
					name: 'customScopes',
					type: 'boolean',
					default: false,
				},
				{
					displayName: 'Custom Scopes Notice',
					name: 'customScopesNotice',
					type: 'notice',
					default: '',
					displayOptions: { show: { customScopes: [true] } },
				},
				{
					displayName: 'Enabled Scopes',
					name: 'enabledScopes',
					type: 'string',
					default: 'identify guilds',
					displayOptions: { show: { customScopes: [true] } },
				},
			],
			iconUrl: '',
			supportedNodes: [],
		};

		const setupStores = (isManaged: boolean) => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.getCredentialData.mockResolvedValueOnce({
				// @ts-expect-error data is decrypted
				data: { customScopes: true, scope: 'identify guilds' },
				createdAt: '2026-05-12T10:00:00.000Z',
				updatedAt: '2026-05-12T10:00:00.000Z',
				id: 'cred-1',
				name: 'Discord account',
				type: 'discordOAuth2Api',
				isManaged,
				sharedWithProjects: [],
				scopes: ['credential:update'],
				oauthTokenData: false,
			});

			credentialsStore.state.credentials = {
				'cred-1': {
					id: 'cred-1',
					name: 'Discord account',
					type: 'discordOAuth2Api',
					isManaged,
				} as ICredentialsResponse,
			};

			credentialsStore.state.credentialTypes = {
				[oAuth2Api.name]: oAuth2Api,
				[discordOAuth2Api.name]: discordOAuth2Api,
			};

			return credentialsStore;
		};

		test('hides Scope, Custom Scopes, Enabled Scopes and notice when credential is managed', async () => {
			const credentialsStore = setupStores(true);

			const { queryByText } = renderComponent({
				props: {
					activeId: 'cred-1',
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'edit',
				},
			});

			await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());

			expect(queryByText('Scope')).not.toBeInTheDocument();
			expect(queryByText('Custom Scopes')).not.toBeInTheDocument();
			expect(queryByText('Enabled Scopes')).not.toBeInTheDocument();
			expect(queryByText('Custom Scopes Notice')).not.toBeInTheDocument();
		});

		test('shows Custom Scopes and dependent fields when credential is not managed', async () => {
			const credentialsStore = setupStores(false);

			const { queryByText } = renderComponent({
				props: {
					activeId: 'cred-1',
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'edit',
				},
			});

			await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());

			await retry(() => expect(queryByText('Custom Scopes')).toBeInTheDocument());
			expect(queryByText('Enabled Scopes')).toBeInTheDocument();
		});

		const discordOAuth2ApiManagedCapable: ICredentialType = {
			...discordOAuth2Api,
			__overwrittenProperties: ['clientId', 'clientSecret'],
		};

		const setupManagedCapableStores = (credentialData: Record<string, unknown>) => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.getCredentialData.mockResolvedValueOnce({
				// @ts-expect-error data is decrypted
				data: credentialData,
				createdAt: '2026-05-12T10:00:00.000Z',
				updatedAt: '2026-05-12T10:00:00.000Z',
				id: 'cred-2',
				name: 'Discord account',
				type: 'discordOAuth2Api',
				isManaged: false,
				sharedWithProjects: [],
				scopes: ['credential:update'],
				oauthTokenData: false,
			});

			credentialsStore.state.credentials = {
				'cred-2': {
					id: 'cred-2',
					name: 'Discord account',
					type: 'discordOAuth2Api',
					isManaged: false,
				} as ICredentialsResponse,
			};

			credentialsStore.state.credentialTypes = {
				[oAuth2Api.name]: oAuth2Api,
				[discordOAuth2ApiManagedCapable.name]: discordOAuth2ApiManagedCapable,
			};

			const workflowsStore = mockedStore(useWorkflowsStore);
			workflowsStore.workflowId = 'test-workflow-id';
			const ndvStore = mockedStore(useNDVStore, createWorkflowDocumentId('test-workflow-id'));
			ndvStore.activeNode = {
				name: 'DiscordTest',
				type: 'n8n-nodes-base.discord',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			} as INode;

			const nodeTypesStore = mockedStore(useNodeTypesStore);
			nodeTypesStore.getNodeType = () =>
				({
					displayName: 'Discord',
					name: 'n8n-nodes-base.discord',
					group: ['output'],
					version: 1,
					description: 'Discord',
					defaults: { name: 'Discord' },
					inputs: ['main'],
					outputs: ['main'],
					credentials: [{ name: 'discordOAuth2Api', required: true }],
					properties: [],
				}) as unknown as INodeTypeDescription;

			return credentialsStore;
		};

		test('hides scope fields when managed OAuth is available and user has not opted into custom OAuth', async () => {
			const credentialsStore = setupManagedCapableStores({ grantType: 'authorizationCode' });

			const { queryByText } = renderComponent({
				props: {
					activeId: 'cred-2',
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'edit',
				},
			});

			await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());

			expect(queryByText('Scope')).not.toBeInTheDocument();
			expect(queryByText('Custom Scopes')).not.toBeInTheDocument();
			expect(queryByText('Enabled Scopes')).not.toBeInTheDocument();
			expect(queryByText('Custom Scopes Notice')).not.toBeInTheDocument();
		});

		test('shows scope fields when enabled for the managed OAuth credential type', async () => {
			const credentialsStore = setupManagedCapableStores({
				grantType: 'authorizationCode',
				customScopes: true,
			});
			credentialsStore.state.credentialTypes[discordOAuth2ApiManagedCapable.name] = {
				...discordOAuth2ApiManagedCapable,
				__showManagedOAuthScopes: true,
			};

			const { queryByText } = renderComponent({
				props: {
					activeId: 'cred-2',
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'edit',
				},
			});

			await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());

			expect(queryByText('Custom Scopes')).toBeInTheDocument();
			expect(queryByText('Enabled Scopes')).toBeInTheDocument();
		});

		test('shows scope fields when managed OAuth is available but user has provided their own clientId/clientSecret', async () => {
			const credentialsStore = setupManagedCapableStores({
				grantType: 'authorizationCode',
				clientId: 'my-client-id',
				clientSecret: 'my-client-secret',
				customScopes: true,
			});

			const { queryByText } = renderComponent({
				props: {
					activeId: 'cred-2',
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'edit',
				},
			});

			await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());

			await retry(() => expect(queryByText('Custom Scopes')).toBeInTheDocument());
			expect(queryByText('Enabled Scopes')).toBeInTheDocument();
		});

		test('hides scope fields for a managed-capable credential edited from the list (no active node context)', async () => {
			const credentialsStore = setupStores(false);
			credentialsStore.state.credentialTypes = {
				[oAuth2Api.name]: oAuth2Api,
				[discordOAuth2ApiManagedCapable.name]: discordOAuth2ApiManagedCapable,
			};

			const { queryByText } = renderComponent({
				props: {
					activeId: 'cred-1',
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'edit',
				},
			});

			await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());

			expect(queryByText('Scope')).not.toBeInTheDocument();
			expect(queryByText('Custom Scopes')).not.toBeInTheDocument();
			expect(queryByText('Enabled Scopes')).not.toBeInTheDocument();
			expect(queryByText('Custom Scopes Notice')).not.toBeInTheDocument();
		});

		it('should not block modal when external hooks throw', async () => {
			window.n8nExternalHooks = {
				credentialsEdit: {
					credentialModalOpened: [
						() => {
							throw new Error('plugin error');
						},
					],
				},
			};

			const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

			const { getByTestId } = renderComponent({
				props: { modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'new' },
			});

			try {
				// Wait for the modal to appear and loading to finish
				await waitFor(() => {
					expect(getByTestId('editCredential-modal')).toBeInTheDocument();
					expect(getByTestId('credential-edit-dialog')).toBeInTheDocument();
				});

				// The hook error is logged asynchronously; wait for it
				await waitFor(() => {
					expect(consoleErrorSpy).toHaveBeenCalledWith(
						'[CredentialEdit] External hooks execution failed',
						expect.any(Error),
					);
				});
			} finally {
				consoleErrorSpy.mockRestore();
				delete window.n8nExternalHooks;
			}
		});
	});

	const alphaCredType: ICredentialType = {
		name: 'alphaApi',
		displayName: 'Alpha API',
		properties: [
			{
				displayName: 'Alpha Key',
				name: 'alphaKey',
				type: 'string',
				default: '',
			},
		],
	};

	const betaCredType: ICredentialType = {
		name: 'betaApi',
		displayName: 'Beta API',
		properties: [
			{
				displayName: 'Beta Token',
				name: 'betaToken',
				type: 'string',
				default: '',
			},
		],
	};

	// Renders the new-credential modal (auth selector on) requesting the beta type
	// of an alpha/beta node; returns the credentials store for assertions.
	const renderDualCredModal = (mockNodeType: INodeTypeDescription) => {
		const pinia = createTestingPinia({
			initialState: {
				[STORES.UI]: {
					modalStateById: {
						[CREDENTIAL_EDIT_MODAL_KEY]: {
							open: true,
							showAuthSelector: true,
						},
					},
				},
				[STORES.SETTINGS]: {
					settings: {
						enterprise: {
							sharing: true,
							externalSecrets: false,
						},
						templates: {
							host: '',
						},
					},
				},
				[STORES.PROJECTS]: {
					personalProject: {
						id: 'personal-project',
						type: 'personal',
						scopes: ['credential:create', 'credential:read'],
					},
				},
			},
		});

		const credStore = mockedStore(useCredentialsStore);
		credStore.state.credentialTypes = {
			alphaApi: alphaCredType,
			betaApi: betaCredType,
		};
		credStore.getNewCredentialName.mockResolvedValue('Beta API');

		const workflowsStore = mockedStore(useWorkflowsStore);
		workflowsStore.workflowId = 'test-workflow-id';
		const ndvStore = mockedStore(useNDVStore, createWorkflowDocumentId('test-workflow-id'));
		ndvStore.activeNode = {
			name: mockNodeType.displayName,
			type: mockNodeType.name,
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		} as INode;

		const nodeTypesStore = mockedStore(useNodeTypesStore);
		nodeTypesStore.getNodeType = () => mockNodeType;

		renderComponent({
			props: {
				activeId: 'betaApi',
				modalName: CREDENTIAL_EDIT_MODAL_KEY,
				mode: 'new',
			},
			pinia,
		});

		return credStore;
	};

	test('should use the requested credential type when node has multiple credential types', async () => {
		const credStore = renderDualCredModal({
			displayName: 'Dual Credential Test',
			name: 'n8n-nodes-base.dualCredTest',
			group: ['transform'],
			version: 1,
			description: 'Test node',
			defaults: { name: 'Dual Credential Test' },
			inputs: ['main'],
			outputs: ['main'],
			credentials: [
				{ name: 'alphaApi', required: true },
				{ name: 'betaApi', required: true },
			],
			properties: [],
		} as unknown as INodeTypeDescription);

		await retry(() =>
			expect(credStore.getNewCredentialName).toHaveBeenCalledWith({
				credentialTypeName: 'betaApi',
			}),
		);
	});

	test('should use the requested credential type when the node has multiple auth options', async () => {
		const credStore = renderDualCredModal({
			displayName: 'Dual Auth Test',
			name: 'n8n-nodes-base.dualAuthTest',
			group: ['transform'],
			version: 1,
			description: 'Test node',
			defaults: { name: 'Dual Auth Test' },
			inputs: ['main'],
			outputs: ['main'],
			credentials: [
				{
					name: 'alphaApi',
					required: true,
					displayOptions: { show: { authentication: ['alpha'] } },
				},
				{
					name: 'betaApi',
					required: true,
					displayOptions: { show: { authentication: ['beta'] } },
				},
			],
			properties: [
				{
					displayName: 'Authentication',
					name: 'authentication',
					type: 'options',
					options: [
						{ name: 'Alpha', value: 'alpha' },
						{ name: 'Beta', value: 'beta' },
					],
					default: 'alpha',
				},
			],
		} as unknown as INodeTypeDescription);

		await retry(() =>
			expect(credStore.getNewCredentialName).toHaveBeenCalledWith({
				credentialTypeName: 'betaApi',
			}),
		);
	});

	describe('switching auth type on an existing credential', () => {
		const serviceAccountApi: ICredentialType = {
			name: 'serviceAccountApi',
			displayName: 'Service Account',
			properties: [{ displayName: 'Private Key', name: 'privateKey', type: 'string', default: '' }],
		};

		const managedOAuthApi: ICredentialType = {
			name: 'managedOAuthApi',
			extends: ['oAuth2Api'],
			displayName: 'Managed OAuth2 API',
			__overwrittenProperties: ['clientId', 'clientSecret'],
			properties: [
				{
					displayName: 'Grant Type',
					name: 'grantType',
					type: 'hidden',
					default: 'authorizationCode',
				},
				{
					displayName: 'Authorization URL',
					name: 'authUrl',
					type: 'hidden',
					default: 'https://example.com/auth',
				},
				{
					displayName: 'Access Token URL',
					name: 'accessTokenUrl',
					type: 'hidden',
					default: 'https://example.com/token',
				},
			],
			iconUrl: '',
			supportedNodes: [],
		};

		const dualAuthNodeType = {
			displayName: 'Dual Auth Switch Test',
			name: 'n8n-nodes-base.dualAuthSwitchTest',
			group: ['transform'],
			version: 1,
			description: 'Test node',
			defaults: { name: 'Dual Auth Switch Test' },
			inputs: ['main'],
			outputs: ['main'],
			credentials: [
				{
					name: 'serviceAccountApi',
					required: true,
					displayOptions: { show: { authentication: ['serviceAccount'] } },
				},
				{
					name: 'managedOAuthApi',
					required: true,
					displayOptions: { show: { authentication: ['oAuth2'] } },
				},
			],
			properties: [
				{
					displayName: 'Authentication',
					name: 'authentication',
					type: 'options',
					options: [
						{ name: 'Service Account', value: 'serviceAccount' },
						{ name: 'OAuth2', value: 'oAuth2' },
					],
					default: 'serviceAccount',
				},
			],
		} as unknown as INodeTypeDescription;

		// The credential was saved as a Service Account; its data carries no OAuth
		// token of its own, but a prior connection under a different auth method
		// can still leak into `oauthTokenData` (see credentials.service.ts unredact).
		const setupStores = () => {
			const pinia = createTestingPinia({
				initialState: {
					[STORES.UI]: {
						modalStateById: {
							[CREDENTIAL_EDIT_MODAL_KEY]: { open: true },
						},
					},
					[STORES.SETTINGS]: {
						settings: {
							enterprise: { sharing: true, externalSecrets: false },
							templates: { host: '' },
						},
					},
				},
			});

			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.getCredentialData.mockResolvedValueOnce({
				// @ts-expect-error data is decrypted
				data: { privateKey: 'secret-key', oauthTokenData: { access_token: 'stale-token' } },
				createdAt: '2026-06-01T10:00:00.000Z',
				updatedAt: '2026-06-01T10:00:00.000Z',
				id: 'cred-switch',
				name: 'Dual Auth account',
				type: 'serviceAccountApi',
				isManaged: false,
				sharedWithProjects: [],
				scopes: ['credential:update'],
				oauthTokenData: false,
			});

			credentialsStore.state.credentialTypes = {
				[oAuth2Api.name]: oAuth2Api,
				[serviceAccountApi.name]: serviceAccountApi,
				[managedOAuthApi.name]: managedOAuthApi,
			};
			credentialsStore.getNewCredentialName.mockResolvedValue('Dual Auth account');

			const workflowsStore = mockedStore(useWorkflowsStore);
			workflowsStore.workflowId = 'test-workflow-id';
			const ndvStore = mockedStore(useNDVStore, createWorkflowDocumentId('test-workflow-id'));
			ndvStore.activeNode = {
				id: 'dual-auth-switch-test-node',
				name: 'DualAuthSwitchTest',
				type: 'n8n-nodes-base.dualAuthSwitchTest',
				typeVersion: 1,
				position: [0, 0],
				parameters: { authentication: 'serviceAccount' },
			} as INode;

			const nodeTypesStore = mockedStore(useNodeTypesStore);
			nodeTypesStore.getNodeType = () => dualAuthNodeType;

			return { credentialsStore, pinia };
		};

		test('enables Save and clears the stale connection banner after switching auth method', async () => {
			const { credentialsStore, pinia } = setupStores();

			const { getByTestId, queryByTestId } = renderComponent({
				props: {
					activeId: 'cred-switch',
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'edit',
				},
				pinia,
			});

			await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
			await retry(() => expect(getByTestId('select-managed-oauth-auth')).toBeInTheDocument());

			// Nothing has been edited on the loaded credential yet: Save stays disabled.
			await retry(() =>
				expect(within(getByTestId('credential-save-button')).getByRole('button')).toBeDisabled(),
			);

			await userEvent.click(getByTestId('select-managed-oauth-auth'));

			await retry(() =>
				expect(
					within(getByTestId('credential-save-button')).getByRole('button'),
				).not.toBeDisabled(),
			);
			await retry(() => expect(queryByTestId('oauth-connect-success-banner')).not.toBeVisible());
		});

		test('keeps the suggested name of a new credential after switching auth method', async () => {
			const { credentialsStore, pinia } = setupStores();
			credentialsStore.getDedupedCredentialName.mockResolvedValue('Suggested name');
			mockedStore(useUIStore).modalsById = {
				[CREDENTIAL_EDIT_MODAL_KEY]: {
					open: true,
					showAuthSelector: true,
					suggestedName: 'Suggested name',
				},
			} as never;
			mockedStore(useProjectsStore).personalProject = {
				id: 'personal-project',
				type: 'personal',
				scopes: ['credential:create', 'credential:read'],
			} as Project;

			const { getByTestId } = renderComponent({
				props: {
					activeId: 'serviceAccountApi',
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'new',
				},
				pinia,
			});

			await retry(() => expect(getByTestId('credential-name')).toHaveTextContent('Suggested name'));

			await userEvent.click(getByTestId('select-managed-oauth-auth'));

			await retry(() => expect(getByTestId('credential-mode-selector-stub')).toBeInTheDocument());
			expect(credentialsStore.getNewCredentialName).not.toHaveBeenCalled();
			expect(getByTestId('credential-name')).toHaveTextContent('Suggested name');
		});

		describe('from a custom OAuth app to the managed app', () => {
			// The NDV opens the modal with a node; the Credentials list opens it without one.
			const setupCustomOAuthCredential = ({ withNode }: { withNode: boolean }) => {
				const { credentialsStore, pinia } = setupStores();
				credentialsStore.getCredentialData.mockReset();
				credentialsStore.getCredentialData.mockResolvedValueOnce({
					// @ts-expect-error data is decrypted
					data: {
						grantType: 'authorizationCode',
						clientId: 'custom-client-id',
						clientSecret: 'custom-client-secret',
						oauthTokenData: { access_token: 'custom-app-token' },
					},
					createdAt: '2026-06-01T10:00:00.000Z',
					updatedAt: '2026-06-01T10:00:00.000Z',
					id: 'cred-custom',
					name: 'Managed OAuth account',
					type: 'managedOAuthApi',
					isManaged: false,
					sharedWithProjects: [],
					scopes: ['credential:update'],
					oauthTokenData: true,
				});
				credentialsStore.updateCredential.mockResolvedValue(
					createCredentialResponse({ id: 'cred-custom', type: 'managedOAuthApi' }),
				);

				const ndvStore = mockedStore(useNDVStore, createWorkflowDocumentId('test-workflow-id'));
				ndvStore.activeNode = withNode
					? ({
							id: 'dual-auth-switch-test-node',
							name: 'DualAuthSwitchTest',
							type: 'n8n-nodes-base.dualAuthSwitchTest',
							typeVersion: 1,
							position: [0, 0],
							parameters: { authentication: 'oAuth2' },
						} as INode)
					: null;

				const view = renderComponent({
					props: { activeId: 'cred-custom', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'edit' },
					pinia,
					global: {
						stubs: {
							CredentialSharing: {
								emits: ['update:modelValue'],
								template: `<button
									data-test-id="share-with-project-stub"
									@click="$emit('update:modelValue', [{ id: 'project-2', name: 'Acme team', type: 'team' }])"
								/>`,
							},
						},
					},
				});

				const save = async () => {
					await userEvent.click(
						within(view.getByTestId('credential-save-button')).getByRole('button'),
					);
					await waitFor(() => expect(credentialsStore.updateCredential).toHaveBeenCalled());
					return credentialsStore.updateCredential.mock.lastCall?.[0].data.data;
				};

				return { credentialsStore, view, save };
			};

			test.each([
				{ source: 'a node', withNode: true },
				{ source: 'the Credentials list', withNode: false },
			])(
				'removes the custom client fields from the save when opened from $source',
				async ({ withNode }) => {
					const { credentialsStore, view, save } = setupCustomOAuthCredential({ withNode });
					await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());

					await userEvent.click(await view.findByTestId('select-managed-oauth-auth'));
					const data = await save();

					expect(data).not.toHaveProperty('clientId');
					expect(data).not.toHaveProperty('clientSecret');
				},
			);

			test('restores the custom client fields when the user selects the custom app again', async () => {
				const { credentialsStore, view, save } = setupCustomOAuthCredential({ withNode: false });
				await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());

				await userEvent.click(await view.findByTestId('select-managed-oauth-auth'));
				await userEvent.click(view.getByTestId('select-custom-oauth-auth'));
				const data = await save();

				expect(data).toMatchObject({
					clientId: 'custom-client-id',
					clientSecret: 'custom-client-secret',
				});
			});

			test('keeps a sharing change made between two mode switches', async () => {
				const { credentialsStore, view, save } = setupCustomOAuthCredential({ withNode: false });
				await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());

				await userEvent.click(await view.findByTestId('select-managed-oauth-auth'));
				await userEvent.click(view.getByText('Sharing'));
				await userEvent.click(await view.findByTestId('share-with-project-stub'));
				await userEvent.click(view.getByText('Connection'));
				await userEvent.click(await view.findByTestId('select-custom-oauth-auth'));
				await save();

				expect(credentialsStore.updateCredential.mock.lastCall?.[0].data).toMatchObject({
					sharedWithProjects: [{ id: 'project-2', name: 'Acme team', type: 'team' }],
				});
			});
		});
	});

	describe('automatic OAuth mode', () => {
		const automaticOAuthApi: ICredentialType = {
			name: 'automaticOAuthApi',
			extends: ['oAuth2Api'],
			displayName: 'Automatic OAuth2 API',
			dynamicClientRegistration: true,
			properties: [
				{
					displayName: 'Server URL',
					name: 'serverUrl',
					type: 'hidden',
					default: 'https://auth.example.com',
				},
				{
					displayName: 'Grant Type',
					name: 'grantType',
					type: 'hidden',
					default: 'authorizationCode',
				},
				{
					displayName: 'Use Dynamic Client Registration',
					name: 'useDynamicClientRegistration',
					type: 'hidden',
					default: false,
				},
				{
					displayName: 'Client ID',
					name: 'clientId',
					type: 'string',
					default: '',
					displayOptions: { show: { useDynamicClientRegistration: [false] } },
				},
				// Shows in both modes, so it marks a rendered form.
				{ displayName: 'Workspace', name: 'workspace', type: 'string', default: '' },
			],
			iconUrl: '',
			supportedNodes: [],
		};

		const setupStores = (credentialData?: Record<string, unknown>) => {
			// Other tests leave stores behind in the shared pinia, for example an active node.
			const pinia = createTestingPinia({
				initialState: {
					[STORES.UI]: { modalStateById: { [CREDENTIAL_EDIT_MODAL_KEY]: { open: true } } },
					[STORES.SETTINGS]: {
						settings: {
							enterprise: { sharing: true, externalSecrets: false },
							templates: { host: '' },
						},
					},
					[STORES.PROJECTS]: {
						personalProject: {
							id: 'personal-project',
							type: 'personal',
							scopes: ['credential:create'],
						},
					},
				},
			});
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.state.credentialTypes = {
				[oAuth2Api.name]: oAuth2Api,
				[automaticOAuthApi.name]: automaticOAuthApi,
			};
			credentialsStore.getNewCredentialName.mockResolvedValue('Automatic account');
			if (credentialData) {
				credentialsStore.getCredentialData.mockResolvedValueOnce({
					// @ts-expect-error data is decrypted
					data: credentialData,
					createdAt: '2026-10-30T10:00:00.000Z',
					updatedAt: '2026-10-30T10:00:00.000Z',
					id: 'cred-automatic',
					name: 'Automatic account',
					type: automaticOAuthApi.name,
					isManaged: false,
					sharedWithProjects: [],
					scopes: ['credential:update'],
					oauthTokenData: false,
				});
			}
			return { credentialsStore, pinia };
		};

		const waitForForm = async (view: ReturnType<typeof renderComponent>) =>
			await retry(() => expect(view.queryByText('Workspace')).toBeInTheDocument());

		test('starts a new credential in Automatic mode', async () => {
			const { pinia } = setupStores();

			const view = renderComponent({
				props: {
					activeId: automaticOAuthApi.name,
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'new',
				},
				pinia,
			});
			await waitForForm(view);

			expect(view.queryByText('Client ID')).not.toBeInTheDocument();
		});

		test('opens a credential without a stored choice in Custom mode', async () => {
			const { credentialsStore, pinia } = setupStores({
				clientId: 'own-client-id',
				clientSecret: 'own-client-secret',
			});

			const view = renderComponent({
				props: { activeId: 'cred-automatic', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'edit' },
				pinia,
			});
			await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());

			await retry(() => expect(view.queryByText('Client ID')).toBeInTheDocument());
		});

		test('opens a credential saved in Automatic mode in Automatic mode', async () => {
			const { credentialsStore, pinia } = setupStores({
				useDynamicClientRegistration: true,
				clientId: 'registered-client-id',
			});

			const view = renderComponent({
				props: { activeId: 'cred-automatic', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'edit' },
				pinia,
			});
			await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
			await waitForForm(view);

			expect(view.queryByText('Client ID')).not.toBeInTheDocument();
		});
	});

	describe('saving credentials', () => {
		const createPiniaForSaveTest = (
			credentialModalState: Partial<NewCredentialsModal> = {},
			projectsState: Record<string, unknown> = {},
		) =>
			createTestingPinia({
				initialState: {
					[STORES.UI]: {
						modalStateById: {
							[CREDENTIAL_EDIT_MODAL_KEY]: {
								open: true,
								showAuthSelector: false,
								...credentialModalState,
							},
						},
					},
					[STORES.SETTINGS]: {
						settings: {
							enterprise: {
								sharing: true,
								externalSecrets: false,
							},
							templates: {
								host: '',
							},
						},
					},
					[STORES.PROJECTS]: {
						personalProject: {
							id: 'personal-project',
							type: 'personal',
							scopes: ['credential:create', 'credential:read', 'credential:update'],
						},
						...projectsState,
					},
				},
			});

		const setupNewCredential = (
			credentialType: ICredentialType,
			credentialModalState: Partial<NewCredentialsModal> = {},
			projectsState: Record<string, unknown> = {},
		) => {
			const pinia = createPiniaForSaveTest(credentialModalState, projectsState);
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.state.credentialTypes = {
				[credentialType.name]: credentialType,
			};
			credentialsStore.getNewCredentialName.mockResolvedValue(
				`${credentialType.displayName} account`,
			);
			credentialsStore.createNewCredential.mockResolvedValue(
				createCredentialResponse({
					type: credentialType.name,
					name: `${credentialType.displayName} account`,
				}),
			);

			const uiStore = mockedStore(useUIStore);

			return { credentialsStore, pinia, uiStore };
		};

		test('keeps Save disabled until the default name loads, then saves with that name', async () => {
			const { credentialsStore, pinia } = setupNewCredential({
				name: 'testApi',
				displayName: 'Test API',
				properties: [
					{
						name: 'apiKey',
						displayName: 'API Key',
						type: 'string',
						placeholder: 'Enter key',
						default: '',
						required: true,
					},
				],
			});
			let resolveName: (name: string) => void = () => {};
			credentialsStore.getNewCredentialName.mockReturnValue(
				new Promise<string>((resolve) => {
					resolveName = resolve;
				}),
			);
			const view = renderComponent({
				props: { activeId: 'testApi', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'new' },
				pinia,
			});
			await userEvent.type(await view.findByPlaceholderText('Enter key'), 'key');
			const save = within(view.getByTestId('credential-save-button')).getByRole('button');

			expect(save).toBeDisabled();

			resolveName('Test API account');
			await waitFor(() => expect(save).toBeEnabled());
			await userEvent.click(save);
			await waitFor(() =>
				expect(credentialsStore.createNewCredential).toHaveBeenCalledWith(
					expect.objectContaining({ name: 'Test API account' }),
					'personal-project',
					undefined,
				),
			);
		});

		// A user can click outside the dialog to dismiss a password manager popup.
		test('does not discard an unsaved token when the user clicks the dialog overlay', async () => {
			const { pinia, uiStore } = setupNewCredential({
				name: 'testApi',
				displayName: 'Test API',
				properties: [
					{
						name: 'accessToken',
						displayName: 'Access Token',
						type: 'string',
						typeOptions: { password: true },
						placeholder: 'Enter token',
						default: '',
						required: true,
					},
				],
			});
			const view = renderComponent({
				props: { activeId: 'testApi', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'new' },
				pinia,
			});
			const save = await view.findByRole('button', { name: 'Save' });
			expect(save).toBeDisabled();
			await userEvent.type(await view.findByPlaceholderText('Enter token'), 'draft-token');
			await waitFor(() => expect(save).toBeEnabled());

			const overlay = document.querySelector('[data-dialog-overlay]');
			if (!overlay) throw new Error('Dialog overlay was not rendered');
			await userEvent.click(overlay);
			expect(uiStore.closeModal).not.toHaveBeenCalledWith(CREDENTIAL_EDIT_MODAL_KEY);
			expect(confirmMock).not.toHaveBeenCalled();

			const close = view.getByTestId('dialog-close-button');
			confirmMock.mockResolvedValueOnce('confirm'); // Keep Editing
			await userEvent.click(close);
			expect(confirmMock).toHaveBeenCalledWith(
				expect.any(String),
				'Close without saving?',
				expect.objectContaining({ confirmButtonText: 'Keep Editing', cancelButtonText: 'Close' }),
			);
			expect(uiStore.closeModal).not.toHaveBeenCalledWith(CREDENTIAL_EDIT_MODAL_KEY);
			expect(view.getByPlaceholderText('Enter token')).toHaveValue('draft-token');

			confirmMock.mockResolvedValueOnce('close'); // Dismiss the prompt with Escape
			await userEvent.click(close);
			expect(uiStore.closeModal).not.toHaveBeenCalledWith(CREDENTIAL_EDIT_MODAL_KEY);

			confirmMock.mockResolvedValueOnce('cancel'); // Close
			await userEvent.click(close);
			expect(uiStore.closeModal).toHaveBeenCalledWith(CREDENTIAL_EDIT_MODAL_KEY);
		});

		it.each([
			{ agentUi: true, accepted: true },
			{ agentUi: true, accepted: false },
			{ agentUi: false, accepted: true },
		])(
			'uses the credential help for its surface (Agent UI: $agentUi, accepted: $accepted)',
			async ({ agentUi, accepted }) => {
				isAgentUi.value = agentUi;
				const panelHelp = vi.fn().mockResolvedValue(accepted);
				getAgentCredentialHelp.mockReturnValue(panelHelp);
				const chatHelp = vi.fn().mockResolvedValue(true);
				const credentialType: ICredentialType = {
					name: 'testApi',
					displayName: 'Test API',
					properties: [{ displayName: 'API Key', name: 'apiKey', type: 'string', default: '' }],
				};
				const { pinia, uiStore } = setupNewCredential(credentialType, {
					instanceAiCredentialHelp: chatHelp,
				});
				const view = renderComponent({
					props: { activeId: 'testApi', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'new' },
					pinia,
				});
				const helpButton = await view.findByTestId('credential-edit-instance-ai-help-button');
				await userEvent.click(within(helpButton).getByRole('button'));

				await waitFor(() => {
					expect(agentUi ? panelHelp : chatHelp).toHaveBeenCalledWith(
						expect.objectContaining({ credentialType: 'testApi', displayName: 'Test API' }),
					);
				});
				expect(agentUi ? chatHelp : panelHelp).not.toHaveBeenCalled();
				if (accepted || !agentUi) {
					expect(uiStore.closeModal).toHaveBeenCalledWith(CREDENTIAL_EDIT_MODAL_KEY);
				} else {
					expect(uiStore.closeModal).not.toHaveBeenCalled();
				}
			},
		);

		const setupGatewayCredentialError = async ({
			contextNode = {
				id: 'node-1',
				name: 'Test node',
				type: 'n8n-nodes-base.test',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
				credentials: {
					testApi: { id: 'cred-1', name: 'Test API account' },
					otherApi: { id: 'cred-2', name: 'Other API account' },
				},
			},
			activeTab = 'connection',
			balance = 1,
			eligible = true,
			includeAssignmentContext = true,
		}: {
			contextNode?: INode;
			activeTab?: 'connection' | 'sharing';
			balance?: number;
			eligible?: boolean;
			includeAssignmentContext?: boolean;
		} = {}) => {
			const credentialType = {
				name: 'testApi',
				displayName: 'Test API',
				properties: [],
				test: { request: {} },
			} as unknown as ICredentialType;
			const modalState: Partial<NewCredentialsModal> = {
				closeOnSave: true,
				workflowId: 'test-workflow-id',
				...(includeAssignmentContext ? { contextNode, nodeName: contextNode.name } : {}),
			};
			const { credentialsStore, pinia, uiStore } = setupNewCredential(credentialType, modalState);
			credentialsStore.testCredential.mockResolvedValue({
				status: 'Error',
				message: 'Could not connect',
			});
			aiGatewayBalance.value = balance;
			aiGatewayEnabled.value = true;
			mockedStore(useAiGatewayStore).isNodeEligible.mockReturnValue(eligible);

			const workflowsStore = mockedStore(useWorkflowsStore);
			workflowsStore.workflowId = 'test-workflow-id';
			if (!includeAssignmentContext) {
				mockedStore(useNDVStore, createWorkflowDocumentId('test-workflow-id')).activeNode =
					contextNode;
			}
			const workflowDocumentStore = mockedStore(
				useWorkflowDocumentStore,
				createWorkflowDocumentId('test-workflow-id'),
			);
			workflowDocumentStore.getNodeById = vi.fn(() => contextNode);
			mockedStore(useNodeTypesStore).getNodeType = () => ({
				displayName: 'Test',
				name: contextNode.type,
				group: [],
				version: 1,
				description: '',
				defaults: { name: 'Test' },
				inputs: [],
				outputs: [],
				properties: [],
				credentials: [{ name: credentialType.name, required: true }],
			});

			const rendered = renderComponent({
				props: {
					activeId: credentialType.name,
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'new',
				},
				pinia,
			});

			await waitFor(() => expect(credentialsStore.getNewCredentialName).toHaveBeenCalled());
			if (activeTab === 'sharing') await userEvent.click(rendered.getByText('Sharing'));
			await userEvent.click(
				within(rendered.getByTestId('credential-save-button')).getByRole('button'),
			);
			await waitFor(() => expect(credentialsStore.testCredential).toHaveBeenCalled());

			return {
				...rendered,
				contextNode,
				credentialType,
				credentialsStore,
				uiStore,
				workflowDocumentStore,
			};
		};

		const setupExistingOAuthCredential = (
			credentialModalState: Partial<NewCredentialsModal> = {},
			dataOverrides: {
				scopes?: Scope[];
				isResolvable?: boolean;
				connectedByMe?: boolean;
				data?: Record<string, string>;
			} = {},
		) => {
			vi.stubGlobal('BroadcastChannel', BroadcastChannelMock);
			vi.stubGlobal(
				'open',
				vi.fn(() => ({ close: vi.fn(), closed: false, location: { href: '' } })),
			);

			const pinia = createPiniaForSaveTest(credentialModalState);
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.state.credentialTypes = {
				[oAuth2Api.name]: oAuth2Api,
			};
			credentialsStore.state.credentials = {
				'oauth-cred': createCredentialResponse({
					id: 'oauth-cred',
					name: 'OAuth account',
					type: oAuth2Api.name,
				}),
			};
			credentialsStore.getCredentialData.mockResolvedValueOnce({
				// @ts-expect-error data is decrypted
				data: dataOverrides.data ?? {
					grantType: 'authorizationCode',
					authUrl: 'https://auth.example.com',
					accessTokenUrl: 'https://token.example.com',
					clientId: 'client',
					clientSecret: 'secret',
				},
				createdAt: '2026-05-22T10:00:00.000Z',
				updatedAt: '2026-05-22T10:00:00.000Z',
				id: 'oauth-cred',
				name: 'OAuth account',
				type: oAuth2Api.name,
				isManaged: false,
				isResolvable: dataOverrides.isResolvable ?? false,
				connectedByMe: dataOverrides.connectedByMe,
				sharedWithProjects: [],
				scopes: dataOverrides.scopes ?? ['credential:update'],
				oauthTokenData: false,
			});
			credentialsStore.updateCredential.mockResolvedValue(
				createCredentialResponse({
					id: 'oauth-cred',
					name: 'OAuth account',
					type: oAuth2Api.name,
				}),
			);
			credentialsStore.oAuth2Authorize.mockResolvedValue('https://example.com/oauth');
			credentialsStore.fetchAllCredentials.mockResolvedValue([]);
			const uiStore = mockedStore(useUIStore);

			const renderResult = renderComponent({
				props: {
					activeId: 'oauth-cred',
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'edit',
				},
				pinia,
			});

			return { credentialsStore, uiStore, ...renderResult };
		};

		test('keeps the OAuth editor open when the user dismisses the connection prompt', async () => {
			const { findByTestId, uiStore } = setupExistingOAuthCredential();
			await findByTestId('quick-connect-button');
			const close = await findByTestId('dialog-close-button');

			confirmMock.mockResolvedValueOnce('close'); // Escape
			await userEvent.click(close);
			expect(confirmMock).toHaveBeenCalledWith(
				expect.any(String),
				'Close without connecting?',
				expect.objectContaining({ cancelButtonText: 'Close' }),
			);
			expect(uiStore.closeModal).not.toHaveBeenCalledWith(CREDENTIAL_EDIT_MODAL_KEY);

			confirmMock.mockResolvedValueOnce('cancel'); // Close
			await userEvent.click(close);
			expect(uiStore.closeModal).toHaveBeenCalledWith(CREDENTIAL_EDIT_MODAL_KEY);
		});

		test('retries loading a saved credential without creating it again', async () => {
			const credentialType: ICredentialType = {
				name: 'testApi',
				displayName: 'Test API',
				properties: [],
			};
			const createCredential = vi.fn().mockResolvedValue('source-id');
			const { credentialsStore, pinia, uiStore } = setupNewCredential(credentialType, {
				initialName: 'Source name',
				createCredential,
				notice: () => 'Saving creates Source project.',
				destination: {
					kind: 'pending',
					id: 'source-project',
					name: 'Source project',
					permissions: { create: true },
				},
			});
			credentialsStore.getCredentialData.mockRejectedValueOnce(new Error('Load failed'));
			const saved = createCredentialResponse({
				id: 'source-id',
				name: 'Source name',
				type: 'testApi',
				scopes: ['credential:update'],
			});
			credentialsStore.getCredentialData.mockResolvedValue(saved);
			credentialsStore.updateCredential.mockResolvedValue(saved);
			const { getByTestId, findByRole, queryByText } = renderComponent({
				props: { activeId: 'testApi', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'new' },
				pinia,
			});
			const save = await findByRole('button', { name: 'Save' });
			expect(queryByText('Saving creates Source project.')).toBeInTheDocument();
			await userEvent.click(save);
			const retryLoad = await findByRole('button', { name: 'Retry' });
			expect(createCredential).toHaveBeenCalledTimes(1);
			expect(uiStore.closeModal).not.toHaveBeenCalled();
			expect(save).toBeDisabled();
			await userEvent.click(retryLoad);
			await waitFor(() => expect(credentialsStore.getCredentialData).toHaveBeenCalledTimes(2));
			expect(credentialsStore.getCredentialData).toHaveBeenLastCalledWith({ id: 'source-id' });
			expect(createCredential).toHaveBeenCalledTimes(1);
			expect(credentialsStore.createNewCredential).not.toHaveBeenCalled();
			expect(queryByText('Sharing')).not.toBeInTheDocument();
			const name = getByTestId('credential-name');
			await userEvent.click(name);
			const input = name.querySelector('input');
			if (!input) throw new Error('Name input not found');
			await userEvent.clear(input);
			await userEvent.type(input, 'Updated name{Enter}');
			await userEvent.click(within(getByTestId('credential-save-button')).getByRole('button'));
			await waitFor(() =>
				expect(credentialsStore.updateCredential).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'source-id' }),
				),
			);
			expect(createCredential).toHaveBeenCalledTimes(1);
		});

		test('lets the bindings flow save a new credential on a protected instance', async () => {
			const credentialType: ICredentialType = {
				name: 'testApi',
				displayName: 'Test API',
				properties: [],
			};
			const createCredential = vi.fn().mockResolvedValue('source-id');
			const { credentialsStore, pinia } = setupNewCredential(credentialType, {
				createCredential,
				destination: {
					kind: 'pending',
					id: 'source-project',
					name: 'Source project',
					permissions: { create: true },
				},
			});
			mockedStore(useSourceControlStore).preferences.branchReadOnly = true;
			credentialsStore.getCredentialData.mockResolvedValue(
				createCredentialResponse({ id: 'source-id', type: 'testApi' }),
			);
			const { findByRole } = renderComponent({
				props: { activeId: 'testApi', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'new' },
				pinia,
			});
			const save = await findByRole('button', { name: 'Save' });
			expect(save).toBeEnabled();
			await userEvent.click(save);
			await waitFor(() =>
				expect(createCredential).toHaveBeenCalledWith(expect.anything(), 'source-project'),
			);
		});

		test('omits the destination paragraph when the destination project has no name', async () => {
			const credentialType: ICredentialType = {
				name: 'testApi',
				displayName: 'Test API',
				properties: [],
			};
			const destinationProject: Project = {
				id: 'project-without-name',
				name: null,
				type: 'team',
				icon: null,
				createdAt: '2026-01-01T00:00:00.000Z',
				updatedAt: '2026-01-01T00:00:00.000Z',
				relations: [],
				scopes: ['credential:create'],
				rolesManaged: false,
			};
			const { pinia } = setupNewCredential(credentialType, {
				destination: { kind: 'resolved', project: destinationProject },
			});
			const { findByTestId } = renderComponent({
				props: { activeId: 'testApi', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'new' },
				pinia,
			});
			const config = await findByTestId('node-credentials-config-container');
			const mainContent = config.closest('[class*="mainContent"]');
			if (!mainContent) throw new Error('Main content container not found');

			expect(mainContent.querySelector(':scope > p')).toBeNull();
		});

		describe('descriptions', () => {
			const credentialType: ICredentialType = {
				name: 'testApi',
				displayName: 'Test API',
				properties: [],
			};

			const setupExistingCredential = (overrides: Partial<ICredentialsResponse> = {}) => {
				const { credentialsStore, pinia } = setupNewCredential(credentialType);
				mockedStore(usePostHog).isFeatureEnabled.mockReturnValue(true);
				const credential = createCredentialResponse({
					createdAt: '2026-05-22T10:00:00.000Z',
					updatedAt: '2026-05-22T10:00:00.000Z',
					description: 'Use for test reports',
					...overrides,
				});
				credentialsStore.state.credentials = { [credential.id]: credential };
				credentialsStore.getCredentialData.mockResolvedValue(credential);
				const render = () =>
					renderComponent({
						props: {
							activeId: credential.id,
							modalName: CREDENTIAL_EDIT_MODAL_KEY,
							mode: 'edit',
						},
						pinia,
					});

				return { credentialsStore, credential, render };
			};

			test('saves the description in one request and shows it after reopening', async () => {
				const { credentialsStore, credential, render } = setupExistingCredential();
				const savedCredential = { ...credential, description: 'Use for production reports' };
				credentialsStore.updateCredential.mockResolvedValue(savedCredential);
				const view = render();
				await userEvent.click(await view.findByText('Details'));
				const input = view.getByRole('textbox', { name: 'Description' });
				const saveButton = within(view.getByTestId('credential-save-button')).getByRole('button');
				expect(input).toHaveValue(credential.description);
				expect(saveButton).toBeDisabled();

				await userEvent.clear(input);
				await userEvent.type(input, `  ${savedCredential.description}  `);
				await userEvent.click(saveButton);

				await waitFor(() => expect(input).toHaveValue(savedCredential.description));
				expect(credentialsStore.updateCredential).toHaveBeenCalledExactlyOnceWith({
					id: credential.id,
					data: expect.objectContaining({
						description: `  ${savedCredential.description}  `,
						data: {},
					}),
				});
				expect(saveButton).toBeDisabled();

				view.unmount();
				credentialsStore.getCredentialData.mockResolvedValue(savedCredential);
				const reopened = render();
				await userEvent.click(await reopened.findByText('Details'));
				expect(reopened.getByRole('textbox', { name: 'Description' })).toHaveValue(
					savedCredential.description,
				);
			});

			test.each(['', '   '])('clears the description when saved as %j', async (description) => {
				const { credentialsStore, credential, render } = setupExistingCredential();
				const clearedCredential = { ...credential, description: null };
				credentialsStore.updateCredential.mockResolvedValue(clearedCredential);
				const view = render();
				await userEvent.click(await view.findByText('Details'));
				const input = view.getByRole('textbox', { name: 'Description' });
				await userEvent.clear(input);
				if (description) await userEvent.type(input, description);
				await userEvent.click(
					within(view.getByTestId('credential-save-button')).getByRole('button'),
				);

				await waitFor(() =>
					expect(credentialsStore.updateCredential).toHaveBeenCalledExactlyOnceWith({
						id: credential.id,
						data: expect.objectContaining({ description }),
					}),
				);
				await waitFor(() => expect(input).toHaveValue(''));
				view.unmount();
				credentialsStore.getCredentialData.mockResolvedValue(clearedCredential);
				const reopened = render();
				await userEvent.click(await reopened.findByText('Details'));
				expect(reopened.getByRole('textbox', { name: 'Description' })).toHaveValue('');
			});

			test('limits description input to 512 characters', async () => {
				const description = 'a'.repeat(CREDENTIAL_DESCRIPTION_MAX_LENGTH);
				const { render } = setupExistingCredential({ description });
				const view = render();
				await userEvent.click(await view.findByText('Details'));
				const input = view.getByRole('textbox', { name: 'Description' });

				await userEvent.type(input, 'b');

				expect(input).toHaveValue(description);
			});

			test.each<[string, Scope[], boolean]>([
				['read-only', ['credential:read'], false],
				['managed', ['credential:read', 'credential:update'], true],
			])('keeps a %s credential description read-only', async (_name, scopes, isManaged) => {
				const { credentialsStore, credential, render } = setupExistingCredential({
					scopes,
					isManaged,
				});
				const view = render();
				await userEvent.click(await view.findByText('Details'));
				const input = view.getByRole('textbox', { name: 'Description' });

				expect(input).toHaveAttribute('readonly');
				await userEvent.type(input, 'changed');
				expect(input).toHaveValue(credential.description);
				expect(view.queryByTestId('credential-save-button')).not.toBeInTheDocument();
				expect(credentialsStore.updateCredential).not.toHaveBeenCalled();
			});

			test.each([credentialType.name, TEMPLATED_CUSTOM_AUTH_CREDENTIAL_TYPE])(
				'saves a description before the first save from the assistant modal for %s',
				async (name) => {
					const { credentialsStore, pinia } = setupNewCredential(
						{ ...credentialType, name },
						{ hideAskAssistant: true },
					);
					mockedStore(usePostHog).isFeatureEnabled.mockReturnValue(true);
					const view = renderComponent({
						props: { activeId: name, modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'new' },
						pinia,
					});
					await userEvent.click(await view.findByText('Details'));
					const input = view.getByRole('textbox', { name: 'Description' });
					expect(input).toHaveValue('');
					expect(view.queryByText('Created')).not.toBeInTheDocument();
					await userEvent.type(input, 'Use for production reports');
					await userEvent.click(
						within(view.getByTestId('credential-save-button')).getByRole('button'),
					);

					await waitFor(() =>
						expect(credentialsStore.createNewCredential).toHaveBeenCalledTimes(1),
					);
					expect(credentialsStore.createNewCredential).toHaveBeenCalledWith(
						expect.objectContaining({
							type: name,
							description: 'Use for production reports',
							data: {},
						}),
						'personal-project',
						undefined,
					);
				},
			);
		});

		test.each(['custom', 'listed'])(
			'saves a %s project without a credential test',
			async (mode) => {
				const credentialType: ICredentialType = {
					name: 'googleVertexAiApi',
					displayName: 'Google Vertex AI',
					properties: [
						{
							name: 'email',
							displayName: 'Service Account Email',
							type: 'string',
							default: '',
							required: true,
						},
						{
							name: 'privateKey',
							displayName: 'Private Key',
							type: 'string',
							default: '',
							required: true,
							typeOptions: { password: true },
						},
						{
							name: 'project',
							displayName: 'Project',
							type: 'options',
							options: [{ name: 'Custom', value: '__custom__' }],
							default: '__custom__',
							typeOptions: {
								loadOptionsMethod: 'projects',
								loadOptionsDependsOn: ['email', 'privateKey'],
							},
						},
						{
							name: 'projectId',
							displayName: 'Project ID',
							type: 'string',
							required: true,
							default: '',
							displayOptions: { show: { project: ['__custom__'] } },
						},
					],
				};
				const { credentialsStore, pinia, uiStore } = setupNewCredential(credentialType, {
					initialData: { email: 'service@example.com', privateKey: 'draft-key' },
					closeOnSave: true,
				});
				if (mode === 'custom') {
					vi.mocked(getCredentialOptions).mockRejectedValue(new Error('Permission denied'));
				} else {
					vi.mocked(getCredentialOptions).mockResolvedValue({
						results: [{ name: 'Target project', value: 'target-project' }],
					});
				}
				const view = renderComponent({
					props: {
						activeId: credentialType.name,
						modalName: CREDENTIAL_EDIT_MODAL_KEY,
						mode: 'new',
					},
					pinia,
				});
				const saveButton = await view.findByRole('button', { name: 'Save' });
				const projectSelect = await view.findByLabelText('Project');
				const projectIdForm = view.getByText('Project ID').closest('form')!;
				const projectIdInput = within(projectIdForm).getByRole('textbox');
				expect(projectSelect).toHaveValue('Custom');
				expect(projectIdInput).toBeVisible();
				expect(saveButton).toBeDisabled();
				expect(credentialsStore.createNewCredential).not.toHaveBeenCalled();
				if (mode === 'custom') {
					await userEvent.click(projectIdInput);
					await userEvent.paste('target-project');
				} else {
					await waitFor(() => expect(projectSelect).toBeEnabled());
					await userEvent.click(projectSelect);
					await userEvent.click(await view.findByText('Target project'));
					expect(view.queryByText('Project ID')).toBeNull();
					expect(projectIdInput).not.toBeInTheDocument();
				}
				await waitFor(() => expect(saveButton).toBeEnabled());
				await userEvent.click(saveButton);
				await waitFor(() =>
					expect(credentialsStore.createNewCredential).toHaveBeenCalledWith(
						expect.objectContaining({
							type: 'googleVertexAiApi',
							data: {
								email: 'service@example.com',
								privateKey: 'draft-key',
								...(mode === 'custom'
									? { projectId: 'target-project' }
									: { project: 'target-project' }),
							},
						}),
						'personal-project',
						undefined,
					),
				);
				expect(credentialsStore.testCredential).not.toHaveBeenCalled();
				expect(uiStore.closeModal).toHaveBeenCalledWith(CREDENTIAL_EDIT_MODAL_KEY);
			},
		);

		test('closes the modal after saving credentials that cannot be tested when closeOnSave is enabled', async () => {
			const credentialType = {
				name: 'testApi',
				displayName: 'Test API',
				properties: [],
			} as ICredentialType;
			const { credentialsStore, pinia, uiStore } = setupNewCredential(credentialType, {
				closeOnSave: true,
			});

			const { getByTestId } = renderComponent({
				props: {
					activeId: credentialType.name,
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'new',
				},
				pinia,
			});

			await waitFor(() => expect(credentialsStore.getNewCredentialName).toHaveBeenCalled());
			await userEvent.click(within(getByTestId('credential-save-button')).getByRole('button'));

			await waitFor(() => {
				expect(credentialsStore.createNewCredential).toHaveBeenCalled();
				expect(uiStore.closeModal).toHaveBeenCalledWith(CREDENTIAL_EDIT_MODAL_KEY);
			});
			expect(credentialsStore.testCredential).not.toHaveBeenCalled();
		});

		test('attributes the creation to the workflow the modal was opened for', async () => {
			const credentialType = {
				name: 'testApi',
				displayName: 'Test API',
				properties: [],
			} as ICredentialType;
			const { credentialsStore, pinia } = setupNewCredential(credentialType, {
				workflowId: 'wf-artifact',
			});

			const { getByTestId } = renderComponent({
				props: {
					activeId: credentialType.name,
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'new',
				},
				pinia,
			});

			await waitFor(() => expect(credentialsStore.getNewCredentialName).toHaveBeenCalled());
			await userEvent.click(within(getByTestId('credential-save-button')).getByRole('button'));

			await waitFor(() => expect(credentialsStore.createNewCredential).toHaveBeenCalled());
			expect(telemetryTrackMock).toHaveBeenCalledWith(
				'User created credentials',
				expect.objectContaining({ workflow_id: 'wf-artifact' }),
			);
		});

		test('calls onCredentialCreated with the newly created credential', async function () {
			const onCredentialCreated = vi.fn();
			const credentialType = {
				name: 'testApi',
				displayName: 'Test API',
				properties: [],
			} as ICredentialType;
			const { credentialsStore, pinia } = setupNewCredential(credentialType, {
				onCredentialCreated,
			});
			const createdCredential = createCredentialResponse({
				id: 'new-credential',
				name: 'Test API account',
				type: credentialType.name,
			});
			credentialsStore.createNewCredential.mockResolvedValue(createdCredential);

			const { getByTestId } = renderComponent({
				props: {
					activeId: credentialType.name,
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'new',
				},
				pinia,
			});

			await waitFor(() => expect(credentialsStore.getNewCredentialName).toHaveBeenCalled());
			await userEvent.click(within(getByTestId('credential-save-button')).getByRole('button'));

			await waitFor(() => expect(onCredentialCreated).toHaveBeenCalledWith(createdCredential));
			expect(onCredentialCreated).toHaveBeenCalledTimes(1);
		});

		test('does not call onCredentialCreated when credential creation fails', async function () {
			const onCredentialCreated = vi.fn();
			const credentialType = {
				name: 'testApi',
				displayName: 'Test API',
				properties: [],
			} as ICredentialType;
			const { credentialsStore, pinia } = setupNewCredential(credentialType, {
				onCredentialCreated,
			});
			credentialsStore.createNewCredential.mockRejectedValue(new Error('Failed to create'));

			const { getByTestId } = renderComponent({
				props: {
					activeId: credentialType.name,
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'new',
				},
				pinia,
			});

			await waitFor(() => expect(credentialsStore.getNewCredentialName).toHaveBeenCalled());
			await userEvent.click(within(getByTestId('credential-save-button')).getByRole('button'));

			await waitFor(() => expect(credentialsStore.createNewCredential).toHaveBeenCalled());
			expect(onCredentialCreated).not.toHaveBeenCalled();
		});

		test('creates the credential in the project the modal was opened for', async () => {
			const credentialType = {
				name: 'testApi',
				displayName: 'Test API',
				properties: [],
			} as ICredentialType;
			const { credentialsStore, pinia } = setupNewCredential(
				credentialType,
				{ projectId: 'team-project' },
				{
					currentProject: null,
					myProjects: [
						{
							id: 'team-project',
							name: 'Team project',
							type: 'team',
							scopes: ['credential:create', 'credential:read', 'credential:update'],
						},
					],
				},
			);

			const { getByTestId } = renderComponent({
				props: {
					activeId: credentialType.name,
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'new',
				},
				pinia,
			});

			await waitFor(() => expect(credentialsStore.getNewCredentialName).toHaveBeenCalled());
			await userEvent.click(within(getByTestId('credential-save-button')).getByRole('button'));

			await waitFor(() =>
				expect(credentialsStore.createNewCredential).toHaveBeenCalledWith(
					expect.objectContaining({ type: 'testApi' }),
					'team-project',
					undefined,
				),
			);
		});

		test('keeps the modal open after saving credentials by default', async () => {
			const credentialType = {
				name: 'testApi',
				displayName: 'Test API',
				properties: [],
			} as ICredentialType;
			const { credentialsStore, pinia, uiStore } = setupNewCredential(credentialType);

			const { getByTestId } = renderComponent({
				props: {
					activeId: credentialType.name,
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'new',
				},
				pinia,
			});

			await waitFor(() => expect(credentialsStore.getNewCredentialName).toHaveBeenCalled());
			await userEvent.click(within(getByTestId('credential-save-button')).getByRole('button'));

			await waitFor(() => expect(credentialsStore.createNewCredential).toHaveBeenCalled());
			expect(uiStore.closeModal).not.toHaveBeenCalled();
			expect(credentialsStore.testCredential).not.toHaveBeenCalled();
		});

		test('closes the modal after saving credentials with a successful connection test when closeOnSave is enabled', async () => {
			const credentialType = {
				name: 'testApi',
				displayName: 'Test API',
				properties: [],
				test: { request: {} },
			} as unknown as ICredentialType;
			const { credentialsStore, pinia, uiStore } = setupNewCredential(credentialType, {
				closeOnSave: true,
			});
			credentialsStore.testCredential.mockResolvedValue({
				status: 'OK',
				message: 'Connected',
			});

			const { getByTestId } = renderComponent({
				props: {
					activeId: credentialType.name,
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'new',
				},
				pinia,
			});

			await waitFor(() => expect(credentialsStore.getNewCredentialName).toHaveBeenCalled());
			await userEvent.click(within(getByTestId('credential-save-button')).getByRole('button'));

			await waitFor(() => {
				expect(credentialsStore.testCredential).toHaveBeenCalled();
				expect(uiStore.closeModal).toHaveBeenCalledWith(CREDENTIAL_EDIT_MODAL_KEY);
			});
		});

		test('keeps the modal open when the connection test fails after saving', async () => {
			const credentialType = {
				name: 'testApi',
				displayName: 'Test API',
				properties: [],
				test: { request: {} },
			} as unknown as ICredentialType;
			const { credentialsStore, pinia, uiStore } = setupNewCredential(credentialType, {
				closeOnSave: true,
			});
			credentialsStore.testCredential.mockResolvedValue({
				status: 'Error',
				message: 'Could not connect',
			});

			const { getByTestId } = renderComponent({
				props: {
					activeId: credentialType.name,
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'new',
				},
				pinia,
			});

			await waitFor(() => expect(credentialsStore.getNewCredentialName).toHaveBeenCalled());
			await userEvent.click(within(getByTestId('credential-save-button')).getByRole('button'));

			await waitFor(() => expect(credentialsStore.testCredential).toHaveBeenCalled());
			expect(uiStore.closeModal).not.toHaveBeenCalled();
			expect(
				screen.queryByTestId('gateway-credits-credential-error-nudge'),
			).not.toBeInTheDocument();
		});

		test('switches an eligible node to Gateway credits after a connection test fails', async () => {
			const { contextNode, credentialType, getByTestId, uiStore, workflowDocumentStore } =
				await setupGatewayCredentialError();
			await waitFor(() =>
				expect(getByTestId('gateway-credits-credential-error-nudge')).toBeVisible(),
			);
			expect(telemetryTrackMock).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CREDENTIALS.USER_VIEWED_GATEWAY_CREDITS_CREDENTIAL_ERROR_NUDGE,
				{
					credential_type: credentialType.name,
					node_type: contextNode.type,
					workflow_id: 'test-workflow-id',
				},
			);
			await userEvent.click(getByTestId('gateway-credits-credential-error-nudge-action'));

			expect(workflowDocumentStore.updateNodeProperties).toHaveBeenCalledWith({
				name: contextNode.name,
				properties: {
					credentials: {
						testApi: { id: null, name: '', __aiGatewayManaged: true },
						otherApi: { id: 'cred-2', name: 'Other API account' },
					},
				},
			});
			expect(saveAfterGatewayToggleMock).toHaveBeenCalledOnce();
			expect(uiStore.closeModal).toHaveBeenCalledWith(CREDENTIAL_EDIT_MODAL_KEY);
			expect(toastShowMessageMock).toHaveBeenCalledWith({
				title: 'Switched to Gateway credits',
				type: 'success',
			});
			expect(telemetryTrackMock).toHaveBeenCalledWith('User toggled n8n connect credential', {
				credential_type: credentialType.name,
				node_type: contextNode.type,
				mode: 'n8n_connect',
				workflow_id: 'test-workflow-id',
			});
			expect(telemetryTrackMock).toHaveBeenCalledWith('Node credential assigned', {
				credential_type: credentialType.name,
				node_type: contextNode.type,
				workflow_id: 'test-workflow-id',
				credential_id: null,
				credential_kind: 'n8n_connect',
				source: 'credential_error_nudge',
			});
		});

		test('does not show the Gateway credits nudge for an ineligible node', async () => {
			const { queryByTestId } = await setupGatewayCredentialError({
				eligible: false,
			});

			expect(queryByTestId('gateway-credits-credential-error-nudge')).not.toBeInTheDocument();
			expect(telemetryTrackMock).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.CREDENTIALS.USER_VIEWED_GATEWAY_CREDITS_CREDENTIAL_ERROR_NUDGE,
				expect.anything(),
			);
		});

		test('does not show the Gateway credits nudge without an available balance', async () => {
			const { queryByTestId } = await setupGatewayCredentialError({ balance: 0 });

			expect(queryByTestId('gateway-credits-credential-error-nudge')).not.toBeInTheDocument();
			expect(telemetryTrackMock).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.CREDENTIALS.USER_VIEWED_GATEWAY_CREDITS_CREDENTIAL_ERROR_NUDGE,
				expect.anything(),
			);
		});

		test('shows the Gateway credits nudge after the new credential is assigned', async () => {
			const contextNode = reactive<INode>({
				id: 'node-1',
				name: 'Test node',
				type: 'n8n-nodes-base.test',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
				credentials: {
					otherApi: { id: 'cred-2', name: 'Other API account' },
				},
			});
			const { getByTestId, queryByTestId } = await setupGatewayCredentialError({
				contextNode,
			});

			expect(queryByTestId('gateway-credits-credential-error-nudge')).not.toBeInTheDocument();

			contextNode.credentials = {
				...contextNode.credentials,
				testApi: { id: 'cred-1', name: 'Test API account' },
			};

			await waitFor(() =>
				expect(getByTestId('gateway-credits-credential-error-nudge')).toBeVisible(),
			);
		});

		test('does not show the Gateway credits nudge for a different credential slot', async () => {
			const contextNode: INode = {
				id: 'node-1',
				name: 'Test node',
				type: 'n8n-nodes-base.test',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
				credentials: {
					testApi: { id: 'another-credential', name: 'Another account' },
				},
			};
			const { queryByTestId } = await setupGatewayCredentialError({
				contextNode,
			});

			expect(queryByTestId('gateway-credits-credential-error-nudge')).not.toBeInTheDocument();
		});

		test('does not use the active NDV node without explicit assignment context', async () => {
			const { queryByTestId } = await setupGatewayCredentialError({
				includeAssignmentContext: false,
			});

			expect(queryByTestId('gateway-credits-credential-error-nudge')).not.toBeInTheDocument();
		});

		test('does not track a nudge impression while the connection tab is hidden', async () => {
			await setupGatewayCredentialError({ activeTab: 'sharing' });

			expect(telemetryTrackMock).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.CREDENTIALS.USER_VIEWED_GATEWAY_CREDITS_CREDENTIAL_ERROR_NUDGE,
				expect.anything(),
			);
		});

		test('keeps the modal open when the Gateway credits assignment is not saved', async () => {
			saveAfterGatewayToggleMock.mockResolvedValue(false);
			const { contextNode, getByTestId, uiStore, workflowDocumentStore } =
				await setupGatewayCredentialError();
			await waitFor(() =>
				expect(getByTestId('gateway-credits-credential-error-nudge')).toBeVisible(),
			);

			await userEvent.click(getByTestId('gateway-credits-credential-error-nudge-action'));

			expect(workflowDocumentStore.updateNodeProperties).toHaveBeenLastCalledWith({
				name: contextNode.name,
				properties: { credentials: contextNode.credentials },
			});
			expect(uiStore.closeModal).not.toHaveBeenCalled();
			expect(toastShowMessageMock).not.toHaveBeenCalledWith({
				title: 'Switched to Gateway credits',
				type: 'success',
			});
			expect(telemetryTrackMock).not.toHaveBeenCalledWith(
				'Node credential assigned',
				expect.objectContaining({ source: 'credential_error_nudge' }),
			);
		});

		test('does not roll back after the modal unmounts while the save is pending', async () => {
			const save = Promise.withResolvers<boolean>();
			saveAfterGatewayToggleMock.mockReturnValue(save.promise);
			const { getByTestId, unmount, workflowDocumentStore } = await setupGatewayCredentialError();
			await waitFor(() =>
				expect(getByTestId('gateway-credits-credential-error-nudge')).toBeVisible(),
			);

			await userEvent.click(getByTestId('gateway-credits-credential-error-nudge-action'));
			expect(workflowDocumentStore.updateNodeProperties).toHaveBeenCalledOnce();

			unmount();
			save.resolve(false);
			await save.promise;

			expect(workflowDocumentStore.updateNodeProperties).toHaveBeenCalledOnce();
		});

		test('does not call onCredentialCreated when updating a credential', async function () {
			const onCredentialCreated = vi.fn();
			const { credentialsStore, getByTestId } = setupExistingOAuthCredential({
				onCredentialCreated,
			});

			await waitFor(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
			await waitFor(() => expect(getByTestId('quick-connect-button')).toBeVisible());
			await userEvent.click(getByTestId('quick-connect-button'));

			await waitFor(() => expect(credentialsStore.updateCredential).toHaveBeenCalled());
			expect(onCredentialCreated).not.toHaveBeenCalled();
		});

		test('closes the modal only after a successful OAuth callback when closeOnSave is enabled', async () => {
			const { credentialsStore, uiStore, getByTestId } = setupExistingOAuthCredential({
				closeOnSave: true,
			});

			await waitFor(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
			await waitFor(() => expect(getByTestId('quick-connect-button')).toBeVisible());
			await userEvent.click(getByTestId('quick-connect-button'));

			await waitFor(() => expect(credentialsStore.oAuth2Authorize).toHaveBeenCalled());
			expect(uiStore.closeModal).not.toHaveBeenCalled();

			broadcastMessageListener?.({ data: 'success' } as MessageEvent);

			await waitFor(() =>
				expect(uiStore.closeModal).toHaveBeenCalledWith(CREDENTIAL_EDIT_MODAL_KEY),
			);
		});

		test('keeps the modal open after a successful OAuth callback by default', async () => {
			const { credentialsStore, uiStore, getByTestId } = setupExistingOAuthCredential();

			await waitFor(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
			await waitFor(() => expect(getByTestId('quick-connect-button')).toBeVisible());
			await userEvent.click(getByTestId('quick-connect-button'));

			await waitFor(() => expect(credentialsStore.oAuth2Authorize).toHaveBeenCalled());

			broadcastMessageListener?.({ data: 'success' } as MessageEvent);

			await waitFor(() => expect(credentialsStore.fetchAllCredentials).toHaveBeenCalled());
			expect(uiStore.closeModal).not.toHaveBeenCalled();
		});

		test('shows the categorized error toast when an OAuth callback fails with invalid_client', async () => {
			const { credentialsStore, getByTestId } = setupExistingOAuthCredential(
				{},
				{
					scopes: ['credential:read', 'credential:connect'],
					isResolvable: true,
					connectedByMe: false,
				},
			);

			await waitFor(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
			await waitFor(() => expect(getByTestId('quick-connect-button')).toBeVisible());
			await userEvent.click(getByTestId('quick-connect-button'));

			await waitFor(() => expect(credentialsStore.oAuth2Authorize).toHaveBeenCalled());
			toastShowMessageMock.mockClear();

			broadcastMessageListener?.({
				data: { status: 'error', errorCode: 'invalid_client' },
			} as MessageEvent);

			await waitFor(() =>
				expect(toastShowMessageMock).toHaveBeenCalledWith({
					title: 'Account connection failed',
					message:
						"The OAuth app setup isn't valid. Check the credential settings or contact your administrator. (Error: invalid_client)",
					type: 'error',
				}),
			);
		});

		test('shows a generic error toast when an OAuth callback fails without an error code', async () => {
			const { credentialsStore, getByTestId } = setupExistingOAuthCredential(
				{},
				{
					scopes: ['credential:read', 'credential:connect'],
					isResolvable: true,
					connectedByMe: false,
				},
			);

			await waitFor(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
			await waitFor(() => expect(getByTestId('quick-connect-button')).toBeVisible());
			await userEvent.click(getByTestId('quick-connect-button'));

			await waitFor(() => expect(credentialsStore.oAuth2Authorize).toHaveBeenCalled());
			toastShowMessageMock.mockClear();

			broadcastMessageListener?.({ data: 'error' } as MessageEvent);

			await waitFor(() =>
				expect(toastShowMessageMock).toHaveBeenCalledWith({
					title: 'Account connection failed',
					type: 'error',
				}),
			);
		});

		test('authorizes a private credential without saving for a connect-only user', async () => {
			const { credentialsStore, getByTestId } = setupExistingOAuthCredential(
				{},
				{
					scopes: ['credential:read', 'credential:connect'],
					isResolvable: true,
					connectedByMe: false,
				},
			);

			await waitFor(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
			await waitFor(() => expect(getByTestId('quick-connect-button')).toBeVisible());
			await userEvent.click(getByTestId('quick-connect-button'));

			await waitFor(() => expect(credentialsStore.oAuth2Authorize).toHaveBeenCalled());
			// Connect-only users can't edit the blueprint, so it must not be re-saved.
			expect(credentialsStore.updateCredential).not.toHaveBeenCalled();
		});

		test('does not prompt to save again on a second connect click when nothing changed', async () => {
			const { credentialsStore, getByTestId } = setupExistingOAuthCredential(
				{},
				{
					isResolvable: true,
					connectedByMe: false,
					scopes: ['credential:update', 'credential:connect'],
				},
			);
			// The save response's scopes must keep `credential:connect`, or `canConnect`
			// (which requires it for resolvable credentials) drops after the first save.
			credentialsStore.updateCredential.mockResolvedValue(
				createCredentialResponse({
					id: 'oauth-cred',
					name: 'OAuth account',
					type: oAuth2Api.name,
					scopes: ['credential:update', 'credential:connect'],
				}),
			);

			await waitFor(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
			await waitFor(() => expect(getByTestId('quick-connect-button')).toBeVisible());

			// First connect: re-saves the credential (no shared fields changed yet) then opens the popup.
			await userEvent.click(getByTestId('quick-connect-button'));
			await waitFor(() => expect(credentialsStore.updateCredential).toHaveBeenCalledTimes(1));
			await waitFor(() => expect(credentialsStore.oAuth2Authorize).toHaveBeenCalledTimes(1));

			// Second connect, e.g. after closing the OAuth popup without completing consent: the
			// save response omits `data`, which must not make the unchanged static fields look
			// changed and trigger the "will disconnect everyone" prompt.
			await waitFor(() => expect(getByTestId('quick-connect-button')).toBeVisible());
			await userEvent.click(getByTestId('quick-connect-button'));
			await waitFor(() => expect(credentialsStore.updateCredential).toHaveBeenCalledTimes(2));
			await waitFor(() => expect(credentialsStore.oAuth2Authorize).toHaveBeenCalledTimes(2));

			expect(confirmMock).not.toHaveBeenCalled();
		});

		test('reveals the connect banner without saving once missing required fields are filled', async () => {
			const { credentialsStore, queryByTestId, getAllByTestId } = setupExistingOAuthCredential(
				{},
				{
					// clientId is missing, so the modal opens with the validation
					// warning latched and the connect banner suppressed
					data: {
						grantType: 'authorizationCode',
						authUrl: 'https://auth.example.com',
						accessTokenUrl: 'https://token.example.com',
						clientSecret: 'secret',
					},
				},
			);

			await waitFor(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
			await waitFor(() => expect(queryByTestId('oauth-not-connected-banner')).not.toBeVisible());

			const clientIdForm = getAllByTestId('credential-connection-parameter').find((form) =>
				form.textContent?.includes('Client ID'),
			);
			expect(clientIdForm).toBeDefined();
			await userEvent.type(within(clientIdForm!).getByRole('textbox'), 'client');

			await waitFor(() => expect(queryByTestId('oauth-not-connected-banner')).toBeVisible());
		});
	});

	describe('per-user OAuth banner', () => {
		const createPiniaForBannerTest = () =>
			createTestingPinia({
				initialState: {
					[STORES.UI]: {
						modalStateById: {
							[CREDENTIAL_EDIT_MODAL_KEY]: { open: true },
						},
					},
					[STORES.SETTINGS]: {
						settings: {
							enterprise: { sharing: true, externalSecrets: false },
							templates: { host: '' },
						},
					},
				},
			});

		const setupOAuthCredential = (overrides: Partial<Record<string, unknown>>) => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.getCredentialData.mockResolvedValueOnce({
				// @ts-expect-error data is decrypted
				data: {
					clientId: 'client_id',
					clientSecret: '__n8n_EMPTY_VALUE_7b1af746-3729-4c60-9b9b-e08eb29e58da',
				},
				createdAt: '2026-05-22T10:00:00.000Z',
				updatedAt: '2026-05-22T10:00:00.000Z',
				id: 'cred-banner',
				name: 'Google BigQuery account',
				type: 'googleBigQueryOAuth2Api',
				isManaged: false,
				sharedWithProjects: [],
				scopes: ['credential:update'],
				oauthTokenData: false,
				...overrides,
			});

			credentialsStore.state.credentialTypes = {
				[oAuth2Api.name]: oAuth2Api,
				[googleOAuth2Api.name]: googleOAuth2Api,
				[googleBigQueryOAuth2Api.name]: googleBigQueryOAuth2Api,
			};

			// The type selector needs a team home project, resolved from the store
			credentialsStore.state.credentials = {
				'cred-banner': {
					id: 'cred-banner',
					name: 'Google BigQuery account',
					type: 'googleBigQueryOAuth2Api',
					homeProject: { id: 'project-1', type: 'team' },
				} as ICredentialsResponse,
			};

			return credentialsStore;
		};

		test('shows banner for static OAuth credential when oauthTokenData is set', async () => {
			const pinia = createPiniaForBannerTest();
			const credentialsStore = setupOAuthCredential({
				data: {
					clientId: 'client_id',
					clientSecret: '__n8n_EMPTY_VALUE_7b1af746-3729-4c60-9b9b-e08eb29e58da',
					oauthTokenData: { access_token: 'static-token' },
				},
				isResolvable: false,
			});

			const { queryByTestId } = renderComponent({
				props: {
					activeId: 'cred-banner',
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'edit',
				},
				pinia,
			});

			await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
			await retry(() => expect(queryByTestId('oauth-connect-success-banner')).toBeVisible());
		});

		test('shows banner for resolvable credential when connectedByMe is true', async () => {
			const pinia = createPiniaForBannerTest();
			const credentialsStore = setupOAuthCredential({
				isResolvable: true,
				connectedByMe: true,
				oauthTokenData: false,
			});

			const { queryByTestId } = renderComponent({
				props: {
					activeId: 'cred-banner',
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'edit',
				},
				pinia,
			});

			await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
			await retry(() => expect(queryByTestId('oauth-connect-success-banner')).toBeVisible());
		});

		test('hides banner for resolvable credential when connectedByMe is false, even if shared oauthTokenData is set', async () => {
			const pinia = createPiniaForBannerTest();
			const credentialsStore = setupOAuthCredential({
				data: {
					clientId: 'client_id',
					clientSecret: '__n8n_EMPTY_VALUE_7b1af746-3729-4c60-9b9b-e08eb29e58da',
					oauthTokenData: { access_token: 'shared-token' },
				},
				isResolvable: true,
				connectedByMe: false,
			});

			const { queryByTestId } = renderComponent({
				props: {
					activeId: 'cred-banner',
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'edit',
				},
				pinia,
			});

			await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
			await retry(() => expect(queryByTestId('oauth-connect-success-banner')).not.toBeVisible());
		});

		test('shows the not-connected warning banner for resolvable credential when connectedByMe is false', async () => {
			const pinia = createPiniaForBannerTest();
			const credentialsStore = setupOAuthCredential({
				isResolvable: true,
				connectedByMe: false,
			});

			const { queryByTestId } = renderComponent({
				props: {
					activeId: 'cred-banner',
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'edit',
				},
				pinia,
			});

			await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
			await retry(() => expect(queryByTestId('oauth-not-connected-banner')).toBeVisible());
			expect(queryByTestId('oauth-connect-success-banner')).not.toBeVisible();
		});

		test('hides the not-connected warning banner when the current user is connected', async () => {
			const pinia = createPiniaForBannerTest();
			const credentialsStore = setupOAuthCredential({
				isResolvable: true,
				connectedByMe: true,
			});

			const { queryByTestId } = renderComponent({
				props: {
					activeId: 'cred-banner',
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'edit',
				},
				pinia,
			});

			await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
			await retry(() => expect(queryByTestId('oauth-not-connected-banner')).not.toBeVisible());
		});

		test('shows the not-connected warning banner for static OAuth credentials that are not yet connected', async () => {
			const pinia = createPiniaForBannerTest();
			const credentialsStore = setupOAuthCredential({
				isResolvable: false,
			});

			const { queryByTestId } = renderComponent({
				props: {
					activeId: 'cred-banner',
					modalName: CREDENTIAL_EDIT_MODAL_KEY,
					mode: 'edit',
				},
				pinia,
			});

			await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
			await retry(() => expect(queryByTestId('oauth-not-connected-banner')).toBeVisible());
		});

		describe('switching a connected end-user credential to Fixed', () => {
			test('shows the type-to-confirm dialog with a pluralized person count when the current user just connected, even if the server count is stale', async () => {
				const pinia = createPiniaForBannerTest();
				// connectedByMe reflects the in-session connection; connectedUserCount is the
				// stale server value (0) that does not yet include the current user.
				const credentialsStore = setupOAuthCredential({
					isResolvable: true,
					connectedByMe: true,
					connectedUserCount: 0,
					scopes: ['credential:update', 'credential:createEndUser'],
				});

				const { getByTestId } = renderComponent({
					props: {
						activeId: 'cred-banner',
						modalName: CREDENTIAL_EDIT_MODAL_KEY,
						mode: 'edit',
					},
					pinia,
				});

				await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());

				await userEvent.click(getByTestId('credential-type-select'));
				await userEvent.click(getByTestId('credential-type-option-fixed'));

				await waitFor(() =>
					expect(screen.getByTestId('credential-type-to-confirm-dialog')).toBeInTheDocument(),
				);
				expect(screen.getByTestId('credential-type-to-confirm-dialog')).toHaveTextContent(
					'1 person will lose their connection',
				);
			});

			test('does not show the confirmation dialog when no users are connected', async () => {
				const pinia = createPiniaForBannerTest();
				const credentialsStore = setupOAuthCredential({
					isResolvable: true,
					connectedByMe: false,
					connectedUserCount: 0,
					scopes: ['credential:update', 'credential:createEndUser'],
				});

				const { getByTestId } = renderComponent({
					props: {
						activeId: 'cred-banner',
						modalName: CREDENTIAL_EDIT_MODAL_KEY,
						mode: 'edit',
					},
					pinia,
				});

				await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());

				await userEvent.click(getByTestId('credential-type-select'));
				await userEvent.click(getByTestId('credential-type-option-fixed'));

				expect(screen.queryByTestId('credential-type-to-confirm-dialog')).not.toBeInTheDocument();
			});
		});

		describe('switching a static credential to private', () => {
			test('resets the connected state so no Disconnect button is shown', async () => {
				confirmMock.mockResolvedValue('confirm');
				const pinia = createPiniaForBannerTest();
				// A static credential whose per-user connection flag leaked over from a
				// prior in-session connect. Switching it to private must not carry that
				// connected state over, since no end-user connection exists yet.
				const credentialsStore = setupOAuthCredential({
					isResolvable: false,
					connectedByMe: true,
					oauthTokenData: false,
					scopes: ['credential:update', 'credential:createEndUser'],
				});

				const { queryByTestId, getByTestId } = renderComponent({
					props: {
						activeId: 'cred-banner',
						modalName: CREDENTIAL_EDIT_MODAL_KEY,
						mode: 'edit',
					},
					pinia,
				});

				await retry(() => expect(credentialsStore.getCredentialData).toHaveBeenCalled());
				await retry(() => expect(getByTestId('credential-type-select')).toBeVisible());

				await userEvent.click(getByTestId('credential-type-select'));
				await userEvent.click(getByTestId('credential-type-option-endUser'));

				await retry(() => expect(queryByTestId('oauth-not-connected-banner')).toBeVisible());
				expect(queryByTestId('oauth-connect-success-banner')).not.toBeVisible();
				expect(queryByTestId('oauth-disconnect-button')).not.toBeInTheDocument();
			});
		});
	});
});

describe('CredentialEdit - restricted credential types', () => {
	const OPEN_AI_TYPE: ICredentialType = {
		name: 'openAiApi',
		displayName: 'OpenAI',
		properties: [{ displayName: 'API Key', name: 'apiKey', type: 'string', default: '' }],
	};

	const SLACK_TYPE: ICredentialType = {
		name: 'slackApi',
		displayName: 'Slack API',
		properties: [{ displayName: 'Access Token', name: 'accessToken', type: 'string', default: '' }],
		test: { request: {} },
	};

	const setup = () => {
		const pinia = createTestingPinia({
			initialState: {
				[STORES.UI]: {
					modalStateById: {
						[CREDENTIAL_EDIT_MODAL_KEY]: { open: true, showAuthSelector: false },
					},
				},
				[STORES.SETTINGS]: {
					settings: {
						enterprise: { sharing: true, externalSecrets: false },
						templates: { host: '' },
					},
				},
				[STORES.PROJECTS]: {
					personalProject: {
						id: 'personal-project',
						type: 'personal',
						scopes: ['credential:create', 'credential:read', 'credential:update'],
					},
				},
			},
		});
		const credentialsStore = mockedStore(useCredentialsStore);
		credentialsStore.state.credentialTypes = {
			[OPEN_AI_TYPE.name]: OPEN_AI_TYPE,
			[SLACK_TYPE.name]: SLACK_TYPE,
		};
		credentialsStore.getNewCredentialName.mockResolvedValue('OpenAI account');
		return { pinia, credentialsStore };
	};

	const setupSlackCredential = () => {
		const { pinia, credentialsStore } = setup();
		const slackCredential = createCredentialResponse({
			name: 'Slack account',
			type: SLACK_TYPE.name,
			homeProject: {
				id: 'team-project',
				name: 'Acme',
				type: 'team',
				icon: null,
				createdAt: '',
				updatedAt: '',
			},
			scopes: ['credential:read', 'credential:update'],
			createdAt: '',
			updatedAt: '',
		});
		credentialsStore.getCredentialData.mockResolvedValue({
			...slackCredential,
			data: { accessToken: 'xoxb-1' },
		});
		credentialsStore.updateCredential.mockResolvedValue(slackCredential);
		credentialsStore.testCredential.mockResolvedValue({ status: 'OK', message: '' });
		const render = () =>
			renderComponent({
				props: { activeId: 'cred-1', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'edit' },
				pinia,
			});
		return { credentialsStore, render };
	};

	const deferPolicyLoad = () => {
		const restricted = ref(false);
		vi.spyOn(
			useTypeAvailabilityPoliciesStore(),
			'getCredentialTypeAvailability',
		).mockImplementation((name) =>
			restricted.value && name === SLACK_TYPE.name
				? { name, available: false, scope: 'instance' }
				: { name, available: true },
		);
		// One promise for every call: the policy watch and the open test both fetch.
		const load = createDeferredPromise();
		const fetchForProject = vi
			.spyOn(useTypeAvailabilityPoliciesStore(), 'fetchForProject')
			.mockReturnValue(load.promise);
		return { restricted, fetchForProject, resolveLoad: () => load.resolve() };
	};

	/** Opens the Slack credential and waits until the open test is waiting for the policy load. */
	const renderWithPendingPolicy = async () => {
		const { credentialsStore, render } = setupSlackCredential();
		const { restricted, fetchForProject, resolveLoad } = deferPolicyLoad();
		const view = render();
		await waitFor(() => expect(fetchForProject).toHaveBeenCalledWith('team-project'));
		await waitAllPromises();
		expect(credentialsStore.testCredential).not.toHaveBeenCalled();
		return { credentialsStore, view, restricted, resolveLoad };
	};

	it('explains the restriction when an existing credential is opened', async () => {
		const { pinia, credentialsStore } = setup();
		mockRestrictedCredentialTypes({ openAiApi: 'instance' });
		credentialsStore.getCredentialData.mockResolvedValue({
			id: 'cred-1',
			name: 'OpenAI account',
			type: OPEN_AI_TYPE.name,
			data: {},
			isManaged: false,
			sharedWithProjects: [],
			scopes: ['credential:read', 'credential:update'],
			createdAt: '',
			updatedAt: '',
		});

		const { findByTestId } = renderComponent({
			props: { activeId: 'cred-1', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'edit' },
			pinia,
		});

		expect(await findByTestId('restricted-credential-callout')).toHaveTextContent(
			"OpenAI credentials are restricted on this instance. Workflows can't use them.",
		);
		expect(await findByTestId('restricted-credential-contact-admin')).toBeInTheDocument();
	});

	it('reads the policy of the credential project, not of the open project', async () => {
		const { pinia, credentialsStore } = setup();
		const fetchForProject = vi
			.spyOn(useTypeAvailabilityPoliciesStore(), 'fetchForProject')
			.mockResolvedValue();
		credentialsStore.getCredentialData.mockResolvedValue({
			id: 'cred-1',
			name: 'OpenAI account',
			type: OPEN_AI_TYPE.name,
			isManaged: false,
			homeProject: {
				id: 'team-project',
				name: 'Acme',
				type: 'team',
				icon: null,
				createdAt: '',
				updatedAt: '',
			},
			sharedWithProjects: [],
			scopes: ['credential:read', 'credential:update'],
			createdAt: '',
			updatedAt: '',
		});

		renderComponent({
			props: { activeId: 'cred-1', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'edit' },
			pinia,
		});

		await waitFor(() => expect(fetchForProject).toHaveBeenCalledWith('team-project'));
		expect(fetchForProject).not.toHaveBeenCalledWith('personal-project');
	});

	it('falls back to the open project when the credential has no home project', async () => {
		const { pinia, credentialsStore } = setup();
		const fetchForProject = vi
			.spyOn(useTypeAvailabilityPoliciesStore(), 'fetchForProject')
			.mockResolvedValue();
		credentialsStore.getCredentialData.mockResolvedValue({
			id: 'cred-1',
			name: 'OpenAI account',
			type: OPEN_AI_TYPE.name,
			data: {},
			isManaged: false,
			sharedWithProjects: [],
			scopes: ['credential:read', 'credential:update'],
			createdAt: '',
			updatedAt: '',
		});

		renderComponent({
			props: { activeId: 'cred-1', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'edit' },
			pinia,
		});

		await waitFor(() => expect(fetchForProject).toHaveBeenCalledWith('personal-project'));
	});

	it('puts the policy back to the open workflow when the modal closes', async () => {
		const { pinia, credentialsStore } = setup();
		const policiesStore = useTypeAvailabilityPoliciesStore();
		policiesStore.requestedSource = { projectId: 'canvas-project', workflowId: 'workflow-1' };
		const fetchForProject = vi.spyOn(policiesStore, 'fetchForProject').mockResolvedValue();
		const fetchForSource = vi.spyOn(policiesStore, 'fetchForSource').mockResolvedValue();
		credentialsStore.getCredentialData.mockResolvedValue({
			id: 'cred-1',
			name: 'OpenAI account',
			type: OPEN_AI_TYPE.name,
			isManaged: false,
			homeProject: {
				id: 'team-project',
				name: 'Acme',
				type: 'team',
				icon: null,
				createdAt: '',
				updatedAt: '',
			},
			sharedWithProjects: [],
			scopes: ['credential:read', 'credential:update'],
			createdAt: '',
			updatedAt: '',
		});

		const { unmount } = renderComponent({
			props: { activeId: 'cred-1', modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'edit' },
			pinia,
		});

		await waitFor(() => expect(fetchForProject).toHaveBeenCalledWith('team-project'));
		unmount();

		expect(fetchForSource).toHaveBeenCalledWith({
			projectId: 'canvas-project',
			workflowId: 'workflow-1',
		});
	});

	it('disables Test connection for a restricted credential and does not test it', async () => {
		const { credentialsStore, render } = setupSlackCredential();
		mockRestrictedCredentialTypes({ slackApi: 'instance' });

		const view = render();

		const button = await view.findByTestId('credential-test-connection-button');
		expect(button).toHaveAttribute('aria-disabled', 'true');
		await hoverTooltipTrigger(button);
		await waitFor(() =>
			expect(getTooltip()).toHaveTextContent("Can't test a restricted credential type"),
		);
		await waitAllPromises();
		expect(credentialsStore.testCredential).not.toHaveBeenCalled();
	});

	it('saves a restricted credential without a test', async () => {
		const { credentialsStore, render } = setupSlackCredential();
		mockRestrictedCredentialTypes({ slackApi: 'instance' });
		const view = render();

		const input = await view.findByDisplayValue('xoxb-1');
		await userEvent.clear(input);
		await userEvent.type(input, 'xoxb-2');
		await userEvent.click(within(view.getByTestId('credential-save-button')).getByRole('button'));

		await waitFor(() => expect(credentialsStore.updateCredential).toHaveBeenCalled());
		await waitAllPromises();
		expect(credentialsStore.testCredential).not.toHaveBeenCalled();
		const saveEvent = telemetryTrackMock.mock.calls.findLast(
			([event]) => event === 'User saved credentials',
		);
		expect(saveEvent?.[1]).toEqual(expect.objectContaining({ credential_type: 'slackApi' }));
		expect(saveEvent?.[1]).not.toHaveProperty('is_valid');
	});

	it("waits for the credential project's policy before the open test", async () => {
		const { credentialsStore, view, restricted, resolveLoad } = await renderWithPendingPolicy();

		restricted.value = true;
		resolveLoad();
		await waitAllPromises();
		expect(credentialsStore.testCredential).not.toHaveBeenCalled();
		expect(view.getByTestId('credential-test-connection-button')).toBeInTheDocument();
	});

	it('tests an allowed credential once its policy loads and shows no Test connection button', async () => {
		const { credentialsStore, view, resolveLoad } = await renderWithPendingPolicy();

		resolveLoad();

		await waitFor(() => expect(credentialsStore.testCredential).toHaveBeenCalledTimes(1));
		expect(view.queryByTestId('credential-test-connection-button')).not.toBeInTheDocument();
	});

	it('does not test after the modal closes during the policy load', async () => {
		const { credentialsStore, view, resolveLoad } = await renderWithPendingPolicy();

		view.unmount();
		resolveLoad();
		await waitAllPromises();

		expect(credentialsStore.testCredential).not.toHaveBeenCalled();
	});

	it('shows no callout for an unrestricted type', async () => {
		const { pinia } = setup();
		mockRestrictedCredentialTypes({});

		const { queryByTestId, findByTestId } = renderComponent({
			props: { activeId: OPEN_AI_TYPE.name, modalName: CREDENTIAL_EDIT_MODAL_KEY, mode: 'new' },
			pinia,
		});
		await findByTestId('node-credentials-config-container');

		expect(queryByTestId('restricted-credential-callout')).not.toBeInTheDocument();
	});
});
