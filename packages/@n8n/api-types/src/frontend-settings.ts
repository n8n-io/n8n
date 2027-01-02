import type { LogLevel, WorkflowSettings } from 'n8n-workflow';

import type { AgentSandboxEgressPolicy } from './agents/agent-json-config.schema';
import type {
	ChatHubLLMProvider,
	ChatHubSemanticSearchSettings,
	ChatProviderSettingsDto,
} from './chat-hub';
import type { QuickConnectOption } from './quick-connect';
import type { InboxSettings } from './inbox';
import type { InsightsDateRange } from './schemas/insights.schema';
import type { WorkflowReviewsPolicy } from './workflow-reviews-policy';

export interface IVersionNotificationSettings {
	enabled: boolean;
	endpoint: string;
	whatsNewEnabled: boolean;
	whatsNewEndpoint: string;
	infoUrl: string;
}

export interface ITelemetryClientConfig {
	url: string;
	key: string;
	proxy: string;
	sourceConfig: string;
}

export interface ITelemetrySettings {
	enabled: boolean;
	config?: ITelemetryClientConfig;
}

export const AuthenticationMethod = {
	Email: 'email',
	Ldap: 'ldap',
	Saml: 'saml',
	Oidc: 'oidc',
	TokenExchange: 'token-exchange',
} as const;

export type AuthenticationMethod = (typeof AuthenticationMethod)[keyof typeof AuthenticationMethod];

export interface IUserManagementSettings {
	quota: number;
	showSetupOnFirstLoad?: boolean;
	smtpSetup: boolean;
	authenticationMethod: AuthenticationMethod;
	passwordMinLength: number;
	/** False when the instance owner disabled custom profile pictures with `N8N_USER_AVATAR_UPLOADS_DISABLED`. */
	avatarUploadsEnabled: boolean;
}

export interface IEnterpriseSettings {
	sharing: boolean;
	ldap: boolean;
	saml: boolean;
	oidc: boolean;
	mfaEnforcement: boolean;
	logStreaming: boolean;
	advancedExecutionFilters: boolean;
	variables: boolean;
	sourceControl: boolean;
	auditLogs: boolean;
	externalSecrets: boolean;
	showNonProdBanner: boolean;
	debugInEditor: boolean;
	binaryDataS3: boolean;
	workerView: boolean;
	advancedPermissions: boolean;
	workflowDiffs: boolean;
	namedVersions: boolean;
	provisioning: boolean;
	projects: {
		team: {
			limit: number;
		};
	};
	customRoles: boolean;
	personalSpacePolicy: boolean;
	executionLimits: boolean;
	dataRedaction: boolean;
	otelCustomSpanAttributes: boolean;
	workflowReviews: boolean;
}

