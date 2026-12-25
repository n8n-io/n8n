import { mapCredentialForProvider, PROVIDER_CREDENTIAL_SCHEMAS } from '@n8n/agents';
import { parseGoogleVertexServiceAccount } from '@n8n/ai-utilities/agent-config';
import { isOpenAiCustomEndpoint } from '@n8n/ai-utilities/model-discovery';
import { EventService, CredentialsFinderService } from '@n8n/backend-services';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

import {
	DEFAULT_INSTANCE_AI_PERMISSIONS,
	deriveInstanceAiSetupState,
	INSTANCE_AI_LEGACY_MODEL_CONNECTION_NAME,
	INSTANCE_AI_MODEL_CREDENTIAL_TYPES,
	INSTANCE_AI_SEARCH_CREDENTIAL_TYPES,
	resolveInstanceAiPermissions,
	supportsInstanceAiNativeSearch,
} from '@n8n/api-types';
import type {
	CreateCredentialDto,
	InstanceAiAdminSettingsResponse,
	InstanceAiAdminSettingsUpdateRequest,
	InstanceAiConnectionUpdate,
	InstanceAiModelApiFormat,
	InstanceAiModelConnectionUpdate,
	InstanceAiProviderConnection,
	InstanceAiPermissions,
	McpToolPermissions,
	InstanceAiSandboxProvider,
	InstanceAiSavedLoginsMode,
	InstanceAiSetupState,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { GlobalConfig, readEnvValue } from '@n8n/config';
import type { InstanceAiConfig, DeploymentConfig, SecurityConfig } from '@n8n/config';
import { DbLock, DbLockService, SettingsRepository } from '@n8n/db';
import type { CredentialsEntity, ICredentialsDb, OperationContext, User } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import {
	buildTrustedDomains,
	hasCustomModelDefaults,
	parseModelHeadersJson,
	resolveCustomModelExperimentDefaultsFromEnv,
	type EndpointModelConfig,
	type GoogleVertexModelConfig,
	type ModelConfig,
	type VertexAnthropicModelConfig,
} from '@n8n/instance-ai';
import { hasGlobalScope } from '@n8n/permissions';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import type { ICredentialDataDecryptedObject, IUserSettings } from 'n8n-workflow';
import { jsonParse } from 'n8n-workflow';

import { getCredentialEventFlags } from '@/credentials/credential-event-flags';
import { CredentialsService } from '@/credentials/credentials.service';
import { CredentialsOverwrites } from '@/credentials-overwrites';
import { CREDENTIAL_TO_MODEL_PROVIDER } from '@/utils/credential-model-provider';
import {
	InstanceCredentialBroker,
	type InstanceCredentialUse,
	type ResolvedInstanceCredential,
} from '@/credentials/instance-credential-broker';
import {
	ConflictError,
	ForbiddenError,
	UnprocessableRequestError,
	UnexpectedError,
	UserError,
} from '@n8n/errors';
import { License } from '@/license';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import { AiService } from '@/services/ai.service';
import { toUserLike } from '@/utils/to-user-like';
import {
	INSTANCE_AI_DAYTONA_CREDENTIAL_POLICY,
	INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY,
	SandboxSettingsService,
} from '@/services/sandbox-settings.service';

export { INSTANCE_AI_DAYTONA_CREDENTIAL_POLICY, INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY };

import { diffSettings, urlWithoutSecrets } from './assistant-audit';
import {
	AwsBedrockConnection,
	readAwsBedrockCredential,
	readAwsBedrockEnvironment,
	type AwsBedrockSignIn,
} from './aws-bedrock-connection';
import {
	azureFoundryModelConfig,
	readAzureFoundryCredential,
	readAzureFoundryEnvironment,
	type AzureFoundrySignIn,
} from './azure-foundry-connection';
import { InstanceAiCloudBrowserService } from './browser/instance-ai-cloud-browser.service';
import {
	CustomModelEndpointConnection,
	readCustomModelEndpoint,
} from './custom-model-endpoint-connection';
import {
	type SavedLoginPolicy,
	toSavedLoginSite,
} from './browser/cloud-browser-saved-login-policy';
import { parseEnvironmentPermissions, permissionKeys } from './environment-permissions';
import { withModelName } from './model-config-name';
import { modelConnectionDetail } from './model-connection-detail';
import { InstanceAiThreadRepository } from './repositories/instance-ai-thread.repository';
import {
	N8N_SANDBOX_SERVICE_URL_REQUIRED_MESSAGE,
	normalizeSandboxProvider,
} from './sandbox-provider';
import { readSavedCredentialData } from './saved-credential-data';

const ADMIN_SETTINGS_KEY = 'instanceAi.settings';

const MODEL_PROVIDER_API_KEY_ENV: ReadonlyMap<string, string> = new Map([
	['anthropic', 'ANTHROPIC_API_KEY'],
	['cohere', 'COHERE_API_KEY'],
	['deepseek', 'DEEPSEEK_API_KEY'],
	['google', 'GOOGLE_GENERATIVE_AI_API_KEY'],
	['groq', 'GROQ_API_KEY'],
	['mistral', 'MISTRAL_API_KEY'],
	['openai', 'OPENAI_API_KEY'],
	['openrouter', 'OPENROUTER_API_KEY'],
	['xai', 'XAI_API_KEY'],
]);

/**
 * Admin switches that also have an env var. When the env var holds a valid value, it wins over
 * the saved value, and admins can't change the switch in Settings > Assistant.
 * `enabled` is not here: its config value is only set when its env var is.
 */
const ENV_BACKED_ADMIN_SWITCHES = [
	'sandboxEnabled',
	'sandboxEgressEnabled',
	'browserUseEnabled',
	'cloudBrowserEnabled',
	'mcpAccessEnabled',
] as const;

type EnvBackedAdminSwitch = (typeof ENV_BACKED_ADMIN_SWITCHES)[number];

const ADMIN_SWITCH_ENV_VARS: Record<EnvBackedAdminSwitch, string> = {
	sandboxEnabled: 'N8N_INSTANCE_AI_SANDBOX_ENABLED',
	sandboxEgressEnabled: 'N8N_INSTANCE_AI_SANDBOX_EGRESS_ENABLED',
	browserUseEnabled: 'N8N_INSTANCE_AI_BROWSER_USE_ENABLED',
	cloudBrowserEnabled: 'N8N_INSTANCE_AI_CLOUD_BROWSER_ENABLED',
	mcpAccessEnabled: 'N8N_INSTANCE_AI_MCP_ACCESS_ENABLED',
};

/**
 * Whether `@Env` took a value from this variable, so it overrides the saved one. `@Env` parses
 * a boolean as it is, or trimmed when it comes from a `_FILE`, never unquoted, and ignores any
 * other value. `readEnvValue` unquotes, so it is not used here.
 */
function isBooleanEnvSet(envName: string): boolean {
	const filePath = process.env[`${envName}_FILE`];
	const value =
		envName in process.env
			? process.env[envName]
			: filePath
				? readFileSync(filePath, 'utf8').trim()
				: undefined;
	return value !== undefined && ['true', '1', 'false', '0'].includes(value.toLowerCase());
}

type UserInstanceAiPreferences = NonNullable<IUserSettings['instanceAi']>;

export interface InstanceAiSandboxStatus {
	enabled: boolean;
	provider: InstanceAiSandboxProvider;
	workflowBuilderAvailable: boolean;
	unavailableReason: string | null;
}

export { CREDENTIAL_TO_MODEL_PROVIDER };

/** Fields that contain the base URL per credential type. */
const URL_FIELD_MAP: Record<string, string> = {
	openAiApi: 'url',
	anthropicApi: 'url',
	googlePalmApi: 'host',
	customModelEndpointApi: 'url',
};

function requireConnectionValue(
	type: string,
	data: Record<string, unknown>,
	field: string,
): string {
	const value = data[field];
	if (typeof value !== 'string' || value.trim().length === 0) {
		throw new UnprocessableRequestError(
			`The field "${field}" is required for provider connection type "${type}"`,
		);
	}
	return value.trim();
}

function requireHttpUrl(type: string, data: Record<string, unknown>, field: string): void {
	const value = requireConnectionValue(type, data, field);
	try {
		const url = new URL(value);
		if (url.protocol === 'http:' || url.protocol === 'https:') return;
	} catch {}
	throw new UnprocessableRequestError(
		`The field "${field}" must be a valid HTTP URL for provider connection type "${type}"`,
	);
}

/** Reads and checks a saved `googleVertexAiApi` credential with the provider schema. Sends no request. */
function readGoogleVertexCredential(
	data: Record<string, unknown>,
): Omit<GoogleVertexModelConfig, 'kind' | 'id'> {
	const result = PROVIDER_CREDENTIAL_SCHEMAS['google-vertex'].safeParse(
		mapCredentialForProvider('google-vertex', readSavedCredentialData('googleVertexAiApi', data)),
	);
	if (!result.success) {
		throw new UserError(result.error.issues.map(({ message }) => message).join('; '));
	}
	return result.data;
}

/** Reads a connection that signs in with more than a key, with the checks of a run. Sends no request. */
const MODEL_CONNECTION_READERS: Partial<
	Record<string, (type: string, data: Record<string, unknown>) => unknown>
> = {
	aws: readAwsBedrockCredential,
	awsAssumeRole: readAwsBedrockCredential,
	googleVertexAiApi: (_type, data) => readGoogleVertexCredential(data),
	customModelEndpointApi: (_type, data) => readCustomModelEndpoint(data),
	azureOpenAiApi: readAzureFoundryCredential,
	azureEntraCognitiveServicesOAuth2Api: readAzureFoundryCredential,
};

function validateModelCredential({
	type,
	data,
}: {
	type: string;
	data: Record<string, unknown>;
}): void {
	if (type === 'aws') {
		requireConnectionValue(type, data, 'accessKeyId');
		requireConnectionValue(type, data, 'secretAccessKey');
	}
	// This type signs in with more than a key, so the URL is the one field that every login needs
	if (type === 'customModelEndpointApi') requireHttpUrl(type, data, 'url');
	const readConnection = MODEL_CONNECTION_READERS[type];
	if (readConnection) {
		try {
			readConnection(type, data);
		} catch (error) {
			throw new UnprocessableRequestError(ensureError(error).message);
		}
		return;
	}
	const apiKey = data.apiKey;
	if (typeof apiKey === 'string' && apiKey.trim().length > 0) return;
	const urlField = URL_FIELD_MAP[type];
	const url = urlField === undefined ? undefined : data[urlField];
	if (typeof url === 'string' && url.trim().length > 0) return;
	throw new UnprocessableRequestError(
		urlField === undefined
			? `The field "apiKey" is required for provider connection type "${type}"`
			: `The field "apiKey" or "${urlField}" is required for provider connection type "${type}"`,
	);
}

function modelCredentialHeaders(
	credentialType: string,
	data: Record<string, unknown>,
): Record<string, string> | undefined {
	const headers: Record<string, string> = {};
	if (credentialType === 'openAiApi' && typeof data.organizationId === 'string') {
		const organizationId = data.organizationId.trim();
		if (organizationId) headers['OpenAI-Organization'] = organizationId;
	}
	if (
		(credentialType === 'openAiApi' || credentialType === 'anthropicApi') &&
		data.header === true &&
		typeof data.headerName === 'string' &&
		typeof data.headerValue === 'string'
	) {
		const headerName = data.headerName.trim();
		if (headerName) headers[headerName] = data.headerValue;
	}
	return Object.keys(headers).length ? headers : undefined;
}

function isVertexAnthropicModelId(
	id: `${string}/${string}`,
): id is `google-vertex-anthropic/${string}` {
	return id.startsWith('google-vertex-anthropic/');
}

function isGoogleVertexModelId(id: `${string}/${string}`): id is `google-vertex/${string}` {
	return id.startsWith('google-vertex/');
}

function isAwsBedrockModelId(id: `${string}/${string}`): id is `aws-bedrock/${string}` {
	return id.startsWith('aws-bedrock/');
}

function validateSearchCredential({
	type,
	data,
}: {
	type: string;
	data: ICredentialDataDecryptedObject;
}): void {
	if (type === 'searXngApi') requireHttpUrl(type, data, 'apiUrl');
	else requireConnectionValue(type, data, 'apiKey');
}

export const INSTANCE_AI_MODEL_CREDENTIAL_POLICY: InstanceCredentialUse = {
	id: 'instance-ai:model',
	credentialTypes: INSTANCE_AI_MODEL_CREDENTIAL_TYPES,
	validate: validateModelCredential,
};

export const INSTANCE_AI_SEARCH_CREDENTIAL_POLICY: InstanceCredentialUse = {
	id: 'instance-ai:search',
	credentialTypes: INSTANCE_AI_SEARCH_CREDENTIAL_TYPES,
	validate: validateSearchCredential,
};

function validateInstanceAiCredential(
	policy: InstanceCredentialUse,
	credential: { type: string; data: ICredentialDataDecryptedObject },
): void {
	if (policy === INSTANCE_AI_MODEL_CREDENTIAL_POLICY) {
		validateModelCredential(credential);
	} else if (policy === INSTANCE_AI_DAYTONA_CREDENTIAL_POLICY) {
		INSTANCE_AI_DAYTONA_CREDENTIAL_POLICY.validate?.(credential);
	} else if (policy === INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY) {
		INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY.validate?.(credential);
	} else if (policy === INSTANCE_AI_SEARCH_CREDENTIAL_POLICY) {
		validateSearchCredential(credential);
	} else {
		throw new UnexpectedError(`Unknown instance AI credential policy "${policy.id}"`);
	}
}

// ---------------------------------------------------------------------------
// Persisted shapes (no secrets — those come from env/config only)
// ---------------------------------------------------------------------------

/**
 * Admin settings stored in DB under ADMIN_SETTINGS_KEY. Only the values an admin changed are
 * stored, so a value that comes from an env var never shadows a later change to that env var.
 */
interface PersistedAdminSettings {
	enabled?: boolean;
	permissions?: Partial<InstanceAiPermissions>;
	mcpAccessEnabled?: boolean;
	sandboxEnabled?: boolean;
	sandboxEgressEnabled?: boolean;
	sandboxProvider?: string;
	modelName?: string | null;
	modelApiFormat?: InstanceAiModelApiFormat;
	searchDisabled?: boolean;
	searchNative?: boolean;
	n8nSandboxServiceUrl?: string | null;
	browserUseEnabled?: boolean;
	cloudBrowserEnabled?: boolean;
	cloudBrowserSavedLoginsMode?: InstanceAiSavedLoginsMode;
	cloudBrowserSavedLoginSites?: string[];
	/** The model that each model connection ran last, by credential ID. */
	modelByCredentialId?: Record<string, ConnectionModel>;
}

// A type alias, so the settings stay a JSON value for the audit record
type ConnectionModel = {
	modelName: string;
	modelApiFormat: InstanceAiModelApiFormat;
};

type ConnectionModelUpdate = { id: string } & Partial<ConnectionModel>;

/** Writes the model records of the connections. An update without a model name keeps the record. */
function withConnectionModels(
	current: Record<string, ConnectionModel> | undefined,
	...updates: Array<ConnectionModelUpdate | undefined>
): Record<string, ConnectionModel> | undefined {
	let next = current;
	for (const update of updates) {
		if (!update?.modelName) continue;
		const { id, modelName, modelApiFormat = 'auto' } = update;
		next = { ...next, [id]: { modelName, modelApiFormat } };
	}
	return next;
}

/** A provider connection that an update created, kept until the update commits. */
interface CreatedConnection {
	credential: CredentialsEntity;
	data: Record<string, unknown>;
}

interface PreparedConnection {
	event: 'create' | 'update';
	/**
	 * The connection that the payload names. A string updates that connection, and
	 * `null` creates one. When it is missing, the assigned connection is the target.
	 */
	targetId?: string | null;
	/** `unredact` filled fields from a saved credential, which was read without the credential policy. */
	restoredFromSaved: boolean;
	expectedCredentialId: string | null;
	expectedCredentialName?: string;
	expectedCredentialType?: string;
	expectedCredentialData?: ICredentialDataDecryptedObject;
	credential: {
		id: string | null;
		name: string;
		type: string;
		data: ICredentialDataDecryptedObject;
	};
	encryptedData?: ICredentialsDb;
}

export interface AdminModelSelection {
	modelCredentialId: string | null;
	modelName: string | null;
}

export interface AdminCredentialSelection extends AdminModelSelection {
	daytonaCredentialId: string | null;
	n8nSandboxCredentialId: string | null;
	searchCredentialId: string | null;
	searchNative?: boolean;
}

@Service()
export class InstanceAiSettingsService {
	private readonly config: InstanceAiConfig;

	private readonly deploymentConfig: DeploymentConfig;

	private readonly securityConfig: SecurityConfig;

	private readonly environmentSandboxProvider: InstanceAiSandboxProvider;

	private sandboxProviderOverride?: InstanceAiSandboxProvider;

	/** The saved on/off choice. Unset means the env var or the license plan decides. */
	private enabled?: boolean;

	private savedPermissions: Partial<InstanceAiPermissions> = {};

	private get permissions(): InstanceAiPermissions {
		return this.withEnvironmentPermissions(this.savedPermissions);
	}

	/** Approval settings from `N8N_INSTANCE_AI_PERMISSIONS`. They win over saved values. */
	private readonly environmentPermissions: Partial<InstanceAiPermissions>;

	private readonly invalidEnvironmentPermissions: string[];

	private adminModelName: string | null = null;

	private adminModelApiFormat: InstanceAiModelApiFormat = 'auto';

	private searchDisabled = false;

	private searchNative = false;

	/** Off until an admin turns saved logins on. */
	private cloudBrowserSavedLoginsMode: InstanceAiSavedLoginsMode = 'off';

	/** Registrable domains, for example "github.com". */
	private cloudBrowserSavedLoginSites: string[] = [];

	private adminN8nSandboxServiceUrl: string | null = null;

	private readonly environmentN8nSandboxServiceUrl: string;

	private warnedInvalidVertexServiceAccount = false;

	private warnedInvalidModelHeaders = false;

	private warnedInvalidModelEnvironment = false;

	private trustedDomains?: ReadonlySet<string>;

	constructor(
		globalConfig: GlobalConfig,
		private readonly dbLockService: DbLockService,
		private readonly settingsRepository: SettingsRepository,
		private readonly aiService: AiService,
		private readonly credentialsService: CredentialsService,
		private readonly credentialsFinderService: CredentialsFinderService,
		private readonly instanceCredentialBroker: InstanceCredentialBroker,
		private readonly sandboxSettingsService: SandboxSettingsService,
		private readonly eventService: EventService,
		private readonly license: License,
		private readonly threadRepository: InstanceAiThreadRepository,
		private readonly cloudBrowserService: InstanceAiCloudBrowserService,
		private readonly credentialsOverwrites: CredentialsOverwrites,
		private readonly customModelEndpointConnection: CustomModelEndpointConnection,
		private readonly awsBedrockConnection: AwsBedrockConnection,
	) {
		this.config = globalConfig.instanceAi;
		this.deploymentConfig = globalConfig.deployment;
		this.securityConfig = globalConfig.security;
		this.environmentSandboxProvider = this.sandboxSettingsService.getProvider();
		this.environmentN8nSandboxServiceUrl = this.config.n8nSandboxServiceUrl;
		const { permissions, invalidEntries } = parseEnvironmentPermissions(this.config.permissions);
		this.environmentPermissions = permissions;
		this.invalidEnvironmentPermissions = invalidEntries;
	}

	/** Whether this instance is running on the cloud platform. */
	private get isCloud(): boolean {
		return this.deploymentConfig.type === 'cloud';
	}

	/** Whether the AI service proxy is active (model, search, sandbox managed externally). */
	isProxyEnabled(): boolean {
		return this.aiService.isProxyEnabled();
	}

	/** Load persisted settings from DB and apply to the singleton config. Call on module init. */
	async loadFromDb(): Promise<void> {
		const envSnapshot = {
			sandboxEnabled: this.config.sandboxEnabled,
			sandboxProvider: this.environmentSandboxProvider,
		};

		await this.reloadFromDb();
		// Surface the effective sandbox config so operators (and CI) can tell whether env vars
		// or a persisted DB setting are in effect — these can silently disagree.
		const c = this.config;
		const overridden =
			c.sandboxEnabled !== envSnapshot.sandboxEnabled ||
			c.sandboxProvider !== envSnapshot.sandboxProvider;
		const logger = Container.get(Logger).scoped('instance-ai');
		logger.info(
			`Sandbox: enabled=${c.sandboxEnabled} provider=${c.sandboxProvider}` +
				(overridden
					? ` (DB override; env was enabled=${envSnapshot.sandboxEnabled} provider=${envSnapshot.sandboxProvider})`
					: ' (from env)'),
		);
		const sandboxStatus = this.getSandboxStatus();
		if (sandboxStatus.unavailableReason) {
			logger.warn(`Sandbox unavailable: ${sandboxStatus.unavailableReason}`);
		}
		// Validate the trusted domains at startup, so a typo shows before the first run.
		this.getTrustedDomains();
		if (this.invalidEnvironmentPermissions.length > 0) {
			logger.warn(
				`Ignoring N8N_INSTANCE_AI_PERMISSIONS entries without a known action and mode, or with a repeated action: ${this.invalidEnvironmentPermissions.join(', ')}. Known actions: ${Object.keys(DEFAULT_INSTANCE_AI_PERMISSIONS).join(', ')}`,
			);
		}
		if (
			this.environmentSearchProvider === 'native' &&
			this.permissions.webSearch !== 'always_allow'
		) {
			logger.warn(
				`Native web search is off because webSearch=${this.permissions.webSearch}. To enable it, set webSearch=always_allow in N8N_INSTANCE_AI_PERMISSIONS.`,
			);
		}
		try {
			await this.keepEnabledIfInUse();
		} catch (error) {
			logger.warn('Failed to keep n8n Assistant on at startup', {
				error: ensureError(error).message,
			});
		}
	}

	/**
	 * Runs at startup. Enterprise defaults to off, but an instance that already uses the
	 * Assistant stays on.
	 * Threads are deleted with their user, so save the choice instead of re-checking them.
	 */
	private async keepEnabledIfInUse(): Promise<void> {
		if (this.enabled !== undefined || this.config.enabled !== undefined) return;
		if (!this.license.isEnterprisePlan() || !(await this.threadRepository.exists())) return;
		this.enabled = await this.withPersistedAdminSettings(async (ctx, persisted) => {
			if (persisted.enabled === undefined) {
				persisted.enabled = true;
				await this.settingsRepository.upsertByKey(
					ADMIN_SETTINGS_KEY,
					JSON.stringify(persisted),
					true,
					ctx,
				);
			}
			return persisted.enabled;
		});
	}

	// ── Admin settings ────────────────────────────────────────────────────

	async getAdminSettings({
		includeSearchCapability = true,
	} = {}): Promise<InstanceAiAdminSettingsResponse> {
		if (this.isCloud) {
			return this.buildAdminSettingsResponse({
				modelCredentialId: null,
				modelName: null,
				daytonaCredentialId: null,
				n8nSandboxCredentialId: null,
				searchCredentialId: null,
			});
		}
		if (this.aiService.isProxyEnabled()) {
			const n8nSandboxCredentialId = await this.instanceCredentialBroker.getAssignedCredentialId(
				INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY,
			);
			return this.buildAdminSettingsResponse({
				modelCredentialId: null,
				modelName: null,
				daytonaCredentialId: null,
				n8nSandboxCredentialId,
				searchCredentialId: null,
			});
		}

		const [modelSelection, daytonaCredentialId, n8nSandboxCredentialId, searchCredentialId] =
			await Promise.all([
				this.readAdminModelSelection({ includeSearchCapability }),
				this.instanceCredentialBroker.getAssignedCredentialId(
					INSTANCE_AI_DAYTONA_CREDENTIAL_POLICY,
				),
				this.instanceCredentialBroker.getAssignedCredentialId(
					INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY,
				),
				this.instanceCredentialBroker.getAssignedCredentialId(INSTANCE_AI_SEARCH_CREDENTIAL_POLICY),
			]);
		return this.buildAdminSettingsResponse({
			...modelSelection,
			daytonaCredentialId,
			n8nSandboxCredentialId,
			searchCredentialId,
		});
	}

	private buildAdminSettingsResponse(
		credentialSelection: AdminCredentialSelection & { searchNativeAvailable?: boolean },
	): InstanceAiAdminSettingsResponse {
		const c = this.config;
		const modelProvider = c.model.split('/', 1)[0] ?? '';
		const modelProviderApiKeyEnv = MODEL_PROVIDER_API_KEY_ENV.get(modelProvider);
		const isProxyEnabled = this.aiService.isProxyEnabled();
		const isManaged = this.isCloud || isProxyEnabled;
		const providerModelApiKeyConfigured = Boolean(
			modelProviderApiKeyEnv && process.env[modelProviderApiKeyEnv]?.trim(),
		);
		const modelConnectionEnvConfigured = this.hasEnvironmentModelConnection();
		const sandboxEnvConfigured = this.hasEnvironmentSandboxConnection();
		const searchEnvConfigured = this.hasEnvironmentSearchConnection();
		const searchProvider = this.environmentSearchProvider;
		const directEnvironmentConfig = !isManaged;
		const sandboxProvider = normalizeSandboxProvider(
			directEnvironmentConfig && sandboxEnvConfigured
				? this.environmentSandboxProvider
				: c.sandboxProvider,
		);
		return {
			enabled: this.isInstanceAiEnabled(),
			permissions: { ...this.permissions },
			mcpAccessEnabled: c.mcpAccessEnabled,
			sandboxEnabled: c.sandboxEnabled,
			sandboxEgressEnabled: c.sandboxEgressEnabled,
			sandboxProvider,
			daytonaCredentialId:
				isManaged || (directEnvironmentConfig && sandboxEnvConfigured)
					? null
					: credentialSelection.daytonaCredentialId,
			n8nSandboxCredentialId:
				this.isCloud || (directEnvironmentConfig && sandboxEnvConfigured)
					? null
					: credentialSelection.n8nSandboxCredentialId,
			searchCredentialId:
				isManaged || (directEnvironmentConfig && searchEnvConfigured)
					? null
					: credentialSelection.searchCredentialId,
			modelCredentialId:
				isManaged || (directEnvironmentConfig && modelConnectionEnvConfigured)
					? null
					: credentialSelection.modelCredentialId,
			modelName: isManaged || this.hasEnvironmentModelName() ? null : credentialSelection.modelName,
			modelApiFormat: this.adminModelApiFormat,
			modelEnvConfigured: modelConnectionEnvConfigured,
			sandboxEnvConfigured,
			searchEnvConfigured,
			searchDisabled:
				directEnvironmentConfig && searchEnvConfigured
					? searchProvider === 'disabled'
					: this.searchDisabled,
			searchNative:
				!isManaged && (searchEnvConfigured ? searchProvider === 'native' : this.searchNative),
			searchNativeAvailable: credentialSelection.searchNativeAvailable ?? false,
			n8nSandboxServiceUrl: this.environmentN8nSandboxServiceUrl
				? null
				: this.adminN8nSandboxServiceUrl,
			envManaged: {
				model: {
					provider: modelConnectionEnvConfigured,
					// A Bedrock model signs in and finds its endpoint with variables of its own.
					// A Bedrock or Foundry model uses its sign-in variables only when they're complete.
					apiKey:
						modelProvider === 'aws-bedrock' || modelProvider === 'azure-openai'
							? modelConnectionEnvConfigured
							: Boolean(c.modelApiKey.trim() || providerModelApiKeyConfigured),
					baseUrl: Boolean(
						(modelProvider === 'aws-bedrock' ? c.bedrockEndpoint : c.modelUrl).trim(),
					),
					model: this.hasEnvironmentModelName(),
					apiFormat: this.environmentModelApiFormat !== undefined,
				},
				sandbox: {
					provider: Boolean(readEnvValue('N8N_INSTANCE_AI_SANDBOX_PROVIDER')?.trim()),
					serviceUrl: Boolean(this.environmentN8nSandboxServiceUrl.trim()),
					apiKey:
						sandboxProvider === 'daytona'
							? Boolean(c.daytonaApiKey.trim())
							: Boolean(c.n8nSandboxServiceApiKey.trim()),
				},
				search: {
					provider: searchEnvConfigured,
					apiKey: searchProvider ? searchProvider === 'brave' : Boolean(c.braveSearchApiKey.trim()),
					url: searchProvider ? searchProvider === 'searxng' : Boolean(c.searxngUrl.trim()),
				},
				enabled: this.isEnvManagedSetting('enabled'),
				sandboxEnabled: this.isEnvManagedSetting('sandboxEnabled'),
				sandboxEgressEnabled: this.isEnvManagedSetting('sandboxEgressEnabled'),
				browserUseEnabled: this.isEnvManagedSetting('browserUseEnabled'),
				cloudBrowserEnabled: this.isEnvManagedSetting('cloudBrowserEnabled'),
				mcpAccessEnabled: this.isEnvManagedSetting('mcpAccessEnabled'),
				permissions: permissionKeys(this.environmentPermissions),
			},
			browserUseEnabled: this.isBrowserUseEnabled(),
			cloudBrowserEnabled: this.isCloudBrowserEnabled(),
			cloudBrowserSavedLoginsMode: this.cloudBrowserSavedLoginsMode,
			cloudBrowserSavedLoginSites: [...this.cloudBrowserSavedLoginSites],
		};
	}

	async updateAdminSettings(
		update: InstanceAiAdminSettingsUpdateRequest,
		user?: User,
	): Promise<InstanceAiAdminSettingsResponse> {
		this.rejectEnvironmentManagedFields(update);
		this.rejectManagedFields(
			update,
			InstanceAiSettingsService.MANAGED_ADMIN_FIELDS,
			this.deploymentLabel(),
		);
		if (this.isCloud) {
			this.rejectManagedFields(
				update,
				InstanceAiSettingsService.INSTANCE_CREDENTIAL_FIELDS,
				this.deploymentLabel(),
			);
			this.rejectManagedFields(
				update,
				[
					'modelName',
					'modelApiFormat',
					'sandboxProvider',
					'sandboxEnabled',
					'n8nSandboxServiceUrl',
					'searchDisabled',
					'searchNative',
				],
				this.deploymentLabel(),
			);
		} else if (this.aiService.isProxyEnabled()) {
			this.rejectManagedFields(
				update,
				['modelCredentialId', 'searchCredentialId', 'modelConnection', 'searchConnection'],
				this.deploymentLabel(),
			);
			this.rejectManagedFields(
				update,
				[
					'modelName',
					'modelApiFormat',
					'sandboxEnabled',
					'n8nSandboxServiceUrl',
					'searchDisabled',
					'searchNative',
				],
				this.deploymentLabel(),
			);
			if (update.daytonaCredentialId !== null) {
				this.rejectManagedFields(update, ['daytonaCredentialId'], this.deploymentLabel());
			}
			if (update.sandboxConnection?.type === 'daytonaApi') {
				this.rejectManagedFields(update, ['sandboxConnection'], this.deploymentLabel());
			}
		}
		if (update.cloudBrowserEnabled === true && !(await this.cloudBrowserService.isAvailable())) {
			throw new UnprocessableRequestError('The cloud browser is not available on this instance');
		}
		if (update.cloudBrowserSavedLoginSites) {
			update.cloudBrowserSavedLoginSites = await toSavedLoginSites(
				update.cloudBrowserSavedLoginSites,
			);
		}

		const {
			modelCredentialId: initialModelCredentialId,
			daytonaCredentialId: initialDaytonaCredentialId,
			n8nSandboxCredentialId: initialN8nSandboxCredentialId,
			searchCredentialId: initialSearchCredentialId,
			modelConnection,
			sandboxConnection,
			searchConnection,
			...settingsUpdate
		} = update;
		const savesWithoutSwitch = modelConnection?.use === false;
		if (savesWithoutSwitch && modelConnection?.id === undefined) {
			throw new UnprocessableRequestError('modelConnection.use requires modelConnection.id');
		}
		/** The model of a connection that is saved and not put in use. */
		let unusedConnectionModel: ConnectionModelUpdate | undefined;
		let modelCredentialId = initialModelCredentialId;
		let daytonaCredentialId = initialDaytonaCredentialId;
		let n8nSandboxCredentialId = initialN8nSandboxCredentialId;
		let searchCredentialId = initialSearchCredentialId;
		if (settingsUpdate.searchNative === true) {
			if (
				settingsUpdate.searchDisabled ||
				searchConnection ||
				typeof searchCredentialId === 'string'
			) {
				throw new UnprocessableRequestError('Select only one web search option');
			}
			settingsUpdate.searchDisabled = false;
			searchCredentialId = null;
		} else if (settingsUpdate.searchDisabled === true) {
			if (searchConnection) {
				throw new UnprocessableRequestError(
					'Cannot disable web search while configuring a search connection',
				);
			}
			searchCredentialId = null;
			settingsUpdate.searchNative = false;
		} else if (searchConnection || typeof searchCredentialId === 'string') {
			settingsUpdate.searchDisabled = false;
			settingsUpdate.searchNative = false;
		}
		this.rejectConnectionConflicts(update);

		// The service URL is a part of the n8n Sandbox connection
		const changesSandboxServiceUrl =
			update.n8nSandboxServiceUrl !== undefined &&
			update.n8nSandboxServiceUrl !== this.adminN8nSandboxServiceUrl;
		if (
			modelConnection !== undefined ||
			sandboxConnection !== undefined ||
			searchConnection !== undefined ||
			changesSandboxServiceUrl
		) {
			if (!user || !hasGlobalScope(user, 'credential:manageInstance')) {
				throw new ForbiddenError('You do not have permission to manage provider connections');
			}
		}
		if (modelConnection && !savesWithoutSwitch) {
			const modelName =
				settingsUpdate.modelName === undefined
					? (await this.readAdminModelSelection()).modelName
					: settingsUpdate.modelName;
			if (modelName === null) {
				throw new UnprocessableRequestError(
					'modelName must be set together with modelCredentialId',
				);
			}
		}
		const [modelPrepared, searchPrepared, sandboxPrepared] = user
			? await Promise.all([
					this.prepareConnection(
						INSTANCE_AI_MODEL_CREDENTIAL_POLICY,
						INSTANCE_AI_LEGACY_MODEL_CONNECTION_NAME,
						modelConnection,
						{ targetId: modelConnection?.id, name: modelConnection?.name },
					),
					this.prepareConnection(
						INSTANCE_AI_SEARCH_CREDENTIAL_POLICY,
						'n8n Assistant web search',
						searchConnection,
					),
					this.prepareSandboxConnection(sandboxConnection),
				])
			: [undefined, undefined, undefined];
		this.validateAdminSettingsUpdate(
			update,
			this.snapshotAdminSettings(),
			sandboxConnection === null
				? this.environmentSandboxProvider
				: sandboxConnection?.type === 'daytonaApi'
					? 'daytona'
					: sandboxConnection?.type === 'httpHeaderAuth'
						? 'n8n-sandbox'
						: settingsUpdate.sandboxProvider,
		);
		await this.runConnectionHooks([modelPrepared, searchPrepared, sandboxPrepared]);
		const createdConnections: CreatedConnection[] = [];
		const { previous, stored, next, credentialSelection, previousSelection, available } =
			await this.dbLockService.withLockContext(DbLock.INSTANCE_AI_SETTINGS, async (ctx) => {
				if (user && modelConnection !== undefined) {
					const assignedId = savesWithoutSwitch
						? await this.instanceCredentialBroker.getAssignedCredentialId(
								INSTANCE_AI_MODEL_CREDENTIAL_POLICY,
								ctx,
							)
						: null;
					const writtenId = await this.upsertConnection(
						user,
						INSTANCE_AI_MODEL_CREDENTIAL_POLICY,
						modelConnection,
						ctx,
						createdConnections,
						modelPrepared,
					);
					if (savesWithoutSwitch && writtenId !== null && writtenId !== assignedId) {
						// The assignment and the instance model stay. The model goes to the record of this connection.
						unusedConnectionModel = {
							id: writtenId,
							...(settingsUpdate.modelName ? { modelName: settingsUpdate.modelName } : {}),
							...(settingsUpdate.modelApiFormat
								? { modelApiFormat: settingsUpdate.modelApiFormat }
								: {}),
						};
						delete settingsUpdate.modelName;
						delete settingsUpdate.modelApiFormat;
					} else {
						modelCredentialId = writtenId;
					}
				}
				if (user && searchConnection !== undefined) {
					searchCredentialId = await this.upsertConnection(
						user,
						INSTANCE_AI_SEARCH_CREDENTIAL_POLICY,
						searchConnection,
						ctx,
						createdConnections,
						searchPrepared,
					);
				}
				if (user && sandboxConnection !== undefined) {
					const sandbox = await this.upsertSandboxConnection(
						user,
						sandboxConnection,
						ctx,
						createdConnections,
						sandboxPrepared,
					);
					daytonaCredentialId = sandbox.daytonaCredentialId;
					n8nSandboxCredentialId = sandbox.n8nSandboxCredentialId;
					if (sandbox.sandboxProvider) settingsUpdate.sandboxProvider = sandbox.sandboxProvider;
				}

				const updateCredentialAssignment = async (
					credentialUse: InstanceCredentialUse,
					credentialId: string | null | undefined,
				) => {
					if (credentialId === undefined) return;
					if (credentialId === null) {
						await this.instanceCredentialBroker.clearForUse(credentialUse, ctx);
					} else {
						await this.instanceCredentialBroker.assignForUse(credentialUse, credentialId, ctx);
					}
				};
				const persisted = this.parsePersistedAdminSettings(
					(await this.settingsRepository.findByKeyInContext(ADMIN_SETTINGS_KEY, ctx))?.value,
				);
				const current = this.withEnvironmentSwitches(
					this.mergeAdminSettings(this.snapshotAdminSettings(), persisted),
				);
				const [
					currentModelCredentialId,
					currentDaytonaCredentialId,
					currentN8nCredentialId,
					currentSearchCredentialId,
				] = await Promise.all([
					this.instanceCredentialBroker.getAssignedCredentialId(
						INSTANCE_AI_MODEL_CREDENTIAL_POLICY,
						ctx,
					),
					this.instanceCredentialBroker.getAssignedCredentialId(
						INSTANCE_AI_DAYTONA_CREDENTIAL_POLICY,
						ctx,
					),
					this.instanceCredentialBroker.getAssignedCredentialId(
						INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY,
						ctx,
					),
					this.instanceCredentialBroker.getAssignedCredentialId(
						INSTANCE_AI_SEARCH_CREDENTIAL_POLICY,
						ctx,
					),
				]);
				// A switch without a model takes the model that the next connection ran last
				const nextRecord =
					modelCredentialId && modelCredentialId !== currentModelCredentialId
						? persisted.modelByCredentialId?.[modelCredentialId]
						: undefined;
				if (nextRecord && settingsUpdate.modelName === undefined) {
					settingsUpdate.modelName = nextRecord.modelName;
					settingsUpdate.modelApiFormat ??= nextRecord.modelApiFormat;
				}
				const nextDaytonaCredentialId =
					daytonaCredentialId === undefined ? currentDaytonaCredentialId : daytonaCredentialId;
				const nextN8nCredentialId =
					n8nSandboxCredentialId === undefined ? currentN8nCredentialId : n8nSandboxCredentialId;
				const nextSearchCredentialId =
					searchCredentialId === undefined ? currentSearchCredentialId : searchCredentialId;
				const clearsSandboxConnection =
					(sandboxConnection !== undefined ||
						daytonaCredentialId !== undefined ||
						n8nSandboxCredentialId !== undefined) &&
					nextDaytonaCredentialId === null &&
					nextN8nCredentialId === null;
				const assignsSandboxConnection =
					(sandboxConnection !== undefined ||
						daytonaCredentialId !== undefined ||
						n8nSandboxCredentialId !== undefined) &&
					(nextDaytonaCredentialId !== null || nextN8nCredentialId !== null);
				if (assignsSandboxConnection && !this.isEnvManagedSetting('sandboxEnabled')) {
					settingsUpdate.sandboxEnabled = true;
				}
				this.validateAdminSettingsUpdate(
					settingsUpdate,
					current,
					clearsSandboxConnection
						? this.environmentSandboxProvider
						: settingsUpdate.sandboxProvider,
				);
				const previous = this.snapshotAdminSettings();
				const next = this.mergeAdminSettings(persisted, settingsUpdate);
				if (clearsSandboxConnection) delete next.sandboxProvider;
				if (clearsSavedLoginSites(current, settingsUpdate)) next.cloudBrowserSavedLoginSites = [];

				const nextModelCredentialId =
					modelCredentialId === undefined ? currentModelCredentialId : modelCredentialId;
				const nextModelName =
					settingsUpdate.modelName !== undefined
						? settingsUpdate.modelName
						: modelCredentialId === null
							? null
							: current.modelName;
				if (modelCredentialId !== undefined || settingsUpdate.modelName !== undefined) {
					const hasCredential =
						nextModelCredentialId !== null && nextModelCredentialId !== undefined;
					const hasModelName = nextModelName !== null && nextModelName !== undefined;
					if (hasCredential && !hasModelName) {
						throw new UnprocessableRequestError(
							'modelName must be set together with modelCredentialId',
						);
					}
					if (hasModelName && !hasCredential && !this.hasEnvironmentModelConnection()) {
						throw new UnprocessableRequestError('modelName requires modelCredentialId');
					}
				}
				next.modelName = nextModelName ?? null;
				next.modelByCredentialId = withConnectionModels(
					persisted.modelByCredentialId,
					// A connection from before the records existed gets its record before a switch away from it
					currentModelCredentialId &&
						current.modelName &&
						!persisted.modelByCredentialId?.[currentModelCredentialId]
						? {
								id: currentModelCredentialId,
								modelName: current.modelName,
								modelApiFormat: current.modelApiFormat ?? 'auto',
							}
						: undefined,
					nextModelCredentialId && next.modelName
						? {
								id: nextModelCredentialId,
								modelName: next.modelName,
								modelApiFormat: next.modelApiFormat ?? 'auto',
							}
						: undefined,
					unusedConnectionModel,
				);

				await updateCredentialAssignment(INSTANCE_AI_MODEL_CREDENTIAL_POLICY, modelCredentialId);
				await updateCredentialAssignment(
					INSTANCE_AI_DAYTONA_CREDENTIAL_POLICY,
					daytonaCredentialId,
				);
				await updateCredentialAssignment(
					INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY,
					n8nSandboxCredentialId,
				);
				await updateCredentialAssignment(INSTANCE_AI_SEARCH_CREDENTIAL_POLICY, searchCredentialId);
				if (typeof modelCredentialId === 'string') {
					await this.validateAssignedServiceCredential(INSTANCE_AI_MODEL_CREDENTIAL_POLICY, ctx);
				}
				if (typeof daytonaCredentialId === 'string') {
					await this.validateAssignedServiceCredential(INSTANCE_AI_DAYTONA_CREDENTIAL_POLICY, ctx);
				}
				if (typeof n8nSandboxCredentialId === 'string') {
					await this.validateAssignedServiceCredential(
						INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY,
						ctx,
					);
				}
				if (typeof searchCredentialId === 'string') {
					await this.validateAssignedServiceCredential(INSTANCE_AI_SEARCH_CREDENTIAL_POLICY, ctx);
				}
				const searchNativeAvailable = Boolean(await this.nativeSearchModel(next, ctx));
				if (settingsUpdate.searchNative) {
					if (!searchNativeAvailable) {
						throw new UnprocessableRequestError(
							'The selected model does not support native web search',
						);
					}
					if (
						this.withEnvironmentPermissions(next.permissions ?? {}).webSearch !== 'always_allow'
					) {
						throw new UnprocessableRequestError(
							'Native web search requires the Always allow permission',
						);
					}
				}
				await this.settingsRepository.upsertByKey(
					ADMIN_SETTINGS_KEY,
					JSON.stringify(next),
					true,
					ctx,
				);
				return {
					previous,
					stored: current,
					available: searchNativeAvailable,
					next,
					credentialSelection: {
						modelCredentialId: nextModelCredentialId ?? null,
						modelName: next.modelName ?? null,
						daytonaCredentialId: nextDaytonaCredentialId,
						n8nSandboxCredentialId: nextN8nCredentialId,
						searchCredentialId: nextSearchCredentialId,
						searchNative: next.searchNative === true,
					} satisfies AdminCredentialSelection,
					previousSelection: {
						modelCredentialId: currentModelCredentialId,
						modelName: current.modelName ?? null,
						daytonaCredentialId: currentDaytonaCredentialId,
						n8nSandboxCredentialId: currentN8nCredentialId,
						searchCredentialId: currentSearchCredentialId,
						searchNative: current.searchNative === true,
					} satisfies AdminCredentialSelection,
				};
			});
		this.applyAdminSettings(next);
		// Emitted after the commit, so a rolled-back update records no credential.
		if (user) this.emitConnectionsCreated(user, createdConnections);
		const applied = this.snapshotAdminSettings();
		const connectionsUpdated = {
			model: modelConnection !== undefined && modelConnection !== null,
			sandbox: sandboxConnection !== undefined && sandboxConnection !== null,
			search: searchConnection !== undefined && searchConnection !== null,
		};
		this.emitSettingsUpdated(previous, applied, {
			previous: previousSelection,
			next: credentialSelection,
			connectionsUpdated,
		});
		if (user) {
			// Read under the lock: this main's own snapshot can lag a save made on another main.
			// Only the keys of the snapshot: the stored row can hold keys that older versions saved.
			const keys = new Set([...Object.keys(previous), ...Object.keys(applied)]);
			const storedPrevious = Object.fromEntries(
				Object.entries(this.withEnvironmentOverrides(stored)).filter(([key]) => keys.has(key)),
			);
			// The snapshot leaves out the API format, and a missing format means `auto`.
			this.emitAdminSettingsSaved(
				user,
				{
					...storedPrevious,
					modelApiFormat: stored.modelApiFormat ?? 'auto',
					...previousSelection,
				},
				{ ...applied, modelApiFormat: this.adminModelApiFormat, ...credentialSelection },
				connectionsUpdated,
			);
		}

		return this.buildAdminSettingsResponse({
			...credentialSelection,
			searchNativeAvailable: available,
		});
	}

	/** Connection payloads and raw credential-id fields are mutually exclusive per use. */
	private rejectConnectionConflicts(update: InstanceAiAdminSettingsUpdateRequest): void {
		const conflicts: Array<[string, string, boolean]> = [
			['modelConnection', 'modelCredentialId', update.modelCredentialId !== undefined],
			['sandboxConnection', 'daytonaCredentialId', update.daytonaCredentialId !== undefined],
			['sandboxConnection', 'n8nSandboxCredentialId', update.n8nSandboxCredentialId !== undefined],
			['searchConnection', 'searchCredentialId', update.searchCredentialId !== undefined],
		];
		for (const [connectionField, idField, idPresent] of conflicts) {
			const connectionPresent = (update as Record<string, unknown>)[connectionField] !== undefined;
			if (connectionPresent && idPresent) {
				throw new UnprocessableRequestError(
					`Cannot combine ${connectionField} with ${idField} in one update`,
				);
			}
		}
	}

	/** Records provider connections that an admin created, as the credentials controller does. */
	private emitConnectionsCreated(user: User, connections: CreatedConnection[]): void {
		for (const { credential, data } of connections) {
			// The update is committed, so a failure here must not fail the request.
			try {
				this.eventService.emit('credentials-created', {
					user,
					credentialType: credential.type,
					credentialId: credential.id,
					credentialName: credential.name,
					credentialDescriptionLength: credential.description?.length ?? 0,
					publicApi: false,
					isDynamic: credential.isResolvable ?? false,
					...getCredentialEventFlags(this.credentialsOverwrites, credential.type, data),
				});
			} catch (error) {
				Container.get(Logger)
					.scoped('instance-ai')
					.warn('Failed to emit credentials-created for a provider connection', {
						credentialId: credential.id,
						error: ensureError(error).message,
					});
			}
		}
	}

	/**
	 * Creates or updates the credential behind a connection. Returns the credential
	 * id to assign (null clears). Credential rows remain reusable when an assignment
	 * is replaced or cleared. A new credential is added to `created`.
	 */
	private async upsertConnection(
		user: User,
		policy: InstanceCredentialUse,
		connection: InstanceAiConnectionUpdate | null,
		ctx: OperationContext,
		created: CreatedConnection[],
		prepared?: PreparedConnection,
	): Promise<string | null> {
		if (connection === null) return null;
		if (!prepared?.encryptedData) {
			throw new UnexpectedError('Prepared provider connection is missing encrypted data');
		}

		const current = await this.resolveCurrentConnection(policy, prepared.targetId, ctx);

		if (
			(current?.id ?? null) !== prepared.expectedCredentialId ||
			current?.name !== prepared.expectedCredentialName ||
			current?.type !== prepared.expectedCredentialType ||
			(current !== null &&
				current !== undefined &&
				!isDeepStrictEqual(current.data, prepared.expectedCredentialData))
		) {
			throw new ConflictError('Provider connection changed; retry');
		}

		const data = connection.data as ICredentialDataDecryptedObject;
		if (current && current.type === connection.type) {
			await this.credentialsService.updateInstanceCredential(
				user,
				current.id,
				{ name: prepared.credential.name, type: current.type, data },
				ctx,
				{ skipExternalHooks: true, encryptedData: prepared.encryptedData },
			);
			return current.id;
		}

		const dto: CreateCredentialDto = {
			name: prepared.credential.name,
			type: connection.type,
			data: connection.data,
			usageScope: 'instance',
		};
		const credential = await this.credentialsService.createInstanceCredential(dto, user, ctx, {
			skipExternalHooks: true,
			encryptedData: prepared.encryptedData,
		});
		created.push({ credential, data: dto.data });
		return credential.id;
	}

	/**
	 * The connection that a payload writes to: the connection that it names, or the
	 * assigned connection when it names none. `null` when the payload creates one.
	 */
	private async resolveCurrentConnection(
		policy: InstanceCredentialUse,
		targetId: string | null | undefined,
		ctx?: OperationContext,
	): Promise<ResolvedInstanceCredential | null> {
		if (targetId === null) return null;
		if (targetId !== undefined) {
			return await this.instanceCredentialBroker.readAvailable(policy, targetId, ctx);
		}
		// A current assignment outside the allowed types (legacy data) is replaced, not fatal.
		try {
			return await this.instanceCredentialBroker.readAssigned(policy, ctx);
		} catch (error) {
			if (!(error instanceof UnprocessableRequestError)) throw error;
			return null;
		}
	}

	private async prepareConnection(
		policy: InstanceCredentialUse,
		name: string,
		connection: InstanceAiConnectionUpdate | null | undefined,
		target: { targetId?: string | null; name?: string } = {},
	): Promise<PreparedConnection | undefined> {
		if (!connection) return undefined;
		if (!policy.credentialTypes.includes(connection.type)) {
			throw new UnprocessableRequestError(
				`Connection type "${connection.type}" is not supported for "${policy.id}"`,
			);
		}

		// The connection that gives the redacted values, and that an update writes to
		const current = await this.resolveCurrentConnection(policy, target.targetId);
		if (typeof target.targetId === 'string' && current?.type !== connection.type) {
			throw new UnprocessableRequestError(
				'Provider connection type cannot be changed. Create a new connection instead.',
			);
		}

		const data =
			current?.type === connection.type
				? this.credentialsService.unredact(
						connection.data as ICredentialDataDecryptedObject,
						current.data,
						this.credentialsService.getCredentialTypeProperties(connection.type),
					)
				: (connection.data as ICredentialDataDecryptedObject);
		validateInstanceAiCredential(policy, { type: connection.type, data });
		const existing =
			current?.type === connection.type ? { id: current.id, name: current.name } : null;
		return {
			event: existing ? 'update' : 'create',
			targetId: target.targetId,
			restoredFromSaved: existing !== null && !isDeepStrictEqual(data, connection.data),
			expectedCredentialId: current?.id ?? null,
			expectedCredentialName: current?.name,
			expectedCredentialType: current?.type,
			expectedCredentialData: current?.data,
			credential: {
				id: existing?.id ?? null,
				name: target.name ?? existing?.name ?? name,
				type: connection.type,
				data,
			},
		};
	}

	private async prepareSandboxConnection(
		connection: InstanceAiConnectionUpdate | null | undefined,
	): Promise<PreparedConnection | undefined> {
		if (!connection) return undefined;
		const policy =
			connection.type === 'daytonaApi'
				? INSTANCE_AI_DAYTONA_CREDENTIAL_POLICY
				: connection.type === 'httpHeaderAuth'
					? INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY
					: undefined;
		if (!policy) {
			throw new UnprocessableRequestError(
				`Connection type "${connection.type}" is not supported for the sandbox`,
			);
		}
		return await this.prepareConnection(policy, 'n8n Assistant sandbox', connection);
	}

	private async runConnectionHooks(
		preparedConnections: Array<PreparedConnection | undefined>,
	): Promise<void> {
		for (const prepared of preparedConnections) {
			if (prepared) {
				prepared.encryptedData = await this.credentialsService.runInstanceCredentialHooks(
					prepared.event,
					prepared.credential,
				);
			}
		}
	}

	/** The sandbox connection type picks the provider; the other slot is cleared. */
	private async upsertSandboxConnection(
		user: User,
		connection: InstanceAiConnectionUpdate | null,
		ctx: OperationContext,
		created: CreatedConnection[],
		prepared?: PreparedConnection,
	): Promise<{
		daytonaCredentialId: string | null;
		n8nSandboxCredentialId: string | null;
		sandboxProvider?: InstanceAiSandboxProvider;
	}> {
		if (connection === null) {
			return {
				daytonaCredentialId: await this.upsertConnection(
					user,
					INSTANCE_AI_DAYTONA_CREDENTIAL_POLICY,
					null,
					ctx,
					created,
				),
				n8nSandboxCredentialId: await this.upsertConnection(
					user,
					INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY,
					null,
					ctx,
					created,
				),
			};
		}
		if (connection.type === 'daytonaApi') {
			return {
				daytonaCredentialId: await this.upsertConnection(
					user,
					INSTANCE_AI_DAYTONA_CREDENTIAL_POLICY,
					connection,
					ctx,
					created,
					prepared,
				),
				n8nSandboxCredentialId: await this.upsertConnection(
					user,
					INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY,
					null,
					ctx,
					created,
				),
				sandboxProvider: 'daytona',
			};
		}
		if (connection.type === 'httpHeaderAuth') {
			return {
				n8nSandboxCredentialId: await this.upsertConnection(
					user,
					INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY,
					connection,
					ctx,
					created,
					prepared,
				),
				daytonaCredentialId: await this.upsertConnection(
					user,
					INSTANCE_AI_DAYTONA_CREDENTIAL_POLICY,
					null,
					ctx,
					created,
				),
				sandboxProvider: 'n8n-sandbox',
			};
		}
		throw new UnprocessableRequestError(
			`Connection type "${connection.type}" is not supported for the sandbox`,
		);
	}

	async reloadFromDb(): Promise<void> {
		const previous = this.snapshotAdminSettings();
		const persisted = await this.readPersistedAdminSettings();
		this.applyAdminSettings(persisted);
		this.emitSettingsUpdated(previous, this.snapshotAdminSettings());
	}

	// ── Shared accessors ──────────────────────────────────────────────────

	/** Restores redacted fields from the assigned credential without sending them to the client. */
	async resolveModelConnectionForVerification(
		connection: InstanceAiModelConnectionUpdate,
		user: User,
	): Promise<InstanceAiConnectionUpdate> {
		// With an ID, the redacted fields come from that connection, not from the assigned one
		const prepared = await this.prepareConnection(
			INSTANCE_AI_MODEL_CREDENTIAL_POLICY,
			INSTANCE_AI_LEGACY_MODEL_CONNECTION_NAME,
			connection,
			{ targetId: connection?.id },
		);
		return await this.connectionForVerification(prepared, user);
	}

	async resolveSandboxConnectionForVerification(
		connection: InstanceAiConnectionUpdate,
		user: User,
	): Promise<InstanceAiConnectionUpdate> {
		const prepared = await this.prepareSandboxConnection(connection);
		return await this.connectionForVerification(prepared, user);
	}

	async resolveSearchConnectionForVerification(
		connection: InstanceAiConnectionUpdate,
		user: User,
	): Promise<InstanceAiConnectionUpdate> {
		const prepared = await this.prepareConnection(
			INSTANCE_AI_SEARCH_CREDENTIAL_POLICY,
			'n8n Assistant web search',
			connection,
		);
		return await this.connectionForVerification(prepared, user);
	}

	private async connectionForVerification(
		prepared: PreparedConnection | undefined,
		user: User,
	): Promise<InstanceAiConnectionUpdate> {
		if (!prepared) throw new UnexpectedError('Prepared provider connection is missing');
		const { id, type, data } = prepared.credential;
		// Verification sends the restored secret to the provider.
		if (prepared.restoredFromSaved && id) {
			await this.instanceCredentialBroker.enforceUse({ id, type }, user);
		}
		return { type, data };
	}

	/** The saved model connections, each with the model that it ran last. */
	async listInstanceModelCredentials(user?: User): Promise<InstanceAiProviderConnection[]> {
		if (this.isCloud || this.aiService.isProxyEnabled()) return [];
		const instanceCredentials = await this.instanceCredentialBroker.listForUse(
			INSTANCE_AI_MODEL_CREDENTIAL_POLICY,
		);
		const { assignedId, persisted } = await this.withPersistedAdminSettings(
			async (ctx, settings) => ({
				assignedId: await this.instanceCredentialBroker.getAssignedCredentialId(
					INSTANCE_AI_MODEL_CREDENTIAL_POLICY,
					ctx,
				),
				persisted: settings,
			}),
		);
		// The detail comes from the connection data, which only this scope can read
		const detailUser = user && hasGlobalScope(user, 'credential:manageInstance') ? user : undefined;
		return await Promise.all(
			instanceCredentials.map(async ({ id, name, type }) => {
				const record =
					persisted.modelByCredentialId?.[id] ??
					(id === assignedId && persisted.modelName
						? { modelName: persisted.modelName, modelApiFormat: persisted.modelApiFormat }
						: undefined);
				return {
					id,
					name,
					type,
					modelName: record?.modelName ?? null,
					modelApiFormat: record?.modelApiFormat ?? 'auto',
					...(detailUser ? { detail: await this.readConnectionDetail(id) } : {}),
				};
			}),
		);
	}

	private async readConnectionDetail(id: string): Promise<string | null> {
		try {
			const { type, data } = await this.instanceCredentialBroker.readAvailable(
				INSTANCE_AI_MODEL_CREDENTIAL_POLICY,
				id,
			);
			return modelConnectionDetail(type, readSavedCredentialData(type, data));
		} catch {
			return null;
		}
	}

	async listInstanceServiceCredentials(): Promise<InstanceAiProviderConnection[]> {
		if (this.isCloud) return [];
		const policies = this.aiService.isProxyEnabled()
			? [INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY]
			: [
					INSTANCE_AI_DAYTONA_CREDENTIAL_POLICY,
					INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY,
					INSTANCE_AI_SEARCH_CREDENTIAL_POLICY,
				];
		const credentials = await Promise.all(
			policies.map(async (policy) => await this.instanceCredentialBroker.listForUse(policy)),
		);
		return credentials.flat().map((c) => ({
			id: c.id,
			name: c.name,
			type: c.type,
		}));
	}

	async resolveDaytonaConfig(): Promise<{ apiUrl?: string; apiKey?: string }> {
		const { daytonaApiUrl, daytonaApiKey } = this.config;
		const envConfig = {
			apiUrl: daytonaApiUrl || undefined,
			apiKey: daytonaApiKey || undefined,
		};
		if (
			this.aiService.isProxyEnabled() ||
			(this.isDirectSelfManaged() &&
				this.environmentSandboxProvider === 'daytona' &&
				this.hasEnvironmentSandboxConnection())
		) {
			return envConfig;
		}
		return await this.sandboxSettingsService.resolveDaytonaConfig();
	}

	async resolveN8nSandboxConfig(): Promise<{ serviceUrl?: string; apiKey?: string }> {
		if (
			this.isDirectSelfManaged() &&
			this.environmentSandboxProvider === 'n8n-sandbox' &&
			this.hasEnvironmentSandboxConnection()
		) {
			const { n8nSandboxServiceUrl, n8nSandboxServiceApiKey } = this.config;
			return {
				serviceUrl: n8nSandboxServiceUrl || undefined,
				apiKey: n8nSandboxServiceApiKey || undefined,
			};
		}
		return await this.sandboxSettingsService.resolveN8nSandboxConfig();
	}

	/** Native search uses the instance model only, never a user's fallback credential. */
	async isNativeSearchEnabled(): Promise<boolean> {
		if (!this.isDirectSelfManaged() || this.permissions.webSearch !== 'always_allow') return false;
		const fromEnv = this.environmentSearchProvider === 'native';
		if (
			!fromEnv &&
			(!this.searchNative || this.searchDisabled || this.hasEnvironmentSearchConnection())
		)
			return false;
		return await this.withPersistedAdminSettings(async (ctx, settings) => {
			if (this.withEnvironmentPermissions(settings.permissions ?? {}).webSearch !== 'always_allow')
				return false;
			if (
				!fromEnv &&
				(settings.searchNative !== true ||
					settings.searchDisabled ||
					(await this.instanceCredentialBroker.getAssignedCredentialId(
						INSTANCE_AI_SEARCH_CREDENTIAL_POLICY,
						ctx,
					)))
			)
				return false;
			return Boolean(await this.nativeSearchModel(settings, ctx));
		});
	}

	/** A connection check can run before the admin saves the search choice. */
	async resolveNativeSearchModel(): Promise<ModelConfig | null> {
		if (
			this.environmentPermissions.webSearch &&
			this.environmentPermissions.webSearch !== 'always_allow'
		)
			return null;
		return await this.withPersistedAdminSettings(
			async (ctx, settings) => await this.nativeSearchModel(settings, ctx),
		);
	}

	private async nativeSearchModel(
		settings: PersistedAdminSettings,
		ctx: OperationContext,
	): Promise<ModelConfig | null> {
		if (!this.isDirectSelfManaged()) return null;
		if (this.hasEnvironmentSearchConnection() && this.environmentSearchProvider !== 'native')
			return null;
		const format = this.environmentModelApiFormat ?? settings.modelApiFormat;
		let modelName: string;
		let provider: string;
		let url: string;
		let credential: ResolvedInstanceCredential | null = null;
		if (this.hasEnvironmentModelConnection()) {
			provider = this.config.model.split('/', 1)[0];
			modelName =
				this.hasEnvironmentModelName() || !settings.modelName
					? this.extractModelName(this.config.model)
					: settings.modelName;
			url = this.config.modelUrl;
			const keyEnv = MODEL_PROVIDER_API_KEY_ENV.get(provider);
			if (!this.config.modelApiKey.trim() && !(keyEnv && process.env[keyEnv]?.trim())) return null;
		} else {
			if (!settings.modelName) return null;
			modelName = settings.modelName;
			credential = await this.resolveServiceCredential(
				INSTANCE_AI_MODEL_CREDENTIAL_POLICY,
				'model',
				ctx,
			);
			if (
				!credential ||
				(credential.type !== 'openAiApi' && credential.type !== 'anthropicApi') ||
				typeof credential.data.apiKey !== 'string' ||
				!credential.data.apiKey.trim()
			)
				return null;
			provider = CREDENTIAL_TO_MODEL_PROVIDER[credential.type];
			url = typeof credential.data.url === 'string' ? credential.data.url : '';
		}
		if (!supportsInstanceAiNativeSearch(provider, modelName, format)) return null;
		const baseUrl =
			url || process.env[provider === 'openai' ? 'OPENAI_BASE_URL' : 'ANTHROPIC_BASE_URL'];
		const officialUrls =
			provider === 'openai'
				? ['https://api.openai.com/v1']
				: ['https://api.anthropic.com', 'https://api.anthropic.com/v1'];
		if (baseUrl && !officialUrls.includes(baseUrl.replace(/\/+$/, ''))) return null;
		return credential
			? this.buildModelConfig(credential.type, credential.data, modelName, format)
			: this.envVarModelConfigForModel(`${provider}/${modelName}`);
	}

	async resolveSearchConfig(): Promise<{ braveApiKey?: string; searxngUrl?: string }> {
		const { braveSearchApiKey, searxngUrl } = this.config;
		switch (this.environmentSearchProvider) {
			case 'native':
			case 'disabled':
				return {};
			case 'brave':
				return { braveApiKey: braveSearchApiKey };
			case 'searxng':
				return { searxngUrl };
		}
		const envConfig = {
			braveApiKey: braveSearchApiKey || undefined,
			searxngUrl: searxngUrl || undefined,
		};
		if (this.isDirectSelfManaged() && this.hasEnvironmentSearchConnection()) return envConfig;
		const resolved = await this.resolveServiceCredential(
			INSTANCE_AI_SEARCH_CREDENTIAL_POLICY,
			'search',
		);
		if (!resolved) return envConfig;
		const { type, data } = resolved;
		if (type === 'braveSearchApi' && typeof data.apiKey === 'string' && data.apiKey) {
			return { braveApiKey: data.apiKey };
		}
		if (type === 'searXngApi' && typeof data.apiUrl === 'string' && data.apiUrl) {
			return { searxngUrl: data.apiUrl };
		}
		this.warnCredentialFallback(
			'search',
			INSTANCE_AI_SEARCH_CREDENTIAL_POLICY.id,
			'Credential data is incomplete',
		);
		return envConfig;
	}

	private async validateAssignedServiceCredential(
		policy: InstanceCredentialUse,
		ctx: OperationContext,
	): Promise<void> {
		const resolved = await this.instanceCredentialBroker.readAssigned(policy, ctx);
		if (!resolved) return;
		validateInstanceAiCredential(policy, { type: resolved.type, data: resolved.data });
	}

	/**
	 * With `verifier`, the credential policy of that user applies, and a block fails the check:
	 * a fallback to the environment would hide why the saved connection does not work.
	 */
	private async resolveServiceCredential(
		policy: InstanceCredentialUse,
		service: string,
		ctx?: OperationContext,
		verifier?: User,
	): Promise<ResolvedInstanceCredential | null> {
		if (this.isCloud || this.aiService.isProxyEnabled()) return null;
		const resolved = verifier
			? this.readAssignedForVerification(policy, verifier, ctx)
			: ctx
				? this.instanceCredentialBroker.resolveForUse(policy, ctx)
				: this.instanceCredentialBroker.resolveForUse(policy);
		return await resolved.catch((error: unknown) => {
			if (verifier && error instanceof PolicyViolationError) throw error;
			this.warnCredentialFallback(service, policy.id, ensureError(error).message);
			return null;
		});
	}

	private async readAssignedForVerification(
		policy: InstanceCredentialUse,
		verifier: User,
		ctx?: OperationContext,
	): Promise<ResolvedInstanceCredential | null> {
		const assigned = await this.instanceCredentialBroker.readAssigned(policy, ctx);
		if (assigned) await this.instanceCredentialBroker.enforceUse(assigned, verifier);
		return assigned;
	}

	private warnCredentialFallback(service: string, credentialUseId: string, reason: string): void {
		Container.get(Logger)
			.scoped('instance-ai')
			.warn(`Could not resolve the configured ${service} credential; using environment fallback`, {
				credentialUseId,
				error: reason,
			});
	}

	/** Return the current HITL permission map. */
	getPermissions(): InstanceAiPermissions {
		return { ...this.permissions };
	}

	getMcpToolPermissions(): McpToolPermissions {
		return {
			categories: {
				read: this.permissions.mcpRead,
				write: this.permissions.mcpWrite,
			},
		};
	}

	/** Whether users may connect the n8n Assistant to MCP servers from the registry. */
	isMcpAccessEnabled(): boolean {
		return this.config.mcpAccessEnabled;
	}

	/** Whether the n8n Agent is enabled for this instance. */
	isAgentEnabled(): boolean {
		return this.isInstanceAiEnabled();
	}

	isBrowserUseEnabled(): boolean {
		return this.config.browserUseEnabled;
	}

	/** Whether the cloud browser is turned on. Enterprise defaults to off until an admin turns it on. */
	isCloudBrowserEnabled(): boolean {
		// Resolved on every read because the license plan can change at runtime.
		return this.config.cloudBrowserEnabled ?? !this.license.isEnterprisePlan();
	}

	/** Whether the admin lets users save cloud browser logins on at least one site. */
	isCloudBrowserSavedLoginsEnabled(): boolean {
		const mode = this.cloudBrowserSavedLoginsMode;
		// "Listed sites only" with no sites allows no site.
		return mode !== 'off' && !(mode === 'only' && this.cloudBrowserSavedLoginSites.length === 0);
	}

	/**
	 * Domains that web fetch and the browser open without approval, subdomains included.
	 * Built from the env config once, because it can't change at runtime.
	 */
	getTrustedDomains(): ReadonlySet<string> {
		if (this.trustedDomains) return this.trustedDomains;

		const { domains, invalidEntries } = buildTrustedDomains({
			includeDefaults: this.config.defaultTrustedDomainsEnabled,
			customDomains: this.config.trustedDomains,
		});
		if (invalidEntries.length > 0) {
			Container.get(Logger)
				.scoped('instance-ai')
				.warn('Ignoring invalid entries in N8N_INSTANCE_AI_TRUSTED_DOMAINS', {
					entries: invalidEntries,
				});
		}

		this.trustedDomains = domains;
		return domains;
	}

	/** The admin's current rules for saved cloud browser logins. */
	getCloudBrowserSavedLoginPolicy(): SavedLoginPolicy {
		return {
			mode: this.cloudBrowserSavedLoginsMode,
			sites: [...this.cloudBrowserSavedLoginSites],
		};
	}

	/** Whether workflow building can use the required sandbox workspace. */
	getSandboxStatus(): InstanceAiSandboxStatus {
		const provider = this.sandboxSettingsService.getProvider();
		const unavailableReason = this.getSandboxUnavailableReason(
			this.config.sandboxEnabled,
			provider,
		);

		return {
			enabled: this.config.sandboxEnabled,
			provider,
			workflowBuilderAvailable: this.config.sandboxEnabled && unavailableReason === null,
			unavailableReason,
		};
	}

	/** Whether Instance AI chat and main UI are enabled (settings always available when module loads). */
	isInstanceAiEnabled(): boolean {
		// Resolved on every read because the license plan can change at runtime.
		return this.config.enabled ?? this.enabled ?? !this.license.isEnterprisePlan();
	}

	/** Public, detail-free setup state used to gate member-facing entry points. */
	async isSetupCompleted(): Promise<boolean> {
		if (!this.isDirectSelfManaged()) return true;
		return (await this.resolveSetupState()).setupCompleted;
	}

	/**
	 * Whether a model is available to answer a run. Narrower than
	 * `isSetupCompleted` on purpose: sandbox and web search are optional for a
	 * conversation, a model is not, so this is what the chat endpoint enforces.
	 */
	async isModelConfigured(): Promise<boolean> {
		if (!this.isDirectSelfManaged()) return true;
		return (await this.resolveSetupState()).modelSource !== 'none';
	}

	/** Setup state of a direct self-managed instance, from the shared derivation. */
	private async resolveSetupState(): Promise<InstanceAiSetupState> {
		const [modelSelection, daytonaCredentialId, n8nSandboxCredentialId, searchCredentialId] =
			await Promise.all([
				this.readAdminModelSelection(),
				this.instanceCredentialBroker.getAssignedCredentialId(
					INSTANCE_AI_DAYTONA_CREDENTIAL_POLICY,
				),
				this.instanceCredentialBroker.getAssignedCredentialId(
					INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY,
				),
				this.instanceCredentialBroker.getAssignedCredentialId(INSTANCE_AI_SEARCH_CREDENTIAL_POLICY),
			]);
		const response = this.buildAdminSettingsResponse({
			...modelSelection,
			daytonaCredentialId,
			n8nSandboxCredentialId,
			searchCredentialId,
		});
		return deriveInstanceAiSetupState(response);
	}

	getConfiguredModelId(): string {
		return this.config.model.trim();
	}

	/** Model name for background and helper tasks; empty when unset. */
	getConfiguredUtilityModelName(): string {
		return this.config.utilityModel.trim();
	}

	/** Model name for the judge of Auto approval mode; empty when unset. */
	getConfiguredApprovalJudgeModelName(): string {
		return this.config.approvalJudgeModel.trim();
	}

	/** Resolve just the model name (e.g. 'claude-sonnet-4-20250514') for proxy routing. */
	resolveModelName(user: User): string {
		const prefs = this.readUserPreferences(user);
		if (this.isDirectSelfManaged() && this.hasEnvironmentModelName())
			return this.extractModelName(this.config.model);
		const adminModelName =
			this.isCloud || this.aiService.isProxyEnabled() ? null : this.adminModelName;
		return adminModelName ?? prefs.modelName ?? this.extractModelName(this.config.model);
	}

	async resolveModelConfig(
		user: User,
		options: { forVerification?: boolean } = {},
	): Promise<ModelConfig> {
		return (
			(await this.resolveCredentialModelConfig(user, undefined, options)) ??
			this.envVarModelConfig()
		);
	}

	/**
	 * The model config from the admin credential, else from the user's credential.
	 * Returns `null` when the environment connection applies or no credential
	 * resolves. `modelName` replaces the saved model name. A self-hosted URL gets
	 * its route from the model name, so a caller that runs another model on the
	 * same credential builds it here instead of renaming a resolved config.
	 * `forVerification` makes a policy block of the admin credential fail.
	 */
	async resolveCredentialModelConfig(
		user: User,
		modelName?: string,
		{ forVerification = false }: { forVerification?: boolean } = {},
	): Promise<ModelConfig | null> {
		if (this.isDirectSelfManaged() && this.hasEnvironmentModelConnection()) return null;

		const adminModelConfig = await this.resolveAdminModelConfig(
			modelName,
			forVerification ? user : undefined,
		);
		if (adminModelConfig) return adminModelConfig;

		const prefs = this.readUserPreferences(user);
		if (!prefs.credentialId) return null;
		const credential = await this.credentialsFinderService.findCredentialForUser(
			prefs.credentialId,
			user,
			['credential:read'],
		);
		if (!credential) return null;
		const credentialModelName =
			modelName ?? prefs.modelName ?? this.extractModelName(this.config.model);
		return await this.buildModelConfigFromCredential(user, credential, credentialModelName);
	}

	async resolveModelConfigForVerification(user: User, modelName?: string): Promise<ModelConfig> {
		const options = { forVerification: true };
		if (!modelName) return await this.resolveModelConfig(user, options);
		// A saved credential is built again for the selected model, because the model
		// name decides the route of a self-hosted URL (see `customProviderFor`).
		const credentialConfig = await this.resolveCredentialModelConfig(user, modelName, options);
		if (credentialConfig) return credentialConfig;
		const config = await this.resolveModelConfig(user, options);
		// The check runs the main model, so it uses the API format of a run
		return (
			withModelName(config, modelName, { apiFormat: this.environmentModelApiFormat }) ?? config
		);
	}

	buildModelConfigForConnection(
		connection: InstanceAiConnectionUpdate,
		modelName: string,
		apiFormat?: InstanceAiModelApiFormat,
	): ModelConfig {
		if (!INSTANCE_AI_MODEL_CREDENTIAL_POLICY.credentialTypes.includes(connection.type)) {
			throw new UnprocessableRequestError(
				`Connection type "${connection.type}" is not supported for the model`,
			);
		}
		validateModelCredential({ type: connection.type, data: connection.data });
		const config = this.buildModelConfig(connection.type, connection.data, modelName, apiFormat);
		if (!config) {
			throw new UnprocessableRequestError('The model connection is incomplete');
		}
		return config;
	}

	/** The model config of an instance credential, for the check that runs before it is assigned. */
	async buildModelConfigForCredential(
		user: User,
		credentialId: string,
		modelName: string,
		apiFormat?: InstanceAiModelApiFormat,
	): Promise<ModelConfig> {
		const { type, data } = await this.instanceCredentialBroker.resolveAvailableForUse(
			INSTANCE_AI_MODEL_CREDENTIAL_POLICY,
			credentialId,
			user,
		);
		return this.buildModelConfigForConnection({ type, data }, modelName, apiFormat);
	}

	/** `modelName` replaces the saved admin model name. Without a saved name, no admin config applies. */
	private async resolveAdminModelConfig(
		modelName?: string,
		verifier?: User,
	): Promise<ModelConfig | null> {
		if (
			this.isCloud ||
			this.aiService.isProxyEnabled() ||
			(this.isDirectSelfManaged() && this.hasEnvironmentModelConnection())
		)
			return null;

		return await this.withPersistedAdminSettings(async (ctx, persisted) => {
			if (!persisted.modelName) return null;

			const resolved = await this.resolveServiceCredential(
				INSTANCE_AI_MODEL_CREDENTIAL_POLICY,
				'model',
				ctx,
				verifier,
			);
			if (!resolved) return null;

			const config = this.buildModelConfig(
				resolved.type,
				resolved.data,
				modelName ?? persisted.modelName,
				persisted.modelApiFormat,
			);
			if (!config) {
				this.warnCredentialFallback(
					'model',
					INSTANCE_AI_MODEL_CREDENTIAL_POLICY.id,
					'Credential data is incomplete',
				);
			}
			return config;
		});
	}

	private async buildModelConfigFromCredential(
		user: User,
		credential: CredentialsEntity,
		modelName: string,
	): Promise<ModelConfig | null> {
		const data = await this.credentialsService.decryptForUse(credential, { kind: 'user', user });
		return this.buildModelConfig(credential.type, data, modelName);
	}

	private buildModelConfig(
		credentialType: string,
		data: Record<string, unknown>,
		modelName: string,
		savedApiFormat?: InstanceAiModelApiFormat,
	): ModelConfig | null {
		const credentialProvider = CREDENTIAL_TO_MODEL_PROVIDER[credentialType];
		if (!credentialProvider) {
			return null;
		}
		if (credentialProvider === 'aws-bedrock') {
			return {
				kind: 'aws-bedrock',
				id: `aws-bedrock/${modelName}`,
				...this.awsBedrockConnection.toConnection(readAwsBedrockCredential(credentialType, data)),
			};
		}
		if (credentialProvider === 'google-vertex') {
			return {
				kind: 'google-vertex',
				id: `google-vertex/${modelName}`,
				...readGoogleVertexCredential(data),
			};
		}
		if (credentialProvider === 'azure-openai') {
			return azureFoundryModelConfig(
				readAzureFoundryCredential(credentialType, data),
				modelName,
				this.environmentModelApiFormat ?? savedApiFormat,
			);
		}

		const urlField = URL_FIELD_MAP[credentialType];
		const rawUrl = urlField ? data[urlField] : undefined;
		const baseUrl = typeof rawUrl === 'string' ? rawUrl : '';
		const provider =
			this.customProviderFor(credentialType, baseUrl, modelName) ?? credentialProvider;
		const id: `${string}/${string}` = `${provider}/${modelName}`;
		if (credentialType === 'customModelEndpointApi') {
			if (!baseUrl) return null;
			return {
				kind: 'endpoint',
				id,
				...this.customModelEndpointConnection.fromCredential(data),
				...this.customModelOptionsFor(id),
				...this.pinnedApiStyleFor(id, baseUrl, savedApiFormat),
			};
		}
		const apiKey = typeof data.apiKey === 'string' ? data.apiKey : '';
		if (!baseUrl && !apiKey) return null;
		const headers = modelCredentialHeaders(credentialType, data);
		return {
			kind: 'endpoint',
			id,
			url: baseUrl,
			...(apiKey ? { apiKey } : {}),
			...(headers ? { headers } : {}),
			...this.customModelOptionsFor(id),
			...this.pinnedApiStyleFor(id, baseUrl, savedApiFormat),
		};
	}

	// ── Private helpers ───────────────────────────────────────────────────

	/**
	 * The UI saves its self-hosted option as an OpenAI credential with a custom URL.
	 * Most of these models stay on `openai/`: it tries /responses first, falls back
	 * to /chat/completions, and sends full items instead of item references. Models
	 * in the known custom-model map keep `custom/`, so they keep their tuned
	 * reasoning and structured-output options on /chat/completions.
	 */
	private customProviderFor(
		credentialType: string,
		baseUrl: string,
		modelName: string,
	): 'custom' | undefined {
		if (
			CREDENTIAL_TO_MODEL_PROVIDER[credentialType] !== 'openai' ||
			!baseUrl ||
			!isOpenAiCustomEndpoint(baseUrl)
		)
			return undefined;
		return hasCustomModelDefaults(modelName) ? 'custom' : undefined;
	}

	/** The API format from the environment. `undefined` leaves the choice to Settings. */
	private get environmentModelApiFormat(): 'responses' | 'chat' | undefined {
		const format = this.config.modelApiFormat;
		return format === 'responses' || format === 'chat' ? format : undefined;
	}

	/**
	 * The API format that an admin pinned, in the environment or else in Settings.
	 * It replaces only the automatic choice, which only an `openai/` model on a
	 * custom URL has.
	 */
	private pinnedApiStyleFor(
		id: string,
		url: string,
		savedFormat?: InstanceAiModelApiFormat,
	): Pick<EndpointModelConfig, 'apiStyle' | 'statelessResponses'> {
		if (!id.startsWith('openai/') || !url || !isOpenAiCustomEndpoint(url)) return {};
		const format = this.environmentModelApiFormat ?? savedFormat;
		if (format === 'responses') return { apiStyle: format, statelessResponses: true };
		return format === 'chat' ? { apiStyle: format } : {};
	}

	/**
	 * Admin fields sourced from environment variables only. Direct self-hosted
	 * deployments may update instance credential assignments, the model name,
	 * and the sandbox provider (env value acts as the default).
	 */
	private static readonly MANAGED_ADMIN_FIELDS: readonly string[] = [
		'mcpServers',
		'sandboxImage',
		'sandboxTimeout',
	];

	private static readonly INSTANCE_CREDENTIAL_FIELDS: readonly string[] = [
		'modelCredentialId',
		'daytonaCredentialId',
		'n8nSandboxCredentialId',
		'searchCredentialId',
		'modelConnection',
		'sandboxConnection',
		'searchConnection',
	];

	private rejectEnvironmentManagedFields(update: InstanceAiAdminSettingsUpdateRequest): void {
		// A switch set by an env var accepts its current value, so a client can send back what it read.
		const managedFields: string[] = [];
		for (const key of ['enabled', ...ENV_BACKED_ADMIN_SWITCHES] as const) {
			if (update[key] === undefined || !this.isEnvManagedSetting(key)) continue;
			if (update[key] === this.config[key]) delete update[key];
			else managedFields.push(key);
		}
		if (update.permissions) {
			const managedPermissions: string[] = [];
			for (const key of permissionKeys(update.permissions)) {
				const environmentMode = this.environmentPermissions[key];
				if (environmentMode === undefined) continue;
				if (update.permissions[key] === environmentMode) delete update.permissions[key];
				else managedPermissions.push(`permissions.${key}`);
			}
			if (managedPermissions.length > 0) {
				throw new UnprocessableRequestError(
					`Cannot update environment-managed fields: ${[...managedFields, ...managedPermissions].join(', ')}`,
				);
			}
			// An empty set would still save every permission, which freezes today's defaults.
			if (permissionKeys(update.permissions).length === 0) delete update.permissions;
		}
		if (!this.isDirectSelfManaged()) {
			this.rejectManagedFields(update, managedFields, 'environment');
			return;
		}
		// Connections from env vars apply only on a direct self-managed instance.
		if (this.hasEnvironmentModelConnection()) {
			managedFields.push('modelCredentialId', 'modelConnection');
		}
		if (this.hasEnvironmentModelName()) managedFields.push('modelName');
		if (this.environmentModelApiFormat) managedFields.push('modelApiFormat');
		if (this.hasEnvironmentSandboxConnection()) {
			managedFields.push(
				'sandboxProvider',
				'daytonaCredentialId',
				'n8nSandboxCredentialId',
				'sandboxConnection',
				'n8nSandboxServiceUrl',
			);
		}
		if (this.hasEnvironmentSearchConnection()) {
			managedFields.push(
				'searchCredentialId',
				'searchConnection',
				'searchDisabled',
				'searchNative',
			);
		}
		this.rejectManagedFields(update, managedFields, 'environment');
	}

	/** Label for the deployment surface that owns the env-managed config, used in error messages. */
	private deploymentLabel(): string {
		if (this.isCloud) return 'cloud';
		if (this.aiService.isProxyEnabled()) return 'proxy';
		return 'instance';
	}

	private rejectManagedFields(
		update: object,
		managedFields: readonly string[],
		label: string,
	): void {
		const record = update as Record<string, unknown>;
		const present = managedFields.filter((key) => key in record && record[key] !== undefined);
		if (present.length > 0) {
			throw new UnprocessableRequestError(
				`Cannot update ${label}-managed fields: ${present.join(', ')}`,
			);
		}
	}

	private validateAdminSettingsUpdate(
		update: InstanceAiAdminSettingsUpdateRequest,
		current: PersistedAdminSettings,
		sandboxProviderOverride?: InstanceAiSandboxProvider,
	): void {
		const touchesSandboxSettings =
			update.sandboxEnabled !== undefined ||
			update.sandboxProvider !== undefined ||
			update.n8nSandboxServiceUrl !== undefined ||
			update.sandboxImage !== undefined ||
			update.sandboxTimeout !== undefined ||
			update.daytonaCredentialId !== undefined ||
			update.n8nSandboxCredentialId !== undefined ||
			update.sandboxConnection !== undefined;

		if (!touchesSandboxSettings) return;

		const sandboxProvider = normalizeSandboxProvider(
			sandboxProviderOverride ??
				update.sandboxProvider ??
				current.sandboxProvider ??
				this.environmentSandboxProvider,
		);
		const sandboxEnabled = update.sandboxEnabled ?? current.sandboxEnabled ?? false;
		const sandboxServiceUrl =
			this.environmentN8nSandboxServiceUrl ||
			update.n8nSandboxServiceUrl ||
			current.n8nSandboxServiceUrl ||
			'';
		const unavailableReason = this.getSandboxUnavailableReason(
			sandboxEnabled,
			sandboxProvider,
			sandboxServiceUrl,
		);
		if (unavailableReason) throw new UnprocessableRequestError(unavailableReason);
	}

	private getSandboxUnavailableReason(
		sandboxEnabled: boolean,
		sandboxProvider: InstanceAiSandboxProvider,
		sandboxServiceUrl = this.config.n8nSandboxServiceUrl,
	): string | null {
		if (
			sandboxEnabled &&
			sandboxProvider === 'n8n-sandbox' &&
			sandboxServiceUrl.trim().length === 0
		) {
			return N8N_SANDBOX_SERVICE_URL_REQUIRED_MESSAGE;
		}

		return null;
	}

	private envVarModelConfig(): ModelConfig {
		const configuredModel = this.config.model;
		if (this.hasEnvironmentModelName() || !this.adminModelName)
			return this.envVarModelConfigForModel(configuredModel);
		const slash = configuredModel.indexOf('/');
		const provider = slash >= 0 ? configuredModel.slice(0, slash) : 'custom';
		return this.envVarModelConfigForModel(`${provider}/${this.adminModelName}`);
	}

	private hasEnvironmentModelConnection(): boolean {
		const provider = this.config.model.split('/', 1)[0] ?? '';
		if (provider === 'google-vertex' || provider === 'google-vertex-anthropic') {
			return this.hasVertexEnvironmentConnection(provider);
		}
		if (provider === 'aws-bedrock') return this.environmentBedrockSignIn() !== null;
		if (provider === 'azure-openai') return this.environmentFoundrySignIn() !== null;
		const providerApiKeyEnv = MODEL_PROVIDER_API_KEY_ENV.get(provider);
		return Boolean(
			this.config.modelApiKey.trim() ||
				this.config.modelUrl.trim() ||
				(providerApiKeyEnv && process.env[providerApiKeyEnv]?.trim()),
		);
	}

	private hasEnvironmentModelName(): boolean {
		return Boolean(readEnvValue('N8N_INSTANCE_AI_MODEL')?.trim());
	}

	/** Whether an env var decides this admin setting, so the saved value doesn't apply. */
	private isEnvManagedSetting(key: 'enabled' | EnvBackedAdminSwitch): boolean {
		if (key === 'enabled') return this.config.enabled !== undefined;
		return isBooleanEnvSet(ADMIN_SWITCH_ENV_VARS[key]);
	}

	/** Replaces saved switch values with the env values that win over them. */
	private withEnvironmentSwitches(settings: PersistedAdminSettings): PersistedAdminSettings {
		const result = { ...settings };
		for (const key of ENV_BACKED_ADMIN_SWITCHES) {
			if (this.isEnvManagedSetting(key)) result[key] = this.config[key];
		}
		result.permissions = this.withEnvironmentPermissions(result.permissions ?? {});
		return result;
	}

	/** The saved permissions with their defaults, and the env var's values over them. */
	private withEnvironmentPermissions(saved: Partial<InstanceAiPermissions>): InstanceAiPermissions {
		const resolved = resolveInstanceAiPermissions(saved);
		if (saved.webSearch === undefined && this.environmentSearchProvider === 'native') {
			resolved.webSearch = 'always_allow';
		}
		return { ...resolved, ...this.environmentPermissions };
	}

	/**
	 * The saved settings as `applyAdminSettings` applies them: an env connection for web search
	 * or the sandbox wins over the saved choice.
	 */
	private withEnvironmentOverrides(settings: PersistedAdminSettings): PersistedAdminSettings {
		const { sandboxProvider: _, ...result } = settings;
		const searchDisabled = this.effectiveSearchDisabled(settings.searchDisabled);
		const sandboxProvider = this.effectiveSandboxProvider(settings.sandboxProvider);
		return {
			...result,
			...(searchDisabled !== undefined ? { searchDisabled } : {}),
			...(sandboxProvider ? { sandboxProvider } : {}),
		};
	}

	/** An env connection for web search on a direct self-managed instance keeps search on. */
	private effectiveSearchDisabled<T extends boolean | undefined>(saved: T): T | false {
		return this.isDirectSelfManaged() && this.hasEnvironmentSearchConnection() ? false : saved;
	}

	/** The saved sandbox provider, unless cloud or an env sandbox connection decides it. */
	private effectiveSandboxProvider(
		saved: string | undefined,
	): InstanceAiSandboxProvider | undefined {
		return this.isCloud ||
			(this.isDirectSelfManaged() && this.hasEnvironmentSandboxConnection()) ||
			!saved
			? undefined
			: normalizeSandboxProvider(saved);
	}

	private hasEnvironmentSandboxConnection(): boolean {
		if (this.environmentSandboxProvider === 'daytona') {
			return this.aiService.isProxyEnabled() || Boolean(this.config.daytonaApiKey.trim());
		}
		// n8n Sandbox accepts keyless clients, so the service URL completes the connection.
		return Boolean(this.environmentN8nSandboxServiceUrl.trim());
	}

	/** An explicit choice never falls back to another provider. */
	get environmentSearchProvider() {
		if (!this.isDirectSelfManaged()) return undefined;
		const { searchProvider, braveSearchApiKey, searxngUrl } = this.config;
		if (searchProvider === 'brave' && !braveSearchApiKey.trim()) return 'disabled';
		if (searchProvider === 'searxng' && !searxngUrl.trim()) return 'disabled';
		return searchProvider;
	}

	private hasEnvironmentSearchConnection(): boolean {
		return Boolean(
			this.environmentSearchProvider ||
				this.config.braveSearchApiKey.trim() ||
				this.config.searxngUrl.trim(),
		);
	}

	private isDirectSelfManaged(): boolean {
		return !this.isCloud && !this.aiService.isProxyEnabled();
	}

	private envVarModelConfigForModel(model: string): ModelConfig {
		const { modelUrl, modelApiKey } = this.config;
		const id: `${string}/${string}` = model.includes('/')
			? (model as `${string}/${string}`)
			: `custom/${model}`;
		const customOptions = this.customModelOptionsFor(id);

		const vertexConfig = this.vertexModelConfig(id);
		if (vertexConfig) return vertexConfig;

		if (isAwsBedrockModelId(id)) {
			const signIn = this.environmentBedrockSignIn();
			// Without a complete sign-in the config has no credentials, and the model fails to start
			return {
				kind: 'aws-bedrock',
				id,
				...(signIn
					? this.awsBedrockConnection.toConnection(signIn)
					: { region: this.config.bedrockRegion.trim() }),
			};
		}

		if (id.startsWith('azure-openai/')) {
			// Without a complete sign-in the config has no endpoint, and the model fails to start
			return azureFoundryModelConfig(
				this.environmentFoundrySignIn() ?? {},
				this.extractModelName(id),
				this.environmentModelApiFormat,
			);
		}

		const headers = this.environmentModelHeaders();
		if (modelUrl || modelApiKey || headers) {
			return {
				kind: 'endpoint',
				id,
				url: modelUrl,
				...(modelApiKey ? { apiKey: modelApiKey } : {}),
				...(headers ? { headers } : {}),
				...this.pinnedApiStyleFor(id, modelUrl),
				...customOptions,
			};
		}

		return model;
	}

	private environmentModelHeaders(): Record<string, string> | undefined {
		const raw = this.config.modelHeaders;
		const invalidNames: string[] = [];
		const headers = parseModelHeadersJson(raw, (name) => invalidNames.push(name));
		const unusable = raw.trim() && (!headers || invalidNames.length > 0);
		if (unusable && !this.warnedInvalidModelHeaders) {
			this.warnedInvalidModelHeaders = true;
			const ignored = invalidNames.length > 0 ? `the entries ${invalidNames.join(', ')}` : 'it';
			Container.get(Logger)
				.scoped('instance-ai')
				.warn(
					`N8N_INSTANCE_AI_MODEL_HEADERS is not a JSON object of valid HTTP headers; ignoring ${ignored}`,
				);
		}
		return headers;
	}

	/**
	 * The Bedrock sign-in from the environment. The region variable turns it on, so it is
	 * `null` without one, and also when the other variables are incomplete.
	 */
	private environmentBedrockSignIn(): AwsBedrockSignIn | null {
		const c = this.config;
		if (!c.bedrockRegion.trim()) {
			// The role session name has a default, so it does not show that the operator set a variable
			const otherVariables = [
				c.bedrockAccessKeyId,
				c.bedrockSecretAccessKey,
				c.bedrockSessionToken,
				c.bedrockRoleArn,
				c.bedrockExternalId,
				c.bedrockEndpoint,
			];
			if (otherVariables.some((value) => value.trim())) {
				this.warnInvalidModelEnvironment(
					'N8N_INSTANCE_AI_BEDROCK_REGION is not set, so the other N8N_INSTANCE_AI_BEDROCK_* variables are ignored; falling back to saved settings',
				);
			}
			return null;
		}
		try {
			return readAwsBedrockEnvironment(c, this.securityConfig.awsSystemCredentialsAccess);
		} catch (error) {
			this.warnInvalidModelEnvironment(
				`The N8N_INSTANCE_AI_BEDROCK_* variables are incomplete: ${ensureError(error).message}; falling back to saved settings`,
			);
			return null;
		}
	}

	/** The Foundry sign-in from the environment. `null` without the variables, and when they're unusable. */
	private environmentFoundrySignIn(): AzureFoundrySignIn | null {
		const c = this.config;
		const variables = [
			c.modelUrl,
			c.modelApiKey,
			c.foundryTenantId,
			c.foundryClientId,
			c.foundryClientSecret,
		];
		if (!variables.some((value) => value.trim())) return null;
		try {
			return readAzureFoundryEnvironment(c);
		} catch (error) {
			this.warnInvalidModelEnvironment(
				`The Microsoft Foundry variables are not usable: ${ensureError(error).message}; falling back to saved settings`,
			);
			return null;
		}
	}

	/** One provider reads the model variables, so one warning is enough. */
	private warnInvalidModelEnvironment(message: string): void {
		if (this.warnedInvalidModelEnvironment) return;
		this.warnedInvalidModelEnvironment = true;
		Container.get(Logger).scoped('instance-ai').warn(message);
	}

	private hasVertexEnvironmentConnection(provider: string): boolean {
		const rawJson = this.config.vertexServiceAccountJson;
		const serviceAccount = parseGoogleVertexServiceAccount(rawJson);
		if (provider === 'google-vertex-anthropic') {
			if (rawJson?.trim() && !serviceAccount) {
				this.warnInvalidVertexServiceAccount(
					'N8N_INSTANCE_AI_VERTEX_SERVICE_ACCOUNT_JSON is set but could not be parsed as a JSON object; ignoring it',
				);
			}
			// Supports ADC, so a project ID is enough without service-account JSON.
			return Boolean(this.resolveVertexProjectId(serviceAccount?.projectId));
		}
		if (provider === 'google-vertex') {
			// Requires explicit service-account credentials; @n8n/agents does not use ADC here.
			if (rawJson?.trim()) {
				if (!serviceAccount) {
					this.warnInvalidVertexServiceAccount(
						'N8N_INSTANCE_AI_VERTEX_SERVICE_ACCOUNT_JSON is set for a google-vertex/* model but could not be parsed as a JSON object; falling back to saved settings',
					);
				} else if (!serviceAccount.clientEmail || !serviceAccount.privateKey) {
					this.warnInvalidVertexServiceAccount(
						'N8N_INSTANCE_AI_VERTEX_SERVICE_ACCOUNT_JSON is set for a google-vertex/* model but is missing client_email or private_key; falling back to saved settings',
					);
				}
			}
			return Boolean(
				this.resolveVertexProjectId(serviceAccount?.projectId) &&
					serviceAccount?.clientEmail &&
					serviceAccount?.privateKey,
			);
		}
		return false;
	}

	private warnInvalidVertexServiceAccount(message: string): void {
		if (this.warnedInvalidVertexServiceAccount) return;
		this.warnedInvalidVertexServiceAccount = true;
		Container.get(Logger).scoped('instance-ai').warn(message);
	}

	private resolveVertexProjectId(fallbackProjectId?: string): string {
		return (
			this.config.vertexProjectId?.trim() ||
			process.env.GOOGLE_VERTEX_PROJECT?.trim() ||
			fallbackProjectId?.trim() ||
			''
		);
	}

	private resolveVertexLocation(): string {
		return (
			this.config.vertexLocation?.trim() || process.env.GOOGLE_VERTEX_LOCATION?.trim() || 'global'
		);
	}

	/**
	 * Build a typed Vertex model config from Instance AI env vars.
	 * Returns null when the model id is not `google-vertex/*` or `google-vertex-anthropic/*`.
	 */
	private vertexModelConfig(
		id: `${string}/${string}`,
	): VertexAnthropicModelConfig | GoogleVertexModelConfig | null {
		if (isVertexAnthropicModelId(id)) {
			const googleCredentials = this.config.vertexServiceAccountJson?.trim() || undefined;
			const serviceAccount = parseGoogleVertexServiceAccount(googleCredentials);
			return {
				kind: 'vertex-anthropic',
				id,
				project: this.resolveVertexProjectId(serviceAccount?.projectId),
				location: this.resolveVertexLocation(),
				...(googleCredentials ? { googleCredentials } : {}),
			};
		}

		if (isGoogleVertexModelId(id)) {
			const serviceAccount = parseGoogleVertexServiceAccount(this.config.vertexServiceAccountJson);
			return {
				kind: 'google-vertex',
				id,
				project: this.resolveVertexProjectId(serviceAccount?.projectId),
				location: this.resolveVertexLocation(),
				clientEmail: serviceAccount?.clientEmail ?? '',
				privateKey: serviceAccount?.privateKey ?? '',
			};
		}

		return null;
	}

	/** Optional custom/* knobs from env override → known-model map → omit. */
	private customModelOptionsFor(modelId: string): { supportsStructuredOutputs?: boolean } {
		if (!modelId.startsWith('custom/')) return {};
		const { supportsStructuredOutputs } = resolveCustomModelExperimentDefaultsFromEnv(modelId);
		return supportsStructuredOutputs !== undefined ? { supportsStructuredOutputs } : {};
	}

	private extractModelName(model: string): string {
		const slash = model.indexOf('/');
		return slash >= 0 ? model.slice(slash + 1) : model;
	}

	private applyAdminSettings(persisted: PersistedAdminSettings): void {
		const c = this.config;
		if (persisted.enabled !== undefined) this.enabled = persisted.enabled;
		this.savedPermissions = persisted.permissions ?? {};
		for (const key of ENV_BACKED_ADMIN_SWITCHES) {
			const value = persisted[key];
			if (value !== undefined && !this.isEnvManagedSetting(key)) c[key] = value;
		}
		this.sandboxProviderOverride = this.effectiveSandboxProvider(persisted.sandboxProvider);
		c.sandboxProvider = this.sandboxProviderOverride ?? this.environmentSandboxProvider;
		if (persisted.modelName !== undefined) this.adminModelName = persisted.modelName;
		if (persisted.modelApiFormat !== undefined) this.adminModelApiFormat = persisted.modelApiFormat;
		this.searchNative = persisted.searchNative === true;
		if (persisted.searchDisabled !== undefined)
			this.searchDisabled = this.effectiveSearchDisabled(persisted.searchDisabled);
		if (persisted.n8nSandboxServiceUrl !== undefined) {
			this.adminN8nSandboxServiceUrl = persisted.n8nSandboxServiceUrl;
			this.config.n8nSandboxServiceUrl =
				this.environmentN8nSandboxServiceUrl || persisted.n8nSandboxServiceUrl || '';
		}
		if (persisted.cloudBrowserSavedLoginsMode !== undefined)
			this.cloudBrowserSavedLoginsMode = persisted.cloudBrowserSavedLoginsMode;
		if (persisted.cloudBrowserSavedLoginSites !== undefined)
			this.cloudBrowserSavedLoginSites = persisted.cloudBrowserSavedLoginSites;
	}

	private readUserPreferences(user: User): UserInstanceAiPreferences {
		return user.settings?.instanceAi ?? {};
	}

	private snapshotAdminSettings(): PersistedAdminSettings {
		const c = this.config;
		return {
			enabled: this.enabled,
			permissions: this.permissions,
			mcpAccessEnabled: c.mcpAccessEnabled,
			sandboxEnabled: c.sandboxEnabled,
			sandboxEgressEnabled: c.sandboxEgressEnabled,
			...(this.sandboxProviderOverride ? { sandboxProvider: this.sandboxProviderOverride } : {}),
			modelName: this.adminModelName,
			searchDisabled: this.searchDisabled,
			searchNative: this.searchNative,
			n8nSandboxServiceUrl: this.adminN8nSandboxServiceUrl,
			browserUseEnabled: c.browserUseEnabled,
			cloudBrowserEnabled: c.cloudBrowserEnabled,
			cloudBrowserSavedLoginsMode: this.cloudBrowserSavedLoginsMode,
			cloudBrowserSavedLoginSites: [...this.cloudBrowserSavedLoginSites],
		};
	}

	private mergeAdminSettings(
		base: PersistedAdminSettings,
		update: PersistedAdminSettings,
	): PersistedAdminSettings {
		if (!update.permissions) return { ...base, ...update, permissions: base.permissions };
		// Resolve executeNode before applying a change to runWorkflow.
		const permissions: Partial<InstanceAiPermissions> = {
			...resolveInstanceAiPermissions(base.permissions ?? {}),
			...update.permissions,
		};
		// An unrelated edit must not save a default that depends on the search provider.
		if (base.permissions?.webSearch === undefined && update.permissions.webSearch === undefined) {
			delete permissions.webSearch;
		}
		return { ...base, ...update, permissions };
	}

	private async readPersistedAdminSettings(): Promise<PersistedAdminSettings> {
		const row = await this.settingsRepository.findByKey(ADMIN_SETTINGS_KEY);
		return this.parsePersistedAdminSettings(row?.value);
	}

	private async withPersistedAdminSettings<T>(
		read: (ctx: OperationContext, persisted: PersistedAdminSettings) => Promise<T>,
	): Promise<T> {
		return await this.dbLockService.withLockContext(DbLock.INSTANCE_AI_SETTINGS, async (ctx) => {
			const row = await this.settingsRepository.findByKeyInContext(ADMIN_SETTINGS_KEY, ctx);
			return await read(ctx, this.parsePersistedAdminSettings(row?.value));
		});
	}

	private async readAdminModelSelection({
		includeSearchCapability = false,
	} = {}): Promise<AdminModelSelection & { searchNativeAvailable?: boolean }> {
		return await this.withPersistedAdminSettings(async (ctx, persisted) => ({
			searchNativeAvailable: includeSearchCapability
				? Boolean(await this.nativeSearchModel(persisted, ctx))
				: undefined,
			modelCredentialId: await this.instanceCredentialBroker.getAssignedCredentialId(
				INSTANCE_AI_MODEL_CREDENTIAL_POLICY,
				ctx,
			),
			modelName: persisted.modelName ?? null,
		}));
	}

	private parsePersistedAdminSettings(value: string | undefined): PersistedAdminSettings {
		if (value === undefined) return {};
		const settings = jsonParse<
			PersistedAdminSettings & {
				modelCredentialId?: string | null;
				daytonaCredentialId?: string | null;
				n8nSandboxCredentialId?: string | null;
				searchCredentialId?: string | null;
				mcpServers?: string;
				sandboxImage?: string;
				sandboxTimeout?: number;
			}
		>(value, { fallbackValue: {} });
		delete settings.modelCredentialId;
		delete settings.daytonaCredentialId;
		delete settings.n8nSandboxCredentialId;
		delete settings.searchCredentialId;
		// Older versions saved these env-only values. Dropping them lets the env vars apply again.
		delete settings.mcpServers;
		delete settings.sandboxImage;
		delete settings.sandboxTimeout;
		return settings;
	}

	/** The audit record of a save by an admin. A save that changes nothing records nothing. */
	private emitAdminSettingsSaved(
		user: User,
		previous: PersistedAdminSettings & AdminCredentialSelection,
		next: PersistedAdminSettings & AdminCredentialSelection,
		connections: { model: boolean; sandbox: boolean; search: boolean },
	): void {
		// Diff the raw values, so a changed token in the URL still records a change.
		const settingsChanged = diffSettings({ ...previous }, { ...next });
		const urlChange = settingsChanged.n8nSandboxServiceUrl;
		if (urlChange) {
			settingsChanged.n8nSandboxServiceUrl = {
				from: typeof urlChange.from === 'string' ? urlWithoutSecrets(urlChange.from) : null,
				to: typeof urlChange.to === 'string' ? urlWithoutSecrets(urlChange.to) : null,
			};
		}
		const connectionsUpdated = (['model', 'sandbox', 'search'] as const).filter(
			(name) => connections[name],
		);
		if (Object.keys(settingsChanged).length === 0 && connectionsUpdated.length === 0) return;
		try {
			this.eventService.emit('assistant-admin-settings-saved', {
				user: toUserLike(user),
				settingsChanged,
				connectionsUpdated,
			});
		} catch (error) {
			// The save is committed, so a failing listener must not fail the request.
			Container.get(Logger)
				.scoped('instance-ai')
				.warn('Failed to emit the Assistant settings audit event', {
					error: ensureError(error).message,
				});
		}
	}

	private emitSettingsUpdated(
		previous: PersistedAdminSettings,
		current: PersistedAdminSettings,
		credentialSelections?: {
			previous: AdminCredentialSelection;
			next: AdminCredentialSelection;
			connectionsUpdated: { model: boolean; sandbox: boolean; search: boolean };
		},
	): void {
		try {
			this.eventService.emit('assistant-settings-updated', {
				mcpSettingsChanged:
					current.mcpAccessEnabled !== previous.mcpAccessEnabled ||
					current.permissions?.mcpRead !== previous.permissions?.mcpRead ||
					current.permissions?.mcpWrite !== previous.permissions?.mcpWrite,
				credentialSelections,
			});
		} catch (error) {
			Container.get(Logger)
				.scoped('instance-ai')
				.warn('Failed to apply local settings event', {
					error: ensureError(error).message,
				});
		}
	}
}

/**
 * Whether the update changes the saved login mode without sending sites. The list belongs to its
 * mode, so an allow list never becomes a block list, and a list does not come back after saved
 * logins were off. Compared with the stored settings, so a main with old settings applies it too.
 */
function clearsSavedLoginSites(
	current: PersistedAdminSettings,
	update: Pick<
		PersistedAdminSettings,
		'cloudBrowserSavedLoginsMode' | 'cloudBrowserSavedLoginSites'
	>,
): boolean {
	const newMode = update.cloudBrowserSavedLoginsMode;
	if (newMode === undefined || newMode === current.cloudBrowserSavedLoginsMode) return false;
	return update.cloudBrowserSavedLoginSites === undefined;
}

/**
 * The registrable domains of the sites an admin entered, without duplicates. Rejects an entry
 * without one, so the admin sees the mistake instead of a site that never matches.
 */
async function toSavedLoginSites(sites: string[]): Promise<string[]> {
	const domains = new Set<string>();
	const invalidSites: string[] = [];
	for (const site of sites) {
		const domain = await toSavedLoginSite(site);
		if (domain) domains.add(domain);
		else invalidSites.push(site);
	}
	// All of them at once, so the admin can fix every site before the next save. The settings
	// page builds its own message from `invalidSites`.
	if (invalidSites.length > 0) {
		throw new UnprocessableRequestError('Some saved login sites are not valid', undefined, {
			invalidSites,
		});
	}
	return [...domains];
}
