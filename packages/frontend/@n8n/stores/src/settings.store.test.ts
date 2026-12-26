import type { FrontendSettings } from '@n8n/api-types';
import { EMBEDDED_SETTINGS_GLOBAL } from '@n8n/constants';
import { i18n } from '@n8n/i18n';
import { createPinia, setActivePinia } from 'pinia';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { useSettingsStore } from './settings.store';

it.each([
	{ activeModules: ['engine-v2'], expected: true },
	{ activeModules: ['data-table'], expected: false },
])(
	'gates engine v2 on its module (activeModules=$activeModules)',
	({ activeModules, expected }) => {
		setActivePinia(createPinia());
		const store = useSettingsStore();
		store.settings.activeModules = activeModules;

		expect(store.isEngineV2Enabled).toBe(expected);
	},
);

it('keeps engine v2 off before the settings load', () => {
	setActivePinia(createPinia());

	expect(useSettingsStore().isEngineV2Enabled).toBe(false);
});

it.each([
	{ active: true, enabled: true, expected: true },
	{ active: true, enabled: undefined, expected: true },
	{ active: true, enabled: false, expected: false },
	{ active: false, enabled: true, expected: false },
])(
	'gates Agents and its features (active=$active, enabled=$enabled)',
	({ active, enabled, expected }) => {
		setActivePinia(createPinia());
		const store = useSettingsStore();
		store.settings.activeModules = active ? ['agents'] : [];
		store.moduleSettings.agents = {
			enabled,
			modules: ['tasks'],
			knowledgeBaseEnabled: true,
			proxyEnabled: false,
		};

		expect(store.isAgentsEnabled).toBe(expected);
		expect(store.isAgentModuleActive('tasks')).toBe(expected);
		expect(store.isAgentsKnowledgeBaseFeatureEnabled).toBe(expected);
	},
);

it.each(['approval', 'human-review'])('enables approval with the %s module token', (token) => {
	setActivePinia(createPinia());
	const store = useSettingsStore();
	store.settings.activeModules = ['agents'];
	store.moduleSettings.agents = {
		modules: [token],
		knowledgeBaseEnabled: true,
		proxyEnabled: false,
	};

	expect(store.isAgentModuleActive('approval')).toBe(true);
});

const mockRootStore = {
	restApiContext: {},
	setUrlBaseWebhook: vi.fn(),
	setUrlBaseEditor: vi.fn(),
	setUrlBaseWebhookTest: vi.fn(),
	setEndpointForm: vi.fn(),
	setEndpointFormTest: vi.fn(),
	setEndpointFormWaiting: vi.fn(),
	setEndpointWebhook: vi.fn(),
	setEndpointWebhookTest: vi.fn(),
	setEndpointWebhookWaiting: vi.fn(),
	setEndpointMcp: vi.fn(),
	setEndpointMcpTest: vi.fn(),
	setTimezone: vi.fn(),
	setExecutionTimeout: vi.fn(),
	setMaxExecutionTimeout: vi.fn(),
	setInstanceId: vi.fn(),
	setPublicApiPath: vi.fn(),
	setOauthCallbackUrls: vi.fn(),
	setJwksUri: vi.fn(),
	setN8nMetadata: vi.fn(),
	setDefaultLocale: vi.fn(),
	setBinaryDataMode: vi.fn(),
	setVersionCli: vi.fn(),
};

const { getSettings, useRootStore } = vi.hoisted(() => ({
	getSettings: vi.fn(),
	useRootStore: vi.fn(() => mockRootStore),
}));

const { sessionStarted } = vi.hoisted(() => ({
	sessionStarted: vi.fn(),
}));

vi.mock('@n8n/rest-api-client/api/settings', () => ({
	getSettings,
}));

vi.mock('@n8n/rest-api-client/api/events', () => ({
	sessionStarted,
}));

vi.mock('./useRootStore', () => ({
	useRootStore,
}));

vi.mock('@vueuse/core', async () => {
	const originalModule = await vi.importActual('@vueuse/core');

	return {
		...originalModule,
		useLocalStorage: vi.fn().mockReturnValue({ value: undefined }),
	};
});

