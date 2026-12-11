import { setActivePinia, createPinia } from 'pinia';
import { useToast } from '@n8n/composables/useToast';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FrontendModuleSettings } from '@n8n/api-types';
import { usePostHog } from '@/app/stores/posthog.store';
import {
	INSTANCE_AI_ASSISTANT_AGENT_EXPERIMENT,
	MODEL_TRAINING_OPT_OUT_EXPERIMENT,
	INSTANCE_AI_SETUP_PANEL_EXPERIMENT,
} from '@/app/constants/experiments';

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: vi.fn().mockReturnValue({
		restApiContext: { baseUrl: 'http://localhost:5678/rest' },
	}),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: vi.fn().mockReturnValue({
		showMessage: vi.fn(),
		showError: vi.fn(),
	}),
}));

vi.mock('@/app/stores/pushConnection.store', () => ({
	usePushConnectionStore: vi.fn().mockReturnValue({
		addEventListener: vi.fn().mockReturnValue(() => {}),
		isConnected: false,
	}),
}));

vi.mock('@/app/utils/rbac/permissions', () => ({
	hasPermission: vi.fn().mockReturnValue(false),
}));

vi.mock('@n8n/i18n', () => ({
	i18n: { baseText: (key: string) => key },
}));

const device = { supportsBrowserUse: true };

vi.mock('../utils/browserUseSupport', () => ({
	isBrowserUseSupportedOnDevice: () => device.supportsBrowserUse,
}));

const mockFetchSettings = vi.fn();
const mockUpdateSettings = vi.fn();
const mockFetchServiceCredentials = vi.fn().mockResolvedValue([]);
const mockFetchInstanceModelCredentials = vi.fn().mockResolvedValue([]);
const mockFetchModelCatalog = vi.fn();
const mockVerifyModel = vi.fn();
const mockVerifySandbox = vi.fn();
const mockVerifySearch = vi.fn();
const mockCreateBrowserLink = vi.fn();
const mockDisconnectBrowserSession = vi.fn();
const mockGetBrowserStatus = vi.fn();
const mockFetchUserPreferences = vi.fn();
const mockUpdateUserPreferences = vi.fn();

vi.mock('../instanceAi.settings.api', () => ({
	fetchSettings: (...args: unknown[]) => mockFetchSettings(...args),
	updateSettings: (...args: unknown[]) => mockUpdateSettings(...args),
	fetchServiceCredentials: (...args: unknown[]) => mockFetchServiceCredentials(...args),
	fetchInstanceModelCredentials: (...args: unknown[]) => mockFetchInstanceModelCredentials(...args),
	fetchModelCatalog: (...args: unknown[]) => mockFetchModelCatalog(...args),
	verifyModel: (...args: unknown[]) => mockVerifyModel(...args),
	verifySandbox: (...args: unknown[]) => mockVerifySandbox(...args),
	verifySearch: (...args: unknown[]) => mockVerifySearch(...args),
	fetchUserPreferences: (...args: unknown[]) => mockFetchUserPreferences(...args),
	updateUserPreferences: (...args: unknown[]) => mockUpdateUserPreferences(...args),
}));

vi.mock('../instanceAi.api', () => ({
	createBrowserLink: (...args: unknown[]) => mockCreateBrowserLink(...args),
	disconnectBrowserSession: (...args: unknown[]) => mockDisconnectBrowserSession(...args),
	getBrowserStatus: (...args: unknown[]) => mockGetBrowserStatus(...args),
}));

import { useInstanceAiSettingsStore } from '../instanceAiSettings.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { hasPermission } from '@/app/utils/rbac/permissions';

type InstanceAiModuleSettings = NonNullable<FrontendModuleSettings['instance-ai']>;

function makeModuleSettings(
	overrides: Partial<InstanceAiModuleSettings> = {},
): InstanceAiModuleSettings {
	return {
		enabled: true,
		mcpConnectionsAvailable: true,
		browserUseEnabled: true,
		proxyEnabled: false,
		cloudManaged: false,
		sandboxEnabled: true,
		workflowBuilderAvailable: true,
		sandboxUnavailableReason: null,
		runDebugEnabled: false,
		workflowSuggestionsEnabled: false,
		assistantAgentEnabled: false,
		...overrides,
	};
}