export interface FrontendSettings {
	settingsMode?: 'public' | 'authenticated';
	inE2ETests: boolean;
	isDocker: boolean;
	databaseType: 'sqlite' | 'postgresdb';
	endpointForm: string;
	endpointFormTest: string;
	endpointFormWaiting: string;
	endpointMcp: string;
	endpointMcpTest: string;
	endpointWebhook: string;
	endpointWebhookTest: string;
	endpointWebhookWaiting: string;
	endpointHealth: string;
	healthCheckTimeoutMs: number;
	saveDataErrorExecution: WorkflowSettings.SaveDataExecution;
	saveDataSuccessExecution: WorkflowSettings.SaveDataExecution;
	saveManualExecutions: boolean;
	saveExecutionProgress: boolean;
	executionTimeout: number;
	maxExecutionTimeout: number;
	workflowCallerPolicyDefaultOption: WorkflowSettings.CallerPolicy;
	excludeNodes: string[];
	oauthCallbackUrls: {
		oauth1: string;
		oauth2: string;
	};
	jwksUri: string;
	timezone: string;
	urlBaseWebhook: string;
	urlBaseEditor: string;
	urlBaseWebhookTest: string;
	versionCli: string;
	nodeJsVersion: string;
	nodeEnv: string | undefined;
	concurrency: number;
	evaluationConcurrencyLimit: number;
	authCookie: {
		secure: boolean;
	};
	binaryDataMode: 'filesystem' | 's3' | 'azure' | 'database';
	releaseChannel: 'stable' | 'beta' | 'nightly' | 'dev' | 'rc';
	n8nMetadata?: {
		userId?: string;
		[key: string]: string | number | undefined;
	};
	versionNotifications: IVersionNotificationSettings;
	dynamicBanners: {
		endpoint: string;
		enabled: boolean;
		filters: {
			publishedWorkflowCount: number;
		};
	};
	instanceId: string;
	/** Random ID of this install, for telemetry. Absent while the process has none. */
	installId?: string;
	telemetry: ITelemetrySettings;
	posthog: {
		enabled: boolean;
		apiHost: string;
		apiKey: string;
		disableSessionRecording: boolean;
		debug: boolean;
		proxy: string;
	};
	dataTables: {
		maxSize: number;
	};
	personalizationSurveyEnabled: boolean;
	defaultLocale: string;
	/** The languages that the instance offers. English is always the first entry. */
	availableLocales: Array<{
		code: string;
		/**
		 * URL of the UI translations, relative to the n8n base URL. Absent for English, which is
		 * built in, and for a language whose folder has no usable `ui.json`. Such a language shows
		 * English text.
		 *
		 * @see `Server.serveLocaleCatalogs` in `packages/cli/src/server.ts`, which serves the file
		 * that this URL points to.
		 */
		uiCatalogUrl?: string;
	}>;
	userManagement: IUserManagementSettings;
	sso: {
		managedByEnv: boolean;
		saml: {
			loginLabel: string;
			loginEnabled: boolean;
		};
		oidc: {
			loginEnabled: boolean;
			loginUrl: string;
			callbackUrl: string;
		};
		ldap: {
			loginLabel: string;
			loginEnabled: boolean;
		};
	};
	logStreaming: {
		managedByEnv: boolean;
	};
	publicApi: {
		enabled: boolean;
		latestVersion: number;
		path: string;
		swaggerUi: {
			enabled: boolean;
		};
	};
	workflowsAutosaveDisabled: boolean;
	workflowsGroupsWithTriggersEnabled: boolean;
	workflowsGroupsWithManyBoundariesEnabled: boolean;
	useWorkflowPublicationService: boolean;
	logLevel: LogLevel;
	hiringBannerEnabled: boolean;
	previewMode: boolean;
	templates: {
		enabled: boolean;
		host: string;
	};
	executionMode: 'regular' | 'queue';
	/** Whether multi-main mode is enabled and licensed for this main instance. */
	isMultiMain: boolean;
	pushBackend: 'sse' | 'websocket';
	communityNodesEnabled: boolean;
	unverifiedCommunityNodesEnabled: boolean;
	communityNodesManagedByEnv: boolean;
	aiAssistant: {
		enabled: boolean;
		setup: boolean;
		cloudUbbEnabled: boolean;
	};
	aiBuilder: {
		enabled: boolean;
		setup: boolean;
	};
	deployment: {
		type: string;
	};
	allowedModules: {
		builtIn?: string[];
		external?: string[];
	};
	enterprise: IEnterpriseSettings;
	hideUsagePage: boolean;
	license: {
		planName?: string;
		/** License plan group, such as `trial` or `free`. */
		planGroup?: string;
		consumerId: string;
		environment: 'development' | 'production' | 'staging';
	};
	variables: {
		limit: number;
	};
	mfa: {
		enabled: boolean;
		enforced: boolean;
	};
	workflowReviews?: WorkflowReviewsPolicy;
	inbox?: InboxSettings;
	folders: {
		enabled: boolean;
	};
	workerPools: {
		enabled: boolean;
	};
	/**
	 * The service accounts feature (`N8N_ENV_FEAT_SERVICE_ACCOUNTS`).
	 */
	serviceAccounts: {
		enabled: boolean;
	};
	collaboration: {
		crdt: 'off' | 'local' | 'server';
	};
	banners: {
		dismissed: string[];
	};
	workflowHistory: {
		pruneTime: number;
		licensePruneTime: number;
	};
	aiCredits: {
		enabled: boolean;
		credits: number;
		setup: boolean;
	};
	aiGateway?: {
		enabled: boolean;
		budget: number;
		cloudUbbEnabled: boolean;
	};
	ai: {
		allowSendingParameterValues: boolean;
		/** Whether n8n may train models on this instance's Assistant traces. */
		allowModelTraining: boolean;
		/** Whether an env var sets `allowModelTraining`, so admins can't change it. */
		allowModelTrainingManagedByEnv: boolean;
	};
	aiPreferences: {
		enabled: boolean;
		managedByEnv: boolean;
	};
	pruning?: {
		isEnabled: boolean;
		maxAge: number;
		maxCount: number;
	};
	security: {
		blockFileAccessToN8nFiles: boolean;
		/**
		 * Origins allowed to exchange `postMessage` commands with the editor iframe.
		 * Empty means no restriction (any origin is accepted).
		 */
		postMessageAllowedOrigins: string[];
	};
	chatTrigger?: {
		disablePublicChat: boolean;
	};
	easyAIWorkflowOnboarded: boolean;
	evaluation: {
		quota: number;
		/**
		 * Operator override (`N8N_EVAL_COLLECTIONS_ENABLED`) that force-enables the
		 * eval-collections surface. Surfaced here so the frontend gate works even
		 * when the in-browser PostHog client is disabled (telemetry off), where the
		 * `084_eval_collections` flag would otherwise never resolve.
		 */
		collectionsEnabled: boolean;
		/**
		 * Operator override (`N8N_CONFIG_EVALS_ENABLED`) that force-enables the
		 * config-based evals surface. Surfaced here so the in-editor gate works
		 * even when the browser PostHog client is disabled (telemetry off), where
		 * the `088_config_evaluations` flag would otherwise never resolve.
		 */
		configEvalsEnabled: boolean;
		/**
		 * Operator override (`N8N_AGENT_EVALS_ENABLED`) that force-enables the
		 * agent-evals surface. Surfaced here so the frontend gate works even when
		 * the in-browser PostHog client is disabled (telemetry off), where the
		 * `101_agent_evals` flag would otherwise never resolve.
		 */
		agentEvalsEnabled: boolean;
		/**
		 * Operator override (`N8N_FORCE_AGENT_WORTH_TESTING`) that forces the
		 * "Test your agent" offer's capability check to pass regardless of the
		 * agent's actual model/tools/skills.
		 */
		forceAgentWorthTesting: boolean;
	};