const mockSettings = mock<FrontendSettings>({
	releaseChannel: 'stable',
	authCookie: { secure: true },
	oauthCallbackUrls: {
		oauth1: 'https://oauth1.example.com',
		oauth2: 'https://oauth2.example.com',
	},
	defaultLocale: 'en',
	instanceId: '1234567890',
	telemetry: {
		enabled: false,
	},
	publicApi: {
		enabled: true,
		latestVersion: 1,
		path: 'api',
		swaggerUi: { enabled: true },
	},
});

const publicSettingsResponse = {
	settingsMode: 'public',
	defaultLocale: 'en',
	userManagement: {
		authenticationMethod: 'email',
		showSetupOnFirstLoad: false,
		smtpSetup: false,
		passwordMinLength: 8,
	},
	sso: {
		saml: { loginEnabled: false },
		ldap: { loginEnabled: false, loginLabel: '' },
		oidc: { loginEnabled: false, loginUrl: '' },
	},
	authCookie: { secure: true },
	previewMode: false,
	enterprise: { saml: true, ldap: true, oidc: true },
	communityNodesEnabled: true,
} as unknown as FrontendSettings;

describe('settings.store', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createPinia());
	});

	describe('setWorkflowReviewsPolicy', () => {
		beforeEach(() => {
			const store = useSettingsStore();
			store.settings.activeModules = ['inbox', 'workflow-reviews'];
			store.settings.enterprise = { ...mockSettings.enterprise, workflowReviews: true };
			store.settings.inbox = { enabled: false, availableTypes: [], failedTypes: [] };
		});

		it.each(['availableTypes', 'failedTypes'] as const)(
			'preserves Assistant %s when Reviews are enabled and disabled',
			(sourceStatus) => {
				const store = useSettingsStore();
				store.settings.inbox = {
					enabled: true,
					availableTypes: [],
					failedTypes: ['workflow_review'],
				};
				store.settings.inbox[sourceStatus].push('self_healing_result');

				store.setWorkflowReviewsPolicy({ enabled: true });
				expect(store.settings.inbox.availableTypes).toContain('workflow_review');
				expect(store.settings.inbox.failedTypes).not.toContain('workflow_review');
				expect(store.settings.inbox[sourceStatus]).toContain('self_healing_result');

				store.setWorkflowReviewsPolicy({ enabled: false });
				expect(store.settings.inbox).toEqual({
					enabled: true,
					availableTypes: [],
					failedTypes: [],
					[sourceStatus]: ['self_healing_result'],
				});
			},
		);

		it('disables Inbox when its last source is disabled', () => {
			const store = useSettingsStore();
			store.setWorkflowReviewsPolicy({ enabled: true });
			expect(store.settings.inbox?.enabled).toBe(true);

			store.setWorkflowReviewsPolicy({ enabled: false });

			expect(store.settings.inbox).toEqual({
				enabled: false,
				availableTypes: [],
				failedTypes: [],
			});
		});

		it.each([
			{ licensed: false, activeModules: ['inbox', 'workflow-reviews'] },
			{ licensed: true, activeModules: ['inbox'] },
			{ licensed: true, activeModules: ['workflow-reviews'] },
		])('keeps license and module gates: %j', ({ licensed, activeModules }) => {
			const store = useSettingsStore();
			store.settings.enterprise.workflowReviews = licensed;
			store.settings.activeModules = activeModules;

			store.setWorkflowReviewsPolicy({ enabled: true });

			expect(store.settings.inbox).toEqual({
				enabled: false,
				availableTypes: [],
				failedTypes: [],
			});
		});

		it('does not invent Inbox settings when they are absent', () => {
			const store = useSettingsStore();
			delete store.settings.inbox;

			store.setWorkflowReviewsPolicy({ enabled: true });

			expect(store.settings.inbox).toBeUndefined();
		});
	});

	describe('isWorkflowReviewsEnabled', () => {
		it.each([
			{ active: true, licensed: true, enabled: true, expected: true },
			{ active: false, licensed: true, enabled: true, expected: false },
			{ active: true, licensed: false, enabled: true, expected: false },
			{ active: true, licensed: true, enabled: false, expected: false },
		])('is $expected when active $active, licensed $licensed, enabled $enabled', (c) => {
			const store = useSettingsStore();
			store.settings.activeModules = c.active ? ['workflow-reviews'] : [];
			store.settings.enterprise = { ...mockSettings.enterprise, workflowReviews: c.licensed };
			store.settings.workflowReviews = { enabled: c.enabled, alwaysRequired: false };

			expect(store.isWorkflowReviewsEnabled).toBe(c.expected);
		});
	});

	describe('isAutosaveEnabled', () => {
		it('should return true when workflowsAutosaveDisabled is false', async () => {
			getSettings.mockResolvedValueOnce({
				...mockSettings,
				workflowsAutosaveDisabled: false,
			});

			const settingsStore = useSettingsStore();
			await settingsStore.getSettings();

			expect(settingsStore.isAutosaveEnabled).toBe(true);
		});

		it('should return false when workflowsAutosaveDisabled is true', async () => {
			getSettings.mockResolvedValueOnce({
				...mockSettings,
				workflowsAutosaveDisabled: true,
			});

			const settingsStore = useSettingsStore();
			await settingsStore.getSettings();

			expect(settingsStore.isAutosaveEnabled).toBe(false);
		});

		it('should return true when workflowsAutosaveDisabled is undefined', async () => {
			getSettings.mockResolvedValueOnce({
				...mockSettings,
				workflowsAutosaveDisabled: undefined,
			});

			const settingsStore = useSettingsStore();
			await settingsStore.getSettings();

			expect(settingsStore.isAutosaveEnabled).toBe(true);
		});
	});

	describe('isEnterprisePlan', () => {
		it.each([
			{ planName: 'Enterprise', expected: true },
			{ planName: 'Business', expected: false },
			{ planName: undefined, expected: false },
		])('returns $expected for plan $planName', async ({ planName, expected }) => {
			getSettings.mockResolvedValueOnce({
				...mockSettings,
				license: { planName } as FrontendSettings['license'],
			});

			const settingsStore = useSettingsStore();
			await settingsStore.getSettings();

			expect(settingsStore.isEnterprisePlan).toBe(expected);
		});
	});

	describe('isCrdtCollaborationEnabled', () => {
		it('should return true when collaboration.crdt is local', async () => {
			getSettings.mockResolvedValueOnce({
				...mockSettings,
				collaboration: { crdt: 'local' },
			});

			const settingsStore = useSettingsStore();
			await settingsStore.getSettings();

			expect(settingsStore.isCrdtCollaborationEnabled).toBe(true);
		});

		it('should return true when collaboration.crdt is server', async () => {
			getSettings.mockResolvedValueOnce({
				...mockSettings,
				collaboration: { crdt: 'server' },
			});

			const settingsStore = useSettingsStore();
			await settingsStore.getSettings();

			expect(settingsStore.isCrdtCollaborationEnabled).toBe(true);
		});

		it('should return false when collaboration.crdt is off', async () => {
			getSettings.mockResolvedValueOnce({
				...mockSettings,
				collaboration: { crdt: 'off' },
			});

			const settingsStore = useSettingsStore();
			await settingsStore.getSettings();

			expect(settingsStore.isCrdtCollaborationEnabled).toBe(false);
		});

		it('should return false when collaboration is undefined', async () => {
			getSettings.mockResolvedValueOnce({
				...mockSettings,
				collaboration: undefined,
			});

			const settingsStore = useSettingsStore();
			await settingsStore.getSettings();

			expect(settingsStore.isCrdtCollaborationEnabled).toBe(false);
		});
	});

	describe('isServiceAccountsEnabled', () => {
		it.each([true, false])('should return %s when the backend sends %s', async (enabled) => {
			getSettings.mockResolvedValueOnce({
				...mockSettings,
				serviceAccounts: { enabled },
			});

			const settingsStore = useSettingsStore();
			await settingsStore.getSettings();

			expect(settingsStore.isServiceAccountsEnabled).toBe(enabled);
		});

		it('should return false when serviceAccounts is missing', async () => {
			getSettings.mockResolvedValueOnce({
				...mockSettings,
				serviceAccounts: undefined,
			});

			const settingsStore = useSettingsStore();
			await settingsStore.getSettings();

			expect(settingsStore.isServiceAccountsEnabled).toBe(false);
		});

		// The backend computes the value; a raw env flag must not turn the UI on by itself.
		it('should ignore the raw env feature flag', async () => {
			getSettings.mockResolvedValueOnce({
				...mockSettings,
				serviceAccounts: { enabled: false },
				envFeatureFlags: { N8N_ENV_FEAT_SERVICE_ACCOUNTS: '1' },
			});

			const settingsStore = useSettingsStore();
			await settingsStore.getSettings();

			expect(settingsStore.isServiceAccountsEnabled).toBe(false);
		});
	});

	describe('insecure connection warning', () => {
		let writeSpy: MockInstance<(...text: string[]) => void>;

		beforeEach(() => {
			writeSpy = vi.spyOn(document, 'write').mockImplementation(() => {});
		});

		afterEach(() => {
			vi.unstubAllGlobals();
		});

		it('should render the localized warning over an insecure, non-localhost origin', async () => {
			vi.stubGlobal('location', { protocol: 'http:', hostname: 'n8n.example.com' });

			getSettings.mockResolvedValueOnce({ ...mockSettings, authCookie: { secure: true } });

			await useSettingsStore().getSettings();

			expect(writeSpy).toHaveBeenCalledTimes(1);
			const markup = writeSpy.mock.calls[0][0];
			expect(markup).toContain(i18n.baseText('settings.authCookie.insecureConnection.title'));
			expect(markup).toContain('N8N_SECURE_COOKIE');
			expect(markup).toContain('http://localhost:5678');
		});

		it('should not render the warning over localhost in a non-Safari browser', async () => {
			vi.stubGlobal('location', { protocol: 'http:', hostname: 'localhost' });
			vi.stubGlobal('navigator', {
				userAgent:
					'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0',
			});

			getSettings.mockResolvedValueOnce({ ...mockSettings, authCookie: { secure: true } });

			await useSettingsStore().getSettings();

			expect(writeSpy).not.toHaveBeenCalled();
		});

		it('should not render the warning when the cookie is not secure', async () => {
			vi.stubGlobal('location', { protocol: 'http:', hostname: 'n8n.example.com' });

			getSettings.mockResolvedValueOnce({ ...mockSettings, authCookie: { secure: false } });

			await useSettingsStore().getSettings();

			expect(writeSpy).not.toHaveBeenCalled();
		});
	});

	describe('embedded settings', () => {
		const embeddedSettings = () =>
			({
				...structuredClone(publicSettingsResponse),
				defaultLocale: 'de',
				authCookie: { secure: false },
				activeModules: ['data-table', 'insights'],
			}) as FrontendSettings;

		afterEach(() => {
			delete window[EMBEDDED_SETTINGS_GLOBAL];
			vi.unstubAllGlobals();
			vi.restoreAllMocks();
			// Drop queued one-time results, so a failed case cannot leak them into later cases
			getSettings.mockReset();
			mockRootStore.setDefaultLocale.mockReset();
		});

		it('should apply the embedded settings without a request', async () => {
			window[EMBEDDED_SETTINGS_GLOBAL] = embeddedSettings();
			const settingsStore = useSettingsStore();

			expect(settingsStore.applyEmbeddedSettings()).toBe(true);

			expect(getSettings).not.toHaveBeenCalled();
			expect(settingsStore.isModuleActive('data-table')).toBe(true);
			expect(settingsStore.isModuleActive('agents')).toBe(false);
			expect(mockRootStore.setDefaultLocale).toHaveBeenCalledWith('de');

			await settingsStore.initialize();

			expect(getSettings).not.toHaveBeenCalled();
		});

		it('should end in the same state as a fetched public payload', async () => {
			window[EMBEDDED_SETTINGS_GLOBAL] = {
				...embeddedSettings(),
				mfa: { enabled: true, enforced: true },
			};
			const embeddedStore = useSettingsStore();
			embeddedStore.applyEmbeddedSettings();
			await embeddedStore.initialize();

			setActivePinia(createPinia());
			getSettings.mockResolvedValueOnce({
				...embeddedSettings(),
				mfa: { enabled: true, enforced: true },
			});
			const fetchedStore = useSettingsStore();
			await fetchedStore.initialize();

			expect(embeddedStore.settings).toEqual(fetchedStore.settings);
			expect(embeddedStore.userManagement).toEqual(fetchedStore.userManagement);
			expect(embeddedStore.isMFAEnforced).toBe(true);
			expect(fetchedStore.isMFAEnforced).toBe(true);
		});

		it('should fetch the settings when the page has none', async () => {
			getSettings.mockResolvedValueOnce(embeddedSettings());
			const settingsStore = useSettingsStore();

			expect(settingsStore.applyEmbeddedSettings()).toBe(false);
			await settingsStore.initialize();

			expect(getSettings).toHaveBeenCalledTimes(1);
			expect(settingsStore.isModuleActive('data-table')).toBe(true);
		});

		it('should fetch the settings when the embedded settings cannot be applied', async () => {
			const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			mockRootStore.setDefaultLocale.mockImplementationOnce(() => {
				throw new Error('Unexpected settings shape');
			});
			window[EMBEDDED_SETTINGS_GLOBAL] = embeddedSettings();
			getSettings.mockResolvedValueOnce(embeddedSettings());
			const settingsStore = useSettingsStore();

			expect(settingsStore.applyEmbeddedSettings()).toBe(false);
			await settingsStore.initialize();

			expect(consoleWarn).toHaveBeenCalledTimes(1);
			expect(getSettings).toHaveBeenCalledTimes(1);
			expect(settingsStore.isModuleActive('data-table')).toBe(true);
		});

		it('should still fetch the settings in preview mode', async () => {
			window[EMBEDDED_SETTINGS_GLOBAL] = { ...embeddedSettings(), previewMode: true };
			getSettings.mockResolvedValueOnce({ ...embeddedSettings(), previewMode: true });
			const settingsStore = useSettingsStore();

			expect(settingsStore.applyEmbeddedSettings()).toBe(true);
			await settingsStore.initialize();

			expect(getSettings).toHaveBeenCalledTimes(1);
		});

		it('should show the insecure connection warning only once initialize runs, in a later task', async () => {
			const writeSpy = vi.spyOn(document, 'write').mockImplementation(() => {});
			vi.stubGlobal('location', { protocol: 'http:', hostname: '192.168.1.10' });
			window[EMBEDDED_SETTINGS_GLOBAL] = { ...embeddedSettings(), authCookie: { secure: true } };
			const settingsStore = useSettingsStore();

			settingsStore.applyEmbeddedSettings();
			expect(writeSpy).not.toHaveBeenCalled();

			const initializing = settingsStore.initialize();
			await Promise.resolve();
			expect(writeSpy).not.toHaveBeenCalled();

			await initializing;
			expect(writeSpy).toHaveBeenCalledTimes(1);
			expect(writeSpy.mock.calls[0][0]).toContain(
				i18n.baseText('settings.authCookie.insecureConnection.title'),
			);
			expect(getSettings).not.toHaveBeenCalled();
		});
	});

	describe('reading every getter at once', () => {
		it('should not throw before settings have been fetched', () => {
			const settingsStore = useSettingsStore();

			expect(() => ({ ...settingsStore })).not.toThrow();
		});

		it('should not throw after reset', async () => {
			getSettings.mockResolvedValueOnce(mockSettings);
			const settingsStore = useSettingsStore();
			await settingsStore.getSettings();

			settingsStore.reset();

			expect(() => ({ ...settingsStore })).not.toThrow();
		});

		it('should not throw for public settings', async () => {
			getSettings.mockResolvedValueOnce(publicSettingsResponse);
			const settingsStore = useSettingsStore();
			await settingsStore.getSettings();

			expect(() => ({ ...settingsStore })).not.toThrow();
		});
	});

	describe('getSettings', () => {
		describe('telemetry', () => {
			it('should fetch settings and call sessionStarted if telemetry is enabled', async () => {
				const settingsStore = useSettingsStore();

				getSettings.mockResolvedValueOnce({
					...mockSettings,
					telemetry: {
						enabled: true,
						config: {
							url: 'https://telemetry.example.com',
							key: 'telemetry-key',
						},
					},
				});

				await settingsStore.getSettings();
				expect(getSettings).toHaveBeenCalled();
				expect(sessionStarted).toHaveBeenCalled();
			});

			it('should fetch settings and skip calling sessionStarted if telemetry is disabled', async () => {
				const settingsStore = useSettingsStore();

				getSettings.mockResolvedValueOnce({
					...mockSettings,
					telemetry: {
						enabled: false,
					},
				});

				await settingsStore.getSettings();

				expect(getSettings).toHaveBeenCalled();
				expect(sessionStarted).not.toHaveBeenCalled();
			});
		});

		describe('settingsMode', () => {
			it('should only set public settings if settingsMode is "public"', async () => {
				getSettings.mockResolvedValueOnce({
					...mockSettings,
					settingsMode: 'public',
				});
				const settingsStore = useSettingsStore();

				await settingsStore.getSettings();

				// ensure that settings store is also initialized
				expect(settingsStore.settings.releaseChannel).toEqual(mockSettings.releaseChannel);

				// non-minimal settings are not set on root store
				expect(mockRootStore.setOauthCallbackUrls).not.toHaveBeenCalledWith(
					mockSettings.oauthCallbackUrls,
				);
				expect(mockRootStore.setDefaultLocale).toHaveBeenCalledWith(mockSettings.defaultLocale);
				expect(mockRootStore.setInstanceId).not.toHaveBeenCalledWith(mockSettings.instanceId);
				expect(mockRootStore.setUrlBaseWebhook).not.toHaveBeenCalled();
				expect(mockRootStore.setUrlBaseEditor).not.toHaveBeenCalled();
				expect(mockRootStore.setEndpointForm).not.toHaveBeenCalled();
				expect(mockRootStore.setEndpointFormTest).not.toHaveBeenCalled();
				expect(mockRootStore.setEndpointFormWaiting).not.toHaveBeenCalled();
				expect(mockRootStore.setEndpointWebhook).not.toHaveBeenCalled();
				expect(mockRootStore.setEndpointWebhookTest).not.toHaveBeenCalled();
				expect(mockRootStore.setEndpointWebhookWaiting).not.toHaveBeenCalled();
				expect(mockRootStore.setEndpointMcp).not.toHaveBeenCalled();
				expect(mockRootStore.setEndpointMcpTest).not.toHaveBeenCalled();
				expect(mockRootStore.setTimezone).not.toHaveBeenCalled();
				expect(mockRootStore.setExecutionTimeout).not.toHaveBeenCalled();
				expect(mockRootStore.setMaxExecutionTimeout).not.toHaveBeenCalled();
				expect(mockRootStore.setN8nMetadata).not.toHaveBeenCalled();
				expect(mockRootStore.setBinaryDataMode).not.toHaveBeenCalled();
				expect(mockRootStore.setPublicApiPath).not.toHaveBeenCalled();

				// side effects
				expect(sessionStarted).not.toHaveBeenCalled();
			});

			it('should expose license- and security-derived getters without throwing when the public response omits them', async () => {
				getSettings.mockResolvedValueOnce(publicSettingsResponse);
				const settingsStore = useSettingsStore();

				await settingsStore.getSettings();

				expect(settingsStore.planName).toBe('Community');
				expect(settingsStore.isCommunityPlan).toBe(true);
				expect(settingsStore.consumerId).toBeUndefined();
				expect(settingsStore.security).toEqual({
					blockFileAccessToN8nFiles: undefined,
					secureCookie: true,
				});
			});

			it('should store full settings if settingsMode is not "minimal"', async () => {
				getSettings.mockResolvedValueOnce({
					...mockSettings,
					telemetry: {
						enabled: true,
						config: {
							url: 'https://telemetry.example.com',
							key: 'telemetry-key',
						},
					},
				});
				const settingsStore = useSettingsStore();

				await settingsStore.getSettings();

				// root store
				expect(mockRootStore.setUrlBaseWebhook).toHaveBeenCalled();
				expect(mockRootStore.setUrlBaseEditor).toHaveBeenCalled();
				expect(mockRootStore.setEndpointForm).toHaveBeenCalled();
				expect(mockRootStore.setEndpointFormTest).toHaveBeenCalled();
				expect(mockRootStore.setEndpointFormWaiting).toHaveBeenCalled();
				expect(mockRootStore.setEndpointWebhook).toHaveBeenCalled();
				expect(mockRootStore.setEndpointWebhookTest).toHaveBeenCalled();
				expect(mockRootStore.setEndpointWebhookWaiting).toHaveBeenCalled();
				expect(mockRootStore.setEndpointMcp).toHaveBeenCalled();
				expect(mockRootStore.setEndpointMcpTest).toHaveBeenCalled();
				expect(mockRootStore.setTimezone).toHaveBeenCalled();
				expect(mockRootStore.setExecutionTimeout).toHaveBeenCalled();
				expect(mockRootStore.setMaxExecutionTimeout).toHaveBeenCalled();
				expect(mockRootStore.setInstanceId).toHaveBeenCalled();
				expect(mockRootStore.setOauthCallbackUrls).toHaveBeenCalled();
				expect(mockRootStore.setN8nMetadata).toHaveBeenCalled();
				expect(mockRootStore.setDefaultLocale).toHaveBeenCalled();
				expect(mockRootStore.setBinaryDataMode).toHaveBeenCalled();
				expect(mockRootStore.setPublicApiPath).toHaveBeenCalledWith(
					`${mockSettings.publicApi.path}/v${mockSettings.publicApi.latestVersion}`,
				);

				// side effects
				expect(sessionStarted).toHaveBeenCalled();
			});
		});
	});

	describe('isWorkflowPublicationServiceEnabled', () => {
		it('should return true when useWorkflowPublicationService is true', async () => {
			getSettings.mockResolvedValueOnce({
				...mockSettings,
				useWorkflowPublicationService: true,
			});

			const settingsStore = useSettingsStore();
			await settingsStore.getSettings();

			expect(settingsStore.isWorkflowPublicationServiceEnabled).toBe(true);
		});

		it('should return false when useWorkflowPublicationService is undefined', async () => {
			getSettings.mockResolvedValueOnce({
				...mockSettings,
				useWorkflowPublicationService: undefined,
			});

			const settingsStore = useSettingsStore();
			await settingsStore.getSettings();

			expect(settingsStore.isWorkflowPublicationServiceEnabled).toBe(false);
		});
	});

	describe('isOtelCustomSpanAttributesEnabled', () => {
		it('should return false when otel module is not active', async () => {
			getSettings.mockResolvedValueOnce({
				...mockSettings,
				activeModules: [],
				enterprise: { otelCustomSpanAttributes: true },
			});

			const settingsStore = useSettingsStore();
			await settingsStore.getSettings();
			settingsStore.moduleSettings = {
				otel: {
					enabled: true,
				},
			};

			expect(settingsStore.isOtelCustomSpanAttributesEnabled).toBe(false);
		});

		it('should return false when otel module is active but not enabled in moduleSettings', async () => {
			getSettings.mockResolvedValueOnce({
				...mockSettings,
				activeModules: ['otel'],
				enterprise: { otelCustomSpanAttributes: true },
			});

			const settingsStore = useSettingsStore();
			await settingsStore.getSettings();
			settingsStore.moduleSettings = {
				otel: {
					enabled: false,
				},
			};

			expect(settingsStore.isOtelCustomSpanAttributesEnabled).toBe(false);
		});

		it('should return false when otel module is active and enabled but not licensed', async () => {
			getSettings.mockResolvedValueOnce({
				...mockSettings,
				activeModules: ['otel'],
				enterprise: { otelCustomSpanAttributes: false },
			});

			const settingsStore = useSettingsStore();
			await settingsStore.getSettings();
			settingsStore.moduleSettings = {
				otel: {
					enabled: true,
				},
			};

			expect(settingsStore.isOtelCustomSpanAttributesEnabled).toBe(false);
		});

		it('should return true when otel module is active, enabled, and licensed', async () => {
			getSettings.mockResolvedValueOnce({
				...mockSettings,
				activeModules: ['otel'],
				enterprise: { otelCustomSpanAttributes: true },
			});

			const settingsStore = useSettingsStore();
			await settingsStore.getSettings();
			settingsStore.moduleSettings = {
				otel: {
					enabled: true,
				},
			};

			expect(settingsStore.isOtelCustomSpanAttributesEnabled).toBe(true);
		});
	});
});
