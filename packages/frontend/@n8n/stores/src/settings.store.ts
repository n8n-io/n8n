import {
	AuthenticationMethod,
	type IUserManagementSettings,
	type FrontendSettings,
	type FrontendModuleSettings,
	type WorkflowReviewsPolicy,
} from '@n8n/api-types';
import {
	AGENT_APPROVAL_MODULE,
	EMBEDDED_SETTINGS_GLOBAL,
	LEGACY_AGENT_APPROVAL_MODULE,
} from '@n8n/constants';
import { i18n } from '@n8n/i18n';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import * as aiUsageApi from '@n8n/rest-api-client/api/ai-usage';
import * as eventsApi from '@n8n/rest-api-client/api/events';
import * as moduleSettingsApi from '@n8n/rest-api-client/api/module-settings';
import * as settingsApi from '@n8n/rest-api-client/api/settings';
import { testHealthEndpoint } from '@n8n/rest-api-client/api/templates';
import Bowser from 'bowser';
import type { IDataObject, WorkflowSettings } from 'n8n-workflow';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

import { STORES } from './constants';
import { useRootStore } from './useRootStore';

/**
 * Full-page warning rendered when the instance requires a secure cookie but the
 * page is served over an insecure origin (or via Safari, which drops the cookie).
 * The copy is localized; the structural markup and inline styles stay in code
 * because this is written via `document.write` before the Vue app mounts.
 */
const buildInsecureConnectionWarning = () => `
<body style="margin-top: 20px; font-family: 'Open Sans', sans-serif; text-align: center;">
<h1 style="font-size: 40px">&#x1F6AB;</h1>
<h2>${i18n.baseText('settings.authCookie.insecureConnection.title')}</h2>
<br/>
<div style="font-size: 18px; max-width: 640px; text-align: left; margin: 10px auto">
	${i18n.baseText('settings.authCookie.insecureConnection.fixIntro')}
	<ul>
		<li>${i18n.baseText('settings.authCookie.insecureConnection.option.tls')}</li>
		<li>${i18n.baseText('settings.authCookie.insecureConnection.option.localhost', { interpolate: { localhostUrl: 'http://localhost:5678' } })}</li>
		<li>${i18n.baseText('settings.authCookie.insecureConnection.option.disableSecureCookie', { interpolate: { envVar: 'N8N_SECURE_COOKIE' } })}</li>
	</ul>
</div>
</body>`;

