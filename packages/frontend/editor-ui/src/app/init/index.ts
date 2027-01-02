import '@/app/polyfills';
import SourceControlInitializationErrorMessage from '@/features/integrations/sourceControl.ee/components/SourceControlInitializationErrorMessage.vue';
import { useExternalHooks } from '@/app/composables/useExternalHooks';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import { registerToastNotifier } from '@/app/init/toastNotifier';
import { applyLocale } from '@/app/init/uiCatalog';
import { registerExperimentModals } from '@/app/modals.manifest';
import { EnterpriseEditionFeature } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';

import type { AuthenticationMethod } from '@n8n/api-types';
import {
	registerModuleCommands,
	registerModuleModals,
	registerModuleParameterInputs,
	registerModuleProjectTabs,
	registerModulePushHandlers,
	registerModuleResources,
	registerModuleRunDataDisplayModes,
	registerModuleSettingsPages,
} from '@/app/moduleInitializer/moduleInitializer';
import { useCloudPlanStore } from '@n8n/stores/cloudPlan.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useNpsSurveyStore } from '@/app/stores/npsSurvey.store';
import { useMicroSurveysStore } from '@/experiments/microSurveys/stores/microSurveys.store';
import { usePostHog } from '@/app/stores/posthog.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { useSSOStore } from '@/features/settings/sso/sso.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useVersionsStore } from '@n8n/stores/versions.store';
import { useBannersStore } from '@/features/shared/banners/banners.store';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { h } from 'vue';
import { useRolesStore } from '@n8n/stores/roles.store';
import { useDataTableStore } from '@/features/core/dataTable/dataTable.store';
import { useInboxStore } from '@n8n/frontend-module-inbox';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import { hasPermission } from '@/app/utils/rbac/permissions';
import { initializeExpressionEngine } from '@/app/init/expressionEngine';
import {
	initializeQuickJsExpressionShadow,
	preloadQuickJsExpressionShadow,
	stopQuickJsExpressionShadow,
} from '@/experiments/quickjsExpressionShadow/init';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { isDataWorkerEnabled } from '@/app/workers/isDataWorkerEnabled';
import { getBrowserId } from '@n8n/constants';
import { clearSelfHealingStatusCache } from '@/features/shared/selfHealing/useSelfHealingStatus';

export const state = {
	initialized: false,
};
let authenticatedFeaturesInitialized = false;
let listensToDataWorker = false;

// Sends the data worker its context on each login, since logout replaces the browser ID, or once in
// preview mode, which has no login. The node types load waits for it, and shows its error if it fails.
function initializeDataWorker() {
	if (!isDataWorkerEnabled()) return;
	connectDataWorker().catch((error: unknown) => {
		console.error('Failed to connect the data worker', error);
	});
}

async function connectDataWorker() {
	const rootStore = useRootStore();
	const worker = await import('@/app/workers');
	await worker.initialize({
		version: rootStore.versionCli,
		locale: rootStore.defaultLocale,
		baseUrl: rootStore.baseUrl,
		restUrl: rootStore.restUrl,
		browserId: getBrowserId(),
	});
	if (listensToDataWorker) return;
	listensToDataWorker = true;
	worker.onNodeTypesChanged(useNodeTypesStore().onDataWorkerNodeTypesChanged);
}

/** Shows a toast that stays open and tells the user that the editor cannot connect to n8n. */
function showStartupErrorToast() {
	const i18n = useI18n();

	useToast().showToast({
		title: i18n.baseText('startupError'),
		message: i18n.baseText('startupError.message'),
		type: 'error',
		duration: 0,
	});
}

/**
 * Replaces the settings in the store with the full settings of the signed-in user.
 * On a page with embedded settings, this is the only request for the full settings.
 * A failure shows the startup error toast, then rejects.
 */
async function loadFullSettings() {
	try {
		await useSettingsStore().getSettings();
	} catch (error) {
		showStartupErrorToast();
		throw error;
	}
}

/**
 * Initializes the core application stores and hooks
 * This is called once, when the first route is loaded.
 */
