import { useInboxStore } from '@n8n/frontend-module-inbox';
import { mockedStore, SETTINGS_STORE_DEFAULT_STATE } from '@/__tests__/utils';
import { EnterpriseEditionFeature } from '@/app/constants';
import { initializeAuthenticatedFeatures, initializeCore, state } from '@/app/init';
import { AuthenticationMethod } from '@n8n/api-types';
import { useCloudPlanStore } from '@n8n/stores/cloudPlan.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { useSSOStore } from '@/features/settings/sso/sso.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { usePostHog } from '@/app/stores/posthog.store';
import { useVersionsStore } from '@n8n/stores/versions.store';
import { useBannersStore } from '@/features/shared/banners/banners.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useRolesStore } from '@n8n/stores/roles.store';
import type { Cloud, CurrentUserResponse } from '@n8n/rest-api-client';
import type { IUser } from '@n8n/rest-api-client/api/users';
import { STORES } from '@n8n/stores';
import { useRootStore } from '@n8n/stores/useRootStore';
import { createTestingPinia } from '@pinia/testing';
import { AxiosError } from 'axios';
import merge from 'lodash/merge';
import { setActivePinia } from 'pinia';
import { mock } from 'vitest-mock-extended';
import { telemetry } from '@/app/plugins/telemetry';
import { registerToastNotifier } from '@/app/init/toastNotifier';
import * as moduleInitializer from '@/app/moduleInitializer/moduleInitializer';
import { initializeExpressionEngine } from '@/app/init/expressionEngine';
import {
	initializeQuickJsExpressionShadow,
	preloadQuickJsExpressionShadow,
	stopQuickJsExpressionShadow,
} from '@/experiments/quickjsExpressionShadow/init';
import { flushPromises } from '@vue/test-utils';
import { BROWSER_ID_STORAGE_KEY } from '@n8n/constants';
import { i18n, setLanguage } from '@n8n/i18n';

const showMessage = vi.fn();
const showToast = vi.fn();

// Spied, not stubbed: the real registration must run so a replay that warns is
// caught by the test that asserts the console stays quiet.
vi.mock('@/app/moduleInitializer/moduleInitializer', async (importOriginal) => {
	const actual = await importOriginal<typeof moduleInitializer>();

	return {
		...actual,
		registerModuleResources: vi.fn(actual.registerModuleResources),
		registerModuleProjectTabs: vi.fn(actual.registerModuleProjectTabs),
		registerModuleModals: vi.fn(actual.registerModuleModals),
		registerModuleSettingsPages: vi.fn(actual.registerModuleSettingsPages),
		registerModulePushHandlers: vi.fn(actual.registerModulePushHandlers),
		registerModuleCommands: vi.fn(actual.registerModuleCommands),
		registerModuleParameterInputs: vi.fn(actual.registerModuleParameterInputs),
		registerModuleRunDataDisplayModes: vi.fn(actual.registerModuleRunDataDisplayModes),
	};
});

const moduleRegistrations = [
	moduleInitializer.registerModuleResources,
	moduleInitializer.registerModuleProjectTabs,
	moduleInitializer.registerModuleModals,
	moduleInitializer.registerModuleSettingsPages,
	moduleInitializer.registerModulePushHandlers,
	moduleInitializer.registerModuleCommands,
	moduleInitializer.registerModuleParameterInputs,
];

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showMessage, showToast }),
	// The factory replaces the whole module, so it has to name every export the
	// real one has. Nothing here asserts on `setNotify` — its only caller,
	// `toastNotifier`, is kept out of this graph by the mock below — so dropping
	// this line looks safe and stays green. Loosen that mock and it is not:
	// vitest fails every test with `No "setNotify" export is defined`.
	setNotify: vi.fn(),
}));

vi.mock('@/app/init/toastNotifier', () => ({
	registerToastNotifier: vi.fn(),
}));

// The real one dynamically imports the QuickJS runtime bundle, which has no
// place in this graph. It stays inert on the default `legacy` setting anyway.
vi.mock('@/app/init/expressionEngine', () => ({
	initializeExpressionEngine: vi.fn(async () => {}),
}));

// The real one waits for feature flags and loads the QuickJS runtime bundle.
vi.mock('@/experiments/quickjsExpressionShadow/init', () => ({
	initializeQuickJsExpressionShadow: vi.fn(async () => {}),
	preloadQuickJsExpressionShadow: vi.fn(),
	stopQuickJsExpressionShadow: vi.fn(),
}));

const dataWorker = vi.hoisted(() => ({
	enabled: false,
	moduleLoaded: vi.fn(),
	initialize: vi.fn(async (_context: unknown) => {}),
	onNodeTypesChanged: vi.fn((_listener: (etag: string | null) => void) => {}),
}));

vi.mock('@/app/workers/isDataWorkerEnabled', () => ({
	isDataWorkerEnabled: () => dataWorker.enabled,
}));

// The real module spawns the SharedWorker and dedicated worker on import.
vi.mock('@/app/workers', () => {
	dataWorker.moduleLoaded();
	return { initialize: dataWorker.initialize, onNodeTypesChanged: dataWorker.onNodeTypesChanged };
});

