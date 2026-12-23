import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ref } from 'vue';
import { fireEvent, screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { flushPromises } from '@vue/test-utils';
import { createTestingPinia } from '@pinia/testing';
import { ResponseError } from '@n8n/rest-api-client';
import { setActivePinia } from 'pinia';
import { createComponentRenderer } from '@/__tests__/render';
import { MODAL_CANCEL, MODAL_CLOSE, MODAL_CONFIRM } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import SettingsInstanceAiView from '../views/SettingsInstanceAiView.vue';
import ConnectionDialog from '../components/settings/ConnectionDialog.vue';
import { useInstanceAiSettingsStore } from '../instanceAiSettings.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { hasPermission } from '@/app/utils/rbac/permissions';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { fetchInstanceModelCredentials, fetchSettings } from '../instanceAi.settings.api';
import type { FrontendModuleSettings, InstanceAiPermissions } from '@n8n/api-types';
import type { ICredentialType } from 'n8n-workflow';
import type { NavigationGuard } from 'vue-router';
import { defaultModuleSettings } from './createThreadComponentRenderer';
import { usePostHog } from '@/app/stores/posthog.store';
import { MODEL_TRAINING_OPT_OUT_EXPERIMENT } from '@/app/constants/experiments';

vi.mock('@n8n/i18n', async (importOriginal) => ({
	...(await importOriginal()),
	useI18n: () => ({
		baseText: (key: string) => key,
		credText: () => ({
			inputLabelDisplayName: (parameter: { displayName: string }) => parameter.displayName,
			inputLabelDescription: () => '',
			hint: () => '',
		}),
	}),
}));

vi.mock('@/app/composables/useDocumentTitle', () => ({
	useDocumentTitle: () => ({ set: vi.fn() }),
}));

vi.mock('@/app/stores/pushConnection.store', () => ({
	usePushConnectionStore: vi.fn().mockReturnValue({
		addEventListener: vi.fn(),
	}),
}));

vi.mock('../instanceAi.settings.api', () => ({
	fetchSettings: vi.fn().mockResolvedValue(null),
	updateSettings: vi.fn(),
	fetchServiceCredentials: vi.fn().mockResolvedValue([]),
	fetchInstanceModelCredentials: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/app/utils/rbac/permissions', () => ({
	hasPermission: vi.fn().mockReturnValue(true),
}));

const {
	cloudBrowserExperimentMock,
	contextSkillsEnabledMock,
	customMcpServersEnabledMock,
	confirmMock,
	testSavedCredentialMock,
	toastMock,
} = vi.hoisted(() => ({
	cloudBrowserExperimentMock: vi.fn(),
	contextSkillsEnabledMock: vi.fn(() => true),
	customMcpServersEnabledMock: vi.fn(() => false),
	confirmMock: vi.fn(),
	testSavedCredentialMock: vi.fn(),
	toastMock: { showMessage: vi.fn(), showError: vi.fn() },
}));

vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toastMock }));

vi.mock('@/experiments/instanceAiCloudBrowser', () => ({
	useInstanceAiCloudBrowserExperiment: cloudBrowserExperimentMock,
}));

vi.mock('../composables/useInstanceCredentialTest', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../composables/useInstanceCredentialTest')>();
	return {
		useInstanceCredentialTest: () => ({
			...actual.useInstanceCredentialTest(),
			testSavedCredential: testSavedCredentialMock,
		}),
	};
});

let routeLeaveGuard: NavigationGuard | undefined;
vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	onBeforeRouteLeave: (guard: NavigationGuard) => {
		routeLeaveGuard = guard;
	},
}));

vi.mock('@/app/composables/useMessage', () => ({
	useMessage: () => ({ confirm: confirmMock }),
}));

vi.mock('@/features/settings/context/context.utils', () => ({
	isContextSkillsEnabled: () => contextSkillsEnabledMock(),
}));

vi.mock('@/experiments/customMcpServers/customMcpServersEnabled', () => ({
	customMcpServersEnabled: () => customMcpServersEnabledMock(),
}));

const renderComponent = createComponentRenderer(SettingsInstanceAiView);
const renderConnectionDialog = createComponentRenderer(ConnectionDialog);
const renderModelDialog = ({ props }: { props: Record<string, unknown> }) =>
	renderConnectionDialog({ props: { kind: 'model', ...props } });
const renderSearchDialog = ({ props }: { props: Record<string, unknown> }) =>
	renderConnectionDialog({ props: { kind: 'search', ...props } });

async function selectOption(select: HTMLElement, label: string) {
	// N8nSelect2 portals the menu and mounts it when the trigger opens.
	await userEvent.click(select);
	const option = await waitFor(() => {
		const match = Array.from(document.querySelectorAll('[data-test-id="select-item"]')).find(
			(element) => element.textContent?.includes(label),
		);
		expect(match).toBeTruthy();
		return match as HTMLElement;
	});
	await userEvent.click(option);
}

function setPlanName(settingsStore: ReturnType<typeof useSettingsStore>, planName: string) {
	settingsStore.settings.license = { ...settingsStore.settings.license, planName };
}

const fullyConfigured = {
	modelEnvConfigured: true,
	sandboxEnabled: true,
	sandboxEnvConfigured: true,
	searchDisabled: true,
};

function setModuleSettings(
	settingsStore: ReturnType<typeof useSettingsStore>,
	instanceAi: FrontendModuleSettings['instance-ai'],
) {
	settingsStore.moduleSettings = { 'instance-ai': instanceAi };
}

/** The error the server sends when it rejects saved login sites. */
function invalidSitesError(invalidSites: string[]) {
	return new ResponseError('Some saved login sites are not valid', {
		httpStatusCode: 422,
		meta: { invalidSites },
	});
}

