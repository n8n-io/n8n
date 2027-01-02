import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { fireEvent, screen, waitFor, within } from '@testing-library/vue';
import { setActivePinia } from 'pinia';

import { useSettingsStore } from '@n8n/stores/settings.store';

import { createComponentRenderer } from '@/__tests__/render';
import { hasPermission } from '@/app/utils/rbac/permissions';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useInstanceAiSettingsStore } from '../instanceAiSettings.store';

import InstanceAiOnboardingWizard from './InstanceAiOnboardingWizard.vue';
import {
	CREDENTIAL_BLANKING_VALUE,
	CREDENTIAL_EMPTY_VALUE,
	type ICredentialType,
} from 'n8n-workflow';

vi.mock('@n8n/i18n', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n/i18n')>();
	// The custom option shows the fields of a credential, which need the whole translator
	const translator = Object.assign(Object.create(actual.useI18n()), {
		baseText: (key: string) => key,
	});
	return { ...actual, useI18n: () => translator };
});

const customModelEndpointType = {
	name: 'customModelEndpointApi',
	displayName: 'Custom Model Endpoint',
	properties: [
		{ displayName: 'Base URL', name: 'url', type: 'string', required: true, default: '' },
		{ displayName: 'Authentication', name: 'authentication', type: 'hidden', default: 'bearer' },
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			displayOptions: { show: { authentication: ['bearer'] } },
		},
	],
} satisfies ICredentialType;

const string = (name: string, extra: Partial<ICredentialType['properties'][number]> = {}) => ({
	displayName: name,
	name,
	type: 'string' as const,
	default: '',
	...extra,
});
// Before the custom option had its own credential type, it saved this type with a URL
const openAiType = {
	name: 'openAiApi',
	displayName: 'OpenAI',
	properties: [
		string('apiKey', { required: true, typeOptions: { password: true } }),
		string('url', { default: 'https://api.openai.com/v1' }),
	],
};
// Each AWS type also has a field of another AWS service, which the Assistant does not read
const awsTypes = {
	aws: {
		name: 'aws',
		displayName: 'AWS (IAM)',
		properties: [
			string('region', { default: 'us-east-1' }),
			string('accessKeyId'),
			string('secretAccessKey', { typeOptions: { password: true } }),
			string('lambdaEndpoint'),
		],
	},
	awsAssumeRole: {
		name: 'awsAssumeRole',
		displayName: 'AWS (Assume Role)',
		properties: [
			string('region', { default: 'us-east-1' }),
			string('stsAccessKeyId', { required: true }),
			string('stsSecretAccessKey', { required: true, typeOptions: { password: true } }),
			string('roleArn', { required: true }),
			string('externalId', { required: true }),
			string('roleSessionName', { required: true, default: 'n8n-session' }),
			string('lambdaEndpoint'),
		],
	},
} satisfies Record<string, ICredentialType>;
// The Vertex type takes the service account fields of its parent, which also has a field of other Google services
const googleTypes = {
	googleApi: {
		name: 'googleApi',
		displayName: 'Google Service Account API',
		properties: [
			{
				displayName: 'Region',
				name: 'region',
				type: 'options',
				options: [{ name: 'Global', value: 'global' }],
				default: 'global',
			},
			string('email', { required: true }),
			string('privateKey', { required: true, typeOptions: { password: true } }),
			string('delegatedEmail'),
		],
	},
	googleVertexAiApi: {
		name: 'googleVertexAiApi',
		displayName: 'Google Vertex AI',
		extends: ['googleApi'],
		properties: [
			{
				displayName: 'Project',
				name: 'project',
				type: 'options',
				options: [{ name: 'Custom', value: '__custom__' }],
				default: '__custom__',
				required: true,
			},
			string('projectId', {
				required: true,
				displayOptions: { show: { project: ['__custom__'] } },
			}),
		],
	},
} satisfies Record<string, ICredentialType>;

// The Foundry types also have classic endpoints. The Entra type takes its client fields from its parent.
const foundryEndpointFields = [
	{
		displayName: 'Endpoint Type',
		name: 'endpointType',
		type: 'options' as const,
		options: [
			{ name: 'Classic', value: 'classic' },
			{ name: 'Microsoft Foundry', value: 'foundry' },
		],
		default: 'classic',
	},
	string('resourceName', {
		required: true,
		displayOptions: { show: { endpointType: ['classic'] } },
	}),
	string('foundryEndpoint', {
		required: true,
		displayOptions: { show: { endpointType: ['foundry'] } },
	}),
];
const clientFieldsShown = { show: { useDynamicClientRegistration: [false] } };
const foundryTypes = {
	azureOpenAiApi: {
		name: 'azureOpenAiApi',
		displayName: 'Microsoft Foundry (API Key)',
		properties: [
			...foundryEndpointFields,
			string('apiKey', { required: true, typeOptions: { password: true } }),
		],
	},
	oAuth2Api: {
		name: 'oAuth2Api',
		displayName: 'OAuth2 API',
		properties: [
			{
				displayName: 'Use Dynamic Client Registration',
				name: 'useDynamicClientRegistration',
				type: 'hidden',
				default: false,
			},
			string('clientId', { required: true, displayOptions: clientFieldsShown }),
			string('clientSecret', {
				required: true,
				typeOptions: { password: true },
				displayOptions: clientFieldsShown,
			}),
		],
	},
	azureEntraCognitiveServicesOAuth2Api: {
		name: 'azureEntraCognitiveServicesOAuth2Api',
		displayName: 'Microsoft Foundry (Entra ID)',
		extends: ['oAuth2Api'],
		properties: [
			{
				displayName: 'Grant Type',
				name: 'grantType',
				type: 'hidden',
				default: 'clientCredentials',
			},
			...foundryEndpointFields,
			string('tenantId', { required: true }),
		],
	},
} satisfies Record<string, ICredentialType>;

vi.mock('@/app/stores/pushConnection.store', () => ({
	usePushConnectionStore: () => ({ addEventListener: vi.fn() }),
}));

vi.mock('@/app/utils/rbac/permissions', () => ({
	hasPermission: vi.fn().mockReturnValue(true),
}));

const renderWizard = createComponentRenderer(InstanceAiOnboardingWizard, {
	props: {
		open: true,
		step: 'model',
		editMode: false,
		sequence: ['model', 'sandbox', 'search', 'done'],
		modelValue: 'anthropic/claude-opus-5-5',
		sandboxValue: 'n8n Sandbox',
		searchValue: 'Disabled',
		composeFastPath: false,
	},
});

function inputFor(element: HTMLElement): HTMLInputElement {
	if (element instanceof HTMLInputElement) return element;
	const input = element.querySelector('input');
	if (!input) throw new Error('Expected an input');
	return input;
}

/** Opens a new select. A click on its input can choose the first option in jsdom. */
function openMenu(element: HTMLElement) {
	const combobox = element.matches('[role="combobox"]')
		? element
		: element.querySelector<HTMLElement>('[role="combobox"]');
	if (combobox instanceof HTMLInputElement) {
		const button = element.querySelector('button');
		return userEvent.click(button ?? combobox);
	}
	return userEvent.click(combobox ?? element);
}

async function chooseOption(name: string | RegExp) {
	await userEvent.click(await screen.findByRole('option', { name }));
}

async function chooseModelProvider(label: string) {
	await openMenu(await screen.findByTestId('assistant-model-provider'));
	await chooseOption(label);
}

async function type(testId: string, value: string) {
	await fireEvent.update(inputFor(await screen.findByTestId(testId)), value);
}

function setupStore(overrides: Record<string, unknown> = {}) {
	const pinia = createTestingPinia();
	setActivePinia(pinia);
	const store = useInstanceAiSettingsStore();
	store.$patch({
		settings: {
			enabled: true,
			permissions: {},
			mcpAccessEnabled: true,
			sandboxEnabled: false,
			sandboxProvider: 'n8n-sandbox',
			daytonaCredentialId: null,
			n8nSandboxCredentialId: null,
			searchCredentialId: null,
			modelCredentialId: null,
			modelName: null,
			modelEnvConfigured: false,
			sandboxEnvConfigured: false,
			searchEnvConfigured: false,
			searchDisabled: false,
			n8nSandboxServiceUrl: null,
			envManaged: {
				model: { provider: false, apiKey: false, baseUrl: false, model: false },
				sandbox: { provider: false, serviceUrl: false, apiKey: false },
				search: { provider: false, apiKey: false, url: false },
			},
			...overrides,
		} as never,
	});
	vi.mocked(store.save).mockResolvedValue(true);
	vi.mocked(store.refreshCredentials).mockResolvedValue(undefined);
	vi.mocked(store.refreshInstanceModelCredentials).mockResolvedValue(undefined);
	vi.mocked(store.loadModelCatalog).mockResolvedValue(undefined);
	const credentialsStore = useCredentialsStore();
	credentialsStore.state.credentialTypes = {
		customModelEndpointApi: customModelEndpointType,
		openAiApi: openAiType,
		...awsTypes,
		...googleTypes,
		...foundryTypes,
	};
	return { pinia, store, credentialsStore };
}