export async function initializeCore() {
	if (state.initialized) {
		return;
	}

	// Register toast notifier first, so nothing that can toast runs unregistered
	registerToastNotifier();

	const settingsStore = useSettingsStore();
	const usersStore = useUsersStore();
	const ssoStore = useSSOStore();

	registerAuthenticationHooks();

	// Before the login check: in preview mode a visitor who is not logged in sees run data.
	registerModuleRunDataDisplayModes();

	/**
	 * Initialize stores
	 */

	try {
		await settingsStore.initialize();
	} catch (error) {
		console.error('Failed to initialize settings store', error);
		showStartupErrorToast();
	}

	// Not awaited here, so the engine files download while the user and the full settings load.
	const expressionEngineStart = initializeExpressionEngine(
		settingsStore.settings.expressionEngine,
	).catch((error) => {
		console.error('Failed to initialize the expression engine', error);
	});

	ssoStore.initialize({
		authenticationMethod: settingsStore.userManagement.authenticationMethod as AuthenticationMethod,
		managedByEnv: settingsStore.settings.sso.managedByEnv,
		config: settingsStore.settings.sso,
		features: {
			saml: settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Saml],
			ldap: settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Ldap],
			oidc: settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Oidc],
		},
	});

	if (!settingsStore.isPreviewMode) {
		await usersStore.initialize();
	} else {
		initializeDataWorker();
	}

	// Awaited, so the first page does not show English text first. Without a signed-in user,
	// this is the default locale. Only canvas-only instances with a locales folder send a request.
	await applyLocale(usersStore.currentUser?.settings?.locale);

	// Expressions evaluate as soon as workflow data is displayed, so the engine must
	// be in place before such a view renders. A page without a signed-in user shows
	// no workflow data, and the login hook waits for the engine after sign-in.
	const showsWorkflowData = settingsStore.isPreviewMode || usersStore.currentUser !== null;
	if (showsWorkflowData) {
		await expressionEngineStart;
	}

	void useExternalHooks().run('app.mount');

	state.initialized = true;
}

/**
 * Initializes the features of the application that require an authenticated user
 */
export async function initializeAuthenticatedFeatures(
	initialized: boolean = authenticatedFeaturesInitialized,
	routeName?: string,
) {
	if (initialized) {
		return;
	}

	const usersStore = useUsersStore();
	if (!usersStore.currentUser) {
		return;
	}

	const i18n = useI18n();
	const toast = useToast();
	const sourceControlStore = useSourceControlStore();
	const settingsStore = useSettingsStore();
	const rootStore = useRootStore();
	const nodeTypesStore = useNodeTypesStore();
	const cloudPlanStore = useCloudPlanStore();
	cloudPlanStore.setIsInstanceOwner(() => hasPermission(['instanceOwner']));
	const projectsStore = useProjectsStore();
	const rolesStore = useRolesStore();
	const bannersStore = useBannersStore();
	const versionsStore = useVersionsStore();
	const dataTableStore = useDataTableStore();
	const favoritesStore = useFavoritesStore();
	const credentialsStore = useCredentialsStore();

	// Provide the app-side capability `users.store` no longer imports directly
	// after moving into `@n8n/stores` (RBAC check).
	usersStore.setPermissionsResolvers({
		listUsers: () => hasPermission(['rbac'], { rbac: { scope: 'user:list' } }),
	});

	if (!settingsStore.isPreviewMode) {
		usersStore.setUserQuota(settingsStore.userManagement.quota);
	}

	// Started here and awaited with the batch below, so no other startup request waits for it.
	// A failure shows a toast and does not reject the batch.
	const loadSourceControlPreferences = async () => {
		if (!sourceControlStore.isEnterpriseSourceControlEnabled) {
			return;
		}

		try {
			await sourceControlStore.getPreferences();
		} catch (e) {
			toast.showMessage({
				title: i18n.baseText('settings.sourceControl.connection.error'),
				message: h(SourceControlInitializationErrorMessage),
				type: 'error',
				duration: 0,
			});
			console.error('Failed to initialize source control store', e);
		}
	};

	const sourceControlPreferencesLoad = loadSourceControlPreferences();

	if (rootStore.defaultLocale !== 'en') {
		await nodeTypesStore.getNodeTranslationHeaders();
	}

	if (settingsStore.isEnterpriseFeatureEnabled.showNonProdBanner) {
		bannersStore.pushBannerToStack('NON_PRODUCTION_LICENSE');
	}

	if (
		settingsStore.settings.banners &&
		!settingsStore.settings.banners.dismissed.includes('V1') &&
		settingsStore.settings.versionCli.startsWith('1.')
	) {
		bannersStore.pushBannerToStack('V1');
	}

	if (settingsStore.isCloudDeployment) {
		void cloudPlanStore
			.initialize()
			.then(() => {
				if (cloudPlanStore.shouldShowBanner) {
					if (cloudPlanStore.trialExpired) {
						bannersStore.pushBannerToStack('TRIAL_OVER');
					} else {
						bannersStore.pushBannerToStack('TRIAL');
					}
				} else if (cloudPlanStore.currentUserCloudInfo?.confirmed === false) {
					bannersStore.pushBannerToStack('EMAIL_CONFIRMATION');
				}
			})
			.catch((error) => {
				console.error('Failed to initialize cloud plan store:', error);
			});
	}

	if (
		settingsStore.isDataTableFeatureEnabled &&
		hasPermission(['rbac'], { rbac: { scope: 'dataTable:list' } })
	) {
		void dataTableStore
			.fetchDataTableSize()
			.then(({ quotaStatus }) => {
				if (quotaStatus === 'error') {
					bannersStore.pushBannerToStack('DATA_TABLE_STORAGE_LIMIT_ERROR');
				} else if (quotaStatus === 'warn') {
					bannersStore.pushBannerToStack('DATA_TABLE_STORAGE_LIMIT_WARNING');
				}
			})
			.catch((error) => {
				console.error('Failed to fetch data table limits:', error);
			});
	}

	// Don't check for new versions in preview mode or demo view (ex: executions iframe)
	if (!settingsStore.isPreviewMode && routeName !== VIEWS.DEMO) {
		versionsStore.initialize(settingsStore.settings.versionNotifications);
		void versionsStore.checkForNewVersions();
	}

	initializeDataWorker();

	// Start to load the node and credential types, but do not wait for them. The pages that need
	// the types wait for the same load through the stores, so no route waits for them by default.
	void Promise.allSettled([
		nodeTypesStore.loadNodeTypesIfNotLoaded(),
		credentialsStore.fetchCredentialTypes(false),
	]).then((results) => {
		results.forEach((result) => {
			if (result.status === 'rejected') {
				console.error('Failed to initialize n8n types', result.reason);
			}
		});
	});

	await Promise.all([
		sourceControlPreferencesLoad,
		projectsStore.getMyProjects(),
		projectsStore.getPersonalProject(),
		projectsStore.getProjectsCount(),
		rolesStore.fetchRoles(),
	]);

	await projectsStore.refreshCurrentProject();

	void favoritesStore.fetchFavorites();

	// Initialize modules
	registerModuleResources();
	registerModuleProjectTabs();
	registerModuleModals();
	registerExperimentModals();
	registerModuleSettingsPages();
	registerModulePushHandlers();
	registerModuleCommands();
	registerModuleParameterInputs();

	void credentialsStore.fetchAllCredentials().catch((error) => {
		// fail silently: this is a pre-fetch, app will call this again later
		console.error('Failed to fetch credentials', error);
	});

	authenticatedFeaturesInitialized = true;
}