describe('SettingsInstanceAiView', () => {
	let store: ReturnType<typeof useInstanceAiSettingsStore>;
	let settingsStore: ReturnType<typeof useSettingsStore>;
	let fetchCredentialTypesSpy: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.clearAllMocks();
		customMcpServersEnabledMock.mockReturnValue(false);
		vi.mocked(fetchSettings).mockResolvedValue(null as never);
		vi.mocked(hasPermission).mockReturnValue(true);
		cloudBrowserExperimentMock.mockReturnValue({ isEnabled: ref(true) });
		testSavedCredentialMock.mockResolvedValue(true);
		const pinia = createTestingPinia({ stubActions: false });
		setActivePinia(pinia);
		fetchCredentialTypesSpy = vi
			.spyOn(useCredentialsStore(), 'fetchCredentialTypes')
			.mockResolvedValue(undefined as never) as unknown as ReturnType<typeof vi.fn>;
		useCredentialsStore().setCredentialTypes([
			{ name: 'openAiApi', displayName: 'OpenAI', properties: [] },
			{ name: 'anthropicApi', displayName: 'Anthropic', properties: [] },
			{
				name: 'daytonaApi',
				displayName: 'Daytona',
				properties: [
					{ displayName: 'API URL', name: 'apiUrl', type: 'string', required: true, default: '' },
					{
						displayName: 'API Key',
						name: 'apiKey',
						type: 'string',
						typeOptions: { password: true },
						required: true,
						default: '',
					},
				],
			},
			{
				name: 'searXngApi',
				displayName: 'SearXNG',
				properties: [
					{ displayName: 'API URL', name: 'apiUrl', type: 'string', required: true, default: '' },
				],
			},
			{
				name: 'braveSearchApi',
				displayName: 'Brave Search',
				properties: [
					{
						displayName: 'API Key',
						name: 'apiKey',
						type: 'string',
						required: true,
						default: '',
					},
				],
				test: { request: { url: '/search' } },
			},
		] satisfies ICredentialType[]);
		store = useInstanceAiSettingsStore();
		settingsStore = useSettingsStore();
		setModuleSettings(settingsStore, { ...defaultModuleSettings });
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
			},
		});
	});

	describe('shared connection dialogs', () => {
		it('uses settings actions without onboarding progress', async () => {
			const { findByTestId, getByTestId, queryByTestId } = renderSearchDialog({
				props: { open: true, setup: true },
			});

			await findByTestId('n8n-agent-search-dialog-save');
			expect(getByTestId('n8n-agent-search-dialog-cancel')).toBeVisible();
			expect(getByTestId('n8n-agent-search-dialog-save')).toBeVisible();
			expect(queryByTestId('n8n-agent-search-dialog-step')).toBeNull();
			expect(queryByTestId('n8n-agent-search-dialog-back')).toBeNull();
		});

		it('opens the active connection for an edit, without a list of connections', async () => {
			vi.spyOn(useCredentialsStore(), 'getCredentialData').mockResolvedValue({
				data: { apiKey: 'stored-key' },
			} as never);
			store.$patch({
				settings: {
					...store.settings!,
					modelCredentialId: 'assigned-id',
					modelName: 'gpt-5.6-sol',
				},
				instanceModelCredentials: [
					{ id: 'assigned-id', name: 'Current model', type: 'openAiApi' },
					{ id: 'backup-id', name: 'Backup model', type: 'anthropicApi' },
				],
			});

			const { findByTestId, queryByTestId } = renderModelDialog({
				props: { open: true },
			});

			const name = await findByTestId('assistant-model-connection-name');
			await waitFor(() => expect(name).toHaveValue('Current model'));
			// The page starts a switch, so the dialog has no list
			expect(queryByTestId('n8n-agent-model-existing-credential-select')).toBeNull();
		});

		it('does not show an empty credential selector during fresh setup', async () => {
			const { findByTestId, queryByTestId } = renderModelDialog({
				props: { open: true },
			});

			expect(await findByTestId('n8n-agent-model-provider-select')).toBeVisible();
			expect(queryByTestId('n8n-agent-model-existing-credential-select')).toBeNull();
			expect(queryByTestId('assistant-model-base-url')).toBeNull();
		});

		it('does not show the credential selector for only one compatible credential', async () => {
			store.$patch({
				instanceModelCredentials: [{ id: 'only-model', name: 'Only model', type: 'openAiApi' }],
			});

			const { findByTestId, queryByTestId } = renderModelDialog({
				props: { open: true },
			});

			expect(await findByTestId('n8n-agent-model-provider-select')).toBeVisible();
			expect(queryByTestId('n8n-agent-model-existing-credential-select')).toBeNull();
		});

		it('chains missing setup steps while keeping settings-style actions', async () => {
			vi.mocked(store.fetch).mockResolvedValue(true);
			vi.mocked(store.verifyModel).mockResolvedValue({ ok: true });
			vi.mocked(store.verifySandbox).mockResolvedValue({ ok: true });
			vi.mocked(store.save).mockImplementation(async () => {
				const draft = { ...store.draft };
				const next = { ...store.settings! };
				if (draft.modelConnection) {
					next.modelCredentialId = 'saved-model';
					next.modelName = draft.modelName ?? null;
				}
				if (draft.sandboxConnection) {
					next.n8nSandboxCredentialId = 'saved-sandbox';
					next.sandboxProvider = 'n8n-sandbox';
					next.sandboxEnabled = true;
					next.n8nSandboxServiceUrl = draft.n8nSandboxServiceUrl ?? null;
				}
				if (draft.searchDisabled !== undefined) next.searchDisabled = draft.searchDisabled;
				store.$patch({ settings: next });
				for (const key of Object.keys(store.draft)) Reflect.deleteProperty(store.draft, key);
				return true;
			});

			const { findByTestId, getByTestId, queryByTestId } = renderComponent();
			await fireEvent.click(getByTestId('n8n-agent-model-add'));
			const modelApiKey = await findByTestId('n8n-agent-model-api-key-input');
			await fireEvent.update(modelApiKey.querySelector('input') ?? modelApiKey, 'model-key');
			expect(queryByTestId('n8n-agent-model-dialog-step')).toBeNull();
			await fireEvent.click(getByTestId('n8n-agent-model-dialog-save'));

			await fireEvent.click(await findByTestId('assistant-sandbox-n8n-sandbox'));
			const sandboxUrl = getByTestId('assistant-sandbox-url');
			await fireEvent.update(
				sandboxUrl.querySelector('input') ?? sandboxUrl,
				'http://sandbox:3200',
			);
			const sandboxApiKey = getByTestId('n8n-agent-sandbox-api-key-input');
			await fireEvent.update(sandboxApiKey.querySelector('input') ?? sandboxApiKey, 'sandbox-key');
			expect(queryByTestId('n8n-agent-sandbox-dialog-step')).toBeNull();
			await fireEvent.click(getByTestId('n8n-agent-sandbox-dialog-save'));

			await fireEvent.click(await findByTestId('assistant-search-disabled'));
			expect(queryByTestId('n8n-agent-search-dialog-step')).toBeNull();
			await fireEvent.click(getByTestId('n8n-agent-search-dialog-save'));

			await waitFor(() => expect(queryByTestId('n8n-agent-search-dialog-save')).toBeNull());
			expect(store.settings).toMatchObject({
				modelCredentialId: 'saved-model',
				n8nSandboxCredentialId: 'saved-sandbox',
				searchDisabled: true,
			});
		});
	});

	describe('page header', () => {
		it('shows the limited enterprise readiness badge next to the title on enterprise', () => {
			setPlanName(settingsStore, 'Enterprise');

			const { getByRole, getByTestId } = renderComponent();
			const title = getByRole('heading', { name: 'settings.n8nAgent' });
			expect(title.parentElement).toContainElement(
				getByTestId('n8n-agent-enterprise-readiness-badge'),
			);
		});

		it('does not show the limited enterprise readiness badge on other plans', () => {
			setPlanName(settingsStore, 'Business');

			const { queryByTestId } = renderComponent();
			expect(queryByTestId('n8n-agent-enterprise-readiness-badge')).toBeNull();
		});

		it('does not show a Preview badge', () => {
			const { queryByText } = renderComponent();
			expect(queryByText('Preview')).toBeNull();
		});
	});

	describe('enable switch', () => {
		const modelSaveDialog = 'n8n-agent-model-dialog-save';

		function mockPersistEnabled() {
			vi.mocked(store.fetch).mockResolvedValue(true);
			return vi.mocked(store.persistEnabled).mockImplementation(async (value) => {
				store.$patch({ settings: { ...store.settings!, enabled: value } });
				return true;
			});
		}

		/** Applies each saved draft to the settings, like the server would. */
		function mockSave() {
			return vi.mocked(store.save).mockImplementation(async () => {
				const draft = { ...store.draft };
				const next = { ...store.settings! };
				if (draft.modelConnection) {
					next.modelCredentialId = 'saved-model';
					next.modelName = draft.modelName ?? null;
				}
				if (draft.sandboxEnabled !== undefined) next.sandboxEnabled = draft.sandboxEnabled;
				if (draft.searchDisabled !== undefined) next.searchDisabled = draft.searchDisabled;
				store.$patch({ settings: next });
				for (const key of Object.keys(store.draft)) Reflect.deleteProperty(store.draft, key);
				return true;
			});
		}

		function disable(overrides: Record<string, unknown> = {}) {
			store.$patch({ settings: { ...store.settings!, enabled: false, ...overrides } });
			setModuleSettings(settingsStore, { ...defaultModuleSettings, enabled: false });
		}

		it('shows the switch on when enabled and fully configured', () => {
			store.$patch({ settings: { ...store.settings!, ...fullyConfigured } });

			const { getByTestId } = renderComponent();
			expect(getByTestId('n8n-agent-enable-toggle')).toHaveAttribute('aria-checked', 'true');
		});

		it('keeps the switch on without opening setup when enabled but setup is incomplete', () => {
			const { getByTestId, queryByTestId } = renderComponent();

			expect(getByTestId('n8n-agent-enable-toggle')).toHaveAttribute('aria-checked', 'true');
			expect(getByTestId('n8n-agent-model-add')).toBeVisible();
			expect(queryByTestId(modelSaveDialog)).toBeNull();
		});

		it('hides the other sections when disabled but configured', () => {
			disable({ modelCredentialId: 'openai-id', modelName: 'gpt-4o' });

			const { getByTestId, queryByText } = renderComponent();
			expect(getByTestId('n8n-agent-enable-toggle')).toHaveAttribute('aria-checked', 'false');
			expect(queryByText('settings.n8nAgent.permissions.title')).toBeNull();
		});

		it('does not show the switch to members', () => {
			vi.mocked(hasPermission).mockReturnValue(false);

			const { queryByTestId } = renderComponent();
			expect(queryByTestId('n8n-agent-enable-toggle')).toBeNull();
		});

		it('saves enabled and opens nothing when setup is complete', async () => {
			disable(fullyConfigured);
			const persistEnabled = mockPersistEnabled();
			const { getByTestId, queryByTestId } = renderComponent();

			await fireEvent.click(getByTestId('n8n-agent-enable-toggle'));

			await waitFor(() => expect(persistEnabled).toHaveBeenCalledExactlyOnceWith(true));
			expect(getByTestId('n8n-agent-enable-toggle')).toHaveAttribute('aria-checked', 'true');
			expect(queryByTestId(modelSaveDialog)).toBeNull();
			expect(queryByTestId('n8n-agent-sandbox-dialog-save')).toBeNull();
			expect(queryByTestId('n8n-agent-search-dialog-save')).toBeNull();
		});

		it('opens the model dialog without saving enabled when the model is missing', async () => {
			disable({ sandboxEnabled: true, sandboxEnvConfigured: true, searchDisabled: true });
			const persistEnabled = mockPersistEnabled();
			const { findByTestId, getByTestId } = renderComponent();

			await fireEvent.click(getByTestId('n8n-agent-enable-toggle'));

			expect(await findByTestId(modelSaveDialog)).toBeVisible();
			expect(getByTestId('n8n-agent-enable-toggle')).toHaveAttribute('aria-checked', 'true');
			expect(persistEnabled).not.toHaveBeenCalled();
		});

		it('turns the switch back off without saving enabled when a setup dialog is cancelled', async () => {
			disable({ sandboxEnabled: true, sandboxEnvConfigured: true, searchDisabled: true });
			const persistEnabled = mockPersistEnabled();
			const { findByTestId, getByTestId, queryByTestId } = renderComponent();

			await fireEvent.click(getByTestId('n8n-agent-enable-toggle'));
			await fireEvent.click(await findByTestId('n8n-agent-model-dialog-cancel'));

			await waitFor(() => expect(queryByTestId(modelSaveDialog)).toBeNull());
			expect(getByTestId('n8n-agent-enable-toggle')).toHaveAttribute('aria-checked', 'false');
			expect(persistEnabled).not.toHaveBeenCalled();
			expect(store.settings?.enabled).toBe(false);
		});

		it('continues to the next missing item after the model is saved', async () => {
			disable({ searchDisabled: true });
			const persistEnabled = mockPersistEnabled();
			mockSave();
			vi.mocked(store.verifyModel).mockResolvedValue({ ok: true });
			const { findByTestId, getByTestId, queryByTestId } = renderComponent();

			await fireEvent.click(getByTestId('n8n-agent-enable-toggle'));
			const modelApiKey = await findByTestId('n8n-agent-model-api-key-input');
			await fireEvent.update(modelApiKey.querySelector('input') ?? modelApiKey, 'model-key');
			await fireEvent.click(getByTestId(modelSaveDialog));

			expect(await findByTestId('n8n-agent-sandbox-dialog-save')).toBeVisible();
			await waitFor(() => expect(queryByTestId(modelSaveDialog)).toBeNull());
			expect(persistEnabled).not.toHaveBeenCalled();
		});

		it('saves enabled once the last missing item is saved', async () => {
			disable({ modelEnvConfigured: true, sandboxEnabled: true, sandboxEnvConfigured: true });
			const persistEnabled = mockPersistEnabled();
			mockSave();
			const { findByTestId, getByTestId, queryByTestId } = renderComponent();

			await fireEvent.click(getByTestId('n8n-agent-enable-toggle'));
			await fireEvent.click(await findByTestId('assistant-search-disabled'));
			await fireEvent.click(getByTestId('n8n-agent-search-dialog-save'));

			await waitFor(() => expect(persistEnabled).toHaveBeenCalledExactlyOnceWith(true));
			await waitFor(() => expect(queryByTestId('n8n-agent-search-dialog-save')).toBeNull());
			expect(getByTestId('n8n-agent-enable-toggle')).toHaveAttribute('aria-checked', 'true');
		});

		it('switches on an environment-configured sandbox before saving enabled', async () => {
			disable({ modelEnvConfigured: true, sandboxEnvConfigured: true, searchDisabled: true });
			const persistEnabled = mockPersistEnabled();
			const save = mockSave();
			const { getByTestId } = renderComponent();

			await fireEvent.click(getByTestId('n8n-agent-enable-toggle'));

			await waitFor(() => expect(persistEnabled).toHaveBeenCalledExactlyOnceWith(true));
			expect(save).toHaveBeenCalledOnce();
			expect(store.settings?.sandboxEnabled).toBe(true);
		});

		it('explains why setup cannot start when an env var keeps the sandbox off', async () => {
			disable({
				modelEnvConfigured: true,
				sandboxEnabled: false,
				searchDisabled: true,
				envManaged: {
					model: { provider: false, apiKey: false, baseUrl: false, model: false },
					sandbox: { provider: false, serviceUrl: false, apiKey: false },
					search: { provider: false, apiKey: false, url: false },
					enabled: false,
					sandboxEnabled: true,
					browserUseEnabled: false,
					cloudBrowserEnabled: false,
				},
			});
			const persistEnabled = mockPersistEnabled();
			const save = mockSave();
			const { getByTestId } = renderComponent();

			await fireEvent.click(getByTestId('n8n-agent-enable-toggle'));

			expect(toastMock.showMessage).toHaveBeenCalledWith(
				expect.objectContaining({
					title: 'settings.n8nAgent.envManaged.sandboxOff.title',
					type: 'warning',
				}),
			);
			expect(getByTestId('n8n-agent-enable-toggle')).toHaveAttribute('aria-checked', 'false');
			expect(persistEnabled).not.toHaveBeenCalled();
			expect(save).not.toHaveBeenCalled();
		});

		describe('with a saved model credential', () => {
			const savedModel = {
				modelCredentialId: 'openai-id',
				modelName: 'gpt-4o',
				sandboxEnabled: true,
				sandboxEnvConfigured: true,
				searchDisabled: true,
			};

			beforeEach(() => {
				disable(savedModel);
				store.$patch({
					instanceModelCredentials: [{ id: 'openai-id', name: 'OpenAI', type: 'openAiApi' }],
				});
			});

			it('opens the model dialog without saving enabled when the credential test fails', async () => {
				testSavedCredentialMock.mockResolvedValue(false);
				const persistEnabled = mockPersistEnabled();
				const { findByTestId, getByTestId } = renderComponent();

				await fireEvent.click(getByTestId('n8n-agent-enable-toggle'));

				expect(await findByTestId(modelSaveDialog)).toBeVisible();
				expect(testSavedCredentialMock).toHaveBeenCalledExactlyOnceWith(
					'openai-id',
					'OpenAI',
					'openAiApi',
				);
				expect(persistEnabled).not.toHaveBeenCalled();
			});

			it('saves enabled when the credential test passes', async () => {
				const persistEnabled = mockPersistEnabled();
				const { getByTestId, queryByTestId } = renderComponent();

				await fireEvent.click(getByTestId('n8n-agent-enable-toggle'));

				await waitFor(() => expect(persistEnabled).toHaveBeenCalledExactlyOnceWith(true));
				expect(testSavedCredentialMock).toHaveBeenCalledOnce();
				expect(queryByTestId(modelSaveDialog)).toBeNull();
			});

			it('does not test credentials when the admin cannot manage instance credentials', async () => {
				vi.mocked(hasPermission).mockImplementation(
					(_, options) => options?.rbac?.scope !== 'credential:manageInstance',
				);
				const persistEnabled = mockPersistEnabled();
				const { getByTestId } = renderComponent();

				await fireEvent.click(getByTestId('n8n-agent-enable-toggle'));

				await waitFor(() => expect(persistEnabled).toHaveBeenCalledExactlyOnceWith(true));
				expect(testSavedCredentialMock).not.toHaveBeenCalled();
			});
		});

		it.each([
			{ missing: 'model', patch: { searchDisabled: true }, dialog: modelSaveDialog },
			{
				missing: 'sandbox',
				patch: { modelEnvConfigured: true, searchDisabled: true },
				dialog: 'n8n-agent-sandbox-dialog-save',
			},
			{
				missing: 'search',
				patch: { modelEnvConfigured: true, sandboxEnabled: true, sandboxEnvConfigured: true },
				dialog: 'n8n-agent-search-dialog-save',
			},
		])('resumes setup at the missing $missing', async ({ patch, dialog }) => {
			disable(patch);
			const persistEnabled = mockPersistEnabled();
			const { findByTestId, getByTestId } = renderComponent();

			await fireEvent.click(getByTestId('n8n-agent-enable-toggle'));

			expect(await findByTestId(dialog)).toBeVisible();
			expect(persistEnabled).not.toHaveBeenCalled();
		});

		it('asks for confirmation and saves disabled when the admin confirms', async () => {
			store.$patch({ settings: { ...store.settings!, ...fullyConfigured } });
			const persistEnabled = mockPersistEnabled();
			confirmMock.mockResolvedValue(MODAL_CONFIRM);
			const { getByTestId } = renderComponent();

			await fireEvent.click(getByTestId('n8n-agent-enable-toggle'));

			await waitFor(() => expect(persistEnabled).toHaveBeenCalledExactlyOnceWith(false));
			expect(confirmMock).toHaveBeenCalledOnce();
		});

		it('keeps the Assistant on when the admin cancels the confirmation', async () => {
			store.$patch({ settings: { ...store.settings!, ...fullyConfigured } });
			const persistEnabled = mockPersistEnabled();
			confirmMock.mockResolvedValue('cancel');
			const { getByTestId } = renderComponent();

			await fireEvent.click(getByTestId('n8n-agent-enable-toggle'));

			await waitFor(() => expect(confirmMock).toHaveBeenCalledOnce());
			expect(persistEnabled).not.toHaveBeenCalled();
			expect(getByTestId('n8n-agent-enable-toggle')).toHaveAttribute('aria-checked', 'true');
		});
	});

	describe('off state', () => {
		it('hides the other settings while off', () => {
			store.$patch({ settings: { ...store.settings!, enabled: false, ...fullyConfigured } });
			setModuleSettings(settingsStore, { ...defaultModuleSettings, enabled: false });

			const { getByTestId, queryByTestId } = renderComponent();
			expect(getByTestId('n8n-agent-enable-toggle')).toHaveAttribute('aria-checked', 'false');
			for (const testId of [
				'n8n-agent-browser-use-toggle',
				'n8n-agent-mcp-access-toggle',
				'n8n-agent-data-sharing-schema-toggle',
				'n8n-agent-data-sharing-values-toggle',
				'n8n-agent-model-row',
			]) {
				expect(queryByTestId(testId)).toBeNull();
			}
			expect(store.settings?.mcpAccessEnabled).toBe(true);
		});

		it('shows the missing model warning while on', () => {
			const { getByText } = renderComponent();
			expect(getByText('settings.n8nAgent.modelConnections.empty.title')).toBeVisible();
			expect(getByText('settings.n8nAgent.modelConnections.empty.description')).toBeVisible();
		});
	});

	describe('empty state', () => {
		it('shows the empty state when disabled and never configured', () => {
			store.$patch({ settings: { ...store.settings!, enabled: false } });
			setModuleSettings(settingsStore, { ...defaultModuleSettings, enabled: false });

			const { getByText, queryByText } = renderComponent();
			expect(getByText('settings.n8nAgent.empty.title')).toBeVisible();
			expect(queryByText('settings.n8nAgent.permissions.title')).toBeNull();
		});

		it('opens the first missing setup item from the empty state without saving enabled', async () => {
			store.$patch({ settings: { ...store.settings!, enabled: false } });
			setModuleSettings(settingsStore, { ...defaultModuleSettings, enabled: false });
			vi.mocked(store.fetch).mockResolvedValue(true);
			const persistEnabled = vi.mocked(store.persistEnabled);
			const { findByTestId, getByText } = renderComponent();

			await fireEvent.click(getByText('settings.n8nAgent.empty.enable'));

			expect(await findByTestId('n8n-agent-model-dialog-save')).toBeVisible();
			expect(persistEnabled).not.toHaveBeenCalled();
		});

		it('saves enabled directly from the empty state when the assistant proxy is enabled', async () => {
			store.$patch({ settings: { ...store.settings!, enabled: false } });
			setModuleSettings(settingsStore, {
				...defaultModuleSettings,
				enabled: false,
				proxyEnabled: true,
			});
			vi.mocked(store.fetch).mockResolvedValue(true);
			const persistEnabled = vi.mocked(store.persistEnabled).mockResolvedValue(true);
			const { getByText, queryByTestId } = renderComponent();

			await fireEvent.click(getByText('settings.n8nAgent.empty.enable'));

			await waitFor(() => expect(persistEnabled).toHaveBeenCalledExactlyOnceWith(true));
			expect(queryByTestId('n8n-agent-sandbox-dialog-save')).toBeNull();
		});

		it('shows the limited enterprise readiness badge in the empty state', () => {
			setPlanName(settingsStore, 'Enterprise');
			store.$patch({ settings: { ...store.settings!, enabled: false } });
			setModuleSettings(settingsStore, { ...defaultModuleSettings, enabled: false });

			const { getByTestId } = renderComponent();
			expect(getByTestId('n8n-agent-enterprise-readiness-badge')).toBeVisible();
		});

		it('hides content when disabled via moduleSettings fallback', () => {
			store.$patch({ settings: null });
			setModuleSettings(settingsStore, { ...defaultModuleSettings, enabled: false });

			const { queryByText } = renderComponent();
			expect(queryByText('settings.n8nAgent.permissions.title')).toBeNull();
		});

		it('falls back to moduleSettings when store.settings is null', () => {
			store.$patch({ settings: null });
			setModuleSettings(settingsStore, { ...defaultModuleSettings, enabled: true });

			const { getByText } = renderComponent();
			expect(getByText('settings.n8nAgent.permissions.title')).toBeVisible();
		});
	});

	describe('credential rows', () => {
		it('shows add buttons when nothing is configured', () => {
			const { getByTestId } = renderComponent();
			expect(getByTestId('n8n-agent-model-add')).toBeVisible();
			expect(getByTestId('n8n-agent-sandbox-add')).toBeVisible();
			expect(getByTestId('n8n-agent-search-setup')).toBeVisible();
		});

		it('opens search setup from the unconfigured row', async () => {
			const { findByTestId, getByTestId } = renderComponent();

			await fireEvent.click(getByTestId('n8n-agent-search-setup'));

			expect(await findByTestId('n8n-agent-search-provider-select')).toBeVisible();
		});

		it('shows when the saved model no longer supports web search', async () => {
			store.$patch({ settings: { searchNative: true, searchNativeAvailable: false } });
			vi.mocked(fetchSettings).mockResolvedValue(store.settings!);
			const { getByText, getByTestId, findByTestId, queryByTestId } = renderComponent();

			await flushPromises();
			expect(getByText('instanceAi.onboarding.search.unavailable')).toBeVisible();
			await userEvent.click(getByTestId('n8n-agent-search-row'));
			expect(await findByTestId('assistant-search-brave')).toBeVisible();
			expect(queryByTestId('assistant-search-native')).not.toBeInTheDocument();
		});

		it('shows an explicit disabled search decision as configured', () => {
			store.$patch({ settings: { ...store.settings!, searchDisabled: true } });

			const { getByText, queryByTestId } = renderComponent();

			expect(queryByTestId('n8n-agent-search-setup')).toBeNull();
			expect(getByText('instanceAi.onboarding.disabled')).toBeVisible();
		});

		describe('model connections', () => {
			beforeEach(() => {
				store.$patch({
					settings: { ...store.settings!, modelCredentialId: 'openai-id', modelName: 'gpt-4o' },
					instanceModelCredentials: [
						{ id: 'openai-id', name: 'EU production', type: 'openAiApi', modelName: 'gpt-4o' },
						{
							id: 'bedrock-id',
							name: 'n8n Assistant model',
							type: 'aws',
							modelName: null,
							detail: 'eu-central-1',
						},
						{ id: 'anthropic-id', name: 'Backup', type: 'anthropicApi' },
						// The form cannot show this type. The page lists it too.
						{ id: 'other-id', name: 'Other', type: 'groqApi' },
					],
				});
				// The page loads the settings and the connections again when it opens
				vi.mocked(fetchSettings).mockResolvedValue(store.settings!);
				vi.mocked(fetchInstanceModelCredentials).mockResolvedValue(store.instanceModelCredentials);
				vi.spyOn(store, 'verifyModel').mockResolvedValue({ ok: true });
				vi.spyOn(store, 'refreshInstanceModelCredentials').mockResolvedValue(undefined);
			});

			async function openMenu(id: string) {
				// The page shows a loading state while it loads the settings
				await flushPromises();
				await userEvent.click(screen.getByTestId(`n8n-agent-model-connection-menu-${id}`));
			}

			it('lists the saved connections in their own section, with the active one first', () => {
				const { getByTestId, getAllByTestId, queryByTestId } = renderComponent();

				const section = getByTestId('n8n-agent-model-section');
				expect(section).toHaveTextContent('settings.n8nAgent.modelCredential.label');
				expect(section).toHaveTextContent('settings.n8nAgent.modelConnections.description');
				// The sandbox has its own section, below the section of the connections
				expect(section).not.toHaveTextContent('settings.n8nAgent.sandbox.label');
				const sandboxSection = getByTestId('n8n-agent-sandbox-section');
				expect(sandboxSection).toHaveTextContent('settings.n8nAgent.sandbox.label');
				expect(sandboxSection).toHaveTextContent('settings.n8nAgent.sandbox.description');
				expect(
					section.compareDocumentPosition(sandboxSection) & Node.DOCUMENT_POSITION_FOLLOWING,
				).toBeTruthy();
				// The row names the state, so it does not repeat the title of its section
				expect(within(sandboxSection).getByTestId('n8n-agent-sandbox-title')).toHaveTextContent(
					'settings.n8nAgent.sandbox.missing.title',
				);
				expect(queryByTestId('n8n-agent-model-add')).toBeNull();
				// The label "Backup" sorts before the label of the active connection
				const rows = within(getByTestId('n8n-agent-model-connections'))
					.getAllByTestId(/^n8n-agent-model-connection-(openai|anthropic|bedrock|other)-id$/)
					.map((row) => row.getAttribute('data-test-id'));
				expect(rows).toEqual([
					'n8n-agent-model-connection-openai-id',
					'n8n-agent-model-connection-anthropic-id',
					'n8n-agent-model-connection-bedrock-id',
					'n8n-agent-model-connection-other-id',
				]);
				const active = getByTestId('n8n-agent-model-connection-openai-id');
				expect(active).toHaveTextContent('EU production');
				expect(active).toHaveTextContent('instanceAi.modelConnections.status.active');
				expect(active).toHaveTextContent('gpt-4o');
				expect(getAllByTestId('n8n-agent-model-connection-active')).toHaveLength(1);
				// An old connection has no name and no model on record
				const other = getByTestId('n8n-agent-model-connection-bedrock-id');
				expect(other).toHaveTextContent('instanceAi.modelConnections.label.withSignIn');
				expect(other).toHaveTextContent('instanceAi.modelConnections.meta.providerSignInDetail');
				expect(other).toHaveTextContent('settings.n8nAgent.modelConnections.noModel');
			});

			it('warns in the section when connections are saved and none is active', () => {
				store.$patch({
					settings: { ...store.settings!, modelCredentialId: null, modelName: null },
				});

				const { getByTestId, queryByTestId } = renderComponent();

				expect(getByTestId('n8n-agent-model-section-description')).toHaveTextContent(
					'settings.n8nAgent.modelCredential.missing.description',
				);
				expect(queryByTestId('n8n-agent-model-connection-active')).toBeNull();
			});

			it('sets a connection as active from its menu and reports the switch', async () => {
				vi.spyOn(store, 'save').mockImplementation(async () => {
					store.$patch({
						settings: { ...store.settings!, modelCredentialId: store.draft.modelCredentialId },
					});
					return true;
				});
				const { findByTestId, getByTestId, queryByTestId } = renderComponent();

				await openMenu('bedrock-id');
				await userEvent.click(await screen.findByTestId('n8n-agent-model-connection-set-active'));

				expect(await findByTestId('assistant-model-connection-summary')).toHaveValue(
					'instanceAi.modelConnections.label.withSignIn',
				);
				expect(screen.getByText('instanceAi.modelConnections.title.setActive')).toBeVisible();
				await fireEvent.update(getByTestId('n8n-agent-model-name-input'), 'eu.claude');
				const save = getByTestId('n8n-agent-model-dialog-save');
				expect(save).toHaveTextContent('instanceAi.modelConnections.action.setActive');
				await fireEvent.click(save);

				await waitFor(() => expect(queryByTestId('n8n-agent-model-dialog')).toBeNull());
				expect(store.verifyModel).toHaveBeenCalledWith({
					credentialId: 'bedrock-id',
					modelName: 'eu.claude',
				});
				expect(toastMock.showMessage).toHaveBeenCalledWith({
					title: 'settings.n8nAgent.modelConnections.toast.setActive',
					type: 'success',
				});
				expect(
					within(getByTestId('n8n-agent-model-connection-bedrock-id')).getByTestId(
						'n8n-agent-model-connection-active',
					),
				).toBeVisible();
			});

			it('changes the model of the active connection from its menu and shows no message', async () => {
				vi.spyOn(store, 'save').mockResolvedValue(true);
				const { findByTestId, getByTestId, queryByTestId } = renderComponent();

				await openMenu('openai-id');
				await userEvent.click(await screen.findByTestId('n8n-agent-model-connection-change-model'));

				expect(await findByTestId('assistant-model-connection-summary')).toHaveValue(
					'EU production',
				);
				expect(screen.getByText('instanceAi.modelConnections.title.changeModel')).toBeVisible();
				const setField = vi.spyOn(store, 'setField');
				const modelName = getByTestId('n8n-agent-model-name-input');
				await userEvent.click(modelName.querySelector('button') ?? modelName);
				await userEvent.click(await screen.findByRole('option', { name: 'gpt-6.3-astra' }));
				await fireEvent.click(getByTestId('n8n-agent-model-dialog-save'));

				await waitFor(() => expect(queryByTestId('n8n-agent-model-dialog')).toBeNull());
				expect(setField).toHaveBeenCalledWith('modelName', 'gpt-6.3-astra');
				expect(toastMock.showMessage).not.toHaveBeenCalled();
			});

			it('deletes a connection that is not active after a confirmation', async () => {
				const deleteCredential = vi
					.spyOn(useCredentialsStore(), 'deleteCredential')
					.mockResolvedValue(true);
				renderComponent();

				await openMenu('bedrock-id');
				await userEvent.click(await screen.findByTestId('n8n-agent-model-connection-delete'));
				expect(deleteCredential).not.toHaveBeenCalled();
				await userEvent.click(
					await screen.findByRole('button', {
						name: 'instanceAi.modelConnections.delete.confirm',
					}),
				);

				await waitFor(() =>
					expect(toastMock.showMessage).toHaveBeenCalledWith({
						title: 'settings.n8nAgent.modelConnections.toast.deleted',
						type: 'success',
					}),
				);
				expect(deleteCredential).toHaveBeenCalledWith({ id: 'bedrock-id' });
				expect(store.refreshInstanceModelCredentials).toHaveBeenCalled();
			});

			it.each([
				['fails', async () => await Promise.reject(new Error('in use'))],
				['is not confirmed by the server', async () => false],
			])('reports a delete that %s', async (_case, deleteCredential) => {
				vi.spyOn(useCredentialsStore(), 'deleteCredential').mockImplementation(deleteCredential);
				renderComponent();

				await openMenu('bedrock-id');
				await userEvent.click(await screen.findByTestId('n8n-agent-model-connection-delete'));
				await userEvent.click(
					await screen.findByRole('button', {
						name: 'instanceAi.modelConnections.delete.confirm',
					}),
				);

				await waitFor(() =>
					expect(toastMock.showError).toHaveBeenCalledWith(
						expect.any(Error),
						'settings.n8nAgent.modelConnections.toast.deleteError',
					),
				);
				expect(toastMock.showMessage).not.toHaveBeenCalled();
			});

			it('shows one row and no list when the connection comes from the environment', () => {
				store.$patch({
					settings: {
						...store.settings!,
						modelEnvConfigured: true,
						envManaged: {
							model: { provider: true, apiKey: true, baseUrl: false, model: true },
							sandbox: { provider: false, serviceUrl: false, apiKey: false },
							search: { provider: false, apiKey: false, url: false },
						},
					},
				});

				const { getByTestId, queryByTestId } = renderComponent();

				expect(getByTestId('n8n-agent-model-row')).toHaveTextContent(
					'settings.n8nAgent.modelConnections.env.title',
				);
				expect(getByTestId('n8n-agent-model-env-value')).toHaveTextContent(
					'instanceAi.onboarding.foundOnServer',
				);
				expect(queryByTestId('n8n-agent-model-connections-add')).toBeNull();
				expect(queryByTestId('n8n-agent-model-connections')).toBeNull();
			});

			it.each([
				[
					'the form for a new connection on "Add connection"',
					true,
					'n8n-agent-model-connections-add',
					'instanceAi.modelConnections.title.new',
					['assistant-model-connection-name', 'Anthropic'],
					0,
				],
				[
					'the form of a connection on a click on its row',
					true,
					'n8n-agent-model-connection-bedrock-id',
					'instanceAi.modelConnections.title.edit',
					['assistant-model-connection-name', 'instanceAi.modelConnections.label.withSignIn'],
					1,
				],
				[
					'"Set as active" on a click on a row, without credential rights',
					false,
					'n8n-agent-model-connection-bedrock-id',
					'instanceAi.modelConnections.title.setActive',
					['assistant-model-connection-summary', 'instanceAi.modelConnections.label.withSignIn'],
					0,
				],
				[
					'"Change model" on a click on the active row, without credential rights',
					false,
					'n8n-agent-model-connection-openai-id',
					'instanceAi.modelConnections.title.changeModel',
					['assistant-model-connection-summary', 'EU production'],
					0,
				],
			])('opens %s', async (_case, canManage, trigger, title, [field, value], dataReads) => {
				vi.mocked(hasPermission).mockImplementation(
					(_types, options) => canManage || options?.rbac?.scope !== 'credential:manageInstance',
				);
				const getCredentialData = vi
					.spyOn(useCredentialsStore(), 'getCredentialData')
					.mockResolvedValue({ data: { region: 'eu-central-1' } } as never);
				const { findByTestId, getByTestId, queryByTestId } = renderComponent();

				await flushPromises();
				// Only a user with credential rights can add a connection
				expect(queryByTestId('n8n-agent-model-connections-add') !== null).toBe(canManage);
				await userEvent.click(getByTestId(trigger));

				const dialog = await findByTestId('n8n-agent-model-dialog');
				expect(within(dialog).getByText(title)).toBeVisible();
				await waitFor(() => expect(getByTestId(field)).toHaveValue(value));
				// The form of a connection, with its name and its data, needs credential rights
				expect(queryByTestId('assistant-model-connection-name') !== null).toBe(canManage);
				expect(getCredentialData).toHaveBeenCalledTimes(dataReads);
			});
		});

		it('marks an active connection of a type that the form cannot show as active', () => {
			store.$patch({
				settings: { ...store.settings!, modelCredentialId: 'groq-id', modelName: 'llama-4' },
				instanceModelCredentials: [{ id: 'groq-id', name: 'Groq', type: 'groqApi' }],
			});

			const { getByTestId } = renderComponent();

			expect(getByTestId('n8n-agent-model-connection-groq-id')).toHaveTextContent(
				'instanceAi.modelConnections.status.active',
			);
		});

		it('shows the model on the single row when the list of connections did not load', () => {
			store.$patch({
				settings: { ...store.settings!, modelCredentialId: 'openai-id', modelName: 'gpt-4o' },
			});

			const { getByTestId } = renderComponent();

			expect(getByTestId('n8n-agent-model-row')).toHaveTextContent('gpt-4o');
		});

		it('shows the call to action in the Model section when no connection is saved', async () => {
			vi.mocked(store.fetch).mockResolvedValue(true);
			const { findByTestId, getByTestId } = renderComponent();

			const section = getByTestId('n8n-agent-model-section');
			expect(section).toHaveTextContent('settings.n8nAgent.modelConnections.empty.title');
			expect(section).toHaveTextContent('settings.n8nAgent.modelConnections.empty.description');
			await fireEvent.click(within(section).getByTestId('n8n-agent-model-add'));

			// "Connect" starts the setup, which opens the first missing step
			expect(await findByTestId('n8n-agent-model-dialog')).toBeVisible();
			expect(screen.getByText('instanceAi.onboarding.model.title')).toBeVisible();
		});

		it('keeps the model name editable when only the model connection is environment-managed', async () => {
			store.$patch({
				settings: {
					...store.settings!,
					modelEnvConfigured: true,
					modelName: 'gpt-4o',
					envManaged: {
						model: { provider: true, apiKey: true, baseUrl: false, model: false },
						sandbox: { provider: false, serviceUrl: false, apiKey: false },
						search: { provider: false, apiKey: false, url: false },
					},
				},
			});
			vi.mocked(fetchSettings).mockResolvedValue(store.settings!);
			vi.spyOn(store, 'save').mockResolvedValue(true);
			vi.spyOn(store, 'verifyModel').mockResolvedValue({ ok: true });

			const { findByTestId, getByTestId } = renderComponent();
			await fireEvent.click(getByTestId('n8n-agent-model-row'));

			const providerInput = await findByTestId('n8n-agent-model-provider-input');
			const apiKeyInput = getByTestId('n8n-agent-model-api-key-input');
			const modelField = getByTestId('n8n-agent-model-name-input');
			expect(providerInput.querySelector('input') ?? providerInput).toBeDisabled();
			expect(apiKeyInput.querySelector('input') ?? apiKeyInput).toBeDisabled();
			expect(modelField).not.toHaveAttribute('data-disabled');

			const modelTrigger = modelField.querySelector('button') ?? modelField;
			await userEvent.click(modelTrigger);
			await userEvent.click(
				await screen.findByRole('option', {
					name: 'claude-sonnet-5-5 · instanceAi.onboarding.recommended',
				}),
			);
			await fireEvent.click(getByTestId('n8n-agent-model-dialog-save'));
			await waitFor(() => expect(store.draft).toMatchObject({ modelName: 'claude-sonnet-5-5' }));
		});

		it('shows fully environment-managed model and sandbox rows without edit affordances', async () => {
			store.$patch({
				settings: {
					...store.settings!,
					modelEnvConfigured: true,
					sandboxEnabled: true,
					sandboxEnvConfigured: true,
					envManaged: {
						model: { provider: true, apiKey: true, baseUrl: false, model: true },
						sandbox: { provider: true, serviceUrl: true, apiKey: true },
						search: { provider: false, apiKey: false, url: false },
					},
				},
			});
			vi.mocked(fetchSettings).mockResolvedValue(store.settings!);

			const { getByTestId, queryByTestId } = renderComponent();
			await waitFor(() => expect(store.isLoading).toBe(false));
			expect(getByTestId('n8n-agent-model-env-value')).toBeVisible();
			expect(getByTestId('n8n-agent-sandbox-env-value')).toBeVisible();
			expect(getByTestId('n8n-agent-sandbox-env-value')).toHaveTextContent(
				'instanceAi.onboarding.foundOnServer',
			);

			await fireEvent.click(getByTestId('n8n-agent-model-row'));
			await fireEvent.click(getByTestId('n8n-agent-sandbox-row'));
			expect(queryByTestId('n8n-agent-model-dialog')).toBeNull();
			expect(queryByTestId('n8n-agent-sandbox-dialog')).toBeNull();
		});

		it('enables an environment-managed sandbox on an active instance', async () => {
			store.$patch({
				settings: {
					...store.settings!,
					sandboxEnabled: false,
					sandboxEnvConfigured: true,
				},
			});
			vi.mocked(fetchSettings).mockResolvedValue(store.settings!);
			const save = vi.spyOn(store, 'save').mockResolvedValue(true);
			const { getByTestId, queryByTestId } = renderComponent();

			await fireEvent.click(getByTestId('n8n-agent-sandbox-enable'));

			expect(store.draft.sandboxEnabled).toBe(true);
			expect(save).toHaveBeenCalledOnce();
			expect(queryByTestId('n8n-agent-sandbox-dialog')).toBeNull();
		});

		it.each([
			{ searchDisabled: false, searchNative: false, label: 'instanceAi.onboarding.foundOnServer' },
			{ searchDisabled: true, searchNative: false, label: 'instanceAi.onboarding.disabled' },
			{
				searchDisabled: false,
				searchNative: true,
				label: 'instanceAi.onboarding.search.nativeValue',
			},
		])(
			'shows $label without an edit affordance for environment search',
			async ({ searchDisabled, searchNative, label }) => {
				store.$patch({ settings: { searchEnvConfigured: true, searchDisabled, searchNative } });
				vi.mocked(fetchSettings).mockResolvedValue(store.settings!);
				const { getByTestId, queryByTestId } = renderComponent();
				expect(queryByTestId('n8n-agent-search-setup')).toBeNull();
				expect(getByTestId('n8n-agent-search-env-value')).toHaveTextContent(label);

				await userEvent.click(getByTestId('n8n-agent-search-row'));
				expect(queryByTestId('n8n-agent-search-provider-select')).toBeNull();
			},
		);

		it.each([
			[false, 'permissionRequired'],
			[true, 'permissionEnv'],
		] as const)('explains why native search is off (permission managed: %s)', (managed, key) => {
			store.$patch({
				settings: {
					searchEnvConfigured: true,
					searchNative: true,
					searchNativeAvailable: true,
					permissions: { webSearch: 'require_approval' },
					envManaged: {
						model: { provider: false, apiKey: false, baseUrl: false, model: false },
						sandbox: { provider: false, serviceUrl: false, apiKey: false },
						search: { provider: true, apiKey: false, url: false },
						permissions: managed ? ['webSearch'] : [],
					},
				},
			});
			vi.mocked(fetchSettings).mockResolvedValue(store.settings!);
			const { getByTestId } = renderComponent();
			expect(getByTestId('n8n-agent-search-row')).toHaveTextContent(
				`instanceAi.onboarding.search.${key}`,
			);
		});

		it('fetches credential types on mount so deep links can render connection fields', () => {
			renderComponent();

			expect(fetchCredentialTypesSpy).toHaveBeenCalledWith(false);
		});

		it('keeps the sandbox row visible when the assistant proxy is enabled', () => {
			setModuleSettings(settingsStore, { ...defaultModuleSettings, proxyEnabled: true });

			const { getByTestId, queryByTestId } = renderComponent();
			expect(queryByTestId('n8n-agent-model-row')).toBeNull();
			expect(getByTestId('n8n-agent-sandbox-row')).toBeVisible();
			expect(queryByTestId('n8n-agent-search-row')).toBeNull();
		});

		it('hides provider rows on cloud deployments', () => {
			setModuleSettings(settingsStore, { ...defaultModuleSettings, cloudManaged: true });

			const { queryByTestId } = renderComponent();
			expect(queryByTestId('n8n-agent-model-row')).toBeNull();
			expect(queryByTestId('n8n-agent-sandbox-row')).toBeNull();
			expect(queryByTestId('n8n-agent-search-row')).toBeNull();
		});
	});

	describe('data sharing', () => {
		const setDataSharing = (allowSendingParameterValues: boolean) => {
			settingsStore.settings.ai = {
				allowSendingParameterValues,
				allowModelTraining: true,
				allowModelTrainingManagedByEnv: false,
			};
		};

		it('shows the AI usage controls inline with a docs link', () => {
			const { getByTestId } = renderComponent();

			expect(getByTestId('n8n-agent-data-sharing-schema-row')).toBeVisible();
			expect(getByTestId('n8n-agent-data-sharing-values-row')).toBeVisible();
			expect(getByTestId('n8n-agent-data-sharing-docs-link')).toHaveAttribute(
				'href',
				'https://docs.n8n.io/build/ways-of-building-workflows/use-the-ai-assistant#ai-usage-settings',
			);
		});

		it('keeps the schema switch on and locked', () => {
			const { getByTestId } = renderComponent();

			const schemaToggle = getByTestId('n8n-agent-data-sharing-schema-toggle');
			expect(schemaToggle).toHaveAttribute('aria-checked', 'true');
			expect(schemaToggle).toBeDisabled();
		});

		it('locks the values switch once data sharing is on and hides the notice', () => {
			setDataSharing(true);

			const { getByTestId, queryByTestId } = renderComponent();

			const valuesToggle = getByTestId('n8n-agent-data-sharing-values-toggle');
			expect(valuesToggle).toHaveAttribute('aria-checked', 'true');
			expect(valuesToggle).toBeDisabled();
			expect(queryByTestId('n8n-agent-data-sharing-deprecation-notice')).toBeNull();
		});

		it('turns data sharing on from the values switch', async () => {
			setDataSharing(false);
			const updateSpy = vi
				.spyOn(settingsStore, 'updateAiDataSharingSettings')
				.mockResolvedValue(undefined);

			const { getByTestId } = renderComponent();

			expect(getByTestId('n8n-agent-data-sharing-deprecation-notice')).toBeVisible();
			const valuesToggle = getByTestId('n8n-agent-data-sharing-values-toggle');
			expect(valuesToggle).toHaveAttribute('aria-checked', 'false');
			expect(valuesToggle).not.toBeDisabled();

			await fireEvent.click(valuesToggle);

			expect(updateSpy).toHaveBeenCalledWith(true);

			await waitFor(() =>
				expect(toastMock.showMessage).toHaveBeenCalledWith({
					title: 'settings.ai.updated.success',
					type: 'success',
				}),
			);
		});

		it('keeps the values switch off and shows an error toast when the save fails', async () => {
			setDataSharing(false);
			const error = new Error('boom');
			vi.spyOn(settingsStore, 'updateAiDataSharingSettings').mockRejectedValue(error);

			const { getByTestId } = renderComponent();
			const valuesToggle = getByTestId('n8n-agent-data-sharing-values-toggle');
			await fireEvent.click(valuesToggle);

			await flushPromises();

			expect(toastMock.showError).toHaveBeenCalledWith(error, 'settings.ai.updated.error');
			expect(toastMock.showMessage).not.toHaveBeenCalled();
			// The view re-renders after it loads, so query the switch again.
			const valuesToggleAfter = getByTestId('n8n-agent-data-sharing-values-toggle');
			expect(valuesToggleAfter).toHaveAttribute('aria-checked', 'false');
			expect(valuesToggleAfter).not.toBeDisabled();
		});

		it('locks the values switch without permission to manage AI usage', () => {
			setDataSharing(false);
			vi.mocked(hasPermission).mockImplementation(
				(_permissionNames, options) => options?.rbac?.scope !== 'aiAssistant:manage',
			);

			const { getByTestId } = renderComponent();

			expect(getByTestId('n8n-agent-data-sharing-values-toggle')).toBeDisabled();
		});
	});

	describe('model training', () => {
		const enableOptOut = () => {
			setModuleSettings(settingsStore, { ...defaultModuleSettings, proxyEnabled: true });
			usePostHog().overrides[MODEL_TRAINING_OPT_OUT_EXPERIMENT.name] = { value: true };
			settingsStore.settings.ai = {
				allowSendingParameterValues: true,
				allowModelTraining: true,
				allowModelTrainingManagedByEnv: false,
			};
		};

		it('keeps the old section copy and hides the switch while the flag is off', () => {
			setModuleSettings(settingsStore, { ...defaultModuleSettings, proxyEnabled: true });

			const { getByText, queryByTestId } = renderComponent();

			expect(getByText('settings.n8nAgent.dataSharing.title')).toBeVisible();
			expect(getByText(/settings\.n8nAgent\.dataSharing\.description$/)).toBeVisible();
			expect(queryByTestId('n8n-agent-model-training-section')).toBeNull();
		});

		it('shows the switch in its own section, apart from the data sent to the model', () => {
			enableOptOut();

			const { getByText, getByTestId, queryByText } = renderComponent();

			expect(getByText('settings.n8nAgent.dataSharing.title')).toBeVisible();
			expect(
				getByText(/settings\.n8nAgent\.dataSharing\.description\.withModelTraining/),
			).toBeVisible();
			expect(queryByText(/settings\.n8nAgent\.dataSharing\.description$/)).toBeNull();

			const section = getByTestId('n8n-agent-model-training-section');
			expect(section).toHaveTextContent('settings.n8nAgent.modelTraining.title');
			expect(section).not.toContainElement(getByTestId('n8n-agent-data-sharing-values-row'));
			expect(getByTestId('n8n-agent-model-training-toggle')).toHaveAttribute(
				'aria-checked',
				'true',
			);
		});

		it('turns model training off from the switch', async () => {
			enableOptOut();
			const updateSpy = vi
				.spyOn(settingsStore, 'updateModelTrainingSettings')
				.mockResolvedValue(undefined);

			const { getByTestId } = renderComponent();
			await fireEvent.click(getByTestId('n8n-agent-model-training-toggle'));

			expect(updateSpy).toHaveBeenCalledWith(false);

			await waitFor(() =>
				expect(toastMock.showMessage).toHaveBeenCalledWith({
					title: 'settings.ai.updated.success',
					type: 'success',
				}),
			);
		});

		it('keeps the switch on and shows an error toast when the save fails', async () => {
			enableOptOut();
			const error = new Error('boom');
			vi.spyOn(settingsStore, 'updateModelTrainingSettings').mockRejectedValue(error);

			const { getByTestId } = renderComponent();
			const toggle = getByTestId('n8n-agent-model-training-toggle');
			await fireEvent.click(toggle);

			await flushPromises();

			expect(toastMock.showError).toHaveBeenCalledWith(error, 'settings.ai.updated.error');
			expect(toastMock.showMessage).not.toHaveBeenCalled();
			// The view re-renders after it loads, so query the switch again.
			const toggleAfter = getByTestId('n8n-agent-model-training-toggle');
			expect(toggleAfter).toHaveAttribute('aria-checked', 'true');
			expect(toggleAfter).not.toBeDisabled();
		});

		it('locks the switch and says why when an env var sets it', () => {
			enableOptOut();
			settingsStore.settings.ai = {
				allowSendingParameterValues: true,
				allowModelTraining: false,
				allowModelTrainingManagedByEnv: true,
			};

			const { getByTestId } = renderComponent();

			const toggle = getByTestId('n8n-agent-model-training-toggle');
			expect(toggle).toBeDisabled();
			expect(toggle).toHaveAttribute('aria-checked', 'false');
			expect(getByTestId('n8n-agent-model-training-env-reason')).toHaveTextContent(
				'settings.n8nAgent.envManaged.description',
			);
		});

		it('locks the switch without permission to manage AI usage', () => {
			enableOptOut();
			vi.mocked(hasPermission).mockImplementation(
				(_permissionNames, options) => options?.rbac?.scope !== 'aiAssistant:manage',
			);

			const { getByTestId } = renderComponent();

			expect(getByTestId('n8n-agent-model-training-toggle')).toBeDisabled();
		});
	});

	describe('Browser use settings', () => {
		it('shows the browser use toggle', () => {
			const { getByTestId } = renderComponent();
			expect(getByTestId('n8n-agent-browser-use-toggle')).toBeVisible();
		});
	});

	describe('Sandbox internet access', () => {
		it('hides the toggle while the sandbox is off', () => {
			store.$patch({ settings: { ...store.settings!, sandboxEnabled: false } });
			const { queryByTestId } = renderComponent();
			expect(queryByTestId('n8n-agent-sandbox-egress-toggle')).toBeNull();
		});

		it('shows internet access as on by default when the sandbox is on', () => {
			store.$patch({ settings: { ...store.settings!, sandboxEnabled: true } });
			const { getByTestId } = renderComponent();
			expect(getByTestId('n8n-agent-sandbox-egress-toggle')).toHaveAttribute(
				'aria-checked',
				'true',
			);
		});

		it('persists turning off internet access, which is on by default', async () => {
			store.$patch({ settings: { ...store.settings!, sandboxEnabled: true } });
			const setField = vi.spyOn(store, 'setField');
			const save = vi.spyOn(store, 'save').mockResolvedValue(true);
			const { getByTestId } = renderComponent();

			await fireEvent.click(getByTestId('n8n-agent-sandbox-egress-toggle'));

			expect(setField).toHaveBeenCalledWith('sandboxEgressEnabled', false);
			expect(save).toHaveBeenCalled();
		});

		it('locks the toggle and shows the value when an env var sets it', () => {
			store.$patch({
				settings: {
					...store.settings!,
					sandboxEnabled: true,
					sandboxEgressEnabled: false,
					envManaged: {
						model: { provider: false, apiKey: false, baseUrl: false, model: false },
						sandbox: { provider: false, serviceUrl: false, apiKey: false },
						search: { provider: false, apiKey: false, url: false },
						enabled: false,
						sandboxEnabled: false,
						sandboxEgressEnabled: true,
						browserUseEnabled: false,
						cloudBrowserEnabled: false,
					},
				},
			});

			const { getByTestId } = renderComponent();

			const toggle = getByTestId('n8n-agent-sandbox-egress-toggle');
			expect(toggle).toBeDisabled();
			expect(toggle).toHaveAttribute('aria-checked', 'false');
			expect(getByTestId('n8n-agent-sandbox-egress-env-reason')).toHaveTextContent(
				'settings.n8nAgent.envManaged.description',
			);
		});
	});

	describe('switches set by env vars', () => {
		beforeEach(() => {
			// The cloud browser switch shows only with Gateway credits on Cloud usage-based billing.
			settingsStore.settings = {
				...settingsStore.settings,
				aiGateway: { enabled: true, budget: 0, cloudUbbEnabled: true },
			};
		});

		function setEnvManaged(
			switches: Record<string, boolean>,
			overrides = {},
			permissions: Array<keyof InstanceAiPermissions> = [],
		) {
			store.$patch({
				settings: {
					...store.settings!,
					...overrides,
					envManaged: {
						model: { provider: false, apiKey: false, baseUrl: false, model: false },
						sandbox: { provider: false, serviceUrl: false, apiKey: false },
						search: { provider: false, apiKey: false, url: false },
						enabled: false,
						sandboxEnabled: false,
						browserUseEnabled: false,
						cloudBrowserEnabled: false,
						mcpAccessEnabled: false,
						permissions,
						...switches,
					},
				},
			});
		}

		it('locks the switches that env vars set', () => {
			setEnvManaged({ enabled: true, browserUseEnabled: true, cloudBrowserEnabled: true });

			const { getByTestId } = renderComponent();

			expect(getByTestId('n8n-agent-enable-toggle')).toBeDisabled();
			expect(getByTestId('n8n-agent-browser-use-toggle')).toBeDisabled();
			expect(getByTestId('n8n-agent-cloud-browser-toggle')).toBeDisabled();
			expect(getByTestId('n8n-agent-mcp-access-toggle')).not.toBeDisabled();
		});

		it('shows why each locked switch is locked and links the reason to the switch', () => {
			setEnvManaged({ enabled: true, browserUseEnabled: true, cloudBrowserEnabled: true });

			const { getByTestId } = renderComponent();

			for (const [toggle, reason] of [
				['n8n-agent-enable-toggle', 'settings-enable-row-disabled-reason'],
				['n8n-agent-browser-use-toggle', 'n8n-agent-browser-use-env-reason'],
				['n8n-agent-cloud-browser-toggle', 'n8n-agent-cloud-browser-env-reason'],
			]) {
				const reasonText = getByTestId(reason);
				expect(reasonText).toHaveTextContent('settings.n8nAgent.envManaged.description');
				expect(getByTestId(toggle)).toHaveAttribute('aria-describedby', reasonText.id);
			}
		});

		it('locks the MCP access switch that an env var sets and says why', () => {
			setEnvManaged({ mcpAccessEnabled: true });

			const { getByTestId } = renderComponent();

			const reason = getByTestId('n8n-agent-mcp-access-env-reason');
			expect(reason).toHaveTextContent('settings.n8nAgent.envManaged.description');
			expect(getByTestId('n8n-agent-mcp-access-toggle')).toBeDisabled();
			expect(getByTestId('n8n-agent-mcp-access-toggle')).toHaveAttribute(
				'aria-describedby',
				reason.id,
			);
		});

		it('locks only the approval settings that the env var sets and says why', async () => {
			setEnvManaged({}, {}, ['fetchUrl']);
			// The page loads the settings on mount, so the load returns the ones set here.
			vi.mocked(fetchSettings).mockResolvedValue(store.settings!);

			const { getByTestId, getByLabelText, queryByTestId } = renderComponent();
			await fireEvent.click(getByLabelText('Toggle settings.n8nAgent.permissions.group.web'));
			await waitFor(() => expect(getByTestId('n8n-agent-permission-fetchUrl')).toBeVisible());

			const lockedSelect = getByTestId('n8n-agent-permission-fetchUrl');
			const openSelect = getByTestId('n8n-agent-permission-webSearch');
			const reason = getByTestId('n8n-agent-permission-group-web-env-reason');
			expect(lockedSelect).toBeDisabled();
			expect(openSelect).not.toBeDisabled();
			expect(reason).toHaveTextContent('settings.n8nAgent.permissions.envManaged');
			// The locked select can't take focus to open its tooltip, so screen readers get the reason.
			expect(reason.id).not.toBe('');
			expect(lockedSelect).toHaveAttribute('aria-describedby', reason.id);
			expect(openSelect).not.toHaveAttribute('aria-describedby');

			await fireEvent.click(getByLabelText('Toggle settings.n8nAgent.permissions.group.folders'));
			await waitFor(() => expect(getByTestId('n8n-agent-permission-createFolder')).toBeVisible());
			expect(queryByTestId('n8n-agent-permission-group-folders-env-reason')).toBeNull();
		});

		it('leaves the switches unlocked when no env var sets them', () => {
			setEnvManaged({});

			const { getByTestId } = renderComponent();

			expect(getByTestId('n8n-agent-enable-toggle')).not.toBeDisabled();
			expect(getByTestId('n8n-agent-browser-use-toggle')).not.toBeDisabled();
			expect(getByTestId('n8n-agent-cloud-browser-toggle')).not.toBeDisabled();
		});

		it('shows the locked switch instead of the empty state when an env var keeps it off', () => {
			setEnvManaged({ enabled: true }, { enabled: false });
			setModuleSettings(settingsStore, { ...defaultModuleSettings, enabled: false });

			const { getByTestId, queryByText } = renderComponent();

			expect(queryByText('settings.n8nAgent.empty.title')).toBeNull();
			expect(getByTestId('n8n-agent-enable-toggle')).toBeDisabled();
		});

		it('disables enabling the sandbox when an env var keeps it off', () => {
			setEnvManaged(
				{ sandboxEnabled: true },
				{ sandboxEnabled: false, sandboxEnvConfigured: true },
			);

			const { getByTestId } = renderComponent();

			const button = getByTestId('n8n-agent-sandbox-enable');
			expect(button).toHaveAttribute('aria-disabled', 'true');
			expect(button).toHaveAttribute(
				'aria-describedby',
				getByTestId('n8n-agent-sandbox-env-reason').id,
			);
		});

		it('disables adding a sandbox when an env var keeps it off', async () => {
			setEnvManaged({ sandboxEnabled: true }, { sandboxEnabled: false });

			const { getByTestId, queryByTestId } = renderComponent();

			const button = getByTestId('n8n-agent-sandbox-add');
			expect(button).toHaveAttribute('aria-disabled', 'true');
			expect(getByTestId('n8n-agent-sandbox-env-reason')).toHaveTextContent(
				'settings.n8nAgent.envManaged.description',
			);
			await fireEvent.click(button);
			expect(queryByTestId('n8n-agent-sandbox-dialog-save')).toBeNull();
		});
	});

	describe('Cloud browser settings', () => {
		const enableGatewayCredits = ({ cloudUbbEnabled = true } = {}) => {
			settingsStore.settings = {
				...settingsStore.settings,
				aiGateway: { enabled: true, budget: 0, cloudUbbEnabled },
			};
		};

		it('shows the cloud browser toggle when the flag is on and Gateway credits are enabled with Cloud usage-based billing', () => {
			enableGatewayCredits();

			const { getByTestId } = renderComponent();

			expect(getByTestId('n8n-agent-cloud-browser-toggle')).toBeVisible();
		});

		it('names the browser use row "Local browser" next to the cloud browser row', () => {
			enableGatewayCredits();

			const { getByText, queryByText } = renderComponent();

			expect(getByText('settings.n8nAgent.localBrowser.label')).toBeVisible();
			expect(queryByText('settings.n8nAgent.browserUse.label')).toBeNull();
		});

		it('keeps the browser use row name when the cloud browser row is hidden', () => {
			enableGatewayCredits();
			cloudBrowserExperimentMock.mockReturnValue({ isEnabled: ref(false) });

			const { getByText, queryByText } = renderComponent();

			expect(getByText('settings.n8nAgent.browserUse.label')).toBeVisible();
			expect(queryByText('settings.n8nAgent.localBrowser.label')).toBeNull();
		});

		it('hides the cloud browser toggle when the flag is off', () => {
			enableGatewayCredits();
			cloudBrowserExperimentMock.mockReturnValue({ isEnabled: ref(false) });

			const { queryByTestId } = renderComponent();

			expect(queryByTestId('n8n-agent-cloud-browser-toggle')).toBeNull();
		});

		it('hides the cloud browser toggle when Gateway credits are not enabled', () => {
			const { queryByTestId } = renderComponent();

			expect(queryByTestId('n8n-agent-cloud-browser-toggle')).toBeNull();
		});

		it('hides the cloud browser toggle without Cloud usage-based billing', () => {
			enableGatewayCredits({ cloudUbbEnabled: false });

			const { queryByTestId } = renderComponent();

			expect(queryByTestId('n8n-agent-cloud-browser-toggle')).toBeNull();
		});

		it('hides the cloud browser toggle on a multi-main instance', () => {
			enableGatewayCredits();
			settingsStore.settings = { ...settingsStore.settings, isMultiMain: true };

			const { queryByTestId } = renderComponent();

			expect(queryByTestId('n8n-agent-cloud-browser-toggle')).toBeNull();
		});

		it('links the cloud browser and saved logins rows to the virtual browser docs', () => {
			enableGatewayCredits();

			const { getAllByRole } = renderComponent();

			expect(
				getAllByRole('link', { name: /generic.learnMore/ }).map((link) =>
					link.getAttribute('href'),
				),
			).toEqual([
				'https://docs.n8n.io/build/ways-of-building-workflows/n8n-assistant/virtual-browser',
				'https://docs.n8n.io/build/ways-of-building-workflows/n8n-assistant/virtual-browser#save-logins-for-later-tasks',
			]);
		});

		it('keeps the saved logins docs link clickable when the cloud browser is off', () => {
			enableGatewayCredits();
			store.settings = { ...store.settings!, cloudBrowserEnabled: false };

			const { getAllByRole } = renderComponent();

			const savedLoginsLink = getAllByRole('link', { name: /generic.learnMore/ }).find((link) =>
				link.getAttribute('href')?.endsWith('#save-logins-for-later-tasks'),
			);
			expect(savedLoginsLink?.className).toMatch(/docsLink/);
		});

		it('persists turning off the cloud browser, which is on by default', async () => {
			enableGatewayCredits();
			const setField = vi.spyOn(store, 'setField');
			const save = vi.spyOn(store, 'save').mockResolvedValue(true);
			const { getByTestId } = renderComponent();

			await fireEvent.click(getByTestId('n8n-agent-cloud-browser-toggle'));

			expect(setField).toHaveBeenCalledWith('cloudBrowserEnabled', false);
			expect(save).toHaveBeenCalled();
		});

		describe('saved logins', () => {
			const setSavedLogins = (
				settings: Partial<{
					cloudBrowserEnabled: boolean;
					cloudBrowserSavedLoginsMode: 'off' | 'all' | 'only' | 'except';
					cloudBrowserSavedLoginSites: string[];
				}>,
			) => {
				store.$patch({ settings: { ...store.settings, ...settings } });
				// The view loads the settings when it mounts, so the load returns the same ones.
				vi.mocked(fetchSettings).mockResolvedValue(store.settings as never);
			};

			beforeEach(() => {
				enableGatewayCredits();
			});

			it('saves the mode the admin picks', async () => {
				const setField = vi.spyOn(store, 'setField');
				const save = vi.spyOn(store, 'save').mockResolvedValue(true);
				const { getByTestId } = renderComponent();
				// The page load replaces the select. Open it after that load finishes.
				await flushPromises();

				await selectOption(
					getByTestId('n8n-agent-saved-logins-mode'),
					'settings.n8nAgent.savedLogins.mode.off',
				);

				expect(setField).toHaveBeenCalledWith('cloudBrowserSavedLoginsMode', 'off');
				expect(save).toHaveBeenCalled();
			});

			describe('a mode change with sites in the list', () => {
				beforeEach(() => {
					setSavedLogins({
						cloudBrowserSavedLoginsMode: 'only',
						cloudBrowserSavedLoginSites: ['github.com', 'gitlab.com'],
					});
				});

				it('asks before it clears the sites, then saves the mode', async () => {
					confirmMock.mockResolvedValue(MODAL_CONFIRM);
					const setField = vi.spyOn(store, 'setField');
					const save = vi.spyOn(store, 'save').mockResolvedValue(true);
					const { getByTestId } = renderComponent();
					await flushPromises();

					await selectOption(
						getByTestId('n8n-agent-saved-logins-mode'),
						'settings.n8nAgent.savedLogins.mode.except',
					);
					await flushPromises();

					expect(confirmMock).toHaveBeenCalledWith(
						'settings.n8nAgent.savedLogins.clearSites.allowedDescription',
						expect.objectContaining({
							title: 'settings.n8nAgent.savedLogins.clearSites.title',
						}),
					);
					expect(setField).toHaveBeenCalledWith('cloudBrowserSavedLoginsMode', 'except');
					expect(save).toHaveBeenCalled();
				});

				it('keeps the mode and the sites when the admin cancels', async () => {
					confirmMock.mockResolvedValue(MODAL_CANCEL);
					const save = vi.spyOn(store, 'save').mockResolvedValue(true);
					const { getByTestId } = renderComponent();
					await flushPromises();

					await selectOption(
						getByTestId('n8n-agent-saved-logins-mode'),
						'settings.n8nAgent.savedLogins.mode.except',
					);
					await flushPromises();

					expect(save).not.toHaveBeenCalled();
					expect(getByTestId('n8n-agent-saved-login-sites')).toHaveValue('github.com\ngitlab.com');
				});
			});

			it('says that the blocked sites will be deleted when the list blocks sites', async () => {
				setSavedLogins({
					cloudBrowserSavedLoginsMode: 'except',
					cloudBrowserSavedLoginSites: ['bank.com'],
				});
				confirmMock.mockResolvedValue(MODAL_CANCEL);
				const { getByTestId } = renderComponent();
				await flushPromises();

				await selectOption(
					getByTestId('n8n-agent-saved-logins-mode'),
					'settings.n8nAgent.savedLogins.mode.all',
				);
				await flushPromises();

				expect(confirmMock).toHaveBeenCalledWith(
					'settings.n8nAgent.savedLogins.clearSites.blockedDescription',
					expect.anything(),
				);
			});

			it('empties the box when the mode changes, also of sites that were not saved', async () => {
				setSavedLogins({ cloudBrowserSavedLoginsMode: 'only' });
				confirmMock.mockResolvedValue(MODAL_CONFIRM);
				vi.spyOn(store, 'save').mockResolvedValue(true);
				const { getByTestId } = renderComponent();
				await flushPromises();
				const sites = getByTestId('n8n-agent-saved-login-sites');
				await fireEvent.update(sites, 'bank.com');

				await selectOption(
					getByTestId('n8n-agent-saved-logins-mode'),
					'settings.n8nAgent.savedLogins.mode.except',
				);
				await flushPromises();

				expect(sites).toHaveValue('');
			});

			it('keeps the box when the mode change is not saved', async () => {
				setSavedLogins({ cloudBrowserSavedLoginsMode: 'only' });
				confirmMock.mockResolvedValue(MODAL_CONFIRM);
				vi.spyOn(store, 'save').mockResolvedValue(false);
				const { getByTestId } = renderComponent();
				await flushPromises();
				const sites = getByTestId('n8n-agent-saved-login-sites');
				await fireEvent.update(sites, 'bank.com');

				await selectOption(
					getByTestId('n8n-agent-saved-logins-mode'),
					'settings.n8nAgent.savedLogins.mode.except',
				);
				await flushPromises();

				expect(sites).toHaveValue('bank.com');
			});

			it('changes the mode without asking when the list is empty', async () => {
				setSavedLogins({ cloudBrowserSavedLoginsMode: 'only' });
				const save = vi.spyOn(store, 'save').mockResolvedValue(true);
				const { getByTestId } = renderComponent();
				await flushPromises();

				await selectOption(
					getByTestId('n8n-agent-saved-logins-mode'),
					'settings.n8nAgent.savedLogins.mode.all',
				);
				await flushPromises();

				expect(confirmMock).not.toHaveBeenCalled();
				expect(save).toHaveBeenCalled();
			});

			it('locks the mode when the virtual browser is off', () => {
				setSavedLogins({ cloudBrowserEnabled: false });

				const { getByTestId } = renderComponent();

				expect(getByTestId('n8n-agent-saved-logins-mode')).toHaveAttribute('data-disabled');
			});

			it.each(['off', 'all'] as const)('hides the site list in the %s mode', (mode) => {
				setSavedLogins({ cloudBrowserSavedLoginsMode: mode });

				const { queryByTestId } = renderComponent();

				expect(queryByTestId('n8n-agent-saved-login-sites')).toBeNull();
			});

			it.each([
				{ mode: 'only' as const, label: 'settings.n8nAgent.savedLogins.sites.allowedLabel' },
				{ mode: 'except' as const, label: 'settings.n8nAgent.savedLogins.sites.blockedLabel' },
			])('shows the site list with the $mode label', ({ mode, label }) => {
				setSavedLogins({
					cloudBrowserSavedLoginsMode: mode,
					cloudBrowserSavedLoginSites: ['github.com', 'linkedin.com'],
				});

				const { getByLabelText } = renderComponent();

				expect(getByLabelText(label)).toHaveValue('github.com\nlinkedin.com');
			});

			it('saves the sites from lines, commas and spaces with the Save button', async () => {
				setSavedLogins({ cloudBrowserSavedLoginsMode: 'only' });
				const setField = vi.spyOn(store, 'setField');
				const save = vi.spyOn(store, 'save').mockResolvedValue(true);
				const { getByTestId } = renderComponent();
				await flushPromises();
				const sites = getByTestId('n8n-agent-saved-login-sites');

				await fireEvent.update(sites, 'github.com\nlinkedin.com, example.com  gitlab.com');
				await fireEvent.click(getByTestId('n8n-agent-saved-login-sites-save'));

				expect(setField).toHaveBeenCalledWith('cloudBrowserSavedLoginSites', [
					'github.com',
					'linkedin.com',
					'example.com',
					'gitlab.com',
				]);
				expect(save).toHaveBeenCalled();
			});

			it('shows the Save button only while the list has unsaved changes', async () => {
				setSavedLogins({
					cloudBrowserSavedLoginsMode: 'only',
					cloudBrowserSavedLoginSites: ['github.com'],
				});
				const { getByTestId, queryByTestId } = renderComponent();
				await flushPromises();

				expect(queryByTestId('n8n-agent-saved-login-sites-save')).toBeNull();

				await fireEvent.update(
					getByTestId('n8n-agent-saved-login-sites'),
					'github.com\ngitlab.com',
				);

				expect(getByTestId('n8n-agent-saved-login-sites-save')).toBeVisible();
			});

			it('does not save when the list loses focus', async () => {
				setSavedLogins({ cloudBrowserSavedLoginsMode: 'only' });
				const save = vi.spyOn(store, 'save').mockResolvedValue(true);
				const { getByTestId } = renderComponent();
				await flushPromises();
				const sites = getByTestId('n8n-agent-saved-login-sites');

				await fireEvent.update(sites, 'github.com');
				await fireEvent.blur(sites);

				expect(save).not.toHaveBeenCalled();
			});

			it('keeps the typed list and shows the error when the server rejects a site', async () => {
				setSavedLogins({
					cloudBrowserSavedLoginsMode: 'only',
					cloudBrowserSavedLoginSites: ['github.com'],
				});
				vi.spyOn(store, 'save').mockImplementation(async () => {
					store.lastSaveError = invalidSitesError(['localhost', 'notion']);
					return false;
				});
				const { getByTestId } = renderComponent();
				await flushPromises();
				const sites = getByTestId('n8n-agent-saved-login-sites');

				await fireEvent.update(sites, 'github.com\nlinkedin.com\nlocalhost');
				await fireEvent.click(getByTestId('n8n-agent-saved-login-sites-save'));
				await flushPromises();

				expect(sites).toHaveValue('github.com\nlinkedin.com\nlocalhost');
				// This file's i18n mock returns the key.
				expect(getByTestId('n8n-agent-saved-login-sites-error')).toHaveTextContent(
					'settings.n8nAgent.savedLogins.sites.invalid',
				);
			});

			it('keeps the typed list without a message when the save fails for another reason', async () => {
				setSavedLogins({ cloudBrowserSavedLoginsMode: 'only' });
				vi.spyOn(store, 'save').mockImplementation(async () => {
					store.lastSaveError = new Error('Network error');
					return false;
				});
				const { getByTestId, queryByTestId } = renderComponent();
				await flushPromises();
				const sites = getByTestId('n8n-agent-saved-login-sites');

				await fireEvent.update(sites, 'github.com');
				await fireEvent.click(getByTestId('n8n-agent-saved-login-sites-save'));
				await flushPromises();

				expect(sites).toHaveValue('github.com');
				expect(queryByTestId('n8n-agent-saved-login-sites-error')).toBeNull();
			});

			describe('leaving the page', () => {
				async function leave() {
					const next = vi.fn();
					await routeLeaveGuard?.({} as never, {} as never, next);
					await flushPromises();
					return next;
				}

				async function renderWithUnsavedSites() {
					setSavedLogins({ cloudBrowserSavedLoginsMode: 'except' });
					const rendered = renderComponent();
					await flushPromises();
					await fireEvent.update(rendered.getByTestId('n8n-agent-saved-login-sites'), 'bank.com');
					return rendered;
				}

				it('leaves without asking when the list has no unsaved changes', async () => {
					setSavedLogins({ cloudBrowserSavedLoginsMode: 'except' });
					renderComponent();
					await flushPromises();

					const next = await leave();

					expect(confirmMock).not.toHaveBeenCalled();
					expect(next).toHaveBeenCalledWith();
				});

				it('saves the list and leaves when the admin chooses Save', async () => {
					await renderWithUnsavedSites();
					confirmMock.mockResolvedValue(MODAL_CONFIRM);
					vi.spyOn(store, 'save').mockImplementation(async () => {
						store.settings = { ...store.settings!, cloudBrowserSavedLoginSites: ['bank.com'] };
						return true;
					});

					const next = await leave();

					expect(store.save).toHaveBeenCalledTimes(1);
					expect(next).toHaveBeenCalledWith(true);
				});

				it('stays on the page when the save fails', async () => {
					await renderWithUnsavedSites();
					confirmMock.mockResolvedValue(MODAL_CONFIRM);
					const save = vi.spyOn(store, 'save').mockResolvedValue(false);

					const next = await leave();

					expect(save).toHaveBeenCalledTimes(1);
					expect(next).toHaveBeenCalledWith(false);
				});

				it('leaves without saving when the admin chooses that', async () => {
					await renderWithUnsavedSites();
					confirmMock.mockResolvedValue(MODAL_CANCEL);
					const save = vi.spyOn(store, 'save');

					const next = await leave();

					expect(save).not.toHaveBeenCalled();
					expect(next).toHaveBeenCalledWith();
				});

				it('stays on the page when the admin closes the dialog', async () => {
					await renderWithUnsavedSites();
					confirmMock.mockResolvedValue(MODAL_CLOSE);

					const next = await leave();

					expect(next).toHaveBeenCalledWith(false);
				});
			});

			it('keeps the typed list when another setting is saved', async () => {
				setSavedLogins({
					cloudBrowserSavedLoginsMode: 'only',
					cloudBrowserSavedLoginSites: ['github.com'],
				});
				const { getByTestId } = renderComponent();
				await flushPromises();
				const sites = getByTestId('n8n-agent-saved-login-sites');
				await fireEvent.update(sites, 'github.com\ngitlab.com');

				// A save of another setting replaces the settings, with the same stored sites.
				store.settings = { ...store.settings!, cloudBrowserSavedLoginSites: ['github.com'] };
				await flushPromises();

				expect(sites).toHaveValue('github.com\ngitlab.com');
			});

			it('shows the stored list when the stored sites change', async () => {
				setSavedLogins({
					cloudBrowserSavedLoginsMode: 'only',
					cloudBrowserSavedLoginSites: ['github.com'],
				});
				const { getByTestId } = renderComponent();
				await flushPromises();

				store.settings = { ...store.settings!, cloudBrowserSavedLoginSites: ['gitlab.com'] };
				await flushPromises();

				expect(getByTestId('n8n-agent-saved-login-sites')).toHaveValue('gitlab.com');
			});

			it('hides the error when the admin edits the list', async () => {
				setSavedLogins({ cloudBrowserSavedLoginsMode: 'only' });
				vi.spyOn(store, 'save').mockImplementation(async () => {
					store.lastSaveError = invalidSitesError(['localhost']);
					return false;
				});
				const { getByTestId, queryByTestId } = renderComponent();
				await flushPromises();
				const sites = getByTestId('n8n-agent-saved-login-sites');
				await fireEvent.update(sites, 'localhost');
				await fireEvent.click(getByTestId('n8n-agent-saved-login-sites-save'));
				await flushPromises();

				await fireEvent.update(sites, 'github.com');

				expect(queryByTestId('n8n-agent-saved-login-sites-error')).toBeNull();
			});
		});
	});

	describe('MCP servers settings', () => {
		it('renders the MCP access toggle for admins', () => {
			const { getByTestId } = renderComponent();
			expect(getByTestId('n8n-agent-mcp-access-toggle')).toBeVisible();
		});

		it('persists a change to the MCP access toggle', async () => {
			const setField = vi.spyOn(store, 'setField');
			const save = vi.spyOn(store, 'save').mockResolvedValue(true);
			const { getByTestId } = renderComponent();

			await fireEvent.click(getByTestId('n8n-agent-mcp-access-toggle'));

			expect(setField).toHaveBeenCalledWith('mcpAccessEnabled', false);
			expect(save).toHaveBeenCalled();
		});

		it('shows the MCP tool category permissions when the group is expanded', async () => {
			const { getByTestId, getByLabelText, queryByTestId } = renderComponent();

			await fireEvent.click(getByLabelText('Toggle settings.n8nAgent.permissions.group.mcp'));

			await waitFor(() => {
				expect(getByTestId('n8n-agent-permission-mcpRead')).toBeVisible();
				expect(getByTestId('n8n-agent-permission-mcpWrite')).toBeVisible();
			});
			expect(queryByTestId('n8n-agent-permission-executeMcpTool')).toBeNull();
		});

		it.each([
			{
				permissions: { mcpRead: 'always_allow' as const, mcpWrite: 'require_approval' as const },
				summary: 'settings.n8nAgent.permissions.group.default',
			},
			{
				permissions: { mcpRead: 'blocked' as const, mcpWrite: 'require_approval' as const },
				summary: 'settings.n8nAgent.permissions.group.exception',
			},
			{
				permissions: { mcpRead: 'blocked' as const, mcpWrite: 'always_allow' as const },
				summary: 'settings.n8nAgent.permissions.group.exceptions',
			},
		])('shows $summary for MCP tool category permissions', ({ permissions, summary }) => {
			store.$patch({
				settings: {
					...store.settings!,
					permissions,
				},
			});

			const { getByTestId } = renderComponent();

			expect(getByTestId('n8n-agent-permission-group-mcp').textContent).toContain(summary);
		});

		it('locks the MCP permission group when MCP access is disabled', () => {
			store.$patch({ settings: { ...store.settings!, mcpAccessEnabled: false } });

			const { queryByTestId, queryByLabelText } = renderComponent();

			expect(queryByLabelText('Toggle settings.n8nAgent.permissions.group.mcp')).toBeNull();
			expect(queryByTestId('n8n-agent-permission-mcpRead')).toBeNull();
			expect(queryByTestId('n8n-agent-permission-mcpWrite')).toBeNull();
		});

		it('persists an MCP tool category permission change', async () => {
			const setPermission = vi.spyOn(store, 'setPermission');
			const save = vi.spyOn(store, 'save').mockResolvedValue(true);
			const { getByTestId, getByLabelText } = renderComponent();

			await fireEvent.click(getByLabelText('Toggle settings.n8nAgent.permissions.group.mcp'));
			await waitFor(() => expect(getByTestId('n8n-agent-permission-mcpWrite')).toBeVisible());

			await selectOption(
				getByTestId('n8n-agent-permission-mcpWrite'),
				'settings.n8nAgent.permissions.blocked',
			);

			expect(setPermission).toHaveBeenCalledWith('mcpWrite', 'blocked');
			expect(save).toHaveBeenCalled();
		});

		it('shows approval as blocked for native environment search without changing permissions', async () => {
			store.$patch({
				settings: {
					searchEnvConfigured: true,
					searchNative: true,
					searchNativeAvailable: true,
					permissions: { webSearch: 'require_approval' },
				},
			});
			vi.mocked(fetchSettings).mockResolvedValue(store.settings!);
			const { getByLabelText, findByTestId, queryByRole } = renderComponent();
			await flushPromises();
			await userEvent.click(getByLabelText('Toggle settings.n8nAgent.permissions.group.web'));
			const select = await findByTestId('n8n-agent-permission-webSearch');
			expect(select).toHaveTextContent('settings.n8nAgent.permissions.blocked');
			await userEvent.click(select);
			expect(
				queryByRole('option', { name: 'settings.n8nAgent.permissions.needsApproval' }),
			).not.toBeInTheDocument();
			expect(store.getPermission('webSearch')).toBe('require_approval');
		});

		it('offers only allow and block for model provider search', async () => {
			store.$patch({
				settings: {
					searchNative: true,
					searchNativeAvailable: true,
					permissions: { webSearch: 'always_allow' },
				},
			});
			vi.mocked(fetchSettings).mockResolvedValue(store.settings!);
			const { getByLabelText, findByTestId, findByRole, queryByRole } = renderComponent();
			await flushPromises();
			await userEvent.click(getByLabelText('Toggle settings.n8nAgent.permissions.group.web'));
			await userEvent.click(await findByTestId('n8n-agent-permission-webSearch'));

			expect(
				await findByRole('option', { name: 'settings.n8nAgent.permissions.blocked' }),
			).toBeVisible();
			expect(
				queryByRole('option', { name: 'settings.n8nAgent.permissions.needsApproval' }),
			).not.toBeInTheDocument();
		});

		it('offers only always_allow and blocked for createPreference', async () => {
			// The menu is portaled and mounts when the trigger opens.
			const { getByTestId, getByLabelText, queryAllByText } = renderComponent();
			await fireEvent.click(
				getByLabelText('Toggle settings.n8nAgent.permissions.group.preferences'),
			);
			const select = await waitFor(() => getByTestId('n8n-agent-permission-createPreference'));
			expect(select).toBeVisible();

			await userEvent.click(select);
			await waitFor(() =>
				expect(queryAllByText('settings.n8nAgent.permissions.alwaysAllow').length).toBeGreaterThan(
					0,
				),
			);
			expect(queryAllByText('settings.n8nAgent.permissions.blocked').length).toBeGreaterThan(0);
			expect(queryAllByText('settings.n8nAgent.permissions.needsApproval')).toHaveLength(0);
		});
	});

	describe('Permissions groups', () => {
		it('renders a row per permission group', () => {
			const { getByTestId } = renderComponent();
			for (const group of [
				'workflows',
				'nodes',
				'folders',
				'dataTables',
				'credentials',
				'system',
				'web',
			]) {
				expect(getByTestId(`n8n-agent-permission-group-${group}`)).toBeVisible();
			}
		});

		it('shows the Delete data tables permission when the Data tables group is expanded', async () => {
			const { getByTestId, getByLabelText } = renderComponent();

			await fireEvent.click(
				getByLabelText('Toggle settings.n8nAgent.permissions.group.dataTables'),
			);

			await waitFor(() =>
				expect(getByTestId('n8n-agent-permission-deleteDataTable')).toBeVisible(),
			);
		});

		it('explains who confirms Ask first', async () => {
			const { findByText } = renderComponent();

			await expect(
				findByText(/settings.n8nAgent.permissions.askFirst.description/),
			).resolves.toBeTruthy();
		});

		it('shows the Execute a node permission when the Nodes group is expanded', async () => {
			const { getByTestId, getByLabelText } = renderComponent();

			await fireEvent.click(getByLabelText('Toggle settings.n8nAgent.permissions.group.nodes'));

			await waitFor(() => expect(getByTestId('n8n-agent-permission-executeNode')).toBeVisible());
		});

		it('summarises non-default permissions as exceptions', () => {
			store.$patch({
				settings: {
					...store.settings!,
					permissions: { createWorkflow: 'always_allow', deleteWorkflow: 'blocked' },
				},
			});

			const { getByTestId } = renderComponent();
			expect(getByTestId('n8n-agent-permission-group-workflows').textContent).toContain(
				'settings.n8nAgent.permissions.group.exceptions',
			);
			expect(getByTestId('n8n-agent-permission-group-folders').textContent).toContain(
				'settings.n8nAgent.permissions.group.default',
			);
		});

		it('shows the Skills group while context skills are enabled', () => {
			const { getByTestId } = renderComponent();

			expect(getByTestId('n8n-agent-permission-group-skills').textContent).toContain(
				'settings.n8nAgent.permissions.group.default',
			);
		});

		it('hides the Skills group while context skills are disabled', () => {
			contextSkillsEnabledMock.mockReturnValueOnce(false);

			const { queryByTestId } = renderComponent();

			expect(queryByTestId('n8n-agent-permission-group-skills')).toBeNull();
		});

		it('shows the delete permission of custom MCP servers while the module and the flag are on', () => {
			customMcpServersEnabledMock.mockReturnValue(true);
			vi.spyOn(settingsStore, 'isModuleActive').mockImplementation(
				(name) => name === 'mcp-servers',
			);

			const { getByTestId } = renderComponent();

			expect(getByTestId('n8n-agent-permission-group-customMcpServers').textContent).toContain(
				'settings.n8nAgent.permissions.group.default',
			);
		});

		it.each([
			{ name: 'the flag is off', flag: false, module: true },
			{ name: 'the module is off', flag: true, module: false },
		])('hides the custom MCP servers group when $name', ({ flag, module }) => {
			customMcpServersEnabledMock.mockReturnValue(flag);
			vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(module);

			const { queryByTestId } = renderComponent();

			expect(queryByTestId('n8n-agent-permission-group-customMcpServers')).toBeNull();
		});

		it('summarises the untouched Preferences group as the default', () => {
			// createPreference defaults to always_allow. A summary that compares
			// against require_approval would read the untouched group as an
			// exception.
			const { getByTestId } = renderComponent();
			expect(getByTestId('n8n-agent-permission-group-preferences').textContent).toContain(
				'settings.n8nAgent.permissions.group.default',
			);
		});

		it('persists a permission change from an expanded group', async () => {
			const setPermission = vi.spyOn(store, 'setPermission');
			const save = vi.spyOn(store, 'save').mockResolvedValue(true);
			const { getByTestId, getByLabelText, getAllByText } = renderComponent();

			await fireEvent.click(getByLabelText('Toggle settings.n8nAgent.permissions.group.folders'));
			await waitFor(() => expect(getByTestId('n8n-agent-permission-createFolder')).toBeVisible());

			const select = getByTestId('n8n-agent-permission-createFolder');
			await userEvent.click(select);
			await userEvent.click(getAllByText('settings.n8nAgent.permissions.alwaysAllow')[0]);

			expect(setPermission).toHaveBeenCalledWith('createFolder', 'always_allow');
			expect(save).toHaveBeenCalled();
		});
	});

	describe('usage insights', () => {
		const insightsSettings = {
			summary: true,
			dashboard: true,
			dateRanges: [],
			earliestDataDate: null,
		};
		const useInsights = () => {
			settingsStore.moduleSettings = {
				'instance-ai': defaultModuleSettings,
				insights: insightsSettings,
			};
			settingsStore.settings.activeModules = ['insights'];
		};

		it('links to the Assistant tab of Insights', () => {
			useInsights();

			const { getByTestId } = renderComponent({
				global: {
					stubs: { RouterLink: { props: ['to'], template: '<a :data-to="to.name"><slot /></a>' } },
				},
			});

			expect(getByTestId('n8n-agent-usage-insights-section')).toHaveTextContent(
				'settings.n8nAgent.usageInsights.title',
			);
			expect(getByTestId('n8n-agent-usage-insights-link')).toHaveAttribute(
				'data-to',
				VIEWS.INSIGHTS_ASSISTANT,
			);
		});

		it('hides the section when the Assistant is off', () => {
			setModuleSettings(settingsStore, { ...defaultModuleSettings, enabled: false });
			settingsStore.settings.activeModules = ['insights'];

			const { queryByTestId } = renderComponent();

			expect(queryByTestId('n8n-agent-usage-insights-section')).toBeNull();
		});

		it('hides the section when Insights is off', () => {
			useInsights();
			settingsStore.settings.activeModules = [];

			const { queryByTestId } = renderComponent();

			expect(queryByTestId('n8n-agent-usage-insights-section')).toBeNull();
		});

		it('hides the section when the license has no Insights dashboard', () => {
			useInsights();
			settingsStore.moduleSettings = {
				'instance-ai': defaultModuleSettings,
				insights: { ...insightsSettings, dashboard: false },
			};

			const { queryByTestId } = renderComponent();

			expect(queryByTestId('n8n-agent-usage-insights-section')).toBeNull();
		});

		it('hides the section from a viewer who cannot see the usage', () => {
			useInsights();
			vi.mocked(hasPermission).mockImplementation(
				(_permissionNames, options) => options?.rbac?.scope !== 'instanceAi:viewUsage',
			);

			const { queryByTestId } = renderComponent();

			expect(queryByTestId('n8n-agent-usage-insights-section')).toBeNull();
		});
	});
});