export const useSettingsStore = defineStore(STORES.SETTINGS, () => {
	const initialized = ref(false);
	const settings = ref<FrontendSettings>({} as FrontendSettings);
	const moduleSettings = ref<FrontendModuleSettings>({});
	const userManagement = ref<IUserManagementSettings>({
		quota: -1,
		showSetupOnFirstLoad: false,
		smtpSetup: false,
		authenticationMethod: AuthenticationMethod.Email,
		passwordMinLength: 8,
	});
	const templatesEndpointHealthy = ref(false);
	const api = ref({
		enabled: false,
		latestVersion: 0,
		path: '/',
		swaggerUi: {
			enabled: false,
		},
	});
	const mfa = ref({ enabled: false });
	const folders = ref({ enabled: false });

	const saveDataErrorExecution = ref<WorkflowSettings.SaveDataExecution>('all');
	const saveDataSuccessExecution = ref<WorkflowSettings.SaveDataExecution>('all');
	const saveManualExecutions = ref(false);
	const saveDataProgressExecution = ref(false);
	const isMFAEnforced = ref(false);

	const isDocker = computed(() => settings.value?.isDocker ?? false);

	const databaseType = computed(() => settings.value?.databaseType);

	const planName = computed(() => settings.value?.license?.planName ?? 'Community');

	const consumerId = computed(() => settings.value?.license?.consumerId);

	const binaryDataMode = computed(() => settings.value?.binaryDataMode);

	const pruning = computed(() => settings.value?.pruning);

	const security = computed(() => ({
		blockFileAccessToN8nFiles: settings.value?.security?.blockFileAccessToN8nFiles,
		secureCookie: settings.value?.authCookie?.secure,
	}));

	const isEnterpriseFeatureEnabled = computed(() => settings.value.enterprise ?? {});

	const nodeJsVersion = computed(() => settings.value.nodeJsVersion);

	const nodeEnv = computed(() => settings.value.nodeEnv);

	const concurrency = computed(() => settings.value.concurrency);

	const isConcurrencyEnabled = computed(() => concurrency.value !== -1);

	const isPublicApiEnabled = computed(() => api.value.enabled);

	const isSwaggerUIEnabled = computed(() => api.value.swaggerUi?.enabled ?? false);

	const isPreviewMode = computed(() => settings.value.previewMode);

	const isE2ETestMode = computed(() => settings.value.inE2ETests);

	const isCanvasOnly = computed(() => settings.value.canvasOnly);

	const isCrdtCollaborationEnabled = computed(
		() => (settings.value.collaboration?.crdt ?? 'off') !== 'off',
	);

	const publicApiLatestVersion = computed(() => api.value.latestVersion);

	const publicApiPath = computed(() => api.value.path);

	const isAiAssistantEnabled = computed(
		() => settings.value.aiAssistant?.enabled && settings.value.aiAssistant?.setup,
	);

	const isAiBuilderEnabled = computed(
		() => settings.value.aiBuilder?.enabled && settings.value.aiBuilder?.setup,
	);

	const isAiAssistantOrBuilderEnabled = computed(
		() => isAiAssistantEnabled.value || isAiBuilderEnabled.value,
	);

	const showSetupPage = computed(() => userManagement.value.showSetupOnFirstLoad);

	const deploymentType = computed(() => settings.value.deployment?.type || 'default');

	const isCloudDeployment = computed(() => settings.value.deployment?.type === 'cloud');

	const activeModules = computed(() => settings.value.activeModules);

	const isModuleActive = (moduleName: string) => {
		return activeModules.value?.includes(moduleName);
	};

	const isAgentsEnabled = computed(
		() => isModuleActive('agents') && moduleSettings.value.agents?.enabled !== false,
	);
	const isAppsEnabled = computed(() => isModuleActive('apps'));
	const isWorkflowReviewsEnabled = computed(
		() =>
			isModuleActive('workflow-reviews') &&
			isEnterpriseFeatureEnabled.value.workflowReviews &&
			settings.value.workflowReviews?.enabled === true,
	);
	/**
	 * Skills are on while agents, n8n Assistant or instance MCP access is on, and the agents
	 * module is active. The backend `SkillsGate` uses the same rule.
	 */
	const isSkillsEnabled = computed(
		() =>
			isModuleActive('agents') &&
			(moduleSettings.value.agents?.enabled === true ||
				moduleSettings.value['instance-ai']?.enabled === true ||
				moduleSettings.value.mcp?.mcpAccessEnabled === true),
	);

	/**
	 * Checks whether an agents-module sub-feature token (listed in
	 * `N8N_AGENTS_MODULES` on the backend) is enabled. Returns `false`
	 * unless the top-level `agents` module is active AND the token is
	 * present in the module settings' `modules` array.
	 *
	 * Known tokens: see `AGENTS_MODULE_NAMES` in `agents.config.ts`.
	 */
	const isAgentModuleActive = (name: string): boolean => {
		const modules = moduleSettings.value.agents?.modules;
		return (
			isAgentsEnabled.value &&
			(modules?.includes(name) === true ||
				(name === AGENT_APPROVAL_MODULE &&
					modules?.includes(LEGACY_AGENT_APPROVAL_MODULE) === true))
		);
	};

	const isAiCreditsEnabled = computed(
		() => settings.value.aiCredits?.enabled && settings.value.aiCredits?.setup,
	);

	const aiCreditsQuota = computed(() => settings.value.aiCredits?.credits);

	const isAiDataSharingEnabled = computed(
		() => settings.value.ai?.allowSendingParameterValues ?? true,
	);

	const isAiGatewayEnabled = computed(() => settings.value.aiGateway?.enabled ?? false);

	// Gate every service accounts entry in the UI on this value. The service accounts API needs
	// the OAuth server, so both modules must be active.
	const isServiceAccountsEnabled = computed(() =>
		Boolean(isModuleActive('service-accounts') && isModuleActive('oauth-server')),
	);

	const isAiGatewayCloudUbbEnabled = computed(
		() => settings.value.aiGateway?.cloudUbbEnabled ?? false,
	);

	const isAiAssistantCloudUbbEnabled = computed(
		() => settings.value.aiAssistant?.cloudUbbEnabled ?? false,
	);

	const aiGatewayBudget = computed(() => settings.value.aiGateway?.budget ?? 0);

	const isSmtpSetup = computed(() => userManagement.value.smtpSetup);

	const isPersonalizationSurveyEnabled = computed(
		() => settings.value.telemetry?.enabled && settings.value.personalizationSurveyEnabled,
	);

	const telemetry = computed(() => settings.value.telemetry);

	const logLevel = computed(() => settings.value.logLevel);

	const isTelemetryEnabled = computed(() => settings.value.telemetry?.enabled);

	const isMFAEnforcementLicensed = computed(() => {
		return settings.value.enterprise?.mfaEnforcement ?? false;
	});

	const isMfaFeatureEnabled = computed(() => mfa.value.enabled);

	const isFoldersFeatureEnabled = computed(() => folders.value.enabled);

	const isDataTableFeatureEnabled = computed(() => isModuleActive('data-table'));

	const isEngineV2Enabled = computed(() => Boolean(isModuleActive('engine-v2')));

	const isChatFeatureEnabled = computed(
		() => isModuleActive('chat-hub') && moduleSettings.value['chat-hub']?.enabled === true,
	);

	const isOtelCustomSpanAttributesEnabled = computed(() => {
		const isOtelCustomSpanAttributesLicensed =
			settings.value.enterprise?.otelCustomSpanAttributes ?? false;
		const isOtelModuleActive =
			isModuleActive('otel') && moduleSettings.value.otel?.enabled === true;

		return isOtelCustomSpanAttributesLicensed && isOtelModuleActive;
	});

	const isWorkerPoolsEnabled = computed(() => settings.value.workerPools?.enabled ?? false);

	// Opt-in flag controlled by the backend's N8N_AGENTS_AI_SANDBOX_ENABLED setting.
	const isAgentsKnowledgeBaseFeatureEnabled = computed(
		() => isAgentsEnabled.value && moduleSettings.value.agents?.knowledgeBaseEnabled === true,
	);

	const isPublicChatTriggerDisabled = computed(
		() => settings.value.chatTrigger?.disablePublicChat ?? false,
	);

	const isCustomRolesFeatureEnabled = computed(
		() => settings.value.enterprise?.customRoles ?? false,
	);

	const isAutosaveEnabled = computed(() =>
		settings.value.workflowsAutosaveDisabled !== undefined
			? !settings.value.workflowsAutosaveDisabled
			: true,
	);

	const isHiringBannerEnabled = computed(() => settings.value.hiringBannerEnabled);

	const isTemplatesEnabled = computed(() => Boolean(settings.value.templates?.enabled));

	const isTemplatesEndpointReachable = computed(() => templatesEndpointHealthy.value);

	const templatesHost = computed(() => settings.value.templates?.host ?? '');

	const pushBackend = computed(() => settings.value.pushBackend);

	const isCommunityNodesFeatureEnabled = computed(() => settings.value.communityNodesEnabled);

	const isUnverifiedPackagesEnabled = computed(
		() => settings.value.unverifiedCommunityNodesEnabled,
	);

	const allowedModules = computed(() => settings.value.allowedModules);

	const isQueueModeEnabled = computed(() => settings.value.executionMode === 'queue');
	const isMultiMain = computed(() => settings.value.isMultiMain);

	const isWorkerViewAvailable = computed(() => !!settings.value.enterprise?.workerView);

	const workflowCallerPolicyDefaultOption = computed(
		() => settings.value.workflowCallerPolicyDefaultOption,
	);

	const permanentlyDismissedBanners = computed(() => settings.value.banners?.dismissed ?? []);

	const isCommunityPlan = computed(() => planName.value.toLowerCase() === 'community');

	const isEnterprisePlan = computed(() => planName.value.toLowerCase() === 'enterprise');

	const isDevRelease = computed(() => settings.value.releaseChannel === 'dev');

	const endpointHealth = computed(() => settings.value.endpointHealth);

	const isWorkflowPublicationServiceEnabled = computed(
		() => settings.value.useWorkflowPublicationService ?? false,
	);

	const setSettings = (newSettings: FrontendSettings) => {
		settings.value = newSettings;

		userManagement.value = newSettings.userManagement;
		if (userManagement.value) {
			userManagement.value.showSetupOnFirstLoad =
				!!settings.value.userManagement.showSetupOnFirstLoad;
		}

		if (settings.value.publicApi) {
			api.value = settings.value.publicApi;
		}

		mfa.value.enabled = settings.value.mfa?.enabled;
		folders.value.enabled = settings.value.folders?.enabled;

		if (settings.value.versionCli) {
			useRootStore().setVersionCli(settings.value.versionCli);
		}
	};

	/**
	 * Replaces the page with a warning when the secure auth cookie cannot work on this origin.
	 * Chrome ignores `document.write` while a module script evaluates, so never call this
	 * from the code that runs while `main.ts` evaluates.
	 */
	const showInsecureConnectionWarningIfNeeded = () => {
		if (settings.value.authCookie.secure) {
			const { browser } = Bowser.parse(navigator.userAgent);
			if (
				location.protocol === 'http:' &&
				(!['localhost', '127.0.0.1'].includes(location.hostname) || browser.name === 'Safari')
			) {
				document.write(buildInsecureConnectionWarning());
			}
		}
	};

	const setAllowedModules = (allowedModules: FrontendSettings['allowedModules']) => {
		settings.value.allowedModules = allowedModules;
	};

	const setWorkflowReviewsPolicy = (policy: WorkflowReviewsPolicy) => {
		settings.value.workflowReviews = policy;

		const inbox = settings.value.inbox;
		if (!inbox || !isModuleActive('inbox')) return;

		// Update Inbox access from the saved policy.
		inbox.availableTypes = inbox.availableTypes.filter((type) => type !== 'workflow_review');
		inbox.failedTypes = inbox.failedTypes.filter((type) => type !== 'workflow_review');
		if (
			policy.enabled &&
			isEnterpriseFeatureEnabled.value.workflowReviews &&
			isModuleActive('workflow-reviews')
		) {
			inbox.availableTypes.push('workflow_review');
		}
		inbox.enabled = inbox.availableTypes.length > 0 || inbox.failedTypes.length > 0;
	};

	const setSaveDataErrorExecution = (newValue: WorkflowSettings.SaveDataExecution) => {
		saveDataErrorExecution.value = newValue;
	};

	const setSaveDataSuccessExecution = (newValue: WorkflowSettings.SaveDataExecution) => {
		saveDataSuccessExecution.value = newValue;
	};

	const setSaveManualExecutions = (newValue: boolean) => {
		saveManualExecutions.value = newValue;
	};

	const setSaveDataProgressExecution = (newValue: boolean) => {
		saveDataProgressExecution.value = newValue;
	};

	/** Applies a settings payload, from the REST API or embedded in the page. Writes nothing to the document. */
	const applySettings = (newSettings: FrontendSettings) => {
		const rootStore = useRootStore();

		setSettings(newSettings);
		rootStore.setDefaultLocale(newSettings.defaultLocale);

		// Set MFA enforced state even for public settings mode
		// as it is needed to determine if the MFA setup page should be shown
		isMFAEnforced.value = settings.value.mfa?.enforced ?? false;

		if (newSettings.settingsMode === 'public') {
			// public settings mode is typically used for unauthenticated users
			// when public settings are returned we can skip the rest of the setup
			// that need the full set of authenticated settings
			return;
		}

		settings.value.communityNodesEnabled = newSettings.communityNodesEnabled;
		settings.value.unverifiedCommunityNodesEnabled = newSettings.unverifiedCommunityNodesEnabled;
		setAllowedModules(newSettings.allowedModules);
		setSaveDataErrorExecution(newSettings.saveDataErrorExecution);
		setSaveDataSuccessExecution(newSettings.saveDataSuccessExecution);
		setSaveDataProgressExecution(newSettings.saveExecutionProgress);
		setSaveManualExecutions(newSettings.saveManualExecutions);

		rootStore.setUrlBaseWebhook(newSettings.urlBaseWebhook);
		rootStore.setUrlBaseEditor(newSettings.urlBaseEditor);
		rootStore.setUrlBaseWebhookTest(newSettings.urlBaseWebhookTest);
		rootStore.setEndpointForm(newSettings.endpointForm);
		rootStore.setEndpointFormTest(newSettings.endpointFormTest);
		rootStore.setEndpointFormWaiting(newSettings.endpointFormWaiting);
		rootStore.setEndpointWebhook(newSettings.endpointWebhook);
		rootStore.setEndpointWebhookTest(newSettings.endpointWebhookTest);
		rootStore.setEndpointWebhookWaiting(newSettings.endpointWebhookWaiting);
		rootStore.setEndpointMcp(newSettings.endpointMcp);
		rootStore.setEndpointMcpTest(newSettings.endpointMcpTest);
		rootStore.setTimezone(newSettings.timezone);
		rootStore.setExecutionTimeout(newSettings.executionTimeout);
		rootStore.setMaxExecutionTimeout(newSettings.maxExecutionTimeout);
		rootStore.setPublicApiPath(
			`${newSettings.publicApi.path}/v${newSettings.publicApi.latestVersion}`,
		);
		rootStore.setInstanceId(newSettings.instanceId);
		rootStore.setOauthCallbackUrls(newSettings.oauthCallbackUrls);
		rootStore.setN8nMetadata(newSettings.n8nMetadata ?? {});
		rootStore.setBinaryDataMode(newSettings.binaryDataMode);

		if (newSettings.telemetry.enabled) {
			void eventsApi.sessionStarted(rootStore.restApiContext);
		}
	};

	const getSettings = async () => {
		applySettings(await settingsApi.getSettings(useRootStore().restApiContext));
		showInsecureConnectionWarningIfNeeded();
	};

	let embeddedSettingsApplied = false;

	/**
	 * Applies the public settings that the backend embeds in the page. Returns false when the
	 * page has none or they cannot be applied, so `initialize()` fetches them instead. Writes
	 * nothing to the document, so it can run while `main.ts` evaluates.
	 */
	const applyEmbeddedSettings = () => {
		const embeddedSettings = window[EMBEDDED_SETTINGS_GLOBAL];
		if (!embeddedSettings) {
			return false;
		}

		// This runs before the app mounts, so an error here must not stop the editor from starting.
		try {
			applySettings(embeddedSettings);
		} catch (error) {
			console.warn('Failed to apply the embedded settings:', error);
			return false;
		}

		embeddedSettingsApplied = true;
		return true;
	};

	const initialize = async () => {
		if (initialized.value) {
			return;
		}

		// Preview mode skips the login hook, which loads the full settings, so fetch them here.
		if (embeddedSettingsApplied && !isPreviewMode.value) {
			// Chrome ignores `document.write` until the current task ends, and this can still
			// run in the task that evaluates `main.ts`.
			await new Promise((resolve) => setTimeout(resolve));
			showInsecureConnectionWarningIfNeeded();
		} else {
			await getSettings();
		}

		initialized.value = true;
	};

	const stopShowingSetupPage = () => {
		userManagement.value.showSetupOnFirstLoad = false;
	};

	const disableTemplates = () => {
		settings.value = {
			...settings.value,
			templates: {
				...settings.value.templates,
				enabled: false,
			},
		};
	};

	const testTemplatesEndpoint = async () => {
		const timeout = new Promise((_, reject) =>
			setTimeout(() => reject(new Error('Templates health check timed out')), 2000),
		);
		await Promise.race([testHealthEndpoint(templatesHost.value), timeout]);
		templatesEndpointHealthy.value = true;
	};

	const getTimezones = async (): Promise<IDataObject> => {
		const rootStore = useRootStore();
		return await makeRestApiRequest(rootStore.restApiContext, 'GET', '/options/timezones');
	};

	const reset = () => {
		settings.value = {} as FrontendSettings;
	};

	const getModuleSettings = async () => {
		const fetched = await moduleSettingsApi.getModuleSettings(useRootStore().restApiContext);
		moduleSettings.value = fetched;
	};

	const updateAiDataSharingSettings = async (allowSendingParameterValues: boolean) => {
		const rootStore = useRootStore();
		await aiUsageApi.updateAiUsageSettings(rootStore.restApiContext, {
			allowSendingParameterValues,
		});
		if (settings.value.ai) {
			settings.value.ai.allowSendingParameterValues = allowSendingParameterValues;
		}
	};

	const updateModelTrainingSettings = async (allowModelTraining: boolean) => {
		await aiUsageApi.updateModelTrainingSettings(useRootStore().restApiContext, {
			allowModelTraining,
		});
		settings.value.ai.allowModelTraining = allowModelTraining;
	};

	return {
		settings,
		userManagement,
		templatesEndpointHealthy,
		api,
		mfa,
		isDocker,
		isDevRelease,
		endpointHealth,
		isEnterpriseFeatureEnabled,
		databaseType,
		planName,
		consumerId,
		binaryDataMode,
		pruning,
		security,
		nodeJsVersion,
		nodeEnv,
		concurrency,
		isConcurrencyEnabled,
		isPublicApiEnabled,
		isSwaggerUIEnabled,
		isPreviewMode,
		isE2ETestMode,
		isCanvasOnly,
		isCrdtCollaborationEnabled,
		publicApiLatestVersion,
		publicApiPath,
		showSetupPage,
		deploymentType,
		isCloudDeployment,
		isSmtpSetup,
		isPersonalizationSurveyEnabled,
		telemetry,
		logLevel,
		isTelemetryEnabled,
		isMfaFeatureEnabled,
		isFoldersFeatureEnabled,
		isAiAssistantEnabled,
		isCustomRolesFeatureEnabled,
		isAutosaveEnabled,
		isHiringBannerEnabled,
		isTemplatesEnabled,
		isTemplatesEndpointReachable,
		templatesHost,
		pushBackend,
		isCommunityNodesFeatureEnabled,
		isUnverifiedPackagesEnabled,
		allowedModules,
		isQueueModeEnabled,
		isMultiMain,
		isWorkerViewAvailable,
		workflowCallerPolicyDefaultOption,
		permanentlyDismissedBanners,
		saveDataErrorExecution,
		saveDataSuccessExecution,
		saveManualExecutions,
		saveDataProgressExecution,
		isCommunityPlan,
		isEnterprisePlan,
		isAiBuilderEnabled,
		isAiAssistantOrBuilderEnabled,
		isAiCreditsEnabled,
		aiCreditsQuota,
		isAiDataSharingEnabled,
		isAiGatewayEnabled,
		isServiceAccountsEnabled,
		isAiGatewayCloudUbbEnabled,
		isAiAssistantCloudUbbEnabled,
		aiGatewayBudget,
		reset,
		getTimezones,
		testTemplatesEndpoint,
		disableTemplates,
		stopShowingSetupPage,
		getSettings,
		applyEmbeddedSettings,
		setSettings,
		setWorkflowReviewsPolicy,
		initialize,
		getModuleSettings,
		moduleSettings,
		updateAiDataSharingSettings,
		updateModelTrainingSettings,
		isMFAEnforcementLicensed,
		isMFAEnforced,
		activeModules,
		isModuleActive,
		isAgentsEnabled,
		isAppsEnabled,
		isWorkflowReviewsEnabled,
		isSkillsEnabled,
		isAgentModuleActive,
		isDataTableFeatureEnabled,
		isEngineV2Enabled,
		isChatFeatureEnabled,
		isOtelCustomSpanAttributesEnabled,
		isWorkerPoolsEnabled,
		isAgentsKnowledgeBaseFeatureEnabled,
		isPublicChatTriggerDisabled,
		isWorkflowPublicationServiceEnabled,
	};
});