function registerAuthenticationHooks() {
	const rootStore = useRootStore();
	const usersStore = useUsersStore();
	const cloudPlanStore = useCloudPlanStore();
	const postHogStore = usePostHog();
	const bannersStore = useBannersStore();
	const npsSurveyStore = useNpsSurveyStore();
	const telemetry = useTelemetry();
	const RBACStore = useRBACStore();
	const settingsStore = useSettingsStore();
	const ssoStore = useSSOStore();
	const favoritesStore = useFavoritesStore();

	usersStore.registerLoginHook(async (user) => {
		// Before the settings request, so the QuickJS files download while the settings load.
		preloadQuickJsExpressionShadow(user.featureFlags);
		await loadFullSettings();
		// The current user, because a sign-out during the request makes `user` stale.
		await applyLocale(usersStore.currentUser?.settings?.locale);

		// Start the expression engine now if the boot could not read the settings.
		// Nothing evaluates an expression before login, so this is early enough.
		try {
			await initializeExpressionEngine(settingsStore.settings.expressionEngine);
		} catch (error) {
			console.error('Failed to initialize the expression engine', error);
		}

		// Re-initialize SSO store with authenticated settings.
		// Before login, public settings omit callbackUrl, leaving it empty.
		// Without this, navigating to SSO settings after login shows an empty redirect URL.
		ssoStore.initialize({
			authenticationMethod: settingsStore.userManagement
				.authenticationMethod as AuthenticationMethod,
			managedByEnv: settingsStore.settings.sso.managedByEnv,
			config: settingsStore.settings.sso,
			features: {
				saml: settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Saml],
				ldap: settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Ldap],
				oidc: settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Oidc],
			},
		});

		RBACStore.setGlobalScopes(user.globalScopes ?? []);
		telemetry.identify({
			instanceId: rootStore.instanceId,
			versionCli: rootStore.versionCli,
			userId: user.id,
			userRole: user.role,
		});
		try {
			postHogStore.init(user.featureFlags, user.featureFlagPayloads);
		} catch (e) {
			// don't let posthog failing prevent further function calls
			console.error(e);
		}
		// Not awaited: the shadow run waits for flags and loads WASM, and the editor must not wait for it.
		void initializeQuickJsExpressionShadow().catch(() => {});
		npsSurveyStore.setupNpsSurveyOnLogin(user.id, user.settings);
		await settingsStore.getModuleSettings();
		void bannersStore.loadDynamicBanners();
	});

	usersStore.registerLogoutHook(() => {
		// Before telemetry.reset(), so the last shadow report keeps its user.
		stopQuickJsExpressionShadow();
		bannersStore.clearBannerStack();
		npsSurveyStore.resetNpsSurveyOnLogOut();
		useMicroSurveysStore().reset();
		postHogStore.reset();
		cloudPlanStore.reset();
		telemetry.reset();
		RBACStore.setGlobalScopes([]);
		favoritesStore.reset();
		useInboxStore().reset();
		clearSelfHealingStatusCache();
		// So a soft-redirect re-login (no page reload) re-fetches per-user data.
		authenticatedFeaturesInitialized = false;
	});
}