describe('InstanceAiOnboardingWizard', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(hasPermission).mockReturnValue(true);
	});

	it('does not auto-focus or auto-open the model dropdown when the wizard opens', async () => {
		const { pinia } = setupStore({
			modelName: 'claude-opus-5-5',
			modelEnvConfigured: true,
			envManaged: {
				model: { provider: true, apiKey: true, baseUrl: false, model: false },
				sandbox: { provider: false, serviceUrl: false, apiKey: false },
				search: { provider: false, apiKey: false, url: false },
			},
		});
		const { findByRole, findByTestId } = renderWizard({ pinia });

		const modelField = await findByTestId('assistant-model-name');
		const modelTrigger = modelField.querySelector('[role="combobox"]') ?? modelField;

		expect(modelTrigger).not.toHaveFocus();
		expect(modelTrigger).toHaveAttribute('aria-expanded', 'false');
		// Focus still has to land inside the dialog so Tab and Escape work.
		expect(document.activeElement).toBe(await findByRole('dialog'));
	});

	it('disables the model field when the user cannot manage instance credentials', async () => {
		vi.mocked(hasPermission).mockImplementation(
			(_types, options) => options?.rbac?.scope !== 'credential:manageInstance',
		);
		const { pinia } = setupStore();
		const { findByTestId } = renderWizard({ pinia });

		expect(await findByTestId('assistant-model-name')).toHaveAttribute('data-disabled');
	});

	it('loads and merges the model catalog without changing the selected model', async () => {
		const { pinia, store } = setupStore();
		const { findByTestId, findByText } = renderWizard({ pinia });

		await waitFor(() => expect(store.loadModelCatalog).toHaveBeenCalledOnce());
		await openMenu(await findByTestId('assistant-model-name'));
		expect(await findByText('claude-sonnet-5-5 · instanceAi.onboarding.recommended')).toBeVisible();

		store.$patch({
			modelCatalog: {
				anthropic: [
					{ id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
					{ id: 'claude-haiku-5', name: 'Claude Haiku 5' },
				],
				openai: [],
				openrouter: [],
			},
		});

		expect(await findByText('Claude Sonnet 5.5 · instanceAi.onboarding.recommended')).toBeVisible();
		expect(await findByText('Claude Haiku 5')).toBeVisible();

		await fireEvent.update(inputFor(await findByTestId('assistant-model-api-key')), 'model-key');
		vi.mocked(store.verifyModel).mockResolvedValue({ ok: true });
		await fireEvent.click(await findByTestId('wizard-primary'));
		await waitFor(() =>
			expect(store.verifyModel).toHaveBeenCalledWith(
				expect.objectContaining({ modelName: 'claude-sonnet-5-5' }),
			),
		);
	});

	it('keeps a user-selected model when catalog data arrives after a provider switch', async () => {
		const { pinia, store } = setupStore();
		vi.mocked(store.verifyModel).mockResolvedValue({ ok: true });
		const { findByTestId } = renderWizard({ pinia });

		await openMenu(await findByTestId('assistant-model-provider'));
		await chooseOption('OpenAI');
		await openMenu(await findByTestId('assistant-model-name'));
		await chooseOption('gpt-6.3-astra');

		store.$patch({
			modelCatalog: {
				anthropic: [],
				openai: [
					{ id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' },
					{ id: 'gpt-dynamic', name: 'GPT Dynamic' },
				],
				openrouter: [],
			},
		});
		await fireEvent.update(inputFor(await findByTestId('assistant-model-api-key')), 'model-key');
		await fireEvent.click(await findByTestId('wizard-primary'));

		await waitFor(() =>
			expect(store.verifyModel).toHaveBeenCalledWith(
				expect.objectContaining({ modelName: 'gpt-6.3-astra' }),
			),
		);
	});

	it('does not load the catalog for a saved custom endpoint', async () => {
		const { pinia, store, credentialsStore } = setupStore({
			modelCredentialId: 'custom-model-credential',
			modelName: 'qwen3-coder',
		});
		store.$patch({
			instanceModelCredentials: [
				{ id: 'custom-model-credential', name: 'Custom model', type: 'openAiApi' },
			],
		});
		vi.mocked(credentialsStore.getCredentialData).mockResolvedValue({
			data: { url: 'http://ollama.internal:11434/v1' },
		} as never);

		const { findByTestId } = renderWizard({ pinia });
		expect(inputFor(await findByTestId('parameter-input-url'))).toHaveValue(
			'http://ollama.internal:11434/v1',
		);
		expect(store.loadModelCatalog).not.toHaveBeenCalled();
	});

	it('verifies and saves a model connection before advancing', async () => {
		const { pinia, store } = setupStore();
		vi.mocked(store.verifyModel).mockResolvedValue({ ok: true, latencyMs: 125 });
		const { emitted, findByTestId, findByText, getByTestId } = renderWizard({ pinia });
		const primary = await findByTestId('wizard-primary');

		expect(primary).toBeDisabled();
		await fireEvent.update(inputFor(getByTestId('assistant-model-api-key')), ' model-key ');
		await waitFor(() => expect(primary).not.toBeDisabled());
		await fireEvent.click(primary);

		await waitFor(() =>
			expect(store.verifyModel).toHaveBeenCalledWith({
				// The first connection is always a new one, and it takes the name of its provider
				connection: {
					id: null,
					name: 'Anthropic',
					type: 'anthropicApi',
					data: { apiKey: 'model-key' },
				},
				modelName: 'claude-sonnet-5-5',
			}),
		);
		expect(store.setField).toHaveBeenCalledWith('modelConnection', {
			id: null,
			name: 'Anthropic',
			type: 'anthropicApi',
			data: { apiKey: 'model-key' },
		});
		expect(store.setField).toHaveBeenCalledWith('modelName', 'claude-sonnet-5-5');
		expect(store.save).toHaveBeenCalledWith(false);
		expect(store.refreshInstanceModelCredentials).toHaveBeenCalled();
		expect(await findByText('instanceAi.onboarding.model.success')).toBeVisible();
		await waitFor(() => expect(emitted().advance).toEqual([[]]), { timeout: 2500 });
	});

	it('keeps the model step open on verification failure and clears the error after editing', async () => {
		const { pinia, store } = setupStore();
		vi.mocked(store.verifyModel).mockResolvedValue({
			ok: false,
			failure: 'unauthorized',
			error: 'Incorrect API key provided',
		});
		const { emitted, findByTestId, getByTestId, queryByTestId } = renderWizard({ pinia });
		const apiKey = inputFor(await findByTestId('assistant-model-api-key'));

		await fireEvent.update(apiKey, 'wrong-key');
		await fireEvent.click(getByTestId('wizard-primary'));
		await waitFor(() => expect(getByTestId('assistant-verification-error')).toBeVisible());
		expect(getByTestId('assistant-verification-error-details')).toBeVisible();
		expect(store.save).not.toHaveBeenCalled();
		expect(emitted().advance).toBeUndefined();

		await fireEvent.update(apiKey, 'new-key');
		await waitFor(() => expect(queryByTestId('assistant-verification-error')).toBeNull());
		expect(queryByTestId('assistant-verification-error-details')).toBeNull();
	});

	it('verifies an environment-managed model without sending a connection', async () => {
		const { pinia, store } = setupStore({
			modelName: 'claude-opus-5-5',
			modelEnvConfigured: true,
			sandboxEnvConfigured: true,
			envManaged: {
				model: { provider: true, apiKey: true, baseUrl: false, model: false },
				sandbox: { provider: true, serviceUrl: true, apiKey: true },
				search: { provider: false, apiKey: false, url: false },
			},
		});
		vi.mocked(store.verifyModel).mockResolvedValue({ ok: true, latencyMs: 10 });
		const { emitted, findByText, getByTestId } = renderWizard({ pinia });

		expect(await findByText('instanceAi.onboarding.env.title')).toBeVisible();
		await fireEvent.click(getByTestId('wizard-primary'));

		await waitFor(() =>
			expect(store.verifyModel).toHaveBeenCalledWith({ modelName: 'claude-opus-5-5' }),
		);
		expect(store.setField).toHaveBeenCalledWith('modelName', 'claude-opus-5-5');
		expect(store.setField).toHaveBeenCalledWith('sandboxEnabled', true);
		await waitFor(() => expect(emitted().advance).toEqual([[]]), { timeout: 2500 });
	});

	it('offers models from every provider when the environment-managed provider is masked', async () => {
		const { pinia, store } = setupStore({
			modelName: 'saved-env-model',
			modelEnvConfigured: true,
			envManaged: {
				model: { provider: true, apiKey: true, baseUrl: false, model: false },
				sandbox: { provider: false, serviceUrl: false, apiKey: false },
				search: { provider: false, apiKey: false, url: false },
			},
		});
		store.$patch({
			modelCatalog: {
				anthropic: [{ id: 'claude-dynamic', name: 'Claude Dynamic' }],
				openai: [{ id: 'gpt-dynamic', name: 'GPT Dynamic' }],
				openrouter: [{ id: 'openrouter/dynamic', name: 'OpenRouter Dynamic' }],
			},
		});
		const { findByTestId, findByText } = renderWizard({ pinia });

		await openMenu(await findByTestId('assistant-model-name'));

		expect(await findByText('Claude Dynamic')).toBeVisible();
		expect(await findByText('GPT Dynamic')).toBeVisible();
		expect(await findByText('OpenRouter Dynamic')).toBeVisible();
		expect(await findByText('saved-env-model')).toBeVisible();
	});

	it('saves the custom option as a Custom Model Endpoint credential', async () => {
		const { pinia, store } = setupStore();
		vi.mocked(store.verifyModel).mockResolvedValue({ ok: true });
		const { findByTestId, getByTestId } = renderWizard({ pinia });

		const providerSelect = await findByTestId('assistant-model-provider');
		await openMenu(providerSelect);
		await chooseOption('instanceAi.onboarding.model.customProvider');
		await fireEvent.update(
			inputFor(await findByTestId('parameter-input-url')),
			'https://gateway.example.com/v1',
		);
		await fireEvent.update(inputFor(getByTestId('assistant-model-name')), ' gateway-model ');
		// The credential needs a key for its sign-in method, so the wizard waits for it
		expect(getByTestId('wizard-primary')).toBeDisabled();
		await fireEvent.update(inputFor(await findByTestId('parameter-input-apiKey')), 'gateway-key');
		await fireEvent.click(getByTestId('wizard-primary'));

		await waitFor(() =>
			expect(store.verifyModel).toHaveBeenCalledWith({
				connection: {
					id: null,
					name: 'instanceAi.modelConnections.customProvider',
					type: 'customModelEndpointApi',
					data: {
						url: 'https://gateway.example.com/v1',
						authentication: 'bearer',
						apiKey: 'gateway-key',
					},
				},
				modelName: 'gateway-model',
			}),
		);
		await waitFor(() => expect(store.save).toHaveBeenCalledWith(false));
		expect(store.setField).toHaveBeenCalledWith(
			'modelConnection',
			expect.objectContaining({ type: 'customModelEndpointApi' }),
		);
		expect(store.setField).toHaveBeenCalledWith('modelName', 'gateway-model');
	});

	it('saves an old custom connection of an OpenAI credential in place', async () => {
		const { pinia, store, credentialsStore } = setupStore({
			modelCredentialId: 'saved-custom',
			modelName: 'gateway-model',
		});
		store.$patch({
			instanceModelCredentials: [{ id: 'saved-custom', name: 'Model', type: 'openAiApi' }],
		});
		// The form shows the URL and the key. The credential also has a header.
		const header = { header: true, headerName: 'X-Team', headerValue: CREDENTIAL_BLANKING_VALUE };
		vi.mocked(credentialsStore.getCredentialData).mockResolvedValue({
			data: { url: 'https://gateway.example.com/v1', apiKey: CREDENTIAL_BLANKING_VALUE, ...header },
		} as never);
		vi.mocked(store.verifyModel).mockResolvedValue({ ok: true });
		const { findByTestId, getByTestId } = renderWizard({
			pinia,
			props: { editMode: true, surface: 'settings', allowUnchanged: true },
		});

		const url = inputFor(await findByTestId('parameter-input-url'));
		expect(url).toHaveValue('https://gateway.example.com/v1');
		await fireEvent.update(url, 'https://gateway.example.com/v2');
		await fireEvent.click(getByTestId('n8n-agent-model-dialog-save'));

		// The connection keeps its credential type, so the server restores the saved secrets.
		// The saved fields that the form does not show go out too, so the save keeps them.
		const connection = {
			id: 'saved-custom',
			use: false,
			type: 'openAiApi',
			data: { url: 'https://gateway.example.com/v2', apiKey: CREDENTIAL_BLANKING_VALUE, ...header },
		};
		await waitFor(() =>
			expect(store.verifyModel).toHaveBeenCalledWith({ connection, modelName: 'gateway-model' }),
		);
		await waitFor(() => expect(store.setField).toHaveBeenCalledWith('modelConnection', connection));
	});

	describe('a saved connection', () => {
		const gateway = { id: 'gateway', name: 'Gateway', type: 'customModelEndpointApi' };
		const anthropic = { id: 'active-id', name: 'n8n Assistant model', type: 'anthropicApi' };
		const settingsProps = { editMode: true, surface: 'settings' } as const;

		function setupConnections(overrides: Record<string, unknown> = {}) {
			const stores = setupStore({
				modelCredentialId: 'active-id',
				modelName: 'claude-opus-5-5',
				...overrides,
			});
			stores.store.$patch({
				instanceModelCredentials: [
					anthropic,
					{ ...gateway, modelName: 'gateway-model', modelApiFormat: 'chat' },
				],
			});
			vi.mocked(stores.store.verifyModel).mockResolvedValue({ ok: true });
			return stores;
		}

		it('switches to a connection with the model that it ran last', async () => {
			const { pinia, store } = setupConnections();
			const { emitted } = renderWizard({
				pinia,
				props: { ...settingsProps, modelMode: 'model', modelConnectionId: 'gateway' },
			});

			expect(await screen.findByText('instanceAi.modelConnections.title.setActive')).toBeVisible();
			expect(inputFor(screen.getByTestId('assistant-model-connection-summary'))).toHaveValue(
				'Gateway',
			);
			expect(inputFor(screen.getByTestId('n8n-agent-model-name-input'))).toHaveValue(
				'gateway-model',
			);
			// A switch sends no connection data, so the form shows none
			expect(screen.queryByTestId('n8n-agent-model-provider-select')).toBeNull();
			expect(screen.queryByTestId('assistant-model-credential-fields')).toBeNull();
			expect(screen.queryByTestId('assistant-model-missing-hint')).toBeNull();
			// A switch needs no change in the form
			const save = screen.getByTestId('n8n-agent-model-dialog-save');
			expect(save).toHaveTextContent('instanceAi.modelConnections.action.setActive');
			await userEvent.click(save);

			await waitFor(() =>
				expect(store.verifyModel).toHaveBeenCalledWith({
					credentialId: 'gateway',
					modelName: 'gateway-model',
					modelApiFormat: 'chat',
				}),
			);
			await waitFor(() => expect(emitted().advance).toEqual([[]]));
			expect(store.setField).toHaveBeenCalledWith('modelCredentialId', 'gateway');
			expect(store.setField).toHaveBeenCalledWith('modelName', 'gateway-model');
			expect(store.setField).toHaveBeenCalledWith('modelApiFormat', 'chat');
			expect(store.setField).not.toHaveBeenCalledWith('modelConnection', expect.anything());
		});

		it('changes only the model of the active connection', async () => {
			const { pinia, store } = setupConnections();
			renderWizard({
				pinia,
				props: { ...settingsProps, modelMode: 'model', modelConnectionId: 'active-id' },
			});

			expect(
				await screen.findByText('instanceAi.modelConnections.title.changeModel'),
			).toBeVisible();
			// An old connection has no name, so its label comes from its provider
			expect(inputFor(screen.getByTestId('assistant-model-connection-summary'))).toHaveValue(
				'Anthropic',
			);
			const save = screen.getByTestId('n8n-agent-model-dialog-save');
			expect(save).toHaveTextContent('generic.save');
			await waitFor(() => expect(save).toBeDisabled());

			await openMenu(screen.getByTestId('n8n-agent-model-name-input'));
			await chooseOption(/claude-sonnet-5-5/);
			await waitFor(() => expect(save).not.toBeDisabled());
			await userEvent.click(save);

			await waitFor(() =>
				expect(store.verifyModel).toHaveBeenCalledWith({
					credentialId: 'active-id',
					modelName: 'claude-sonnet-5-5',
				}),
			);
			await waitFor(() =>
				expect(store.setField).toHaveBeenCalledWith('modelName', 'claude-sonnet-5-5'),
			);
			expect(store.setField).toHaveBeenCalledWith('modelCredentialId', 'active-id');
			expect(store.setField).not.toHaveBeenCalledWith('modelConnection', expect.anything());
		});

		it('sets a connection of a type that the form cannot show as active, with a typed model', async () => {
			const { pinia, store } = setupConnections();
			store.$patch({
				instanceModelCredentials: [anthropic, { id: 'groq', name: 'Groq', type: 'groqApi' }],
			});
			renderWizard({
				pinia,
				props: { ...settingsProps, modelMode: 'model', modelConnectionId: 'groq' },
			});

			expect(inputFor(await screen.findByTestId('assistant-model-connection-summary'))).toHaveValue(
				'Groq',
			);
			// The type has no model list and no choice of API format
			expect(screen.getByTestId('assistant-model-missing-hint')).toBeVisible();
			expect(screen.queryByTestId('assistant-model-api-format')).toBeNull();
			await fireEvent.update(inputFor(screen.getByTestId('n8n-agent-model-name-input')), 'llama-4');
			await userEvent.click(screen.getByTestId('n8n-agent-model-dialog-save'));

			await waitFor(() =>
				expect(store.verifyModel).toHaveBeenCalledWith({
					credentialId: 'groq',
					modelName: 'llama-4',
				}),
			);
			await waitFor(() => expect(store.setField).toHaveBeenCalledWith('modelCredentialId', 'groq'));
		});

		it('opens the model of an active connection of a type that the form cannot show, and adds another connection from there', async () => {
			const { pinia, store, credentialsStore } = setupConnections({ modelCredentialId: 'groq' });
			store.$patch({ instanceModelCredentials: [{ id: 'groq', name: 'Groq', type: 'groqApi' }] });
			renderWizard({ pinia });

			expect(inputFor(await screen.findByTestId('assistant-model-connection-summary'))).toHaveValue(
				'Groq',
			);
			expect(credentialsStore.getCredentialData).not.toHaveBeenCalled();

			// The form cannot edit this connection, so the wizard offers the form for a new one
			await userEvent.click(screen.getByTestId('assistant-model-add-another'));

			expect(await screen.findByText('instanceAi.modelConnections.title.new')).toBeVisible();
			expect(screen.getByTestId('assistant-model-provider')).toBeVisible();
			expect(screen.getByTestId('assistant-model-back-to-connection')).toBeVisible();
		});

		it('lets a user without credential rights switch and change the model', async () => {
			vi.mocked(hasPermission).mockImplementation(
				(_types, options) => options?.rbac?.scope !== 'credential:manageInstance',
			);
			const { pinia, store, credentialsStore } = setupConnections();
			renderWizard({
				pinia,
				props: { ...settingsProps, modelMode: 'model', modelConnectionId: 'gateway' },
			});

			const modelName = inputFor(await screen.findByTestId('n8n-agent-model-name-input'));
			expect(modelName).not.toBeDisabled();
			await fireEvent.update(modelName, 'other-model');
			await userEvent.click(screen.getByTestId('n8n-agent-model-dialog-save'));

			await waitFor(() =>
				expect(store.setField).toHaveBeenCalledWith('modelCredentialId', 'gateway'),
			);
			expect(store.setField).toHaveBeenCalledWith('modelName', 'other-model');
			// The connection data needs credential rights, and a switch does not read it
			expect(credentialsStore.getCredentialData).not.toHaveBeenCalled();
		});

		it('adds a connection in Settings and keeps the active connection', async () => {
			const { pinia, store } = setupConnections();
			renderWizard({ pinia, props: { ...settingsProps, modelMode: 'new' } });

			expect(await screen.findByText('instanceAi.modelConnections.title.new')).toBeVisible();
			expect(screen.getByText('instanceAi.modelConnections.new.lede')).toBeVisible();
			// An old connection has the label "Anthropic", so the default name gets a number
			const name = inputFor(screen.getByTestId('assistant-model-connection-name'));
			expect(name).toHaveValue('Anthropic 2');
			await openMenu(screen.getByTestId('n8n-agent-model-provider-select'));
			await chooseOption('OpenAI');
			expect(name).toHaveValue('OpenAI');
			expect(screen.getByText('instanceAi.onboarding.model.openaiHint')).toBeVisible();
			await fireEvent.update(inputFor(screen.getByTestId('n8n-agent-model-api-key-input')), 'key');
			const save = screen.getByTestId('n8n-agent-model-dialog-save');
			expect(save).toHaveTextContent('instanceAi.modelConnections.action.add');
			// A name needs 3 to 128 characters. A save with another name shows the reason and saves nothing.
			await fireEvent.update(name, 'EU');
			await userEvent.click(save);
			expect(screen.getByTestId('assistant-model-connection-name-error')).toBeVisible();
			expect(name).toHaveFocus();
			expect(name).toHaveAttribute('aria-invalid', 'true');
			expect(name).toHaveAccessibleDescription('instanceAi.modelConnections.name.invalid');
			expect(store.verifyModel).not.toHaveBeenCalled();
			await fireEvent.update(name, 'EU gateway');
			await userEvent.click(save);

			const connection = {
				id: null,
				name: 'EU gateway',
				use: false,
				type: 'openAiApi',
				data: { apiKey: 'key' },
			};
			await waitFor(() =>
				expect(store.verifyModel).toHaveBeenCalledWith({ connection, modelName: 'gpt-6.2-sol' }),
			);
			await waitFor(() =>
				expect(store.setField).toHaveBeenCalledWith('modelConnection', connection),
			);
			expect(store.setField).toHaveBeenCalledWith('modelName', 'gpt-6.2-sol');
			expect(store.setField).toHaveBeenCalledWith('modelApiFormat', 'auto');
		});

		it('adds a connection and sets it as active when no connection is active', async () => {
			const { pinia, store } = setupConnections({ modelCredentialId: null, modelName: null });
			renderWizard({ pinia, props: { ...settingsProps, modelMode: 'new' } });

			expect(await screen.findByText('instanceAi.modelConnections.new.ledeActive')).toBeVisible();
			await fireEvent.update(
				inputFor(screen.getByTestId('assistant-model-connection-name')),
				' EU production ',
			);
			await fireEvent.update(inputFor(screen.getByTestId('n8n-agent-model-api-key-input')), 'key');
			await userEvent.click(screen.getByTestId('n8n-agent-model-dialog-save'));

			await waitFor(() =>
				expect(store.setField).toHaveBeenCalledWith('modelConnection', {
					id: null,
					name: 'EU production',
					type: 'anthropicApi',
					data: { apiKey: 'key' },
				}),
			);
		});

		it('edits a connection that is not active and keeps the active connection', async () => {
			const { pinia, store, credentialsStore } = setupConnections();
			vi.mocked(credentialsStore.getCredentialData).mockResolvedValue({
				data: {
					url: 'https://gateway.example.com/v1',
					authentication: 'bearer',
					apiKey: CREDENTIAL_BLANKING_VALUE,
				},
			} as never);
			renderWizard({
				pinia,
				props: { ...settingsProps, modelMode: 'edit', modelConnectionId: 'gateway' },
			});

			expect(await screen.findByText('instanceAi.modelConnections.title.edit')).toBeVisible();
			expect(screen.getByText('instanceAi.modelConnections.edit.lede')).toBeVisible();
			expect(inputFor(await screen.findByTestId('parameter-input-url'))).toHaveValue(
				'https://gateway.example.com/v1',
			);
			expect(credentialsStore.getCredentialData).toHaveBeenCalledWith({ id: 'gateway' });
			expect(inputFor(screen.getByTestId('assistant-model-connection-name'))).toHaveValue(
				'Gateway',
			);
			expect(inputFor(screen.getByTestId('n8n-agent-model-name-input'))).toHaveValue(
				'gateway-model',
			);
			// Another provider or sign-in method is another connection
			expect(screen.getByTestId('n8n-agent-model-provider-select')).toBeDisabled();
			expect(screen.getByTestId('assistant-model-locked-hint')).toBeVisible();
			const save = screen.getByTestId('n8n-agent-model-dialog-save');
			await waitFor(() => expect(save).toBeDisabled());

			await fireEvent.update(
				inputFor(screen.getByTestId('assistant-model-connection-name')),
				'EU gateway',
			);
			await fireEvent.update(
				inputFor(screen.getByTestId('n8n-agent-model-name-input')),
				'other-model',
			);
			await userEvent.click(save);

			const connection = {
				id: 'gateway',
				name: 'EU gateway',
				use: false,
				type: 'customModelEndpointApi',
				data: {
					url: 'https://gateway.example.com/v1',
					authentication: 'bearer',
					apiKey: CREDENTIAL_BLANKING_VALUE,
				},
			};
			await waitFor(() =>
				expect(store.verifyModel).toHaveBeenCalledWith({
					connection,
					modelName: 'other-model',
					modelApiFormat: 'chat',
				}),
			);
			await waitFor(() =>
				expect(store.setField).toHaveBeenCalledWith('modelConnection', connection),
			);
			expect(store.setField).toHaveBeenCalledWith('modelName', 'other-model');
			expect(store.setField).toHaveBeenCalledWith('modelApiFormat', 'chat');
			expect(store.setField).not.toHaveBeenCalledWith('modelCredentialId', expect.anything());
		});

		it('keeps the saved name and the saved fields that the form does not show on an edit', async () => {
			const { pinia, store, credentialsStore } = setupConnections();
			vi.mocked(credentialsStore.getCredentialData).mockResolvedValue({
				data: { apiKey: CREDENTIAL_BLANKING_VALUE, url: 'https://proxy.example.com' },
			} as never);
			renderWizard({
				pinia,
				props: { ...settingsProps, modelMode: 'edit', modelConnectionId: 'active-id' },
			});

			expect(await screen.findByText('instanceAi.modelConnections.edit.ledeActive')).toBeVisible();
			await waitFor(() =>
				expect(inputFor(screen.getByTestId('assistant-model-connection-name'))).toHaveValue(
					'Anthropic',
				),
			);
			const save = screen.getByTestId('n8n-agent-model-dialog-save');
			await waitFor(() => expect(save).toBeDisabled());
			await fireEvent.update(
				inputFor(screen.getByTestId('n8n-agent-model-api-key-input')),
				'new-key',
			);
			await userEvent.click(save);

			await waitFor(() =>
				expect(store.setField).toHaveBeenCalledWith('modelConnection', {
					id: 'active-id',
					use: false,
					type: 'anthropicApi',
					data: { apiKey: 'new-key', url: 'https://proxy.example.com' },
				}),
			);
		});

		it.each([
			['a new connection', { modelMode: 'new' } as const, {}],
			['the first connection', {}, { modelCredentialId: null, modelName: null }],
		])('asks before it closes %s with input', async (_case, props, settings) => {
			const { pinia } = setupConnections(settings);
			const { emitted } = renderWizard({ pinia, props: { ...settingsProps, ...props } });

			const apiKey = inputFor(await screen.findByTestId('n8n-agent-model-api-key-input'));
			await fireEvent.update(apiKey, 'key');
			await userEvent.click(screen.getByTestId('n8n-agent-model-dialog-cancel'));

			expect(await screen.findByTestId('assistant-model-discard-dialog')).toBeVisible();
			expect(emitted()['update:open']).toBeUndefined();
			await userEvent.click(
				screen.getByRole('button', { name: 'instanceAi.modelConnections.discard.confirm' }),
			);
			expect(emitted()['update:open']).toEqual([[false]]);

			// A form without input closes at once
			await fireEvent.update(apiKey, '');
			await userEvent.click(screen.getByTestId('n8n-agent-model-dialog-cancel'));
			expect(emitted()['update:open']).toEqual([[false], [false]]);
		});

		it('opens the active connection for an edit in the wizard, and adds another one from there', async () => {
			const { pinia, store, credentialsStore } = setupConnections();
			vi.mocked(credentialsStore.getCredentialData).mockResolvedValue({
				data: { apiKey: 'saved-key' },
			} as never);
			renderWizard({ pinia });

			expect(await screen.findByText('instanceAi.modelConnections.title.edit')).toBeVisible();
			await waitFor(() =>
				expect(inputFor(screen.getByTestId('assistant-model-api-key'))).toHaveValue('saved-key'),
			);
			expect(screen.getByText('instanceAi.modelConnections.onboarding.settingsHint')).toBeVisible();

			await userEvent.click(screen.getByTestId('assistant-model-add-another'));

			expect(await screen.findByText('instanceAi.modelConnections.title.new')).toBeVisible();
			expect(screen.getByText('instanceAi.modelConnections.new.ledeActive')).toBeVisible();
			expect(inputFor(screen.getByTestId('assistant-model-api-key'))).toHaveValue('');
			// The new form starts on a provider with a model list
			await waitFor(() => expect(store.loadModelCatalog).toHaveBeenCalled());
			expect(screen.getByTestId('assistant-model-back-to-connection')).toBeVisible();
			await fireEvent.update(inputFor(screen.getByTestId('assistant-model-api-key')), 'new-key');
			await userEvent.click(screen.getByTestId('wizard-primary'));

			// The wizard has no list with a "Use" button, so a new connection becomes active
			await waitFor(() =>
				expect(store.setField).toHaveBeenCalledWith('modelConnection', {
					id: null,
					name: 'Anthropic 2',
					type: 'anthropicApi',
					data: { apiKey: 'new-key' },
				}),
			);
		});

		it('returns from a new connection to the active connection in the wizard', async () => {
			const { pinia, credentialsStore } = setupConnections();
			vi.mocked(credentialsStore.getCredentialData).mockResolvedValue({
				data: { apiKey: 'saved-key' },
			} as never);
			renderWizard({ pinia });

			await userEvent.click(await screen.findByTestId('assistant-model-add-another'));
			await userEvent.click(await screen.findByTestId('assistant-model-back-to-connection'));

			expect(await screen.findByText('instanceAi.modelConnections.title.edit')).toBeVisible();
			await waitFor(() =>
				expect(inputFor(screen.getByTestId('assistant-model-api-key'))).toHaveValue('saved-key'),
			);
		});
	});

	describe('Amazon Bedrock', () => {
		const bedrockModel = 'us.anthropic.claude-sonnet-4-5-v1:0';

		it('saves the fields of the chosen sign-in method and nothing else', async () => {
			const { pinia, store } = setupStore();
			vi.mocked(store.verifyModel).mockResolvedValue({ ok: true });
			renderWizard({ pinia });

			await chooseModelProvider('Amazon Bedrock');
			expect(await screen.findByTestId('parameter-input-accessKeyId')).toBeVisible();
			expect(screen.queryByTestId('parameter-input-lambdaEndpoint')).toBeNull();
			await type('parameter-input-region', 'eu-central-1');
			await type('parameter-input-accessKeyId', 'AKIAKEY');
			await userEvent.type(inputFor(screen.getByTestId('assistant-model-name')), bedrockModel);
			// The AWS (IAM) type leaves the keys optional, but Bedrock needs them
			expect(screen.getByTestId('wizard-primary')).toBeDisabled();

			await userEvent.click(screen.getByTestId('assistant-model-sign-in'));
			await userEvent.click(
				within(await screen.findByRole('listbox')).getByText(
					'instanceAi.onboarding.model.signIn.awsRole',
				),
			);
			expect(await screen.findByTestId('parameter-input-roleArn')).toBeVisible();
			expect(screen.queryByTestId('parameter-input-accessKeyId')).toBeNull();
			await type('parameter-input-stsAccessKeyId', 'AKIASTS');
			await type('parameter-input-stsSecretAccessKey', 'sts-secret');
			await type('parameter-input-roleArn', 'arn:aws:iam::123456789012:role/bedrock');
			await type('parameter-input-externalId', 'external-id');
			await fireEvent.click(screen.getByTestId('wizard-primary'));

			const connection = {
				id: null,
				name: 'Amazon Bedrock',
				type: 'awsAssumeRole',
				data: {
					region: 'eu-central-1',
					stsAccessKeyId: 'AKIASTS',
					stsSecretAccessKey: 'sts-secret',
					roleArn: 'arn:aws:iam::123456789012:role/bedrock',
					externalId: 'external-id',
					roleSessionName: 'n8n-session',
				},
			};
			await waitFor(() =>
				expect(store.verifyModel).toHaveBeenCalledWith({ connection, modelName: bedrockModel }),
			);
			await waitFor(() =>
				expect(store.setField).toHaveBeenCalledWith('modelConnection', connection),
			);
			expect(store.setField).toHaveBeenCalledWith('modelName', bedrockModel);
		});

		it('asks for the model ID of a saved AWS connection that has no model on record', async () => {
			const { pinia, store } = setupStore();
			store.$patch({
				instanceModelCredentials: [
					{ id: 'bedrock', name: 'Bedrock', type: 'aws', modelName: null },
					{ id: 'other', name: 'Other', type: 'openAiApi' },
				],
			});
			vi.mocked(store.verifyModel).mockResolvedValue({ ok: true });
			renderWizard({
				pinia,
				props: {
					editMode: true,
					surface: 'settings',
					modelMode: 'model',
					modelConnectionId: 'bedrock',
				},
			});

			expect(await screen.findByTestId('assistant-model-missing-hint')).toBeVisible();
			expect(screen.queryByTestId('n8n-agent-model-api-key-input')).toBeNull();
			expect(screen.getByTestId('n8n-agent-model-dialog-save')).toBeDisabled();
			await userEvent.type(
				inputFor(screen.getByTestId('n8n-agent-model-name-input')),
				bedrockModel,
			);
			await fireEvent.click(screen.getByTestId('n8n-agent-model-dialog-save'));

			await waitFor(() =>
				expect(store.verifyModel).toHaveBeenCalledWith({
					credentialId: 'bedrock',
					modelName: bedrockModel,
				}),
			);
			expect(store.setField).toHaveBeenCalledWith('modelCredentialId', 'bedrock');
		});

		it('opens a saved Bedrock connection with its sign-in method and values', async () => {
			const { pinia, store, credentialsStore } = setupStore({
				modelCredentialId: 'saved-bedrock',
				modelName: bedrockModel,
			});
			store.$patch({
				instanceModelCredentials: [{ id: 'saved-bedrock', name: 'Bedrock', type: 'awsAssumeRole' }],
			});
			vi.mocked(credentialsStore.getCredentialData).mockResolvedValue({
				data: {
					region: 'eu-west-1',
					roleArn: 'arn:aws:iam::123456789012:role/bedrock',
					externalId: CREDENTIAL_BLANKING_VALUE,
				},
			} as never);
			renderWizard({ pinia, props: { editMode: true, surface: 'settings', allowUnchanged: true } });

			expect(inputFor(await screen.findByTestId('parameter-input-roleArn'))).toHaveValue(
				'arn:aws:iam::123456789012:role/bedrock',
			);
			expect(inputFor(screen.getByTestId('parameter-input-region'))).toHaveValue('eu-west-1');
			expect(screen.getByTestId('assistant-model-sign-in')).toHaveTextContent(
				'instanceAi.onboarding.model.signIn.awsRole',
			);
			expect(inputFor(screen.getByTestId('n8n-agent-model-name-input'))).toHaveValue(bedrockModel);
		});
	});

	it('saves the service account fields of a Google Vertex AI connection with a typed model ID', async () => {
		const { pinia, store } = setupStore();
		vi.mocked(store.verifyModel).mockResolvedValue({ ok: true });
		renderWizard({ pinia });

		await chooseModelProvider('Google Vertex AI');
		expect(await screen.findByTestId('parameter-input-region')).toBeVisible();
		// The project list needs a saved credential, and the other field is for other Google services
		expect(screen.queryByTestId('parameter-input-project')).toBeNull();
		expect(screen.queryByTestId('parameter-input-delegatedEmail')).toBeNull();
		expect(screen.queryByTestId('assistant-model-api-key')).toBeNull();
		expect(screen.queryByTestId('assistant-model-sign-in')).toBeNull();
		expect(screen.getByText('instanceAi.onboarding.model.vertexModelHint')).toBeVisible();
		await type('parameter-input-email', 'svc@acme.iam.gserviceaccount.com');
		await type('parameter-input-privateKey', 'private-key');
		await type('parameter-input-projectId', 'acme');
		await userEvent.type(inputFor(screen.getByTestId('assistant-model-name')), 'claude-opus-5-5');
		await fireEvent.click(screen.getByTestId('wizard-primary'));

		const connection = {
			id: null,
			name: 'Google Vertex AI',
			type: 'googleVertexAiApi',
			data: {
				region: 'global',
				email: 'svc@acme.iam.gserviceaccount.com',
				privateKey: 'private-key',
				projectId: 'acme',
			},
		};
		await waitFor(() =>
			expect(store.verifyModel).toHaveBeenCalledWith({ connection, modelName: 'claude-opus-5-5' }),
		);
		await waitFor(() => expect(store.setField).toHaveBeenCalledWith('modelConnection', connection));
		expect(store.setField).toHaveBeenCalledWith('modelName', 'claude-opus-5-5');
	});

	it('opens a saved Google Vertex AI connection whose project comes from the project list', async () => {
		const { pinia, store, credentialsStore } = setupStore({
			modelCredentialId: 'saved-vertex',
			modelName: 'claude-opus-5-5',
		});
		store.$patch({
			instanceModelCredentials: [{ id: 'saved-vertex', name: 'Vertex', type: 'googleVertexAiApi' }],
		});
		vi.mocked(credentialsStore.getCredentialData).mockResolvedValue({
			data: { email: 'svc@acme.iam.gserviceaccount.com', project: 'listed-project' },
		} as never);
		renderWizard({ pinia, props: { editMode: true, surface: 'settings', allowUnchanged: true } });

		// The form has no project list, so the project shows in the project ID field
		expect(inputFor(await screen.findByTestId('parameter-input-projectId'))).toHaveValue(
			'listed-project',
		);
	});

	it('saves a Microsoft Foundry connection with the Foundry endpoint type and a typed deployment name', async () => {
		const foundryEndpoint = 'https://acme.services.ai.azure.com/openai/v1';
		const { pinia, store } = setupStore();
		vi.mocked(store.verifyModel).mockResolvedValue({ ok: true });
		renderWizard({ pinia });

		await chooseModelProvider('Microsoft Foundry');
		expect(await screen.findByTestId('parameter-input-foundryEndpoint')).toBeVisible();
		expect(screen.getByTestId('parameter-input-apiKey')).toBeVisible();
		expect(screen.queryByTestId('parameter-input-endpointType')).toBeNull();
		expect(screen.queryByTestId('parameter-input-resourceName')).toBeNull();
		expect(screen.getByText('instanceAi.onboarding.model.foundryModelHint')).toBeVisible();
		// A Foundry endpoint serves both APIs, so the admin can select one
		expect(screen.getByTestId('assistant-model-api-format')).toHaveRole('combobox');
		expect(screen.getByText('instanceAi.onboarding.model.apiFormat.foundryHint')).toBeVisible();
		await type('parameter-input-foundryEndpoint', foundryEndpoint);
		await type('parameter-input-apiKey', 'az-key');

		await userEvent.click(screen.getByTestId('assistant-model-sign-in'));
		await userEvent.click(
			within(await screen.findByRole('listbox')).getByText(
				'instanceAi.onboarding.model.signIn.entraId',
			),
		);
		// The endpoint stays, and the client fields come from the parent type
		expect(await screen.findByTestId('parameter-input-clientSecret')).toBeVisible();
		expect(screen.queryByTestId('parameter-input-apiKey')).toBeNull();
		expect(inputFor(screen.getByTestId('parameter-input-foundryEndpoint'))).toHaveValue(
			foundryEndpoint,
		);
		await type('parameter-input-tenantId', 'tenant-id');
		await type('parameter-input-clientId', 'client-id');
		await type('parameter-input-clientSecret', 'client-secret');
		await userEvent.type(
			inputFor(screen.getByTestId('assistant-model-name')),
			'anthropic/claude-opus-5-5',
		);
		await fireEvent.click(screen.getByTestId('wizard-primary'));

		const connection = {
			id: null,
			name: 'Microsoft Foundry',
			type: 'azureEntraCognitiveServicesOAuth2Api',
			data: {
				endpointType: 'foundry',
				foundryEndpoint,
				tenantId: 'tenant-id',
				clientId: 'client-id',
				clientSecret: 'client-secret',
			},
		};
		await waitFor(() =>
			expect(store.verifyModel).toHaveBeenCalledWith({
				connection,
				modelName: 'anthropic/claude-opus-5-5',
			}),
		);
		await waitFor(() => expect(store.setField).toHaveBeenCalledWith('modelConnection', connection));
		expect(store.setField).toHaveBeenCalledWith('modelName', 'anthropic/claude-opus-5-5');
	});

	describe('API format', () => {
		const savedCustomEndpoint = (overrides: Record<string, unknown> = {}) => {
			const stores = setupStore({
				modelCredentialId: 'custom-model-credential',
				modelName: 'gateway-model',
				...overrides,
			});
			stores.store.$patch({
				instanceModelCredentials: [
					{ id: 'custom-model-credential', name: 'Custom model', type: 'openAiApi' },
				],
			});
			vi.mocked(stores.credentialsStore.getCredentialData).mockResolvedValue({
				data: { url: 'https://gateway.example/v1' },
			} as never);
			vi.mocked(stores.store.verifyModel).mockResolvedValue({ ok: true });
			return stores;
		};

		it('shows the control for a custom endpoint and not for an API key option, and masks an environment value', async () => {
			const otherProvider = renderWizard({ pinia: setupStore().pinia });
			await screen.findByTestId('assistant-model-api-key');
			expect(screen.queryByTestId('assistant-model-api-format')).toBeNull();
			otherProvider.unmount();

			const customEndpoint = renderWizard({ pinia: savedCustomEndpoint().pinia });
			expect(await screen.findByTestId('assistant-model-api-format')).toHaveRole('combobox');
			expect(screen.getByText('instanceAi.onboarding.model.apiFormat.hint')).toBeVisible();
			customEndpoint.unmount();

			const { pinia } = savedCustomEndpoint({
				envManaged: {
					model: { provider: false, apiKey: false, baseUrl: false, model: false, apiFormat: true },
					sandbox: { provider: false, serviceUrl: false, apiKey: false },
					search: { provider: false, apiKey: false, url: false },
				},
			});
			renderWizard({ pinia });
			expect(inputFor(await screen.findByTestId('assistant-model-api-format'))).toBeDisabled();
		});

		it('hides the control while the model name is one that always uses Chat Completions', async () => {
			renderWizard({ pinia: savedCustomEndpoint().pinia });
			await screen.findByTestId('assistant-model-api-format');
			const modelName = inputFor(screen.getByTestId('assistant-model-name'));

			await fireEvent.update(modelName, 'moonshotai/Kimi-K3');
			await waitFor(() => expect(screen.queryByTestId('assistant-model-api-format')).toBeNull());

			await fireEvent.update(modelName, 'gateway-model');
			expect(await screen.findByTestId('assistant-model-api-format')).toBeVisible();
		});

		it('verifies and saves the chosen format', async () => {
			const { pinia, store } = savedCustomEndpoint();
			renderWizard({ pinia, props: { editMode: true } });

			await openMenu(await screen.findByTestId('assistant-model-api-format'));
			await chooseOption('instanceAi.onboarding.model.apiFormat.chat');
			await userEvent.click(screen.getByTestId('wizard-primary'));

			await waitFor(() =>
				expect(store.verifyModel).toHaveBeenCalledWith({
					// A connection of the old self-hosted option keeps its credential type
					connection: {
						id: 'custom-model-credential',
						use: false,
						type: 'openAiApi',
						data: { url: 'https://gateway.example/v1', apiKey: CREDENTIAL_EMPTY_VALUE },
					},
					modelName: 'gateway-model',
					modelApiFormat: 'chat',
				}),
			);
			await waitFor(() => expect(store.setField).toHaveBeenCalledWith('modelApiFormat', 'chat'));
		});

		it('saves the format of the connection again when only the model name changes', async () => {
			const { pinia, store } = savedCustomEndpoint({ modelApiFormat: 'chat' });
			renderWizard({ pinia, props: { editMode: true } });

			await screen.findByTestId('assistant-model-api-format');
			await fireEvent.update(inputFor(screen.getByTestId('assistant-model-name')), 'other-model');
			await userEvent.click(screen.getByTestId('wizard-primary'));

			await waitFor(() =>
				expect(store.verifyModel).toHaveBeenCalledWith({
					// A connection of the old self-hosted option keeps its credential type
					connection: {
						id: 'custom-model-credential',
						use: false,
						type: 'openAiApi',
						data: { url: 'https://gateway.example/v1', apiKey: CREDENTIAL_EMPTY_VALUE },
					},
					modelName: 'other-model',
					modelApiFormat: 'chat',
				}),
			);
			await waitFor(() => expect(store.save).toHaveBeenCalled());
			expect(store.setField).toHaveBeenCalledWith('modelApiFormat', 'chat');
		});

		it('keeps the saved format when a user without credential rights continues', async () => {
			vi.mocked(hasPermission).mockImplementation(
				(_types, options) => options?.rbac?.scope !== 'credential:manageInstance',
			);
			const { pinia, store } = savedCustomEndpoint({ modelApiFormat: 'chat' });
			renderWizard({ pinia });

			await waitFor(() => expect(screen.getByTestId('wizard-primary')).not.toBeDisabled());
			expect(screen.queryByTestId('assistant-model-api-format')).toBeNull();
			// A new connection needs credential rights
			expect(screen.queryByTestId('assistant-model-add-another')).toBeNull();
			await userEvent.click(screen.getByTestId('wizard-primary'));

			await waitFor(() =>
				expect(store.setField).toHaveBeenCalledWith('modelCredentialId', 'custom-model-credential'),
			);
			expect(store.setField).not.toHaveBeenCalledWith('modelApiFormat', expect.anything());
		});

		it('sets the format to automatic on a switch to a connection without a choice', async () => {
			const { pinia, store } = savedCustomEndpoint({ modelApiFormat: 'chat' });
			store.$patch({
				instanceModelCredentials: [
					{ id: 'custom-model-credential', name: 'Custom model', type: 'openAiApi' },
					{ id: 'other-credential', name: 'Other model', type: 'anthropicApi' },
				],
			});
			renderWizard({
				pinia,
				props: {
					editMode: true,
					surface: 'settings',
					modelMode: 'model',
					modelConnectionId: 'other-credential',
				},
			});

			await screen.findByTestId('assistant-model-connection-summary');
			expect(screen.queryByTestId('assistant-model-api-format')).toBeNull();
			// The connection has no model on record, and the field has the first model of the list
			expect(screen.queryByTestId('assistant-model-missing-hint')).toBeNull();
			await userEvent.click(screen.getByTestId('n8n-agent-model-dialog-save'));

			await waitFor(() =>
				expect(store.setField).toHaveBeenCalledWith('modelCredentialId', 'other-credential'),
			);
			expect(store.setField).toHaveBeenCalledWith('modelApiFormat', 'auto');
		});
	});

	it('verifies and saves an n8n Sandbox connection', async () => {
		const { pinia, store } = setupStore();
		vi.mocked(store.verifySandbox).mockResolvedValue({ ok: true, startupMs: 1500 });
		const { emitted, findByTestId, findByText, getByTestId } = renderWizard({
			pinia,
			props: { step: 'sandbox' },
		});

		await fireEvent.click(await findByTestId('assistant-sandbox-n8n-sandbox'));
		await fireEvent.update(inputFor(getByTestId('assistant-sandbox-url')), ' http://sandbox:3200 ');
		await fireEvent.update(inputFor(getByTestId('assistant-sandbox-api-key')), ' sandbox-key ');
		await fireEvent.click(getByTestId('wizard-primary'));

		const connection = {
			type: 'httpHeaderAuth',
			data: { name: 'x-api-key', value: 'sandbox-key' },
		};
		await waitFor(() =>
			expect(store.verifySandbox).toHaveBeenCalledWith({
				provider: 'n8n-sandbox',
				connection,
				serviceUrl: 'http://sandbox:3200',
			}),
		);
		expect(store.setField).toHaveBeenCalledWith('sandboxConnection', connection);
		expect(store.setField).toHaveBeenCalledWith('sandboxProvider', 'n8n-sandbox');
		expect(store.setField).toHaveBeenCalledWith('sandboxEnabled', true);
		expect(store.setField).toHaveBeenCalledWith('n8nSandboxServiceUrl', 'http://sandbox:3200');
		expect(store.refreshCredentials).toHaveBeenCalled();
		expect(await findByText('instanceAi.onboarding.sandbox.success')).toBeVisible();
		await waitFor(() => expect(emitted().advance).toEqual([[]]), { timeout: 2500 });
	});

	it('hydrates and verifies a saved Daytona connection', async () => {
		const { pinia, store, credentialsStore } = setupStore({
			sandboxProvider: 'daytona',
			daytonaCredentialId: 'daytona-credential',
		});
		vi.mocked(credentialsStore.getCredentialData).mockResolvedValue({
			data: { apiKey: 'saved-daytona-key' },
		} as never);
		vi.mocked(store.verifySandbox).mockResolvedValue({ ok: true });
		const { getByTestId } = renderWizard({ pinia, props: { step: 'sandbox' } });

		await waitFor(() =>
			expect(inputFor(getByTestId('assistant-daytona-api-key')).value).toBe('saved-daytona-key'),
		);
		await fireEvent.update(
			inputFor(getByTestId('assistant-daytona-api-key')),
			'updated-daytona-key',
		);
		await fireEvent.click(getByTestId('wizard-primary'));

		await waitFor(() =>
			expect(store.verifySandbox).toHaveBeenCalledWith({
				provider: 'daytona',
				connection: {
					type: 'daytonaApi',
					data: {
						apiUrl: 'https://app.daytona.io/api',
						apiKey: 'updated-daytona-key',
					},
				},
			}),
		);
	});

	it('selects and assigns an existing Daytona credential in settings', async () => {
		const { pinia, store } = setupStore();
		store.$patch({
			serviceCredentials: [
				{ id: 'existing-daytona', name: 'Existing Daytona', type: 'daytonaApi' },
				{ id: 'existing-sandbox', name: 'Existing Sandbox', type: 'httpHeaderAuth' },
			],
		});
		const { emitted, findByTestId, getByTestId } = renderWizard({
			pinia,
			props: { step: 'sandbox', editMode: true, surface: 'settings' },
		});

		const existingCredential = await findByTestId('n8n-agent-sandbox-existing-credential-select');
		await openMenu(existingCredential);
		await chooseOption('Existing Daytona · Daytona');
		await fireEvent.click(getByTestId('n8n-agent-sandbox-dialog-save'));

		await waitFor(() =>
			expect(store.setField).toHaveBeenCalledWith('daytonaCredentialId', 'existing-daytona'),
		);
		expect(store.setField).toHaveBeenCalledWith('n8nSandboxCredentialId', null);
		expect(store.setField).toHaveBeenCalledWith('sandboxProvider', 'daytona');
		expect(store.setField).toHaveBeenCalledWith('sandboxEnabled', true);
		expect(store.refreshCredentials).toHaveBeenCalled();
		await waitFor(() => expect(emitted().advance).toEqual([[]]), { timeout: 2500 });
	});

	it.each([
		{ surface: 'settings' as const, editMode: true, saveTestId: 'n8n-agent-sandbox-dialog-save' },
		{ surface: 'onboarding' as const, editMode: false, saveTestId: 'wizard-primary' },
	])(
		'saves the Daytona sandbox of the AI proxy on $surface without a verification message',
		async ({ surface, editMode, saveTestId }) => {
			const { pinia, store } = setupStore();
			useSettingsStore().moduleSettings = { 'instance-ai': { proxyEnabled: true } } as never;
			const { emitted, findByTestId, getByTestId, queryByTestId } = renderWizard({
				pinia,
				props: { step: 'sandbox', editMode, surface },
			});

			await fireEvent.click(await findByTestId('assistant-sandbox-daytona'));
			await fireEvent.click(getByTestId(saveTestId));

			await waitFor(() => expect(emitted().advance).toEqual([[]]));
			expect(store.verifySandbox).not.toHaveBeenCalled();
			expect(store.setField).toHaveBeenCalledWith('sandboxProvider', 'daytona');
			expect(store.save).toHaveBeenCalledWith(false);
			expect(queryByTestId('assistant-verification-success')).not.toBeInTheDocument();
		},
	);

	it('leaves the existing-credential select empty for a read-only user with no assignment', async () => {
		vi.mocked(hasPermission).mockImplementation(
			(_types, options) => options?.rbac?.scope !== 'credential:manageInstance',
		);
		const { pinia, store } = setupStore();
		store.$patch({
			serviceCredentials: [
				{ id: 'existing-daytona', name: 'Existing Daytona', type: 'daytonaApi' },
				{ id: 'existing-sandbox', name: 'Existing Sandbox', type: 'httpHeaderAuth' },
			],
		});
		const { findByTestId } = renderWizard({
			pinia,
			props: { step: 'sandbox', editMode: true, surface: 'settings' },
		});

		const existingCredential = await findByTestId('n8n-agent-sandbox-existing-credential-select');
		expect(existingCredential).not.toHaveTextContent('editable');
		expect(existingCredential).not.toHaveTextContent(
			'instanceAi.onboarding.existingConnection.new',
		);
	});

	it('confirms an environment-managed sandbox and enables it', async () => {
		const { pinia, store } = setupStore({
			sandboxProvider: 'n8n-sandbox',
			sandboxEnvConfigured: true,
		});
		vi.mocked(store.verifySandbox).mockResolvedValue({ ok: true });
		const { emitted, findByText, getByTestId } = renderWizard({
			pinia,
			props: { step: 'sandbox' },
		});

		expect(await findByText('instanceAi.onboarding.env.title')).toBeVisible();
		await fireEvent.click(getByTestId('wizard-primary'));

		await waitFor(() =>
			expect(store.verifySandbox).toHaveBeenCalledWith({ provider: 'n8n-sandbox' }),
		);
		expect(store.setField).toHaveBeenCalledWith('sandboxEnabled', true);
		expect(store.save).toHaveBeenCalledWith(false);
		await waitFor(() => expect(emitted().advance).toEqual([[]]), { timeout: 2500 });
	});

	it('requires an explicit choice before it verifies and enables model provider search', async () => {
		const { pinia, store } = setupStore({ searchNativeAvailable: true });
		vi.mocked(store.verifySearch).mockResolvedValue({ ok: true });
		const { findByTestId, getByTestId, getByText, queryByTestId } = renderWizard({
			pinia,
			props: { step: 'search' },
		});

		const native = await findByTestId('assistant-search-native');
		expect(native).toContainElement(getByText('settings.n8nAgent.search.recommended'));
		expect(getByTestId('wizard-primary')).toBeDisabled();
		await userEvent.click(native);
		expect(queryByTestId('assistant-search-value')).not.toBeInTheDocument();
		await userEvent.click(getByTestId('wizard-primary'));

		await waitFor(() => expect(store.save).toHaveBeenCalledWith(false));
		expect(store.verifySearch).toHaveBeenCalledWith({ native: true });
		expect(store.setField).toHaveBeenCalledWith('searchNative', true);
		expect(store.setPermission).toHaveBeenCalledWith('webSearch', 'always_allow');
		expect(store.setField).not.toHaveBeenCalledWith('searchConnection', expect.anything());
	});

	it.each(['proxyEnabled', 'cloudManaged'])('hides model provider search with %s', async (flag) => {
		const { pinia } = setupStore({ searchNativeAvailable: true });
		useSettingsStore().moduleSettings = { 'instance-ai': { [flag]: true } } as never;
		const { findByTestId, queryByTestId } = renderWizard({ pinia, props: { step: 'search' } });

		expect(await findByTestId('assistant-search-disabled')).toBeVisible();
		expect(queryByTestId('assistant-search-native')).not.toBeInTheDocument();
	});

	it('keeps a saved decision to disable search when model provider search is available', async () => {
		const { pinia } = setupStore({ searchDisabled: true, searchNativeAvailable: true });
		const { findByRole, getByRole } = renderWizard({ pinia, props: { step: 'search' } });

		expect(
			await findByRole('radio', { name: 'instanceAi.onboarding.search.disable' }),
		).toBeChecked();
		expect(getByRole('radio', { name: 'instanceAi.onboarding.search.native' })).not.toBeChecked();
	});

	it('records disabled web search and advances without a verification message', async () => {
		const { pinia, store } = setupStore();
		const { emitted, findByTestId, findByText, getByTestId, queryByTestId } = renderWizard({
			pinia,
			props: { step: 'search' },
		});

		const freeLabel = await findByText('instanceAi.onboarding.search.free');
		expect(freeLabel).toBeVisible();
		expect(freeLabel.closest('.n8n-badge')).not.toBeNull();
		await fireEvent.click(await findByTestId('assistant-search-disabled'));
		await fireEvent.click(getByTestId('wizard-primary'));

		await waitFor(() => expect(store.save).toHaveBeenCalledWith(false));
		expect(store.verifySearch).not.toHaveBeenCalled();
		expect(store.setField).toHaveBeenCalledWith('searchDisabled', true);
		expect(store.refreshCredentials).toHaveBeenCalled();
		// No check ran, so the wizard advances before the 1.5 s success pause would end
		await waitFor(() => expect(emitted().advance).toEqual([[]]));
		expect(queryByTestId('assistant-verification-success')).not.toBeInTheDocument();
	});

	it('links Brave Search to its API key dashboard', async () => {
		const { pinia } = setupStore();
		const { findByTestId, findByText } = renderWizard({
			pinia,
			props: { step: 'search' },
		});

		await fireEvent.click(await findByTestId('assistant-search-brave'));
		const link = (await findByText('instanceAi.onboarding.search.braveKeyLink')).closest('a');

		expect(link).toHaveAttribute('href', 'https://api-dashboard.search.brave.com/app/keys');
	});

	it('accepts environment-managed search without sending or saving credentials', async () => {
		const { pinia, store } = setupStore({ searchEnvConfigured: true, searchNativeAvailable: true });
		const { emitted, findByText, getByTestId, queryByTestId } = renderWizard({
			pinia,
			props: { step: 'search' },
		});

		expect(await findByText('instanceAi.onboarding.env.title')).toBeVisible();
		await fireEvent.click(getByTestId('wizard-primary'));

		await waitFor(() => expect(emitted().advance).toEqual([[]]));
		expect(store.verifySearch).not.toHaveBeenCalled();
		expect(store.save).not.toHaveBeenCalled();
		expect(queryByTestId('assistant-verification-success')).not.toBeInTheDocument();
	});

	it.each([
		['searxng', 'searXngApi', 'apiUrl', 'http://searxng:8080'],
		['brave', 'braveSearchApi', 'apiKey', 'brave-key'],
	] as const)('verifies and saves a %s search connection', async (provider, type, field, value) => {
		const { pinia, store } = setupStore();
		vi.mocked(store.verifySearch).mockResolvedValue({ ok: true, resultCount: 10 });
		const { emitted, findByTestId, findByText, getByTestId } = renderWizard({
			pinia,
			props: { step: 'search' },
		});

		await fireEvent.click(await findByTestId(`assistant-search-${provider}`));
		await fireEvent.update(inputFor(getByTestId('assistant-search-value')), ` ${value} `);
		await fireEvent.click(getByTestId('wizard-primary'));

		const connection = { type, data: { [field]: value } };
		await waitFor(() => expect(store.verifySearch).toHaveBeenCalledWith({ connection }));
		expect(store.setField).toHaveBeenCalledWith('searchConnection', connection);
		expect(store.setField).toHaveBeenCalledWith('searchDisabled', false);
		expect(await findByText('instanceAi.onboarding.search.success')).toBeVisible();
		await waitFor(() => expect(emitted().advance).toEqual([[]]), { timeout: 2500 });
	});

	it('hydrates a saved search credential and handles verification errors', async () => {
		const { pinia, store, credentialsStore } = setupStore({
			searchCredentialId: 'search-credential',
		});
		store.$patch({
			serviceCredentials: [
				{ id: 'search-credential', name: 'Brave Search', type: 'braveSearchApi' },
			],
		});
		vi.mocked(credentialsStore.getCredentialData).mockResolvedValue({
			data: { apiKey: 'saved-search-key' },
		} as never);
		vi.mocked(store.verifySearch).mockRejectedValue(new Error('request failed'));
		const { emitted, findByText, getByTestId } = renderWizard({
			pinia,
			props: { step: 'search' },
		});

		await waitFor(() =>
			expect(inputFor(getByTestId('assistant-search-value')).value).toBe('saved-search-key'),
		);
		await fireEvent.click(getByTestId('wizard-primary'));

		expect(await findByText('instanceAi.onboarding.verification.provider_error')).toBeVisible();
		expect(store.save).not.toHaveBeenCalled();
		expect(emitted().advance).toBeUndefined();
	});

	it('keeps the search step open when the provider rejects the credential', async () => {
		const { pinia, store } = setupStore();
		vi.mocked(store.verifySearch).mockResolvedValue({ ok: false, failure: 'unauthorized' });
		const { emitted, findByTestId, getByTestId } = renderWizard({
			pinia,
			props: { step: 'search' },
		});

		await fireEvent.click(await findByTestId('assistant-search-brave'));
		await fireEvent.update(inputFor(getByTestId('assistant-search-value')), 'invalid-key');
		await fireEvent.click(getByTestId('wizard-primary'));

		await waitFor(() =>
			expect(getByTestId('assistant-verification-error')).toHaveTextContent(
				'instanceAi.onboarding.verification.unauthorized',
			),
		);
		expect(getByTestId('assistant-search-brave')).toBeVisible();
		expect(store.save).not.toHaveBeenCalled();
		expect(emitted().advance).toBeUndefined();
	});

	it('selects and assigns an existing Brave Search credential in settings', async () => {
		const { pinia, store } = setupStore();
		store.$patch({
			serviceCredentials: [
				{ id: 'existing-brave', name: 'Existing Brave', type: 'braveSearchApi' },
				{ id: 'existing-searxng', name: 'Existing SearXNG', type: 'searXngApi' },
			],
		});
		const { emitted, findByTestId, getByTestId } = renderWizard({
			pinia,
			props: { step: 'search', editMode: true, surface: 'settings' },
		});

		const existingCredential = await findByTestId('n8n-agent-search-existing-credential-select');
		await openMenu(existingCredential);
		await chooseOption('Existing Brave · braveSearchApi');
		await fireEvent.click(getByTestId('n8n-agent-search-dialog-save'));

		await waitFor(() =>
			expect(store.setField).toHaveBeenCalledWith('searchCredentialId', 'existing-brave'),
		);
		expect(store.setField).toHaveBeenCalledWith('searchDisabled', false);
		expect(store.refreshCredentials).toHaveBeenCalled();
		await waitFor(() => expect(emitted().advance).toEqual([[]]));
	});

	it('does not offer existing credentials during onboarding', async () => {
		const { pinia, store } = setupStore();
		store.$patch({
			instanceModelCredentials: [
				{ id: 'first-model', name: 'First model', type: 'openAiApi' },
				{ id: 'second-model', name: 'Second model', type: 'anthropicApi' },
			],
		});
		const { findByTestId, queryByTestId } = renderWizard({ pinia });

		expect(await findByTestId('assistant-model-provider')).toBeVisible();
		expect(queryByTestId('assistant-existing-credential')).toBeNull();
	});

	it('locks environment search in the setup summary', async () => {
		const { pinia } = setupStore({ searchEnvConfigured: true });
		const { findByText } = renderWizard({ pinia, props: { step: 'done' } });

		expect((await findByText('instanceAi.onboarding.search.label')).closest('button')).toBeNull();
		expect(await findByText('instanceAi.onboarding.env.title')).toBeVisible();
	});

	it('opens summary rows for editing and completes from the done step', async () => {
		const { pinia } = setupStore();
		const { emitted, findByText, getByTestId } = renderWizard({
			pinia,
			props: { step: 'done' },
		});

		await fireEvent.click(
			(await findByText('instanceAi.onboarding.model.label')).closest('button')!,
		);
		await fireEvent.click(
			(await findByText('instanceAi.onboarding.sandbox.label')).closest('button')!,
		);
		await fireEvent.click(
			(await findByText('instanceAi.onboarding.search.label')).closest('button')!,
		);
		await fireEvent.click(getByTestId('wizard-primary'));

		expect(emitted().edit).toEqual([['model'], ['sandbox'], ['search']]);
		expect(emitted().completed).toEqual([[]]);
	});

	it('completes from the compact compose fast path', async () => {
		const { pinia } = setupStore();
		const { emitted, findByTestId, queryByText } = renderWizard({
			pinia,
			props: { step: 'done', composeFastPath: true },
		});

		expect(queryByText('anthropic/claude-opus-5-5')).toBeNull();
		await fireEvent.click(await findByTestId('wizard-primary'));
		expect(emitted().completed).toEqual([[]]);
	});

	it('emits back from later setup steps', async () => {
		const { pinia } = setupStore();
		const { emitted, findByTestId } = renderWizard({
			pinia,
			props: { step: 'sandbox' },
		});

		expect(await findByTestId('wizard-progress')).toBeVisible();
		await fireEvent.click(await findByTestId('wizard-back'));

		expect(emitted().back).toEqual([[]]);
	});

	it('hides the step indicator when there is only one setup step', async () => {
		const { pinia } = setupStore();
		const { findByTestId, queryByTestId } = renderWizard({
			pinia,
			props: { sequence: ['model', 'done'] },
		});

		expect(await findByTestId('wizard-primary')).toBeVisible();
		expect(queryByTestId('wizard-progress')).toBeNull();
	});

	it('uses cancel and save without progress controls in direct edit mode', async () => {
		const { pinia } = setupStore();
		const { emitted, findByTestId, findByText, queryByTestId } = renderWizard({
			pinia,
			props: { step: 'search', editMode: true },
		});

		expect(await findByText('generic.save')).toBeVisible();
		expect(queryByTestId('wizard-back')).toBeNull();
		expect(queryByTestId('wizard-progress')).toBeNull();

		await fireEvent.click(await findByTestId('wizard-cancel'));

		expect(emitted()['update:open']).toEqual([[false]]);
	});
});