function setModuleSettings(
	settingsStore: ReturnType<typeof useSettingsStore>,
	instanceAi: Partial<InstanceAiModuleSettings>,
) {
	settingsStore.moduleSettings = { 'instance-ai': makeModuleSettings(instanceAi) };
}

describe('useInstanceAiSettingsStore', () => {
	let store: ReturnType<typeof useInstanceAiSettingsStore>;
	let settingsStore: ReturnType<typeof useSettingsStore>;

	beforeEach(() => {
		vi.clearAllMocks();
		device.supportsBrowserUse = true;
		vi.mocked(hasPermission).mockReturnValue(false);
		setActivePinia(createPinia());
		store = useInstanceAiSettingsStore();
		settingsStore = useSettingsStore();
	});

	describe('permissions', () => {
		it('checks related admin scopes independently', () => {
			vi.mocked(hasPermission)
				.mockReturnValueOnce(true)
				.mockReturnValueOnce(false)
				.mockReturnValueOnce(false);

			expect(store.canManage).toBe(true);
			expect(store.canManageAiUsage).toBe(false);
			expect(store.canManageInstanceCredentials).toBe(false);
			expect(hasPermission).toHaveBeenNthCalledWith(1, ['rbac'], {
				rbac: { scope: 'instanceAi:manage' },
			});
			expect(hasPermission).toHaveBeenNthCalledWith(2, ['rbac'], {
				rbac: { scope: 'aiAssistant:manage' },
			});
			expect(hasPermission).toHaveBeenNthCalledWith(3, ['rbac'], {
				rbac: { scope: 'credential:manageInstance' },
			});
		});
	});

	describe('canViewUsage', () => {
		const insights = (dashboard: boolean) => ({
			summary: true,
			dashboard,
			dateRanges: [],
			earliestDataDate: null,
		});

		it.each([
			{
				case: 'an admin with the Insights dashboard license',
				enabled: true,
				dashboard: true,
				scope: true,
				expected: true,
			},
			{
				case: 'no Insights dashboard license',
				enabled: true,
				dashboard: false,
				scope: true,
				expected: false,
			},
			{ case: 'the Assistant off', enabled: false, dashboard: true, scope: true, expected: false },
			{ case: 'no usage scope', enabled: true, dashboard: true, scope: false, expected: false },
		])('is $expected with $case', ({ enabled, dashboard, scope, expected }) => {
			settingsStore.moduleSettings = {
				'instance-ai': makeModuleSettings({ enabled }),
				insights: insights(dashboard),
			};
			vi.mocked(hasPermission).mockImplementation(
				(_permissionNames, options) => scope && options?.rbac?.scope === 'instanceAi:viewUsage',
			);

			expect(store.canViewUsage).toBe(expected);
		});
	});

	it.each(['control', 'variant', false, undefined])('uses the setup panel flag %s', (variant) => {
		if (variant !== undefined)
			usePostHog().overrides[INSTANCE_AI_SETUP_PANEL_EXPERIMENT.name] = { value: variant };
		expect(store.isInstanceAiSetupPanelEnabled).toBe(variant === 'variant');
	});

	it('updates the setup flow when the standard feature flag override changes', () => {
		const posthog = usePostHog();
		expect(store.isInstanceAiSetupPanelEnabled).toBe(false);
		posthog.overrides[INSTANCE_AI_SETUP_PANEL_EXPERIMENT.name] = { value: 'variant' };
		expect(store.isInstanceAiSetupPanelEnabled).toBe(true);
		posthog.overrides[INSTANCE_AI_SETUP_PANEL_EXPERIMENT.name] = { value: 'control' };
		expect(store.isInstanceAiSetupPanelEnabled).toBe(false);
	});

	describe('isInstanceAiDisabled', () => {
		it('returns true when module settings has enabled=false', () => {
			setModuleSettings(settingsStore, {
				enabled: false,
				proxyEnabled: false,
				cloudManaged: false,
			});
			expect(store.isInstanceAiDisabled).toBe(true);
		});

		it('returns false when module settings has enabled=true', () => {
			setModuleSettings(settingsStore, {
				enabled: true,
				proxyEnabled: false,
				cloudManaged: false,
			});
			expect(store.isInstanceAiDisabled).toBe(false);
		});

		it('returns true when module settings is undefined', () => {
			settingsStore.moduleSettings = {};
			expect(store.isInstanceAiDisabled).toBe(true);
		});
	});

	describe('isMcpAvailable', () => {
		it('uses public module settings', () => {
			setModuleSettings(settingsStore, { mcpConnectionsAvailable: true });
			expect(store.isMcpAvailable).toBe(true);

			setModuleSettings(settingsStore, { mcpConnectionsAvailable: false });
			expect(store.isMcpAvailable).toBe(false);
		});

		it('returns false before module settings load', () => {
			settingsStore.moduleSettings = {};
			expect(store.isMcpAvailable).toBe(false);
		});
	});

	describe('isProxyEnabled', () => {
		it('returns true when proxyEnabled is true in module settings', () => {
			setModuleSettings(settingsStore, {
				enabled: true,
				proxyEnabled: true,
				cloudManaged: false,
			});
			expect(store.isProxyEnabled).toBe(true);
		});

		it('returns false when proxyEnabled is false', () => {
			setModuleSettings(settingsStore, {
				enabled: true,
				proxyEnabled: false,
				cloudManaged: false,
			});
			expect(store.isProxyEnabled).toBe(false);
		});
	});

	describe('isCloudManaged', () => {
		it('returns true when cloudManaged is true in module settings', () => {
			setModuleSettings(settingsStore, {
				enabled: true,
				proxyEnabled: false,
				cloudManaged: true,
			});
			expect(store.isCloudManaged).toBe(true);
		});

		it('returns false when cloudManaged is false', () => {
			setModuleSettings(settingsStore, {
				enabled: true,
				proxyEnabled: false,
				cloudManaged: false,
			});
			expect(store.isCloudManaged).toBe(false);
		});
	});

	describe('workflow builder availability', () => {
		it('returns false when the module settings mark the builder unavailable', () => {
			setModuleSettings(settingsStore, {
				sandboxEnabled: false,
				workflowBuilderAvailable: false,
				sandboxUnavailableReason: null,
			});

			expect(store.isWorkflowBuilderAvailable).toBe(false);
			expect(store.isSandboxEnabled).toBe(false);
		});

		it('keeps the builder unavailable while the sandbox is enabled', () => {
			setModuleSettings(settingsStore, {
				sandboxEnabled: true,
				workflowBuilderAvailable: false,
				sandboxUnavailableReason: 'N8N_SANDBOX_SERVICE_URL is required.',
			});

			expect(store.isWorkflowBuilderAvailable).toBe(false);
			expect(store.isSandboxEnabled).toBe(true);
		});
	});

	describe('isAssistantAgentEnabled', () => {
		it('is true when the backend registered the Assistant agent', () => {
			setModuleSettings(settingsStore, { assistantAgentEnabled: true });

			expect(store.isAssistantAgentEnabled).toBe(true);
		});

		it('is false when the Assistant is off, or when the backend has no agent', () => {
			setModuleSettings(settingsStore, { enabled: false, assistantAgentEnabled: true });
			expect(store.isAssistantAgentEnabled).toBe(false);

			setModuleSettings(settingsStore, {});
			expect(store.isAssistantAgentEnabled).toBe(false);
		});
	});

	describe('newThreadsUseAssistantAgent', () => {
		const setRollout = (value: boolean) => {
			usePostHog().overrides[INSTANCE_AI_ASSISTANT_AGENT_EXPERIMENT.name] = { value };
		};

		it('is true when the backend registered the Assistant agent and the user is in the rollout', () => {
			setModuleSettings(settingsStore, { assistantAgentEnabled: true });
			setRollout(true);

			expect(store.newThreadsUseAssistantAgent).toBe(true);
		});

		it('is false for a user outside the rollout', () => {
			setModuleSettings(settingsStore, { assistantAgentEnabled: true });
			setRollout(false);

			expect(store.isAssistantAgentEnabled).toBe(true);
			expect(store.newThreadsUseAssistantAgent).toBe(false);
		});

		it('is false when the backend has no agent, even in the rollout', () => {
			setModuleSettings(settingsStore, {});
			setRollout(true);

			expect(store.newThreadsUseAssistantAgent).toBe(false);
		});
	});

	describe('isModelTrainingOptOutAvailable', () => {
		it.each([
			{ proxyEnabled: true, flag: true, expected: true },
			{ proxyEnabled: true, flag: false, expected: false },
			{ proxyEnabled: false, flag: true, expected: false },
		])(
			'is $expected when proxyEnabled is $proxyEnabled and the flag is $flag',
			({ proxyEnabled, flag, expected }) => {
				setModuleSettings(settingsStore, { proxyEnabled });
				usePostHog().overrides[MODEL_TRAINING_OPT_OUT_EXPERIMENT.name] = { value: flag };

				expect(store.isModelTrainingOptOutAvailable).toBe(expected);
			},
		);
	});

	describe('settings persistence', () => {
		const response = {
			enabled: true,
			permissions: {},
			mcpServers: '',
			mcpAccessEnabled: true,
			sandboxEnabled: false,
			sandboxProvider: 'n8n-sandbox',
			sandboxImage: '',
			sandboxTimeout: 60,
			daytonaCredentialId: null,
			n8nSandboxCredentialId: null,
			searchCredentialId: null,
			modelCredentialId: null,
			modelName: null,
			modelEnvConfigured: false,
			sandboxEnvConfigured: false,
			searchEnvConfigured: false,
		};

		beforeEach(() => {
			setModuleSettings(settingsStore, { enabled: false });
			mockUpdateSettings.mockResolvedValue(response);
			settingsStore.getModuleSettings = vi.fn().mockRejectedValue(new Error('refresh failed'));
		});

		it('keeps a settings save successful when the module refresh fails', async () => {
			store.setField('mcpAccessEnabled', true);

			await expect(store.save()).resolves.toBe(true);

			expect(store.settings).toEqual(response);
			expect(store.draft).toEqual({});
			expect(settingsStore.moduleSettings['instance-ai']?.enabled).toBe(true);
		});

		it('keeps the error of a failed save until the next save works', async () => {
			const error = new Error('Some saved login sites are not valid');
			mockUpdateSettings.mockRejectedValueOnce(error);
			store.setField('cloudBrowserSavedLoginSites', ['localhost']);

			await expect(store.save()).resolves.toBe(false);
			expect(store.lastSaveError).toBe(error);

			store.setField('cloudBrowserSavedLoginSites', ['github.com']);
			await expect(store.save()).resolves.toBe(true);
			expect(store.lastSaveError).toBeUndefined();
		});

		it('keeps an enablement save successful when the module refresh fails', async () => {
			await expect(store.persistEnabled(true)).resolves.toBe(true);

			expect(store.settings).toEqual(response);
			expect(settingsStore.moduleSettings['instance-ai']?.enabled).toBe(true);
		});

		it.each(['cloudManaged', 'proxyEnabled'] as const)(
			'keeps setup complete on %s instances when module settings cannot refresh',
			async (managedFlag) => {
				setModuleSettings(settingsStore, { [managedFlag]: true, setupCompleted: true });
				store.setField('mcpAccessEnabled', true);

				await expect(store.save()).resolves.toBe(true);
				expect(settingsStore.moduleSettings['instance-ai']?.setupCompleted).toBe(true);
			},
		);

		it('keeps the Assistant agent setting when it applies saved settings', async () => {
			setModuleSettings(settingsStore, { enabled: false, assistantAgentEnabled: true });

			await store.persistEnabled(true);

			expect(settingsStore.moduleSettings['instance-ai']?.assistantAgentEnabled).toBe(true);
		});

		it('leaves a switch that an env var sets out of the draft', async () => {
			store.$patch({
				settings: { ...response, envManaged: { sandboxEnabled: true, browserUseEnabled: false } },
			} as never);

			store.setField('sandboxEnabled', true);
			store.setField('browserUseEnabled', false);

			expect(store.isEnvManagedSwitch('sandboxEnabled')).toBe(true);
			expect(store.draft).toEqual({ browserUseEnabled: false });
		});

		it('leaves an approval setting that an env var sets out of the draft', () => {
			store.$patch({
				settings: { ...response, envManaged: { permissions: ['fetchUrl'] } },
			} as never);

			store.setPermission('fetchUrl', 'always_allow');
			store.setPermission('webSearch', 'blocked');

			expect(store.isEnvManagedPermission('fetchUrl')).toBe(true);
			expect(store.draft).toEqual({ permissions: { webSearch: 'blocked' } });
		});
	});

	describe('refreshModuleSettings', () => {
		it('reloads the module settings', async () => {
			settingsStore.getModuleSettings = vi.fn().mockResolvedValue(undefined);

			await store.refreshModuleSettings();

			expect(settingsStore.getModuleSettings).toHaveBeenCalledOnce();
		});
	});

	describe('onboarding verification', () => {
		it('delegates model, sandbox, and search checks to the settings API', async () => {
			mockVerifyModel.mockResolvedValue({ ok: true, latencyMs: 10 });
			mockVerifySandbox.mockResolvedValue({ ok: true, startupMs: 20 });
			mockVerifySearch.mockResolvedValue({ ok: true, resultCount: 10 });
			const modelPayload = { modelName: 'gpt-5.6-sol' };
			const sandboxPayload = { provider: 'n8n-sandbox' as const };
			const searchPayload = {
				connection: { type: 'braveSearchApi', data: { apiKey: 'key' } },
			};

			await expect(store.verifyModel(modelPayload)).resolves.toEqual({ ok: true, latencyMs: 10 });
			await expect(store.verifySandbox(sandboxPayload)).resolves.toEqual({
				ok: true,
				startupMs: 20,
			});
			await expect(store.verifySearch(searchPayload)).resolves.toEqual({
				ok: true,
				resultCount: 10,
			});

			expect(mockVerifyModel).toHaveBeenCalledWith(
				{ baseUrl: 'http://localhost:5678/rest' },
				modelPayload,
			);
			expect(mockVerifySandbox).toHaveBeenCalledWith(
				{ baseUrl: 'http://localhost:5678/rest' },
				sandboxPayload,
			);
			expect(mockVerifySearch).toHaveBeenCalledWith(
				{ baseUrl: 'http://localhost:5678/rest' },
				searchPayload,
			);
		});
	});

	describe('model catalog', () => {
		const response = {
			models: {
				anthropic: [{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }],
				openai: [],
				openrouter: [],
			},
		};

		it('de-duplicates in-flight requests and keeps the successful catalog', async () => {
			let resolveFetch: (value: typeof response) => void = () => {};
			mockFetchModelCatalog.mockImplementation(
				async () =>
					await new Promise<typeof response>((resolve) => {
						resolveFetch = resolve;
					}),
			);

			const first = store.loadModelCatalog();
			const second = store.loadModelCatalog();
			expect(store.isModelCatalogLoading).toBe(true);
			expect(mockFetchModelCatalog).toHaveBeenCalledOnce();

			resolveFetch(response);
			await Promise.all([first, second]);
			expect(store.modelCatalog).toEqual(response.models);
			expect(store.isModelCatalogLoading).toBe(false);

			await store.loadModelCatalog();
			expect(mockFetchModelCatalog).toHaveBeenCalledOnce();
		});

		it('allows a retry after a failed or empty response', async () => {
			mockFetchModelCatalog
				.mockRejectedValueOnce(new Error('offline'))
				.mockResolvedValueOnce({ models: { anthropic: [], openai: [], openrouter: [] } })
				.mockResolvedValueOnce(response);

			await store.loadModelCatalog();
			expect(store.modelCatalog).toBeNull();
			await store.loadModelCatalog();
			expect(store.modelCatalog).toBeNull();
			await store.loadModelCatalog();

			expect(store.modelCatalog).toEqual(response.models);
			expect(mockFetchModelCatalog).toHaveBeenCalledTimes(3);
		});
	});

	describe('provider credentials', () => {
		it('refreshes n8n Sandbox credentials when the assistant proxy is enabled', async () => {
			setModuleSettings(settingsStore, { proxyEnabled: true, cloudManaged: false });
			mockFetchServiceCredentials.mockResolvedValue([
				{ id: 'sandbox-cred', name: 'n8n Sandbox', type: 'httpHeaderAuth' },
			]);

			await store.refreshCredentials();

			expect(mockFetchServiceCredentials).toHaveBeenCalledOnce();
			expect(store.serviceCredentials).toEqual([
				{ id: 'sandbox-cred', name: 'n8n Sandbox', type: 'httpHeaderAuth' },
			]);
		});
	});

	describe('module settings after a save', () => {
		it('preserves module flags when syncing admin settings', async () => {
			setModuleSettings(settingsStore, {
				enabled: false,
				proxyEnabled: true,
				cloudManaged: true,
				workflowSuggestionsEnabled: true,
			});

			const adminResponse = {
				enabled: true,
				permissions: {},
				mcpServers: '',
				sandboxEnabled: false,
				sandboxProvider: 'n8n-sandbox',
				sandboxImage: '',
				sandboxTimeout: 60,
				daytonaCredentialId: null,
				n8nSandboxCredentialId: null,
				searchCredentialId: null,
			};

			mockUpdateSettings.mockResolvedValue(adminResponse);
			settingsStore.getModuleSettings = vi.fn().mockResolvedValue(undefined);

			await store.persistEnabled(true);

			const ms = settingsStore.moduleSettings['instance-ai'];
			expect(ms?.cloudManaged).toBe(true);
			expect(ms?.workflowSuggestionsEnabled).toBe(true);
			expect(ms?.proxyEnabled).toBe(true);
			expect(ms?.enabled).toBe(true);
			expect(ms?.sandboxEnabled).toBe(false);
			expect(ms?.workflowBuilderAvailable).toBe(false);
			expect(ms?.sandboxUnavailableReason).toBeNull();
		});
	});

	describe('unexpected disconnects', () => {
		it('tracks Browser Use disconnects observed in the current session', async () => {
			mockGetBrowserStatus
				.mockResolvedValueOnce({ connected: true, connectedAt: '2026-01-01', toolCategories: [] })
				.mockResolvedValueOnce({ connected: false, connectedAt: null, toolCategories: [] });

			await store.fetchBrowserStatus();
			expect(store.browserUseConnectionStatus).toBe('connected');
			await store.fetchBrowserStatus();
			expect(store.browserUseConnectionStatus).toBe('disconnected');

			mockDisconnectBrowserSession.mockResolvedValue(undefined);
			await store.disconnectBrowserUse();
			expect(store.browserUseConnectionStatus).toBe('none');
		});
	});

	describe('isBrowserUseAvailable', () => {
		it('is available when the admin allows Browser Use and the device supports it', () => {
			setModuleSettings(settingsStore, { browserUseEnabled: true });

			expect(store.isBrowserUseAvailable).toBe(true);
		});

		it('is unavailable when the admin disabled Browser Use', () => {
			setModuleSettings(settingsStore, { browserUseEnabled: false });

			expect(store.isBrowserUseAvailable).toBe(false);
		});

		it('is unavailable on phones and tablets', () => {
			device.supportsBrowserUse = false;
			setModuleSettings(settingsStore, { browserUseEnabled: true });

			expect(store.isBrowserUseAvailable).toBe(false);
		});

		it('is unavailable while the module settings have not loaded', () => {
			settingsStore.moduleSettings = {};

			expect(store.isBrowserUseAvailable).toBe(false);
		});
	});

	describe('approval mode', () => {
		it('starts in Manual without a choice until the preferences load', () => {
			expect(store.approvalMode).toBe('manual');
			expect(store.approvalModesAvailable).toBe(false);
		});

		it('loads the mode and whether the user can choose one', async () => {
			mockFetchUserPreferences.mockResolvedValue({
				approvalMode: 'auto',
				approvalModesAvailable: true,
			});

			await store.fetchPreferences();

			expect(store.approvalMode).toBe('auto');
			expect(store.approvalModesAvailable).toBe(true);
		});

		it('keeps Manual without a choice when the preferences fail to load', async () => {
			mockFetchUserPreferences.mockRejectedValue(new Error('offline'));

			await store.fetchPreferences();

			expect(store.approvalMode).toBe('manual');
			expect(store.approvalModesAvailable).toBe(false);
		});

		it('saves a new mode', async () => {
			mockUpdateUserPreferences.mockResolvedValue({
				approvalMode: 'auto',
				approvalModesAvailable: true,
			});

			await expect(store.setApprovalMode('auto')).resolves.toBe(true);

			expect(mockUpdateUserPreferences).toHaveBeenCalledWith(expect.anything(), {
				approvalMode: 'auto',
			});
			expect(store.approvalMode).toBe('auto');
		});

		it('restores the previous mode and shows an error when the save fails', async () => {
			const error = new Error('not available');
			mockUpdateUserPreferences.mockRejectedValue(error);

			await expect(store.setApprovalMode('auto')).resolves.toBe(false);

			expect(store.approvalMode).toBe('manual');
			expect(vi.mocked(useToast)().showError).toHaveBeenCalledWith(
				error,
				'instanceAi.approvalMode.saveError',
			);
		});

		it('shows the saved mode again when two saves in a row fail', async () => {
			mockFetchUserPreferences.mockResolvedValue({
				approvalMode: 'auto',
				approvalModesAvailable: true,
			});
			await store.fetchPreferences();
			let failFirstSave: (error: Error) => void = () => {};
			mockUpdateUserPreferences
				.mockReturnValueOnce(new Promise((_resolve, reject) => (failFirstSave = reject)))
				.mockRejectedValueOnce(new Error('offline'));

			const firstSave = store.setApprovalMode('manual');
			const secondSave = store.setApprovalMode('auto');
			await vi.waitFor(() => expect(mockUpdateUserPreferences).toHaveBeenCalledTimes(1));
			failFirstSave(new Error('offline'));

			await expect(Promise.all([firstSave, secondSave])).resolves.toEqual([false, false]);
			expect(store.approvalMode).toBe('auto');
		});

		it('does not save the mode that is already set', async () => {
			await expect(store.setApprovalMode('manual')).resolves.toBe(true);

			expect(mockUpdateUserPreferences).not.toHaveBeenCalled();
		});

		it('keeps a saved mode when an older load returns after the save', async () => {
			let finishLoad: (value: unknown) => void = () => {};
			mockFetchUserPreferences.mockReturnValue(new Promise((resolve) => (finishLoad = resolve)));
			mockUpdateUserPreferences.mockResolvedValue({
				approvalMode: 'auto',
				approvalModesAvailable: true,
			});

			const load = store.fetchPreferences();
			await store.setApprovalMode('auto');
			finishLoad({ approvalMode: 'manual', approvalModesAvailable: true });
			await load;

			expect(store.approvalMode).toBe('auto');
		});

		it('sends the saves one at a time, so the last pick wins on the server', async () => {
			let finishFirstSave: (value: unknown) => void = () => {};
			mockUpdateUserPreferences
				.mockReturnValueOnce(new Promise((resolve) => (finishFirstSave = resolve)))
				.mockResolvedValueOnce({ approvalMode: 'manual', approvalModesAvailable: true });

			const firstSave = store.setApprovalMode('auto');
			const secondSave = store.setApprovalMode('manual');
			await vi.waitFor(() => expect(mockUpdateUserPreferences).toHaveBeenCalledTimes(1));
			finishFirstSave({ approvalMode: 'auto', approvalModesAvailable: true });
			await Promise.all([firstSave, secondSave]);

			expect(mockUpdateUserPreferences).toHaveBeenLastCalledWith(expect.anything(), {
				approvalMode: 'manual',
			});
			expect(store.approvalMode).toBe('manual');
		});

		it('loads the preferences until a load succeeds', async () => {
			mockFetchUserPreferences
				.mockRejectedValueOnce(new Error('offline'))
				.mockResolvedValue({ approvalMode: 'auto', approvalModesAvailable: true });

			await store.ensurePreferences();
			await store.ensurePreferences();
			await store.ensurePreferences();

			expect(mockFetchUserPreferences).toHaveBeenCalledTimes(2);
			expect(store.approvalModesAvailable).toBe(true);
		});

		it('sends one request for loads that overlap', async () => {
			mockFetchUserPreferences.mockResolvedValue({
				approvalMode: 'auto',
				approvalModesAvailable: true,
			});

			await Promise.all([store.fetchPreferences(), store.ensurePreferences()]);

			expect(mockFetchUserPreferences).toHaveBeenCalledTimes(1);
		});
	});
});