	/** Backend modules that were initialized during startup. */
	activeModules: string[];
	canvasOnly: boolean;
	envFeatureFlags: N8nEnvFeatFlags;

	/**
	 * Which expression engine the editor evaluates expressions with
	 * (`N8N_EXPRESSION_ENGINE_FRONTEND`). Read at runtime rather than baked in at
	 * build time, so one image serves either engine. Independent of the engine the
	 * backend evaluates with, and never `vm`: isolated-vm is a native module.
	 */
	expressionEngine: 'legacy' | 'quickjs';
}

export type FrontendModuleSettings = {
	/**
	 * Client settings for [insights](https://docs.n8n.io/insights/) module.
	 *
	 * - `summary`: Whether the summary banner should be shown.
	 * - `dashboard`: Whether the full dashboard should be shown.
	 * - `dateRanges`: Date range filters available to select.
	 */
	insights?: {
		summary: boolean;
		dashboard: boolean;
		dateRanges: InsightsDateRange[];
		earliestDataDate: string | null;
	};

	/**
	 * Client settings for MCP module.
	 */
	mcp?: {
		/** Whether MCP access is enabled in the instance. */
		mcpAccessEnabled: boolean;
		/** Whether MCP settings are managed via environment variables. */
		mcpManagedByEnv: boolean;
		/** Public URL of the instance MCP server endpoint. */
		serverUrl?: string;
		/** Whether newly created workflows are auto-exposed to MCP. */
		autoExposeNewWorkflows: boolean;
		preferencesEnabled: boolean;
		skillsEnabled: boolean;
	};

	/**
	 * Client settings for the custom MCP servers module.
	 */
	'mcp-servers'?: {
		/** Whether an instance admin allows custom MCP servers on this instance. */
		enabled: boolean;
	};

	/**
	 * Client settings for the model usage module. Present only when the module is active.
	 */
	'model-usage'?: {
		/** Whether n8n records the AI model calls of this instance. */
		enabled: boolean;
		/** How many days n8n keeps the recorded calls. A read range can be at most this long. */
		retentionDays: number;
	};

	/**
	 * Client settings for the custom fields module.
	 */
	'custom-fields'?: {
		/** Whether `N8N_ENV_FEAT_CUSTOM_FIELDS` turns on custom fields on this instance. */
		enabled: boolean;
	};

	skills?: {
		skillSyncEnabled: boolean;
		skillSyncManagedByEnv: boolean;
	};

	/**
	 * Client settings for the instance-reporting module. Present only when the
	 * module is enabled on this instance.
	 */
	'instance-reporting'?: {
		/** Whether a receiver is configured, i.e. whether reports are actually sent. */
		enabled: boolean;
		/** Minute of the UTC day the daily report fires at, as `HH:mm`. Absent when disabled. */
		reportTime?: string;
	};

	/**
	 * Client settings for the encryption-key-manager module.
	 */
	'encryption-key-manager'?: {
		/** Whether encryption-key rotation (and its management UI) is enabled. */
		rotationEnabled: boolean;
	};

	/**
	 * Client settings for SCIM user-provisioning module.
	 */
	scim?: {
		/** Whether SCIM provisioning is enabled in the instance. */
		scimEnabled: boolean;
		/** Whether the instance has a SCIM token. */
		hasToken: boolean;
	};

	/**
	 * Client settings for Chat module.
	 */
	'chat-hub'?: {
		enabled: boolean;
		providers: Record<ChatHubLLMProvider, ChatProviderSettingsDto>;
		semanticSearch: ChatHubSemanticSearchSettings;
		agentUploadMaxSizeMb: number;
	};

	/**
	 * Client settings for instance AI module.
	 */
	'instance-ai'?: {
		enabled: boolean;
		mcpConnectionsAvailable: boolean;
		browserUseEnabled: boolean;
		/** Whether the admin turned on the cloud browser. It also needs the rollout flag and the gateway. */
		cloudBrowserEnabled?: boolean;
		/** Whether the admin lets users save cloud browser logins on at least some sites. */
		cloudBrowserSavedLoginsEnabled?: boolean;
		proxyEnabled: boolean;
		cloudManaged: boolean;
		/** Whether model, sandbox, and the explicit web-search decision are configured. */
		setupCompleted?: boolean;
		sandboxEnabled: boolean;
		workflowBuilderAvailable: boolean;
		sandboxUnavailableReason: string | null;
		/** When true, orchestrator LLM step / workflow code debug is captured (`N8N_INSTANCE_AI_RUN_DEBUG_ENABLED`). */
		runDebugEnabled: boolean;
		workflowSuggestionsEnabled: boolean;
		/** Whether new threads can run on the n8n Assistant agent of the agents runtime. */
		assistantAgentEnabled: boolean;
	};

	/**
	 * Quick connect settings
	 */
	'quick-connect'?: {
		options: QuickConnectOption[];
	};

	/**
	 * Client settings for external secrets module.
	 */
	'external-secrets'?: {
		/** Whether multiple connections per vault type are enabled. */
		multipleConnections: boolean;
		/** Whether project-scoped external secrets are enabled. */
		forProjects: boolean;
		/** Whether role-based access control for external secrets is enabled. */
		roleBasedAccess: boolean;
	};

	/**
	 * Client settings for the OpenTelemetry module.
	 */
	otel?: {
		/** Whether OpenTelemetry tracing is enabled on this instance. */
		enabled: boolean;
	};

	/**
	 * Client settings for the apps module.
	 *
	 * - `appUrl`: The fixed parts of an app URL around its namespace, for example
	 *   `https://` and `--foo.apps.example.com`.
	 */
	apps?: {
		enabled: boolean;
		appUrl: { prefix: string; suffix: string };
	};
	/**
	 * Client settings for the agents module.
	 */
	agents?: {
		enabled?: boolean;
		/**
		 * Enabled agent sub-feature modules. Each token unlocks a specific
		 * capability inside the agents module (see the backend's
		 * `AGENTS_MODULE_NAMES` for the known set). Controlled via
		 * `N8N_AGENTS_MODULES`
		 */
		modules: string[];
		/**
		 * Whether the agent knowledge base is enabled by the backend's
		 * `N8N_AGENTS_AI_SANDBOX_ENABLED` opt-in.
		 */
		knowledgeBaseEnabled: boolean;
		/** Whether Agent sandboxes are enabled on this instance. */
		sandboxEnabled?: boolean;
		/** Instance-level outbound internet policy for Agent sandboxes (`N8N_AGENTS_AI_SANDBOX_EGRESS_POLICY`). */
		sandboxEgressPolicy?: AgentSandboxEgressPolicy;
		/** Whether the AI Assistant proxy is available to the agents module. */
		proxyEnabled: boolean;
		/**
		 * Whether agents act as their own service account (`N8N_AGENTS_SERVICE_ACCOUNTS_ENABLED`).
		 * The editor hides the agent identity UI when this is off.
		 */
		serviceAccountsEnabled?: boolean;
		/**
		 * Whether users can share agent traces with the n8n team
		 * (`N8N_AGENTS_ALLOW_REPORTING_TRACES` and the AI Assistant proxy).
		 */
		traceCollectionAllowed?: boolean;
	};

	/**
	 * Client settings for the knowledge module.
	 */
	knowledge?: {
		/**
		 * The upload limits the backend enforces, so the editor can reject an
		 * upload with the same limits before the request. Configured through
		 * the `N8N_KNOWLEDGE_*` environment variables.
		 */
		limits: {
			/** Largest single file, in bytes. */
			maxFileSizeBytes: number;
			/** Most files in one upload request. */
			maxFilesPerUpload: number;
			/** Most bytes one knowledge base can hold across all its files. */
			maxTotalSizeBytes: number;
		};
		/**
		 * Whether the operator turned collections on with
		 * `N8N_KNOWLEDGE_COLLECTIONS_ENABLED`. The editor combines it with the
		 * PostHog flag `KNOWLEDGE_COLLECTIONS_FLAG`.
		 */
		collectionsEnabled?: boolean;
		/**
		 * Whether the admin collections switch is on. Off by default on the
		 * Enterprise plan, on for other plans.
		 */
		collectionsSwitchEnabled?: boolean;
		/** Whether environment variables control the collections switch. */
		collectionsManagedByEnv?: boolean;
		/**
		 * Whether the sandbox is on and has a connection, so agents can search
		 * knowledge files and collections.
		 */
		sandboxConfigured?: boolean;
	};

	/**
	 * Client settings for the promotions module.
	 */
	promotions?: {
		/** Whether the project environments feature is available on the instance. */
		projectEnvironmentsAvailable: boolean;
	};
};

export type N8nEnvFeatFlagValue = boolean | string | number | undefined;
export type N8nEnvFeatFlags = Record<`N8N_ENV_FEAT_${Uppercase<string>}`, N8nEnvFeatFlagValue>;