vi.mock('@n8n/stores/users.store', () => ({
	useUsersStore: vi.fn().mockReturnValue({
		initialize: vi.fn(),
		registerLoginHook: vi.fn(),
		registerLogoutHook: vi.fn(),
		setPermissionsResolvers: vi.fn(),
		setUserQuota: vi.fn(),
	}),
}));

describe('Init', () => {
	let settingsStore: ReturnType<typeof mockedStore<typeof useSettingsStore>>;
	let cloudPlanStore: ReturnType<typeof mockedStore<typeof useCloudPlanStore>>;
	let sourceControlStore: ReturnType<typeof mockedStore<typeof useSourceControlStore>>;
	let usersStore: ReturnType<typeof mockedStore<typeof useUsersStore>>;
	let nodeTypesStore: ReturnType<typeof mockedStore<typeof useNodeTypesStore>>;
	let credentialsStore: ReturnType<typeof mockedStore<typeof useCredentialsStore>>;
	let versionsStore: ReturnType<typeof mockedStore<typeof useVersionsStore>>;
	let ssoStore: ReturnType<typeof mockedStore<typeof useSSOStore>>;
	let rootStore: ReturnType<typeof mockedStore<typeof useRootStore>>;
	let bannersStore: ReturnType<typeof mockedStore<typeof useBannersStore>>;

	beforeEach(() => {
		setActivePinia(
			createTestingPinia({
				initialState: {
					[STORES.SETTINGS]: merge({}, SETTINGS_STORE_DEFAULT_STATE),
				},
			}),
		);

		settingsStore = mockedStore(useSettingsStore);
		cloudPlanStore = mockedStore(useCloudPlanStore);
		sourceControlStore = mockedStore(useSourceControlStore);
		nodeTypesStore = mockedStore(useNodeTypesStore);
		credentialsStore = mockedStore(useCredentialsStore);
		usersStore = mockedStore(useUsersStore);
		versionsStore = mockedStore(useVersionsStore);
		versionsStore = mockedStore(useVersionsStore);
		ssoStore = mockedStore(useSSOStore);
		rootStore = mockedStore(useRootStore);
		bannersStore = mockedStore(useBannersStore);
	});

	describe('initializeCore()', () => {
		beforeEach(() => {
			state.initialized = false;
		});

		afterEach(() => {
			vi.clearAllMocks();
		});

		it('should initialize core features only once', async () => {
			const settingsStoreSpy = vi.spyOn(settingsStore, 'initialize');

			await initializeCore();

			expect(settingsStoreSpy).toHaveBeenCalled();
			await initializeCore();

			expect(settingsStoreSpy).toHaveBeenCalledTimes(1);
		});

		it('should register the toast notifier before anything can toast', async () => {
			const settingsStoreSpy = vi.spyOn(settingsStore, 'initialize');

			await initializeCore();

			expect(registerToastNotifier).toHaveBeenCalledTimes(1);

			// Ordering, not just presence: the startup-error toast below fires when
			// settings init rejects, and the notifier resolves per call, so a
			// registration moved after this point would silently drop that toast.
			expect(vi.mocked(registerToastNotifier).mock.invocationCallOrder[0]).toBeLessThan(
				settingsStoreSpy.mock.invocationCallOrder[0],
			);
		});

		it('should throw an error if settings initialization fails', async () => {
			const error = new Error('Settings initialization failed');

			vi.spyOn(settingsStore, 'initialize').mockImplementation(() => {
				throw error;
			});

			await initializeCore();

			expect(showToast).toHaveBeenCalledWith(
				expect.objectContaining({
					title: 'Error connecting to n8n',
					type: 'error',
				}),
			);
		});

		it('should show the startup error toast when the login hook cannot load the full settings', async () => {
			const error = new Error('Settings request failed');
			settingsStore.getSettings.mockRejectedValue(error);
			let hookResult: Promise<void> | undefined;
			usersStore.registerLoginHook.mockImplementation((hook) => {
				const result = Promise.resolve(hook(mock<CurrentUserResponse>({ id: 'userId' })));
				result.catch(() => {});
				hookResult = result;
			});

			await initializeCore();

			await expect(hookResult).rejects.toBe(error);
			expect(showToast).toHaveBeenCalledTimes(1);
			expect(showToast).toHaveBeenCalledWith(
				expect.objectContaining({
					title: 'Error connecting to n8n',
					type: 'error',
					duration: 0,
				}),
			);
		});

		it('should initialize authentication hooks', async () => {
			const registerLoginHookSpy = vi.spyOn(usersStore, 'registerLoginHook');
			const registerLogoutHookSpy = vi.spyOn(usersStore, 'registerLogoutHook');

			await initializeCore();

			expect(registerLoginHookSpy).toHaveBeenCalled();
			expect(registerLogoutHookSpy).toHaveBeenCalled();
		});

		it('should correctly identify the user for telemetry', async () => {
			const telemetryIdentifySpy = vi.spyOn(telemetry, 'identify');
			usersStore.registerLoginHook.mockImplementation(async (hook) => {
				await hook(mock<CurrentUserResponse>({ id: 'userId', role: 'global:member' }));
			});
			rootStore.instanceId = 'testInstanceId';
			rootStore.versionCli = '1.102.0';

			await initializeCore();

			expect(telemetryIdentifySpy).toHaveBeenCalledWith({
				instanceId: 'testInstanceId',
				userId: 'userId',
				versionCli: '1.102.0',
				userRole: 'global:member',
			});
		});

		// Preview mode shows run data to a visitor who is not logged in.
		it('should register module display modes when no user is logged in', async () => {
			usersStore.currentUser = null;

			await initializeCore();

			expect(moduleInitializer.registerModuleRunDataDisplayModes).toHaveBeenCalledTimes(1);
		});

		describe('locale', () => {
			const fetchMock = vi.fn<typeof fetch>();

			beforeEach(() => {
				fetchMock.mockImplementation(async () => new Response('{}'));
				vi.stubGlobal('fetch', fetchMock);
				settingsStore.settings.availableLocales = [
					{ code: 'en' },
					{ code: 'de', uiCatalogUrl: 'locales/de.6fa8ce5ab2f85192.json' },
					{ code: 'fr', uiCatalogUrl: 'locales/fr.0e5bd3f1d1a8c2b4.json' },
				];
				usersStore.registerLoginHook.mockReset();
				usersStore.currentUser = null;
			});

			afterEach(() => {
				vi.unstubAllGlobals();
				fetchMock.mockReset();
				// The i18n instance is shared, so the locale would stay for the later tests.
				setLanguage('en');
				usersStore.currentUser = null;
			});

			const requestedUrls = () => fetchMock.mock.calls.map(([url]) => String(url));

			it.each([
				['de', 1],
				['en', 0],
			])(
				'should request the UI catalog of the default locale "%s" %i time(s)',
				async (defaultLocale, requestCount) => {
					rootStore.defaultLocale = defaultLocale;

					await initializeCore();

					expect(fetchMock).toHaveBeenCalledTimes(requestCount);
				},
			);

			it('should request only the UI catalog of the language of the signed-in user', async () => {
				rootStore.defaultLocale = 'de';
				usersStore.currentUser = mock<IUser>({ settings: { locale: 'fr' } });

				await initializeCore();

				expect(requestedUrls()).toEqual([expect.stringContaining('/locales/fr.')]);
			});

			it('should not show the language of a user who signed out while the settings loaded', async () => {
				rootStore.defaultLocale = 'en';
				await initializeCore();
				const [loginHook] = usersStore.registerLoginHook.mock.calls[0];

				await loginHook(mock<CurrentUserResponse>({ id: 'userId', settings: { locale: 'de' } }));

				expect(i18n.locale).toBe('en');
			});

			it('should show the language of the user after sign-in', async () => {
				rootStore.defaultLocale = 'en';
				await initializeCore();
				const [loginHook] = usersStore.registerLoginHook.mock.calls[0];

				const settings = { locale: 'de' };
				usersStore.currentUser = mock<IUser>({ id: 'userId', settings });
				await loginHook(mock<CurrentUserResponse>({ id: 'userId', settings }));

				expect(i18n.locale).toBe('de');
			});
		});

		it('should start the expression engine from the settings payload', async () => {
			await initializeCore();

			expect(initializeExpressionEngine).toHaveBeenCalledWith('legacy');
		});

		it('should not wait for the expression engine when no user is signed in', async () => {
			usersStore.currentUser = null;
			vi.mocked(initializeExpressionEngine).mockImplementationOnce(
				async () => await new Promise<void>(() => {}),
			);

			await initializeCore();

			expect(state.initialized).toBe(true);
		});

		it('should wait for the expression engine in preview mode', async () => {
			usersStore.currentUser = null;
			settingsStore.isPreviewMode = true;
			let finishEngineStart: () => void = () => {};
			vi.mocked(initializeExpressionEngine).mockImplementationOnce(
				async () =>
					await new Promise<void>((resolve) => {
						finishEngineStart = resolve;
					}),
			);

			const core = initializeCore();
			await new Promise((resolve) => setTimeout(resolve));
			expect(state.initialized).toBe(false);

			finishEngineStart();
			await core;
			settingsStore.isPreviewMode = false;

			expect(state.initialized).toBe(true);
		});

		it('should load the user while the expression engine starts, and wait for the engine', async () => {
			usersStore.currentUser = mock<IUser>({ id: '123' });
			let finishEngineStart: () => void = () => {};
			vi.mocked(initializeExpressionEngine).mockImplementationOnce(
				async () =>
					await new Promise<void>((resolve) => {
						finishEngineStart = resolve;
					}),
			);

			const core = initializeCore();
			await vi.waitFor(() => expect(usersStore.initialize).toHaveBeenCalled());
			expect(state.initialized).toBe(false);

			finishEngineStart();
			await core;

			expect(state.initialized).toBe(true);
		});

		// A boot that could not read the settings leaves the legacy evaluator in
		// place, and the login hook is the next point where the choice is known.
		it('should start the expression engine in the login hook with authenticated settings', async () => {
			settingsStore.getSettings.mockImplementation(async () => {
				settingsStore.settings.expressionEngine = 'quickjs';
			});
			usersStore.registerLoginHook.mockImplementation(async (hook) => {
				await hook(mock<CurrentUserResponse>({ id: 'userId' }));
			});

			await initializeCore();

			expect(initializeExpressionEngine).toHaveBeenCalledTimes(2);
			expect(initializeExpressionEngine).toHaveBeenLastCalledWith('quickjs');
		});

		it('resets the Inbox on logout before another user can sign in', async () => {
			const inboxStore = mockedStore(useInboxStore);
			await initializeCore();
			inboxStore.reset.mockClear();
			const logout = usersStore.registerLogoutHook.mock.calls[0][0];

			await logout();

			expect(inboxStore.reset).toHaveBeenCalledOnce();
		});

		it('should stop the expression shadow run on logout', async () => {
			usersStore.registerLogoutHook.mockImplementation((hook) => {
				void hook();
			});

			await initializeCore();

			expect(stopQuickJsExpressionShadow).toHaveBeenCalledTimes(1);
		});

		// The shadow run reads its flag, which only exists once PostHog has the user's flags.
		it('should start the expression shadow run in the login hook after PostHog', async () => {
			const postHogInit = vi.spyOn(mockedStore(usePostHog), 'init');
			usersStore.registerLoginHook.mockImplementation(async (hook) => {
				await hook(mock<CurrentUserResponse>({ id: 'userId' }));
			});

			await initializeCore();

			expect(initializeQuickJsExpressionShadow).toHaveBeenCalledTimes(1);
			expect(postHogInit.mock.invocationCallOrder[0]).toBeLessThan(
				vi.mocked(initializeQuickJsExpressionShadow).mock.invocationCallOrder[0],
			);
		});

		it('should preload the expression shadow engine in the login hook before the settings request', async () => {
			const featureFlags = { '126_quickjs_expression_shadow': true };
			usersStore.registerLoginHook.mockImplementation(async (hook) => {
				await hook(mock<CurrentUserResponse>({ id: 'userId', featureFlags }));
			});

			await initializeCore();

			expect(preloadQuickJsExpressionShadow).toHaveBeenCalledWith(featureFlags);
			expect(vi.mocked(preloadQuickJsExpressionShadow).mock.invocationCallOrder[0]).toBeLessThan(
				settingsStore.getSettings.mock.invocationCallOrder[0],
			);
		});

		it('should re-initialize ssoStore in login hook with authenticated settings', async () => {
			const saml = { loginEnabled: false, loginLabel: '' };
			const ldap = { loginEnabled: false, loginLabel: '' };
			const oidc = {
				loginEnabled: false,
				loginUrl: 'http://localhost:5678/rest/sso/oidc/login',
				callbackUrl: 'http://localhost:5678/rest/sso/oidc/callback',
			};

			settingsStore.userManagement.authenticationMethod = AuthenticationMethod.Oidc;
			settingsStore.settings.sso = { managedByEnv: false, saml, ldap, oidc };
			settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Oidc] = true;

			usersStore.registerLoginHook.mockImplementation(async (hook) => {
				await hook(mock<CurrentUserResponse>({ id: 'userId' }));
			});

			await initializeCore();

			// ssoStore.initialize should be called twice:
			// once during initializeCore and once during the login hook
			expect(ssoStore.initialize).toHaveBeenCalledTimes(2);
			expect(ssoStore.initialize).toHaveBeenLastCalledWith({
				authenticationMethod: AuthenticationMethod.Oidc,
				managedByEnv: false,
				config: { managedByEnv: false, saml, ldap, oidc },
				features: {
					saml: false,
					ldap: false,
					oidc: true,
				},
			});
		});

		it('should initialize ssoStore with settings SSO configuration', async () => {
			const saml = { loginEnabled: true, loginLabel: '' };
			const ldap = { loginEnabled: false, loginLabel: '' };
			const oidc = { loginEnabled: false, loginUrl: '', callbackUrl: '' };

			settingsStore.userManagement.authenticationMethod = AuthenticationMethod.Saml;
			settingsStore.settings.sso = { managedByEnv: false, saml, ldap, oidc };
			settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Saml] = true;

			await initializeCore();

			expect(ssoStore.initialize).toHaveBeenCalledWith({
				authenticationMethod: AuthenticationMethod.Saml,
				managedByEnv: false,
				config: { managedByEnv: false, saml, ldap, oidc },
				features: {
					saml: true,
					ldap: false,
					oidc: false,
				},
			});
		});

		it('should still call getModuleSettings if postHogStore.init throws', async () => {
			const postHogStore = mockedStore(usePostHog);
			vi.spyOn(postHogStore, 'init').mockImplementation(() => {
				throw new Error('PostHog init failed');
			});

			usersStore.registerLoginHook.mockImplementation(async (hook) => {
				await hook(mock<CurrentUserResponse>({ id: 'userId', role: 'global:member' }));
			});

			await initializeCore();

			expect(settingsStore.getModuleSettings).toHaveBeenCalled();
		});
	});

	describe('initializeAuthenticatedFeatures()', () => {
		beforeEach(() => {
			settingsStore.isCloudDeployment = true;
			settingsStore.isTemplatesEnabled = true;
			sourceControlStore.isEnterpriseSourceControlEnabled = true;
			rootStore.defaultLocale = 'es';
			credentialsStore.fetchAllCredentials.mockResolvedValue([]);
			credentialsStore.fetchCredentialTypes.mockResolvedValue();
		});

		afterEach(() => {
			vi.clearAllMocks();
		});

		it('should not init authenticated features if user is not logged in', async () => {
			const cloudStoreSpy = vi.spyOn(cloudPlanStore, 'initialize');
			const sourceControlSpy = vi.spyOn(sourceControlStore, 'getPreferences');
			const nodeTranslationSpy = vi.spyOn(nodeTypesStore, 'getNodeTranslationHeaders');
			const versionsSpy = vi.spyOn(versionsStore, 'checkForNewVersions');
			usersStore.currentUser = null;

			await initializeAuthenticatedFeatures(false);
			expect(cloudStoreSpy).not.toHaveBeenCalled();
			expect(sourceControlSpy).not.toHaveBeenCalled();
			expect(nodeTranslationSpy).not.toHaveBeenCalled();
			expect(versionsSpy).not.toHaveBeenCalled();
			expect(nodeTypesStore.loadNodeTypesIfNotLoaded).not.toHaveBeenCalled();
			expect(credentialsStore.fetchAllCredentials).not.toHaveBeenCalled();
			expect(credentialsStore.fetchCredentialTypes).not.toHaveBeenCalled();
		});

		it('starts to load node types but does not wait for them', async () => {
			settingsStore.isCloudDeployment = false;
			usersStore.currentUser = mock<IUser>({ id: '123', globalScopes: ['user:list'] });
			// A request that never settles: init must still finish.
			nodeTypesStore.loadNodeTypesIfNotLoaded.mockReturnValueOnce(new Promise(() => {}));

			await initializeAuthenticatedFeatures(false);

			expect(nodeTypesStore.loadNodeTypesIfNotLoaded).toHaveBeenCalledTimes(1);
		});

		describe('data worker', () => {
			// The connection is once per page, so each test loads a new copy of the init module.
			async function loadInit() {
				vi.resetModules();
				return (await import('@/app/init')).initializeAuthenticatedFeatures;
			}

			beforeEach(() => {
				settingsStore.isCloudDeployment = false;
				usersStore.currentUser = mock<IUser>({ id: '123', globalScopes: ['user:list'] });
				dataWorker.enabled = true;
				dataWorker.initialize.mockReset().mockResolvedValue(undefined);
				Object.assign(rootStore, {
					versionCli: '2.0.0',
					baseUrl: '/',
					restUrl: '/rest',
				});
			});

			afterEach(() => {
				dataWorker.enabled = false;
			});

			it('connects the data worker with its context, then passes change notices to the store', async () => {
				const initialize = await loadInit();

				await initialize(false);
				await flushPromises();

				expect(dataWorker.initialize).toHaveBeenCalledWith({
					version: '2.0.0',
					locale: 'es',
					baseUrl: '/',
					restUrl: '/rest',
					browserId: expect.any(String),
				});
				const listener = dataWorker.onNodeTypesChanged.mock.calls[0][0];
				listener('"e2"');
				expect(nodeTypesStore.onDataWorkerNodeTypesChanged).toHaveBeenCalledWith('"e2"');
			});

			it('sends the new browser ID on each login, and listens for changes once per page', async () => {
				vi.spyOn(console, 'error').mockImplementation(() => {});
				dataWorker.initialize.mockRejectedValueOnce(new Error('no database'));
				const initialize = await loadInit();

				await initialize(false);
				await flushPromises();
				expect(console.error).toHaveBeenCalledWith(
					'Failed to connect the data worker',
					new Error('no database'),
				);
				expect(dataWorker.onNodeTypesChanged).not.toHaveBeenCalled();

				await initialize(false);
				await flushPromises();
				// Logout removes the browser ID, so the next login gets a new one.
				localStorage.removeItem(BROWSER_ID_STORAGE_KEY);
				await initialize(false);
				await flushPromises();

				expect(dataWorker.initialize).toHaveBeenCalledTimes(3);
				const [, second, third] = dataWorker.initialize.mock.calls.map(
					([context]) => (context as { browserId: string }).browserId,
				);
				expect(third).not.toBe(second);
				expect(dataWorker.onNodeTypesChanged).toHaveBeenCalledTimes(1);
			});

			it('does not load the data worker when the flag is off', async () => {
				dataWorker.enabled = false;
				dataWorker.moduleLoaded.mockClear();
				const initialize = await loadInit();

				await initialize(false);
				await flushPromises();

				expect(dataWorker.moduleLoaded).not.toHaveBeenCalled();
				expect(dataWorker.initialize).not.toHaveBeenCalled();
			});

			it.each([
				[true, 1],
				[false, 0],
			])(
				'connects the data worker in core init when preview mode is %s',
				async (isPreviewMode, connections) => {
					usersStore.currentUser = null;
					settingsStore.isPreviewMode = isPreviewMode;
					vi.resetModules();
					const { initializeCore } = await import('@/app/init');

					await initializeCore();
					await flushPromises();
					settingsStore.isPreviewMode = false;

					expect(dataWorker.initialize).toHaveBeenCalledTimes(connections);
				},
			);
		});

		it('starts to load credential types but does not wait for them', async () => {
			settingsStore.isCloudDeployment = false;
			usersStore.currentUser = mock<IUser>({ id: '123', globalScopes: ['user:list'] });
			// A request that never settles: init must still finish.
			credentialsStore.fetchCredentialTypes.mockReturnValueOnce(new Promise(() => {}));

			await initializeAuthenticatedFeatures(false);

			expect(credentialsStore.fetchCredentialTypes).toHaveBeenCalledTimes(1);
			expect(credentialsStore.fetchCredentialTypes).toHaveBeenCalledWith(false);
		});

		it('loads credentials without waiting for them', async () => {
			settingsStore.isCloudDeployment = false;
			usersStore.currentUser = mock<IUser>({ id: '123', globalScopes: ['user:list'] });
			// A request that never settles: init must still finish.
			credentialsStore.fetchAllCredentials.mockReturnValueOnce(new Promise(() => {}));

			await initializeAuthenticatedFeatures(false);

			expect(credentialsStore.fetchAllCredentials).toHaveBeenCalledTimes(1);
		});

		it('logs type and credential loading failures without failing init', async () => {
			settingsStore.isCloudDeployment = false;
			usersStore.currentUser = mock<IUser>({ id: '123', globalScopes: ['user:list'] });
			const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
			const nodeTypesError = new Error('node types');
			const credentialTypesError = new Error('credential types');
			const credentialsError = new Error('credentials');
			nodeTypesStore.loadNodeTypesIfNotLoaded.mockRejectedValueOnce(nodeTypesError);
			credentialsStore.fetchCredentialTypes.mockRejectedValueOnce(credentialTypesError);
			credentialsStore.fetchAllCredentials.mockRejectedValueOnce(credentialsError);

			await expect(initializeAuthenticatedFeatures(false)).resolves.toBeUndefined();
			await flushPromises();

			expect(consoleErrorSpy).toHaveBeenCalledWith(expect.any(String), nodeTypesError);
			expect(consoleErrorSpy).toHaveBeenCalledWith(expect.any(String), credentialTypesError);
			expect(consoleErrorSpy).toHaveBeenCalledWith(expect.any(String), credentialsError);
		});

		it('fetches credentials and credential types only once across repeated calls', async () => {
			settingsStore.isCloudDeployment = false;
			usersStore.currentUser = mock<IUser>({ id: '123', globalScopes: ['user:list'] });

			await initializeAuthenticatedFeatures(false);
			await initializeAuthenticatedFeatures();

			expect(credentialsStore.fetchAllCredentials).toHaveBeenCalledTimes(1);
			expect(credentialsStore.fetchCredentialTypes).toHaveBeenCalledTimes(1);
		});

		it('should init authenticated features only once if user is logged in', async () => {
			const cloudStoreSpy = vi.spyOn(cloudPlanStore, 'initialize').mockResolvedValue();
			const sourceControlSpy = vi.spyOn(sourceControlStore, 'getPreferences');
			const nodeTranslationSpy = vi.spyOn(nodeTypesStore, 'getNodeTranslationHeaders');
			const versionsSpy = vi.spyOn(versionsStore, 'checkForNewVersions');
			usersStore.currentUser = mock<IUser>({ id: '123', globalScopes: ['user:list'] });

			await initializeAuthenticatedFeatures(false);

			expect(cloudStoreSpy).toHaveBeenCalled();
			expect(sourceControlSpy).toHaveBeenCalled();
			expect(nodeTranslationSpy).toHaveBeenCalled();
			expect(versionsSpy).toHaveBeenCalled();
			expect(usersStore.setUserQuota).toHaveBeenCalled();

			await initializeAuthenticatedFeatures();

			expect(cloudStoreSpy).toHaveBeenCalledTimes(1);
		});

		it('re-initializes authenticated features for the next login after the registered logout hook runs', async () => {
			// Force registerAuthenticationHooks() (only runs once) to run again.
			state.initialized = false;
			const registerLogoutHookSpy = vi.spyOn(usersStore, 'registerLogoutHook');
			await initializeCore();
			const registeredLogoutHook = registerLogoutHookSpy.mock.calls[0][0];

			const cloudStoreSpy = vi.spyOn(cloudPlanStore, 'initialize').mockResolvedValue();
			usersStore.currentUser = mock<IUser>({ id: '123', globalScopes: ['user:list'] });

			await initializeAuthenticatedFeatures(false);
			expect(cloudStoreSpy).toHaveBeenCalledTimes(1);

			// Simulates a session-expiry logout resetting the module-level flag.
			await registeredLogoutHook();

			await initializeAuthenticatedFeatures();
			expect(cloudStoreSpy).toHaveBeenCalledTimes(2);
		});

		it('re-runs module registration on the next login, without a duplicate-registration warning', async () => {
			// Force registerAuthenticationHooks() (only runs once) to run again.
			state.initialized = false;
			const registerLogoutHookSpy = vi.spyOn(usersStore, 'registerLogoutHook');
			await initializeCore();
			const registeredLogoutHook = registerLogoutHookSpy.mock.calls[0][0];

			vi.spyOn(cloudPlanStore, 'initialize').mockResolvedValue();
			usersStore.currentUser = mock<IUser>({ id: '123', globalScopes: ['user:list'] });
			const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

			await initializeAuthenticatedFeatures(false);
			await registeredLogoutHook();
			await initializeAuthenticatedFeatures();

			for (const register of moduleRegistrations) {
				expect(register).toHaveBeenCalledTimes(2);
			}
			// Matched on the shared registry wording, so unrelated Vue warnings in
			// this graph do not decide the result.
			expect(consoleSpy).not.toHaveBeenCalledWith(expect.stringContaining('is already registered'));

			consoleSpy.mockRestore();
		});

		it('should handle cloud plan initialization error', async () => {
			const cloudStoreSpy = vi
				.spyOn(cloudPlanStore, 'initialize')
				.mockRejectedValue(new AxiosError('Something went wrong', '404'));
			const sourceControlSpy = vi.spyOn(sourceControlStore, 'getPreferences');
			const nodeTranslationSpy = vi.spyOn(nodeTypesStore, 'getNodeTranslationHeaders');
			const versionsSpy = vi.spyOn(versionsStore, 'checkForNewVersions');
			usersStore.currentUser = mock<IUser>({ id: '123', globalScopes: ['user:list'] });

			await initializeAuthenticatedFeatures(false);

			expect(cloudStoreSpy).toHaveBeenCalled();
			expect(sourceControlSpy).toHaveBeenCalled();
			expect(nodeTranslationSpy).toHaveBeenCalled();
			expect(versionsSpy).toHaveBeenCalled();
		});

		it('should initialize even if cloud requests get stuck', async () => {
			const cloudStoreSpy = vi.spyOn(cloudPlanStore, 'initialize').mockImplementation(async () => {
				await new Promise((resolve) => setTimeout(resolve, 10000));
			});
			const sourceControlSpy = vi.spyOn(sourceControlStore, 'getPreferences');
			const nodeTranslationSpy = vi.spyOn(nodeTypesStore, 'getNodeTranslationHeaders');
			const versionsSpy = vi.spyOn(versionsStore, 'checkForNewVersions');
			usersStore.currentUser = mock<IUser>({ id: '123', globalScopes: ['user:list'] });

			await initializeAuthenticatedFeatures(false);

			expect(cloudStoreSpy).toHaveBeenCalled();
			expect(sourceControlSpy).toHaveBeenCalled();
			expect(nodeTranslationSpy).toHaveBeenCalled();
			expect(versionsSpy).toHaveBeenCalled();
		}, 5000);

		it('should handle source control initialization error', async () => {
			vi.spyOn(cloudPlanStore, 'initialize').mockResolvedValue();
			usersStore.currentUser = mock<IUser>({ id: '123', globalScopes: ['user:list'] });
			vi.spyOn(sourceControlStore, 'getPreferences').mockRejectedValueOnce(
				new AxiosError('Something went wrong', '404'),
			);
			const consoleSpy = vi.spyOn(window.console, 'error');
			await initializeAuthenticatedFeatures(false);
			expect(showMessage).toHaveBeenCalled();
			expect(consoleSpy).toHaveBeenCalledWith(
				'Failed to initialize source control store',
				expect.anything(),
			);
		});

		it('loads source control preferences together with projects and roles', async () => {
			settingsStore.isCloudDeployment = false;
			usersStore.currentUser = mock<IUser>({ id: '123', globalScopes: ['user:list'] });
			const projectsStore = mockedStore(useProjectsStore);
			const rolesStore = mockedStore(useRolesStore);
			const { promise, resolve } = Promise.withResolvers<void>();
			sourceControlStore.getPreferences.mockReturnValueOnce(promise);
			let initialized = false;
			const initializing = initializeAuthenticatedFeatures(false).then(() => {
				initialized = true;
			});

			await flushPromises();
			expect(sourceControlStore.getPreferences).toHaveBeenCalledTimes(1);
			expect(projectsStore.getMyProjects).toHaveBeenCalledTimes(1);
			expect(projectsStore.getPersonalProject).toHaveBeenCalledTimes(1);
			expect(projectsStore.getProjectsCount).toHaveBeenCalledTimes(1);
			expect(rolesStore.fetchRoles).toHaveBeenCalledTimes(1);
			// Pages still render with the preferences in place, for example a read-only branch.
			expect(projectsStore.refreshCurrentProject).not.toHaveBeenCalled();
			expect(initialized).toBe(false);

			resolve();
			await initializing;
			expect(projectsStore.refreshCurrentProject).toHaveBeenCalledTimes(1);
			expect(initialized).toBe(true);
		});

		it('shows a toast and finishes init when the source control preferences request fails', async () => {
			settingsStore.isCloudDeployment = false;
			usersStore.currentUser = mock<IUser>({ id: '123', globalScopes: ['user:list'] });
			const projectsStore = mockedStore(useProjectsStore);
			const rolesStore = mockedStore(useRolesStore);
			const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
			const error = new AxiosError('Something went wrong', '500');
			const { promise, reject } = Promise.withResolvers<void>();
			sourceControlStore.getPreferences.mockReturnValueOnce(promise);
			const initializing = initializeAuthenticatedFeatures(false);

			await flushPromises();
			reject(error);

			await expect(initializing).resolves.toBeUndefined();
			expect(showMessage).toHaveBeenCalledTimes(1);
			expect(showMessage).toHaveBeenCalledWith(
				expect.objectContaining({
					title: 'Source control failed to connect',
					type: 'error',
					duration: 0,
				}),
			);
			expect(consoleErrorSpy).toHaveBeenCalledWith(
				'Failed to initialize source control store',
				error,
			);
			expect(projectsStore.getMyProjects).toHaveBeenCalledTimes(1);
			expect(rolesStore.fetchRoles).toHaveBeenCalledTimes(1);
			expect(projectsStore.refreshCurrentProject).toHaveBeenCalledTimes(1);
			expect(nodeTypesStore.loadNodeTypesIfNotLoaded).toHaveBeenCalledTimes(1);
		});

		it('requests source control preferences when the node translation headers request fails', async () => {
			settingsStore.isCloudDeployment = false;
			usersStore.currentUser = mock<IUser>({ id: '123', globalScopes: ['user:list'] });
			const error = new Error('translation headers');
			nodeTypesStore.getNodeTranslationHeaders.mockRejectedValueOnce(error);

			await expect(initializeAuthenticatedFeatures(false)).rejects.toBe(error);

			expect(sourceControlStore.getPreferences).toHaveBeenCalledTimes(1);
		});

		it('does not request source control preferences when source control is not enabled', async () => {
			settingsStore.isCloudDeployment = false;
			sourceControlStore.isEnterpriseSourceControlEnabled = false;
			usersStore.currentUser = mock<IUser>({ id: '123', globalScopes: ['user:list'] });
			const projectsStore = mockedStore(useProjectsStore);

			await initializeAuthenticatedFeatures(false);

			expect(sourceControlStore.getPreferences).not.toHaveBeenCalled();
			expect(showMessage).not.toHaveBeenCalled();
			expect(projectsStore.refreshCurrentProject).toHaveBeenCalledTimes(1);
		});

		it('should push banners based on settings', async () => {
			settingsStore.isEnterpriseFeatureEnabled.showNonProdBanner = true;
			settingsStore.settings.banners = { dismissed: [] };
			settingsStore.settings.versionCli = '1.2.3';
			settingsStore.isCloudDeployment = false;
			usersStore.currentUser = mock<IUser>({ id: '123', globalScopes: ['user:list'] });

			const pushBannerSpy = vi.spyOn(bannersStore, 'pushBannerToStack');

			await initializeAuthenticatedFeatures(false);

			expect(pushBannerSpy).toHaveBeenCalledWith('NON_PRODUCTION_LICENSE');
			expect(pushBannerSpy).toHaveBeenCalledWith('V1');
		});

		describe('cloudPlanStore', () => {
			it('should initialize cloudPlanStore correctly', async () => {
				settingsStore.settings.deployment.type = 'cloud';
				usersStore.usersById = { '123': { id: '123', email: '' } as IUser };
				usersStore.currentUserId = '123';

				const cloudStoreSpy = vi.spyOn(cloudPlanStore, 'initialize').mockResolvedValueOnce();

				await initializeAuthenticatedFeatures(false);

				expect(cloudStoreSpy).toHaveBeenCalled();
			});

			it('should push TRIAL_OVER banner if trial is expired', async () => {
				settingsStore.settings.deployment.type = 'cloud';
				usersStore.usersById = { '123': { id: '123', email: '' } as IUser };
				usersStore.currentUserId = '123';

				cloudPlanStore.userIsTrialing = true;
				cloudPlanStore.trialExpired = true;
				cloudPlanStore.shouldShowBanner = true;

				const cloudStoreSpy = vi.spyOn(cloudPlanStore, 'initialize').mockResolvedValueOnce();

				await initializeAuthenticatedFeatures(false);

				expect(cloudStoreSpy).toHaveBeenCalled();
				expect(bannersStore.pushBannerToStack).toHaveBeenCalledWith('TRIAL_OVER');
			});

			it('should push TRIAL banner if trial is active and does not have feature flag set', async () => {
				settingsStore.settings.deployment.type = 'cloud';
				usersStore.usersById = { '123': { id: '123', email: '' } as IUser };
				usersStore.currentUserId = '123';

				cloudPlanStore.userIsTrialing = true;
				cloudPlanStore.trialExpired = false;
				cloudPlanStore.shouldShowBanner = true;

				const cloudStoreSpy = vi.spyOn(cloudPlanStore, 'initialize').mockResolvedValueOnce();

				await initializeAuthenticatedFeatures(false);

				expect(cloudStoreSpy).toHaveBeenCalled();
				expect(bannersStore.pushBannerToStack).toHaveBeenCalledWith('TRIAL');
			});

			it('should push EMAIL_CONFIRMATION banner if user cloud info is not confirmed', async () => {
				settingsStore.settings.deployment.type = 'cloud';
				usersStore.usersById = { '123': { id: '123', email: '' } as IUser };
				usersStore.currentUserId = '123';

				cloudPlanStore.userIsTrialing = false;
				cloudPlanStore.currentUserCloudInfo = { confirmed: false } as Cloud.UserAccount;

				const cloudStoreSpy = vi.spyOn(cloudPlanStore, 'initialize').mockResolvedValueOnce();

				await initializeAuthenticatedFeatures(false);

				expect(cloudStoreSpy).toHaveBeenCalled();
				expect(bannersStore.pushBannerToStack).toHaveBeenCalledWith('EMAIL_CONFIRMATION');
			});

			it('should not push EMAIL_CONFIRMATION banner if user cloud account does not exist', async () => {
				settingsStore.settings.deployment.type = 'cloud';
				usersStore.usersById = { '123': { id: '123', email: '' } as IUser };
				usersStore.currentUserId = '123';

				cloudPlanStore.userIsTrialing = false;
				cloudPlanStore.currentUserCloudInfo = null;

				const cloudStoreSpy = vi.spyOn(cloudPlanStore, 'initialize').mockResolvedValueOnce();

				await initializeAuthenticatedFeatures(false);

				expect(cloudStoreSpy).toHaveBeenCalled();
				expect(bannersStore.pushBannerToStack).not.toHaveBeenCalledWith('EMAIL_CONFIRMATION');
			});
		});
	});
});
