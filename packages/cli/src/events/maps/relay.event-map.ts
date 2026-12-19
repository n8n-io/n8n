import type { AppEventMap } from '@n8n/backend-module-apps';
import type { DataTableEventMap } from '@n8n/backend-module-data-table';
import type { ExecutionLimitsEventMap } from '@n8n/backend-module-execution-limits';
import type { McpServerEventMap } from '@n8n/backend-module-mcp-servers';
import type {
	AuthenticationMethod,
	BreakingChangeLightReportResult,
	BreakingChangeVersion,
	EnvironmentsVersion,
	InstanceAiApprovalMode,
	ProjectRelation,
	PromotionDirection,
	PromotionEnvironmentScope,
	PromotionProviderAuthType,
	PromotionProviderType,
	PromotionReviewType,
	PromotionSettings,
	PublicApiRateLimitSettings,
	RedactionFloor,
	ScimDeprovisioningPolicy,
} from '@n8n/api-types';
import type { AuthProviderType, User, IWorkflowDb, UserKind } from '@n8n/db';
import type {
	CancellationReason,
	HitlResponseTelemetryPayload,
	IPersonalizationSurveyAnswersV4,
	IRun,
	IWorkflowBase,
	IWorkflowExecutionDataProcess,
	IWorkflowSettings,
	JsonValue,
	RelatedAgentRun,
	WorkflowExecuteMode,
	WorkflowSettings,
} from 'n8n-workflow';

import type { ConcurrencyQueueType } from '@/concurrency/concurrency-control.service';
import type {
	ClosedHostStatus,
	PromotionFailureKind,
} from '@/modules/promotions.ee/promotion-telemetry';
import type { CredentialAuthProbeOutcome } from '@/services/credentials-tester.service';
import type {
	CredentialExportPolicy,
	ExportPackageEventCounts,
	ImportAuditCredentialIds,
	ImportPackageEventCounts,
	ImportPackageEventOptions,
	PackageFailureReason,
} from '@/modules/n8n-packages/n8n-packages.types';
import type { ScimOperation, ScimRejectReason } from '@/modules/scim/scim-request.types';
import type { SsoLoginSourceChange } from '@/modules/inbound-auth-core/trusted-source.store';
import type {
	OidcLoginFallbackReason,
	OidcLoginFallbackStage,
} from '@/modules/sso-oidc/oidc-login-path';
import type { OidcTrustedSourceSyncFailureReason } from '@/modules/sso-oidc/oidc-trusted-source-sync.service';
import type { SamlStartupSyncFailure } from '@/modules/sso-saml/saml-trusted-source-sync.service';
import type { TokenExchangeFailureReason } from '@/modules/token-exchange/token-exchange.types';
import type { TimeSavedSummary } from '@/workflows/time-saved-summary';
import type {
	AssistantApprovalDecider,
	AssistantApprovalScope,
} from '@/modules/instance-ai/assistant-audit';
import type { AdminCredentialSelection as InstanceAiCredentialSelection } from '@/modules/instance-ai/instance-ai-settings.service';
import type {
	AuditedActor,
	PolicyDecisionAudit,
} from '@/modules/policy-infrastructure/policy-decision-audit';
import type {
	PolicyAction,
	PolicyAttachment,
	PolicyRule,
} from '@/modules/type-availability-policies/policy-rule.types';
import type { TracingContext } from '@/modules/otel/tracing-context';
import type { McpCallerAuth } from '@n8n/backend-services/auth';
import type { PolicySystemReason } from '@/policy/policy-enforcement-backend';
import type { UserLike } from '@/types/user-like.types';
import type { InternalApiClient } from '@/internal-api-client';
import type { PublicApiCaller, PublicApiClient } from '@/public-api/public-api-client';
import type { PublicApiResult } from '@/public-api/types';

import type { AiEventMap } from './ai.event-map';
import type { SurfaceId, TrustedSourceFacets } from '@n8n/inbound-auth';

export type WorkflowActionSource =
	| 'ui'
	| 'api'
	| 'n8n-mcp'
	| 'n8n-ai'
	| 'import'
	| 'review-approval'
	| 'cli';

export type { UserLike };

/**
 * Why a sign-in was refused. Bounded, so telemetry can group on it; the audit event keeps the
 * free-text `reason` next to it.
 */
export type LoginFailureReason =
	| 'wrong_credentials'
	| 'mfa_rejected'
	| 'sso_login_required'
	| 'email_not_verified'
	| 'access_denied'
	| 'authentication_failed'
	| 'provider_error'
	| 'invalid_signature'
	| 'invalid_audience_or_issuer'
	| 'expired'
	| 'sso_login_disabled'
	| 'other';

/**
 * What decided an SSO sign-in. `trusted-source`: the trusted source that holds the SSO login.
 * `settings`: the SSO settings, because the trusted source does not decide SSO sign-ins on this
 * instance. `settings-fallback`: the SSO settings, because the start could not bring the trusted
 * source in line with them.
 */
export type SsoLoginPath = 'trusted-source' | 'settings' | 'settings-fallback';

/**
 * What the startup step did to the trusted source of an SSO login. `skipped`: the trusted source
 * module is not active. `superseded`: a save changed the settings during the start, and that save
 * writes the source.
 */
export type SsoTrustedSourceStartupOutcome =
	| 'created'
	| 'updated'
	| 'unchanged'
	| 'removed'
	| 'skipped'
	| 'superseded'
	| 'failed';

/** Why the startup step could not bring the trusted source in line with the SSO settings. */
export type SsoTrustedSourceStartupFailure =
	| OidcTrustedSourceSyncFailureReason
	| SamlStartupSyncFailure;

/**
 * Why discovery could not check a trusted source. `request_failed`: a request to the identity
 * provider failed. `invalid_metadata`: a document is missing, or does not name what the source needs.
 */
export type TrustedSourceUnhealthyReason = 'request_failed' | 'invalid_metadata';

/**
 * Why a gate refused a request that carried a session cookie or an API key. `licence` is a
 * feature the plan lacks; `quota` is a limit of the plan, such as the number of users.
 */
export type AuthRequestRejectionReason =
	| 'scope'
	| 'licence'
	| 'quota'
	| 'session_expired'
	| 'session_invalid'
	| 'api_key_invalid'
	| 'mfa';

/**
 * Why the token endpoint refused the login of a service account. The audit event holds the
 * reason. The response does not.
 */
export type ServiceAccountLoginFailureReason =
	| 'grant-not-allowed'
	| 'wrong-secret'
	| 'credential-revoked'
	| 'credential-expired'
	| 'account-disabled'
	| 'invalid-target'
	| 'invalid-scope';

/**
 * Which write path produced a policy document event. A composed save emits a document event
 * of its own, so a consumer that already reports the composed save uses this to skip it
 * instead of counting one save twice.
 */
export type PolicyWriteOrigin = 'composed-save' | 'document-api';

/** Why the engine v2 dispatcher refused a run before an execution existed. */
export type EngineV2RunRefusalReason =
	| 'engine_unavailable'
	| 'ai_tool'
	| 'pinned_start_node'
	| 'trigger_credentials_from_request';

export type SystemDeactivationReason =
	| 'memory-guard'
	| 'crash-recovery'
	| 'source-control-pull'
	| 'instance-ai-eval-rollback';

export type CrashDetector =
	| 'stall'
	| 'queue-recovery'
	| 'startup-recovery'
	| 'start-failure'
	| 'resume-limit'
	| 'workflow-deactivation';

export type ProjectSummary = {
	id: string;
	name: string;
};

type ModuleEventMap = DataTableEventMap & AppEventMap & ExecutionLimitsEventMap & McpServerEventMap;

/** What each lifecycle event of a service account carries. */
type ServiceAccountLifecycleEvent = {
	/** The owner or admin who acted. */
	user: UserLike;
	serviceAccountId: string;
	/** The current name, so that audit names the account after a rename or a deletion. */
	serviceAccountName: string;
	/** Login of the service account that acted. Absent for people and outside a request. */
	loginId?: string;
	/** Trusted source that issued the login. Absent when `loginId` is absent. */
	loginSourceId?: string;
};

export type RelayEventMap = ModuleEventMap & {
	// #region Lifecycle

	'server-started': {};

	'session-started': {
		pushRef?: string;
	};

	'instance-stopped': {};

	'instance-owner-setup': {
		userId: string;
	};

	'first-production-workflow-succeeded': {
		projectId: string;
		workflowId: string;
		userId: string | null;
	};

	'instance-first-production-workflow-failed': {
		projectId: string;
		workflowId: string;
		workflowName: string;
		userId: string;
	};

	'first-workflow-data-loaded': {
		userId: string;
		workflowId: string;
		nodeType: string;
		nodeId: string;
		credentialType?: string;
		credentialId?: string;
	};

	// Delivery outcome of an instance usage report. No payload: the event name is
	// the whole signal a log-streaming consumer needs.
	'instance-report-delivered': {};

	'instance-report-failed': {};

	// #endregion

	// #region Workflow

	'workflow-created': {
		user: UserLike;
		workflow: IWorkflowBase;
		publicApi: PublicApiCaller;
		projectId: string;
		projectType: string;
		uiContext?: string;
		source?: WorkflowActionSource;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'n8n-package-imported': {
		user: UserLike;
		projectIds: string[];
		folderId: string | null;
		workflowIds: string[];
		agentIds: string[];
		options: ImportPackageEventOptions;
		packageSourceId: string;
		packageVersion: string;
		credentialIds: ImportAuditCredentialIds;
		counts: ImportPackageEventCounts;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'n8n-package-exported': {
		user: UserLike;
		agentIds?: string[];
		workflowIds?: string[];
		folderIds?: string[];
		projectIds?: string[];
		counts: ExportPackageEventCounts;
		credentialExportPolicy: CredentialExportPolicy;
		includeArchived: boolean;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'n8n-package-export-failed': {
		user: UserLike;
		reason: PackageFailureReason;
		agentIds?: string[];
		workflowIds?: string[];
		folderIds?: string[];
		projectIds?: string[];
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'n8n-package-import-failed': {
		user: UserLike;
		reason: PackageFailureReason;
		projectId?: string;
		folderId?: string;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'workflow-deleted': {
		user: UserLike;
		workflowId: string;
		/**
		 * Both resolved before the delete runs. The cascade takes the workflow row and its
		 * `shared_workflow` rows with it, so a listener cannot recover either afterwards.
		 * `projectId` stays required-to-pass but nullable, so a caller has to decide rather than
		 * forget, and an unowned workflow is still expressible.
		 */
		workflowName: string;
		projectId: string | undefined;
		publicApi: PublicApiCaller;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'workflow-archived': {
		user: UserLike;
		workflowId: string;
		publicApi: PublicApiCaller;
		source?: WorkflowActionSource;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'workflow-unarchived': {
		user: UserLike;
		workflowId: string;
		publicApi: PublicApiCaller;
		source?: WorkflowActionSource;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'workflow-saved': {
		user: UserLike;
		workflow: IWorkflowDb;
		publicApi: PublicApiCaller;
		previousWorkflow?: IWorkflowDb;
		aiBuilderAssisted?: boolean;
		settingsChanged?: Record<string, { from: JsonValue; to: JsonValue }>;
		source?: WorkflowActionSource;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'workflow-activated': {
		user: UserLike;
		workflowId: string;
		workflow: IWorkflowDb;
		/** The version that was live before this publish. Absent on a first publish. */
		previousActiveVersionId?: string;
		publicApi: PublicApiCaller;
		source?: WorkflowActionSource;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'workflow-deactivated': {
		user: UserLike;
		workflowId: string;
		workflow: IWorkflowDb;
		publicApi: PublicApiCaller;
		deactivatedVersionId: string | null;
		source?: WorkflowActionSource;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'workflow-deactivated-by-system': {
		workflowId: string;
		workflowName: string;
		deactivatedVersionId: string;
		reason: SystemDeactivationReason;
	};

	'workflow-pre-execute': {
		executionId: string;
		userId?: string;
		data: IWorkflowBase;
		mode: WorkflowExecuteMode;
		projectId?: string;
		projectName?: string;
		/** The agent tool call that started this execution. Relays read ids from it and never send it whole. */
		parentAgentRun?: RelatedAgentRun;
	};

	'workflow-post-execute': {
		executionId: string;
		userId?: string;
		workflow: IWorkflowBase;
		runData?: IRun;
		projectId?: string;
		projectName?: string;
		source?: IWorkflowExecutionDataProcess['source'];
		telemetryMetadata?: IWorkflowExecutionDataProcess['telemetryMetadata'];
		/** The agent tool call that started this execution. Relays read ids from it and never send it whole. */
		parentAgentRun?: RelatedAgentRun;
	};

	/**
	 * An engine v2 execution ended. The v2 path does not run the
	 * `workflow-post-execute` hooks, so this event counts its runs. Emitted
	 * once for each execution, by the process that runs the data plane.
	 */
	'engine-v2-execution-finished': {
		workflowId: string;
		mode: 'production' | 'manual';
		status: 'completed' | 'failed' | 'cancelled';
	};

	/** The engine v2 dispatcher refused a run before an execution existed. */
	'engine-v2-run-refused': {
		reason: EngineV2RunRefusalReason;
		mode: 'production' | 'manual';
	};

	'workflow-sharing-updated': {
		workflowId: string;
		userIdSharer: string;
		userIdList: string[];
	};

	'workflow-executed': {
		user?: UserLike;
		workflowId: string;
		workflowName: string;
		executionId: string;
		projectId: string;
		projectName: string;
		source:
			| 'user-manual'
			| 'user-retry'
			| 'webhook'
			| 'trigger'
			| 'error'
			| 'cli'
			| 'integrated'
			| 'evaluation'
			| 'chat'
			| 'assistant';
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'workflow-version-updated': {
		user: UserLike;
		workflowId: string;
		workflowName: string;
		versionId: string;
		versionName?: string | null;
		versionDescription?: string | null;
		source?: WorkflowActionSource;
	};

	/** A source-control pull wrote a workflow, which happens outside the save path. */
	'workflow-imported': {
		workflowId: string;
		userId: string;
		timeSaved: TimeSavedSummary;
	};

	// #endregion

	// #region Node

	'node-pre-execute': {
		executionId: string;
		workflow: IWorkflowBase;
		nodeId?: string;
		nodeName: string;
		nodeType?: string;
	};

	'node-post-execute': {
		executionId: string;
		workflow: IWorkflowBase;
		nodeId?: string;
		nodeName: string;
		nodeType?: string;
	};

	'hitl-response-actioned': HitlResponseTelemetryPayload;

	// #endregion

	// #region User

	'user-submitted-personalization-survey': {
		userId: string;
		answers: IPersonalizationSurveyAnswersV4;
	};

	'user-deleted': {
		/** The user who deleted the user. `null` when no user asked for the deletion. */
		user: UserLike | null;
		/** The system that deleted the user without a user request. */
		source?: 'scim';
		publicApi: PublicApiCaller;
		targetUserOldStatus: 'active' | 'invited';
		migrationStrategy?: 'transfer_data' | 'delete_data';
		targetUserId?: string;
		/**
		 * The kind of the deleted account. Modules clean up after either kind. The
		 * audit and telemetry of a person skip a service account: it has its own event.
		 */
		targetUserKind: UserKind;
		migrationUserId?: string;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'user-invited': {
		user: UserLike;
		targetUserId: string[];
		publicApi: PublicApiCaller;
		emailSent: boolean;
		inviteeRole: string;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'user-reinvited': {
		user: UserLike;
		targetUserId: string[];
	};

	'user-updated': {
		user: UserLike;
		fieldsChanged: string[];
		/** The system that changed the user without a user request. */
		source?: 'scim';
	};

	'user-mfa-enabled': {
		user: UserLike;
	};

	'user-mfa-disabled': {
		user: UserLike;
		disableMethod: 'mfaCode' | 'recoveryCode';
	};

	'user-signed-up': {
		user: UserLike;
		userType: AuthProviderType;
		wasDisabledLdapUser: boolean;
		/** The system that created the user without a user request. */
		source?: 'scim';
	};

	'user-logged-in': {
		user: UserLike;
		authenticationMethod: AuthenticationMethod;
		/** True when n8n verified an MFA code or a recovery code. Absent for SSO, where the identity provider owns MFA. */
		usedMfa?: boolean;
		/** What decided an SSO sign-in. Absent for other methods, and for SSO methods that do not report it yet. */
		ssoLoginPath?: SsoLoginPath;
	};

	'user-logged-out': {
		user: UserLike;
	};

	'user-login-failed': {
		userEmail: string;
		authenticationMethod: AuthenticationMethod;
		reason?: string;
		reasonCode: LoginFailureReason;
	};

	'user-login-email-conflict': {
		user: UserLike;
		authenticationMethod: AuthenticationMethod;
		assertedEmail: string;
	};

	/**
	 * A gate refused a request that carried a session cookie or an API key, before the handler
	 * ran: the session was expired or invalid, MFA enforcement, a licence check or a scope check.
	 * `endpoint` is the route pattern with parameter names, never their values.
	 */
	'auth-request-rejected': {
		/** The user the credential resolved to. Absent when the credential never named a trusted user. */
		user?: UserLike;
		apiKeyId?: string;
		/** Login of the service account that sent the request. Absent for people and when no credential was verified. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
		method: string;
		endpoint: string;
		reason: AuthRequestRejectionReason;
		/** The status the gate answered with. A session cookie that is refused on a route open to anonymous callers is cleared and the request goes on without a session; it still counts as a 401 here. */
		statusCode: 401 | 403;
	};

	'user-changed-role': {
		userId: string;
		targetUserId: string;
		publicApi: PublicApiCaller;
		targetUserNewRole: string;
	};

	'user-retrieved-user': {
		userId: string;
		publicApi: PublicApiCaller;
	};

	'user-retrieved-all-users': {
		userId: string;
		publicApi: PublicApiCaller;
	};

	'user-retrieved-execution': {
		userId: string;
		publicApi: PublicApiCaller;
	};

	'user-retrieved-all-executions': {
		userId: string;
		publicApi: PublicApiCaller;
	};

	'user-retried-execution': {
		userId: string;
		publicApi: PublicApiCaller;
	};

	'user-retrieved-workflow': {
		userId: string;
		publicApi: PublicApiCaller;
	};

	'user-retrieved-workflow-version': {
		userId: string;
		publicApi: PublicApiCaller;
	};

	'user-retrieved-all-workflows': {
		userId: string;
		publicApi: PublicApiCaller;
	};

	// #endregion

	// #region Click

	'user-invite-email-click': {
		inviter: UserLike;
		invitee: UserLike;
	};

	'user-password-reset-email-click': {
		user: UserLike;
	};

	'user-password-reset-request-click': {
		user: UserLike;
	};

	'user-transactional-email-sent': {
		userId: string;
		messageType:
			| 'Reset password'
			| 'New user invite'
			| 'Resend invite'
			| 'Workflow auto-deactivated'
			| 'Workflow shared'
			| 'Credentials shared'
			| 'Project shared'
			| 'Email change confirmation';
		publicApi: PublicApiCaller;
	};

	// #endregion

	// #region Public API

	'public-api-key-created': {
		user: UserLike;
		publicApi: PublicApiCaller;
	};

	'public-api-key-deleted': {
		user: UserLike;
		publicApi: PublicApiCaller;
		isOwn: boolean;
	};

	'public-api-key-rotated': {
		user: UserLike;
		publicApi: PublicApiCaller;
	};

	'public-api-invoked': {
		userId: string;
		/** Whether the caller is a person or a service account. */
		userKind: UserKind;
		route: string;
		result: PublicApiResult;
		apiVersion: string;
		userAgent?: string;
		client: PublicApiClient;
	};

	// #endregion

	// #region Internal API

	'internal-api-invoked': {
		route: string;
		client: InternalApiClient;
	};

	// #endregion

	// #region Email

	'email-failed': {
		user: UserLike;
		messageType:
			| 'Reset password'
			| 'New user invite'
			| 'Resend invite'
			| 'Workflow shared'
			| 'Workflow auto-deactivated'
			| 'Credentials shared'
			| 'Project shared'
			| 'Email change confirmation';
		publicApi: PublicApiCaller;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	// #endregion

	// #region Credentials

	'credentials-created': {
		user: UserLike;
		credentialType: string;
		credentialId: string;
		credentialName: string;
		credentialDescriptionLength?: number;
		publicApi: PublicApiCaller;
		projectId?: string;
		projectType?: string;
		uiContext?: string;
		isDynamic?: boolean;
		usesExternalSecrets?: boolean;
		jweEnabled?: boolean;
		supportsManagedAuth?: boolean;
		usesManagedAuth?: boolean;
		/** Version of the managed app that the credential uses. Unset when it uses none. */
		managedAppVersion?: number;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'credentials-shared': {
		user: UserLike;
		credentialType: string;
		credentialId: string;
		userIdSharer: string;
		userIdsShareesAdded: string[];
		shareesRemoved: number | null;
	};

	'credentials-updated': {
		descriptionOnly?: boolean;
		user: UserLike;
		credentialType: string;
		credentialId: string;
		credentialName: string;
		credentialDescriptionLength?: number;
		isDynamic?: boolean;
		usesExternalSecrets?: boolean;
		jweEnabled?: boolean;
		supportsManagedAuth?: boolean;
		usesManagedAuth?: boolean;
		/** Version of the managed app that the credential uses. Unset when it uses none. */
		managedAppVersion?: number;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'credentials-deleted': {
		user: UserLike;
		credentialType: string;
		credentialId: string;
		/** Both resolved before the delete, which cascades away the rows that name the project. */
		credentialName: string;
		projectId: string | undefined;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	/** A user retrieved the decrypted data of a credential through `includeData=true`. */
	'credentials-data-read': {
		user: UserLike;
		credentialType: string;
		credentialId: string;
		publicApi: PublicApiCaller;
	};

	/**
	 * A user retrieved the decrypted data of several credentials at once through
	 * `includeData=true` on the list. One event per chunk of ids, so that every id is
	 * recorded and every event stays small.
	 */
	'credentials-list-data-read': {
		user: UserLike;
		/** Ids of the credentials whose data was returned, this chunk only. */
		credentialIds: string[];
		/** Number of credentials whose data was returned, across all chunks. */
		credentialCount: number;
		/** 1-based index of this chunk. */
		chunk: number;
		chunkCount: number;
		publicApi: PublicApiCaller;
	};

	'credentials-user-disconnected': {
		user: UserLike;
		credentialType: string;
		credentialId: string;
	};

	'credentials-probed': {
		user: UserLike;
		credentialId: string;
		outcome: CredentialAuthProbeOutcome;
	};

	'oauth-client-registered': {
		userId?: string;
		credentialId: string;
		credentialType: string;
		method?: 'cimd' | 'dcr' | 'none_available';
		success: boolean;
		cimdEnabled: boolean;
		serverSupportsCimd?: boolean;
		serverSupportsDcr?: boolean;
	};

	'oauth-callback-binding-rejected': {
		reason: 'cookie-missing' | 'hash-mismatch';
		credentialId?: string;
		origin?: 'static-credential' | 'dynamic-credential';
	};

	'dynamic-credential-authorize-rejected': {
		reason: 'unauthenticated' | 'user-mismatch';
		credentialId?: string;
	};

	'private-credential-created': {
		user: UserLike;
		credentialType: string;
		credentialId: string;
		projectId?: string;
		projectType?: string;
	};

	'private-credential-toggled-to-private': {
		user: UserLike;
		credentialType: string;
		credentialId: string;
	};

	'private-credential-toggled-to-static': {
		user: UserLike;
		credentialType: string;
		credentialId: string;
	};

	'private-credential-connections-cleared': {
		user: UserLike;
		credentialType: string;
		credentialId: string;
	};

	'private-credential-deleted': {
		user: UserLike;
		credentialType: string;
		credentialId: string;
	};

	'private-credential-user-connected': {
		user: UserLike;
		credentialType: string;
		credentialId: string;
		supportsManagedAuth?: boolean;
		usesManagedAuth?: boolean;
	};

	// #endregion

	// #region Community package

	'community-package-installed': {
		user: UserLike;
		inputString: string;
		packageName: string;
		success: boolean;
		packageVersion?: string;
		packageNodeNames?: string[];
		packageAuthor?: string;
		packageAuthorEmail?: string;
		failureReason?: string;
		/** Where the install came from: the editor UI, the public API, or MCP. */
		source?: 'ui' | 'publicApi' | 'mcp';
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'community-package-updated': {
		user: UserLike;
		packageName: string;
		packageVersionCurrent: string;
		packageVersionNew: string;
		packageNodeNames: string[];
		packageAuthor?: string;
		packageAuthorEmail?: string;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'community-package-deleted': {
		user: UserLike;
		packageName: string;
		packageVersion: string;
		packageNodeNames: string[];
		packageAuthor?: string;
		packageAuthorEmail?: string;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	// #endregion

	// #region Execution

	'execution-throttled': {
		executionId: string;
		type: ConcurrencyQueueType;
	};

	'execution-started-during-bootup': {
		executionId: string;
	};

	'execution-cancelled': {
		executionId: string;
		workflowId?: string;
		workflowName?: string;
		reason: CancellationReason;
	};

	'execution-crashed': {
		executionId: string;
		workflowId: string;
		workflowName?: string;
		mode: WorkflowExecuteMode;
		startedAt?: Date;
		stoppedAt: Date;
		detector: CrashDetector;
		hostId: string;
		tracingContext?: TracingContext;
		workflowVersionId?: string;
		retryOf?: string;
		workflowCustomTelemetryTags?: IWorkflowSettings['customTelemetryTags'];
		project?: { id: string; customTelemetryTags: Array<{ key: string; value: string }> };
	};

	'execution-deleted': {
		user: UserLike;
		executionIds: string[];
		deleteBefore?: Date;
	};

	'execution-waiting': {
		executionId: string;
		workflowId: string;
	};

	'execution-resumed': {
		executionId: string;
		workflowId: string;
		resumeSource: 'webhook';
		responseAt: Date;
	};

	'execution-data-revealed': {
		user: UserLike;
		executionId: string;
		workflowId: string;
		ipAddress: string;
		userAgent: string;
		redactionPolicy: WorkflowSettings.RedactionPolicy;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'execution-data-reveal-failure': {
		user: UserLike;
		executionId: string;
		workflowId: string;
		ipAddress: string;
		userAgent: string;
		redactionPolicy: WorkflowSettings.RedactionPolicy;
		rejectionReason: string;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	// #endregion

	// #region Project

	'team-project-updated': {
		userId: string;
		role: string;
		members?: ProjectRelation[];
		projectId: string;
		otelProjectCustomTagsCount?: number;
	};

	'team-project-deleted': {
		userId: string;
		role: string;
		projectId: string;
		removalType: 'transfer' | 'delete';
		targetProjectId?: string;
	};

	'team-project-created': {
		userId: string;
		role: string;
		uiContext?: string;
	};

	// #endregion

	// #region Source control

	'source-control-settings-updated': {
		branchName: string;
		readOnlyInstance: boolean;
		repoType: 'github' | 'gitlab' | 'other';
		connected: boolean;
		connectionType: 'ssh' | 'https';
	};

	'source-control-environments-version-switched': {
		userId: string;
		version: EnvironmentsVersion;
	};

	'source-control-user-started-pull-ui': {
		userId?: string;
		workflowUpdates: number;
		workflowConflicts: number;
		credConflicts: number;
		publicApi: PublicApiCaller;
	};

	'source-control-user-finished-pull-ui': {
		userId?: string;
		workflowUpdates: number;
	};

	'source-control-user-pulled-api': {
		workflowUpdates: number;
		forced: boolean;
	};

	'source-control-user-started-push-ui': {
		userId?: string;
		workflowsEligible: number;
		workflowsEligibleWithConflicts: number;
		credsEligible: number;
		credsEligibleWithConflicts: number;
		variablesEligible: number;
		publicApi: PublicApiCaller;
	};

	'source-control-user-finished-push-ui': {
		userId: string;
		workflowsEligible: number;
		workflowsPushed: number;
		credsPushed: number;
		variablesPushed: number;
		publicApi: PublicApiCaller;
	};

	// #endregion

	// #region License

	'license-renewal-attempted': {
		success: boolean;
	};

	'license-community-plus-registered': {
		userId: User['id'];
		email: string;
		licenseKey: string;
	};

	// #endregion

	// #region Variable

	'variable-created': {
		user: UserLike;
		variableId: string;
		variableKey: string;
		projectId?: string;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'variable-updated': {
		user: UserLike;
		variableId: string;
		variableKey: string;
		projectId?: string;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'variable-deleted': {
		user: UserLike;
		variableId: string;
		variableKey: string;
		projectId?: string;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	// #endregion

	// #region External secrets

	'external-secrets-provider-settings-saved': {
		userId?: string;
		vaultType: string;
		isValid: boolean;
		isNew: boolean;
		errorMessage?: string;
	};

	'external-secrets-provider-reloaded': {
		vaultType: string;
	};

	'external-secrets-connection-created': {
		userId: string;
		userRole?: string;
		providerKey: string;
		vaultType: string;
		projects: ProjectSummary[];
	};

	'external-secrets-connection-updated': {
		userId: string;
		userRole?: string;
		providerKey: string;
		vaultType: string;
		projects: ProjectSummary[];
	};

	'external-secrets-connection-deleted': {
		userId: string;
		userRole?: string;
		providerKey: string;
		vaultType: string;
		projects: ProjectSummary[];
	};

	'external-secrets-connection-tested': {
		userId: string;
		userRole?: string;
		providerKey: string;
		vaultType: string;
		projects: ProjectSummary[];
		isValid: boolean;
		errorMessage?: string;
	};

	'external-secrets-connection-reloaded': {
		userId: string;
		userRole?: string;
		providerKey: string;
		vaultType: string;
		projects: ProjectSummary[];
	};

	// #endregion

	// #region LDAP

	'ldap-general-sync-finished': {
		type: string;
		succeeded: boolean;
		usersSynced: number;
		error: string;
	};

	'ldap-settings-updated': {
		userId: string;
		loginIdAttribute: string;
		firstNameAttribute: string;
		lastNameAttribute: string;
		emailAttribute: string;
		ldapIdAttribute: string;
		searchPageSize: number;
		searchTimeout: number;
		synchronizationEnabled: boolean;
		synchronizationInterval: number;
		loginLabel: string;
		loginEnabled: boolean;
	};

	'ldap-login-sync-failed': {
		error: string;
	};

	'login-failed-due-to-ldap-disabled': {
		userId: string;
	};

	// #endregion

	// #region SSO

	'sso-user-project-access-updated': {
		projectsRemoved: number;
		projectsAdded: number;
		userId: string;
	};

	'sso-user-instance-role-updated': {
		role: string;
		userId: string;
	};

	'sso-settings-updated': {
		user: UserLike;
		protocol: 'saml' | 'oidc';
		loginEnabled: boolean;
		/** Settings keys whose stored value changed. Names only, never values. */
		fieldsChanged: string[];
		publicApi: boolean;
	};

	/**
	 * An admin saved the SSO user role provisioning settings. Reports the
	 * state after the save, not what changed. The settings page saves the
	 * settings before the rules, so the counts are those at the time of the
	 * save. Rule changes emit the `role-mapping-rule-*` events.
	 */
	'provisioning-settings-updated': {
		user: UserLike;
		/** The sign-in method that is active at the time of the save. */
		authenticationMethod: AuthProviderType;
		/** Which roles SSO provisions. With rules in n8n, project roles count when project rules exist. */
		assignmentMethod: 'disabled' | 'instance_role' | 'instance_and_project_roles';
		/** `idp_rule_mapping`: the claims carry the roles. `n8n_rule_mapping`: rules in n8n map claims to roles. */
		roleMappingMethod: 'idp_rule_mapping' | 'n8n_rule_mapping';
		instanceRuleCount: number;
		projectRuleCount: number;
	};

	/**
	 * SCIM provisioning turned on or off, or its token changed. Emitted only
	 * when the saved state changes.
	 */
	'scim-settings-updated': {
		/** The user who made the change. `null` when n8n turned SCIM off by itself. */
		user: UserLike | null;
		/** SCIM provisioning is on after the change. */
		isActive: boolean;
		change: 'enabled' | 'disabled' | 'token_created' | 'token_rotated' | 'token_revoked';
		/** `sso_off`: SAML or OIDC sign-in turned off. `startup`: single sign-on was off at startup. */
		source: 'user' | 'sso_off' | 'startup';
	};

	/** An admin changed what SCIM DELETE does. Emitted only when the policy changes. */
	'scim-deprovisioning-policy-updated': {
		user: UserLike;
		/** SCIM provisioning is on. */
		isActive: boolean;
		before: ScimDeprovisioningPolicy;
		after: ScimDeprovisioningPolicy;
	};

	/** n8n answered a request of the identity provider with an error status. */
	'scim-request-rejected': {
		operation: ScimOperation;
		/** The HTTP status of the response. */
		status: number;
		reason: ScimRejectReason;
	};

	/**
	 * SAML or OIDC sign-in turned off: the authentication method changed from
	 * that protocol to email. A switch from one protocol to the other keeps
	 * single sign-on on and does not emit this event.
	 */
	'sso-login-disabled': {
		protocol: 'saml' | 'oidc';
		/** SCIM provisioning was on when sign-in turned off. SCIM turns off with it. */
		scimWasEnabled: boolean;
	};

	// #endregion

	// #region Role Mapping

	'expression-mapping-roles-resolved': {
		userId: string;
		userEmail: string;
		provider: 'oidc' | 'saml' | 'ldap' | 'oauth2';
		instanceRole: {
			role: string;
			previousRole: string;
			changed: boolean;
			matchedRuleId: string | null;
			expression: string | null;
			isFallback: boolean;
		};
		projectRoles: Array<{
			projectId: string;
			role: string;
			previousRole: string | null;
			changed: boolean;
			matchedRuleId: string;
			expression: string;
		}>;
		removedProjectIds: string[];
	};

	'role-mapping-rule-created': {
		user: UserLike;
		ruleId: string;
		ruleType: 'instance' | 'project';
		expression: string;
		role: string;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'role-mapping-rule-updated': {
		user: UserLike;
		ruleId: string;
		ruleType: 'instance' | 'project';
		patchedFields: string[];
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'role-mapping-rule-deleted': {
		user: UserLike;
		ruleId: string;
		ruleType: 'instance' | 'project';
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'role-mapping-rules-bulk-deleted': {
		ruleType: 'instance' | 'project';
		count: number;
		reason: 'strategy-switch';
	};

	// #endregion

	// #region Trusted sources

	/** A trusted source created a service account at the first token of a machine identity. Sent after the commit. */
	'trusted-source-service-account-provisioned': {
		serviceAccountId: string;
		serviceAccountName: string;
		role: string;
		sourceId: string;
		issuer: string;
		subject: string;
	};

	'trusted-source-identity-linked': {
		userId: string;
		sourceId: string;
		issuer: string;
		subject: string;
		provenance: 'claim-match';
	};

	'trusted-source-user-provisioned': {
		userId: string;
		sourceId: string;
		issuer: string;
		subject: string;
		role: string;
	};

	'trusted-source-created': {
		user: UserLike;
		sourceId: string;
		issuer: string;
		facets: TrustedSourceFacets;
	};

	'trusted-source-updated': {
		user: UserLike;
		sourceId: string;
		issuer: string;
		facets: TrustedSourceFacets;
	};

	'trusted-source-deleted': {
		user: UserLike;
		sourceId: string;
		issuer: string;
	};

	'trusted-source-healthy': {
		sourceId: string;
	};

	/** Discovery could not check a trusted source that was healthy or not checked before. */
	'trusted-source-unhealthy': {
		sourceId: string;
		reason: TrustedSourceUnhealthyReason;
	};

	/**
	 * The SSO settings changed a trusted source: a save created it, merged the login into it, or
	 * removed the login from it. One event for each source. Never a token or a secret.
	 */
	'sso-trusted-source-changed': {
		protocol: 'saml' | 'oidc';
		/**
		 * `sso-settings`: a save of the SSO settings, from the settings page or the public API.
		 * `startup`: the startup step, which stores settings that an older version or environment
		 * variables wrote, and removes the login of settings that the start deletes.
		 */
		origin: 'sso-settings' | 'startup';
		sourceId: string;
		issuer: string;
		change: SsoLoginSourceChange['change'];
	};

	/** The startup step checked the trusted source of an SSO login against the SSO settings. */
	'sso-trusted-source-startup-checked': {
		protocol: 'saml' | 'oidc';
		outcome: SsoTrustedSourceStartupOutcome;
		/** Set only when the outcome is `failed`. */
		reason?: SsoTrustedSourceStartupFailure;
		/** Whether the SSO login is on in the settings. `null` when they cannot be read. */
		loginEnabled: boolean | null;
	};

	'trusted-source-first-authenticated': { sourceId: string; surface: SurfaceId };

	/** The startup check could not bring the OIDC trusted source in line with the OIDC settings. */
	'oidc-trusted-source-sync-failed': {
		reason: OidcTrustedSourceSyncFailureReason;
		/** A trusted source held the OIDC login before the check. `null` when it failed before the lookup. */
		hadSource: boolean | null;
		/** OIDC login is on in the saved settings. `null` when they cannot be read. */
		loginEnabled: boolean | null;
	};

	/**
	 * With the SSO trusted source flag on, one step of the OIDC login could not use the trusted
	 * source, or failed with its settings, and used the settings row.
	 */
	'oidc-login-fallback-used': {
		reason: OidcLoginFallbackReason;
		stage: OidcLoginFallbackStage;
	};

	// #endregion

	// #region Token exchange

	'token-exchange-succeeded': {
		subject: string;
		actor?: string;
		scopes?: string;
		resource?: string;
		grantType: string;
		kid?: string;
		issuer: string;
		tokenId?: string;
		clientIp: string;
		userId: string;
		jitProvisioned: boolean;
		identityLinked: boolean;
	};

	'token-exchange-failed': {
		subject?: string;
		failureReason: TokenExchangeFailureReason;
		grantType: string;
		clientIp: string;
	};

	'embed-login': {
		subject: string;
		issuer: string;
		kid: string;
		clientIp: string;
		userId: string;
		jitProvisioned: boolean;
		identityLinked: boolean;
	};

	'embed-login-failed': {
		failureReason: TokenExchangeFailureReason;
		clientIp: string;
	};

	'token-exchange-identity-linked': {
		userId: string;
		sub: string;
		email: string;
		kid: string;
		issuer: string;
	};

	'token-exchange-identity-rebound': {
		userId: string;
		sub: string;
		kid: string;
		issuer: string;
	};

	'token-exchange-user-provisioned': {
		userId: string;
		sub: string;
		email: string;
		role: string;
		kid: string;
		issuer: string;
	};

	'token-exchange-role-updated': {
		userId: string;
		previousRole: string;
		newRole: string;
		kid: string;
		issuer: string;
	};

	// #endregion

	// #region Service account login

	/** A service account logged in with the client-credentials grant. Sent after the transaction commits. */
	'service-account-login-succeeded': {
		serviceAccountId: string;
		clientId: string;
		/** The credential that the client presented. */
		credentialId: string;
		/** The `jti` claim of the access token. */
		loginId: string;
		/** The id of the trusted source of this OAuth server, which issued the login. */
		loginSourceId: string;
		/** The canonical URL of the resource that the token is for. */
		resource: string;
		/** The surface of the resource that the token is for. */
		surface: SurfaceId;
		scopes: string[];
		clientIp: string;
	};

	/** The token endpoint refused the login of a known client of a service account. */
	'service-account-login-failed': {
		serviceAccountId: string;
		clientId: string;
		reason: ServiceAccountLoginFailureReason;
		clientIp: string;
	};

	/** A surface admitted a request of a service account: the token was accepted and the resource authorized the account. */
	'service-account-request-accepted': {
		serviceAccountId: string;
		surface: SurfaceId;
	};

	// #endregion

	// #region runner

	'runner-task-requested': {
		taskId: string;
		nodeId: string;
		workflowId: string;
		executionId: string;
	};

	'runner-response-received': {
		taskId: string;
		nodeId: string;
		workflowId: string;
		executionId: string;
	};

	'runner-disconnected': {
		reason: 'failed-heartbeat-check' | 'runner-unresponsive';
		mode: 'internal' | 'external';
	};

	'memory-guard-hold-started': {
		memoryUsedBytes: number;
		memoryLimitBytes: number;
	};

	'memory-guard-hold-ended': {
		heldMs: number;
		/** Executions still waiting when the hold ended. */
		heldExecutions: number;
		longestWaitMs: number;
	};

	/** A production execution starts to wait because of a hold. */
	'memory-guard-execution-held': {
		executionId: string;
	};

	/** A held execution starts, or is cancelled while it waits. */
	'memory-guard-execution-released': {
		executionId: string;
		waitedMs: number;
		started: boolean;
	};

	/** Crashed sessions so far, by the strongest guard action before each crash. */
	'memory-guard-crashes-counted': {
		crashes: Record<'none' | 'hold' | 'stop', number>;
	};

	'memory-guard-workflow-deactivated': {
		workflowId: string;
	};

	'memory-guard-execution-stopped': {
		executionId: string;
		workflowId: string;
		mode: WorkflowExecuteMode;
		reason: 'threshold' | 'critical' | 'hold-limit';
		runningNodeType: string | undefined;
		largestDataNodeType: string | undefined;
		estimatedBytes: number;
		memoryUsedBytes: number;
		memoryLimitBytes: number;
		freedMemory: boolean;
		workflowDeactivationStarted: boolean;
	};

	// #endregion

	// #region queue

	'job-enqueued': {
		executionId: string;
		workflowId: string;
		hostId: string;
		jobId: string;
	};

	'job-dequeued': {
		executionId: string;
		workflowId: string;
		hostId: string;
		jobId: string;
	};

	'job-stalled': {
		executionId: string;
		workflowId: string;
		hostId: string;
		jobId: string;
	};

	// #endregion

	// #region workflow history compaction
	// #region Migration report

	/** The overview was served to a user. `report` is what they saw; telemetry keeps its counts only. */
	'migration-report-viewed': {
		user: UserLike;
		targetVersion: BreakingChangeVersion;
		/** The request was a Refresh click, which re-scanned every workflow first. */
		refreshed: boolean;
		report: BreakingChangeLightReportResult;
	};

	// #endregion

	'history-compacted': {
		workflowsProcessed: number;
		totalVersionsSeen: number;
		totalVersionsDeleted: number;
		errorCount: number;
		durationMs: number;
		windowStartIso: string;
		windowEndIso: string;
		compactionStartTime: Date;
	};
	// #endregion

	// #region Folders

	'folder-deleted': {
		folderId: string;
		projectId: string;
	};

	// #endregion

	// region Agents
	'agent-saved': {
		agentId: string;
	};

	'agent-deleted': {
		agentId: string;
		projectId: string;
	};

	/** The run of a thread ended and cannot continue. */
	'agent-run-ended': {
		threadId: string;
	};

	'agent-archived': {
		user: UserLike;
		agentId: string;
		projectId: string;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'agent-unarchived': {
		user: UserLike;
		agentId: string;
		projectId: string;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	/** n8n created the service account of an agent. Sent after the transaction commits. */
	'agent-service-account-created': {
		/** The user who created the agent. `null` when n8n created the account. */
		user: UserLike | null;
		/** Why n8n created the account without a user. */
		source?: PolicySystemReason | 'startup' | 'first-use';
		/** The run that created the agent, when `source` is `execution`. */
		executionId?: string;
		serviceAccountId: string;
		agentId: string;
		/** `null` for an instance agent. */
		projectId: string | null;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	/** n8n deleted the service account of an agent. Sent after the transaction commits. */
	'agent-service-account-deleted': {
		/**
		 * The user who deleted the agent, its project or the user who owns it.
		 * `null` when n8n deleted the account.
		 */
		user: UserLike | null;
		/**
		 * `scim`: the identity provider deleted the user who owns the agent.
		 * `project-deletion`: the agent went with its project, or with the user who owns it.
		 */
		source?: 'scim' | 'project-deletion';
		serviceAccountId: string;
		agentId: string;
		/** `null` for an instance agent. */
		projectId: string | null;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	/** A published agent started a run as its service account. Resumes of the run send no new event. */
	'agent-run-started': {
		/** The agent's service account. The run acts as this account. */
		serviceAccountId: string;
		agentId: string;
		projectId: string;
		/** The ID that the agent runtime gives the run. Workflow events of the run carry it as `agentRunId`. */
		runId: string;
		/** The agent execution of the run. Absent when n8n did not record one yet. */
		executionId?: string;
		/** Where the run came from, for example `chat`, `slack` or `task`. */
		source?: string;
		/** The scheduled task that started the run. */
		taskId?: string;
		/** The n8n user who asked. Absent for chat app users without a linked account, and for tasks. */
		requesterId?: string;
	};

	/** An admin created a service account through the management API. Sent after the transaction commits. */
	'service-account-created': {
		/** The owner or admin who created the account. */
		user: UserLike;
		serviceAccountId: string;
		/** The name at creation, so that audit names the account after a rename or a deletion. */
		serviceAccountName: string;
		/** Slug of the global role of the account. */
		role: string;
		/** ID of the client of the account at the OAuth server of n8n. */
		clientId: string;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	/** An admin changed the name, the description or the role of a service account. */
	'service-account-updated': ServiceAccountLifecycleEvent & {
		/** The fields that changed. */
		changedFields: Array<'name' | 'description' | 'role'>;
		/** The name before the change. Present only when the name changed. */
		previousName?: string;
		/** Slugs of the old and the new global role. Present only when the role changed. */
		previousRole?: string;
		role?: string;
	};

	/** An admin disabled a service account. */
	'service-account-disabled': ServiceAccountLifecycleEvent;

	/** An admin enabled a service account again. */
	'service-account-enabled': ServiceAccountLifecycleEvent;

	/** An admin deleted a service account. Sent after the account is gone. */
	'service-account-deleted': ServiceAccountLifecycleEvent;

	/** An admin gave a service account a credential. The event never holds the secret. */
	'service-account-credential-created': ServiceAccountLifecycleEvent & {
		credentialId: string;
		credentialName: string;
		/** True when the admin gave the credential an expiry date. */
		hasExpiry: boolean;
	};

	/** An admin revoked a credential of a service account. */
	'service-account-credential-revoked': ServiceAccountLifecycleEvent & {
		credentialId: string;
		credentialName: string;
	};

	// #region Instance Policies

	'instance-policies-updated': {
		user: UserLike;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	} & (
		| {
				settingName:
					| '2fa_enforcement'
					| 'workflow_publishing'
					| 'workflow_sharing'
					| 'workflow_reviews'
					| 'workflow_reviews_approval_required'
					| 'public_api_rate_limit';
				value: boolean;
		  }
		| {
				settingName: 'data_redaction_enforcement_floor';
				value: RedactionFloor;
		  }
		| {
				settingName:
					| 'promotions_who_can_promote'
					| 'promotions_who_can_approve'
					| 'promotions_who_can_apply'
					| 'promotions_reviews_enabled'
					| 'promotions_require_approval'
					| 'promotions_project_environments';
				value: PromotionSettings[keyof PromotionSettings];
		  }
	);

	'redaction-enforcement-updated': {
		user: UserLike;
		before: RedactionFloor;
		after: RedactionFloor;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	/** `before` and `after` hold only the limits and windows that changed. */
	'public-api-rate-limit-updated': {
		user: UserLike;
		before: Partial<Omit<PublicApiRateLimitSettings, 'enabled'>>;
		after: Partial<Omit<PublicApiRateLimitSettings, 'enabled'>>;
	};

	/** `before` and `after` hold only the promotion settings that changed. */
	'promotion-settings-updated': {
		user: UserLike;
		before: Partial<PromotionSettings>;
		after: Partial<PromotionSettings>;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	// #endregion

	// #region Workflow Reviews

	'project-workflow-review-settings-updated': {
		user: UserLike;
		projectId: string;
		requiredByProject: boolean;
	};

	'project-workflow-review-required-by-instance-updated': {
		user: UserLike;
		projectId: string;
		requiredByInstance: boolean;
	};

	'workflow-review-requested': {
		user: UserLike;
		workflowReviewRequestId: string;
		/** The project owning the review when it was opened. */
		projectId: string;
		workflowId: string;
		workflowVersionId: string;
		reviewerCount: number;
	};

	'workflow-review-version-updated': {
		user: UserLike;
		workflowReviewRequestId: string;
		workflowId: string;
		workflowVersionId: string;
	};

	'workflow-review-decided': {
		user: UserLike;
		workflowReviewRequestId: string;
		workflowId: string;
		/** Null when the pinned version was pruned before the decision. */
		workflowVersionId: string | null;
		decision: 'approved' | 'changes_requested';
		decidedVia: 'assigned-reviewer' | 'admin-override';
		reviewCreatedAt: Date;
	};

	/**
	 * Closed without a decision, by the workflow lifecycle hooks or the reconciliation
	 * sweep. An approval closes the request too but emits 'workflow-review-decided'
	 * instead, and a user close emits 'workflow-review-closed-by-user', never both: every
	 * close path filters `state = 'open'` and `decide()` closes in-line.
	 */
	'workflow-review-closed': {
		workflowReviewRequestId: string;
		/**
		 * What left the review with no reviewable workflow, and who caused that — not who
		 * closed the review, which nobody does. `'unknown'` is not the activity feed's
		 * `no-reviewable-workflows`: the feed records that value on every close, whatever the
		 * trigger, while `'unknown'` says the trigger itself went unrecorded.
		 */
		cause: {
			trigger: 'workflow-archived' | 'workflow-moved' | 'workflow-deleted' | 'unknown';
			/** 'system' means no actor was recorded, not that automation acted. */
			actorKind: 'user' | 'system';
			userId: string | null;
		};
	};

	/** Closed by a user without an approval. The decision keeps its last value. */
	'workflow-review-closed-by-user': {
		user: UserLike;
		workflowReviewRequestId: string;
		workflowId: string;
		/** Null when the pinned version was pruned before the close. */
		workflowVersionId: string | null;
	};

	'workflow-review-comment-created': {
		user: UserLike;
		workflowReviewRequestId: string;
	};

	// #endregion

	// #region Promotions

	'promotion-provider-created': {
		user: UserLike;
		/** Set when the outcome is 'success'. */
		providerId?: string;
		/** Set when the outcome is 'success'. */
		providerName?: string;
		providerType: PromotionProviderType;
		authType: PromotionProviderAuthType;
		/** Git host providers only. Set when the outcome is 'success'. */
		hostBaseUrl?: string;
		outcome: 'success' | 'failed';
		failureKind?: PromotionFailureKind;
		durationMs: number;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'promotion-environment-created': {
		user: UserLike;
		environmentId: string;
		environmentName: string;
		providerId: string;
		providerName: string;
		providerType: PromotionProviderType;
		/** The remote URL without query or fragment, or the Git host repository path. */
		repository: string;
		direction: PromotionDirection;
		environmentScope: PromotionEnvironmentScope;
		/** Promote environments only. */
		createBranchOnPromotion?: boolean;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'promotion-provider-updated': {
		user: UserLike;
		providerId: string;
		/** The name after the update. Set when the outcome is 'success'. */
		providerName?: string;
		providerType: PromotionProviderType;
		authType: PromotionProviderAuthType;
		/** Git host providers only. The URL after the update. Set when the outcome is 'success'. */
		hostBaseUrl?: string;
		/** The fields the request sent, never their values. */
		changedFields: Array<'name' | 'auth' | 'config'>;
		outcome: 'success' | 'failed';
		failureKind?: PromotionFailureKind;
		durationMs: number;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'promotion-provider-deleted': {
		user: UserLike;
		providerId: string;
		providerName: string;
		providerType: PromotionProviderType;
		authType: PromotionProviderAuthType;
		/** Git host providers only. */
		hostBaseUrl?: string;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	/** Name, provider, and repository are the values after the update. */
	'promotion-environment-updated': {
		user: UserLike;
		environmentId: string;
		environmentName: string;
		providerId: string;
		providerName: string;
		/** The remote URL without query or fragment, or the Git host repository path. */
		repository: string;
		direction: PromotionDirection;
		environmentScope: PromotionEnvironmentScope;
		/** The fields the request sent, never their values. */
		changedFields: Array<'name' | 'remote' | 'provider' | 'settings'>;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'promotion-environment-deleted': {
		user: UserLike;
		environmentId: string;
		environmentName: string;
		providerId: string;
		providerName: string;
		/** The remote URL without query or fragment, or the Git host repository path. */
		repository: string;
		direction: PromotionDirection;
		environmentScope: PromotionEnvironmentScope;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	/** A new project link. A repeated link sends nothing. */
	'promotion-environment-project-linked': {
		user: UserLike;
		environmentId: string;
		environmentName: string;
		direction: PromotionDirection;
		projectId: string;
		/** The instance Promote environment that the project was removed from. Set with `commitSha`. */
		instanceEnvironmentId?: string;
		/** The pushed commit that removed the project. Absent when there was nothing to remove. */
		commitSha?: string;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'promotion-environment-project-unlinked': {
		user: UserLike;
		environmentId: string;
		environmentName: string;
		direction: PromotionDirection;
		projectId: string;
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'promotion-environment-connected': {
		user: UserLike;
		environmentId: string;
		direction: PromotionDirection;
		outcome: 'success' | 'failed';
		failureKind?: PromotionFailureKind;
		durationMs: number;
	};

	'promotion-promoted': {
		user: UserLike;
		environmentId: string;
		scope: 'instance' | 'project';
		projectId?: string;
		outcome:
			| 'success'
			| 'success_with_warnings'
			| 'failed'
			| 'preview_changed'
			| 'missing_dependencies';
		failureKind?: PromotionFailureKind;
		durationMs: number;
		/** Set when the outcome is 'success' or 'success_with_warnings'. */
		counts?: {
			workflows: number;
			folders: number;
			credentials: number;
			dataTables: number;
			variables: number;
			tags: number;
		};
		/** Project scope only. */
		selectedWorkflowCount?: number;
		/** Project scope only. */
		selectedFolderCount?: number;
		/** Set when the outcome is 'success' or 'success_with_warnings'. */
		openedReview?: boolean;
		/** Set when the outcome is 'success' or 'success_with_warnings'. */
		confirmedMissingDependencyCount?: number;
	};

	'promotion-applied': {
		user: UserLike;
		environmentId: string;
		scope: 'instance' | 'project';
		projectId?: string;
		outcome: 'applied' | 'blocked' | 'source_changed' | 'preview_changed' | 'failed';
		failureKind?: PromotionFailureKind;
		durationMs: number;
		/** Set when the outcome is 'applied'. */
		workflowsChanged?: number;
		/** Set when the outcome is 'applied'. */
		workflowsFailedToPublish?: number;
		/** Set when the outcome is 'applied'. */
		foldersChanged?: number;
		/** Set when the outcome is 'applied'. */
		projectsChanged?: number;
		/** Set when the outcome is 'applied'. */
		confirmedMissingDependencyCount?: number;
	};

	'promotion-merge-request-opened': {
		user: UserLike;
		environmentId: string;
		reviewType: PromotionReviewType;
		/** As GitLab reports it when the merge request opens. */
		hasConflicts: boolean;
	};

	'promotion-review-approved': {
		user: UserLike;
		reviewId: string;
		/** Null when the environment was deleted after the review opened. */
		environmentId: string | null;
		reviewType: PromotionReviewType;
		/** Time from the review opening to this approval. */
		reviewAgeMs: number;
		outcome: 'merged' | 'failed';
		failureKind?: PromotionFailureKind;
		durationMs: number;
	};

	'promotion-review-closed': {
		user: UserLike;
		reviewId: string;
		/** Null when the environment was deleted after the review opened. */
		environmentId: string | null;
		reviewType: PromotionReviewType;
		/** Time from the review opening to this close. */
		reviewAgeMs: number;
		/** What the host reported at close time. Null when the close failed before n8n asked the host. */
		hostStatus: ClosedHostStatus | null;
		outcome: 'closed' | 'failed';
		failureKind?: PromotionFailureKind;
		durationMs: number;
	};

	// #endregion

	// #region Custom Roles

	'custom-role-created': {
		userId: string;
		roleSlug: string;
		scopes: string[];
		/** Which surface created the role. Both reach the same service, so the caller names its own. */
		source: 'ui' | 'public-api';
	};

	'custom-role-updated': {
		userId: string;
		roleSlug: string;
		scopes: string[];
	};

	'custom-role-deleted': {
		userId: string;
		roleSlug: string;
	};

	// #endregion

	// #region Instance AI

	'assistant-settings-updated': {
		mcpSettingsChanged: boolean;
		/** Instance credential assignments before and after the save; absent when the update carried none (e.g. multi-main reload). Ids and model names only, never credential data. */
		credentialSelections?: {
			previous: InstanceAiCredentialSelection;
			next: InstanceAiCredentialSelection;
			/** Components whose connection payload was written in this save. Same-provider key rotations update the credential in place and keep its id, so an id diff alone cannot see them. */
			connectionsUpdated: {
				model: boolean;
				sandbox: boolean;
				search: boolean;
			};
		};
	};

	/** An admin saved Assistant admin settings and a value changed. Emitted after the save commits. */
	'assistant-admin-settings-saved': {
		user: UserLike;
		/** The settings that changed. Credential ids only, never credential data. */
		settingsChanged: Record<string, { from: JsonValue; to: JsonValue }>;
		/** Connections whose credential data the save replaced. A key rotation keeps the credential id, so `settingsChanged` cannot show it. */
		connectionsUpdated: ('model' | 'sandbox' | 'search')[];
	};

	/** A user changed their own approval mode for the Assistant. */
	'assistant-approval-mode-updated': {
		user: UserLike;
		from: InstanceAiApprovalMode;
		to: InstanceAiApprovalMode;
	};

	/** A user answered an approval card, or Auto mode approved an action without a card. */
	'assistant-approval-decided': {
		/** The user who answered the card, or whose run Auto mode approved the action for. */
		user: UserLike;
		threadId: string;
		runId?: string;
		projectId?: string | null;
		/** Absent when the card does not name its tool, as for some sub-agent cards. */
		toolName?: string;
		approved: boolean;
		scope: AssistantApprovalScope;
		/** The answer of a domain-access or resource-access card, e.g. `allow_domain`. */
		decision?: string;
		decidedBy: AssistantApprovalDecider;
	};

	'assistant-thread-created': {
		user: UserLike;
		threadId: string;
		projectId: string;
	};

	/** A user deleted a thread. Account cleanup does not emit it. */
	'assistant-thread-deleted': {
		user: UserLike;
		threadId: string;
		projectId?: string | null;
	};

	/** A user sent a message to the Assistant. The event never carries the message text. */
	'assistant-message-sent': {
		user: UserLike;
		threadId: string;
		runId?: string;
		projectId: string | null;
	};

	'assistant-mcp-connection-created': {
		user: UserLike;
		connectionId: string;
		serverSlug: string;
		credentialId: string;
	};

	'assistant-mcp-connection-deleted': {
		user: UserLike;
		connectionId: string;
		serverSlug: string;
		credentialId: string;
	};

	/** A user changed the credential or the tool permissions of an MCP connection. Not emitted when nothing changed. */
	'assistant-mcp-connection-updated': {
		user: UserLike;
		connectionId: string;
		serverSlug: string;
		/** The credential of the connection after the update. */
		credentialId: string;
		/** `credentialId` and `toolPermissions`, when they changed. */
		settingsChanged: Record<string, { from: JsonValue; to: JsonValue }>;
	};

	/** A self-healing result closed because one of its workflows changed. Emitted after commit. */
	'self-healing-result-outdated': {
		selfHealingResultId: string;
	};

	// #endregion

	// #region Server CLI

	'server-cli-import': {
		activeState: 'false' | 'fromJson';
		workflowCount: number;
		separate: boolean;
		/** The user the import acts as. */
		userId: string;
		workflows: Array<{ workflowId: string; timeSaved: TimeSavedSummary }>;
	};

	'server-cli-export': {
		selector: 'all' | 'id' | 'projectId';
		published: boolean;
		separate: boolean;
		backup: boolean;
		workflowCount: number;
	};

	// #endregion

	// #region MCP server

	'mcp-oauth-completed': {
		userId: string;
		clientId: string;
		clientName?: string;
	};

	/**
	 * `authType` reports how the call authenticated, so an absent `clientId` is
	 * explicit rather than inferred. `api_key` covers every non-OAuth bearer
	 * token the MCP server admits, including token-exchange scoped JWTs, which
	 * is the same grouping the MCP connection telemetry uses.
	 *
	 * `clientId` is the OAuth client the call was authenticated with, as
	 * registered with this instance. Unlike `clientName` (self-reported by the
	 * client), it identifies the client, so it is what usage can be attributed
	 * by. Treat it as opaque: a first-party client's id is a URL rather than a
	 * generated id.
	 *
	 * The two travel paired because they are not independent: verification
	 * rejects an OAuth token carrying no `client_id` claim, and an API key is
	 * never issued to a client. The pair is absent only where no caller was
	 * resolved.
	 */
	'mcp-tool-called': {
		user: UserLike;
		toolName: string;
		workflowId?: string;
		status: 'success' | 'error';
		errorMessage?: string;
		clientName?: string;
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	} & (McpCallerAuth | { authType?: undefined; clientId?: undefined });

	'mcp-access-updated': {
		user: UserLike;
		enabled: boolean;
	};

	// #endregion

	// #region Node type policy

	/**
	 * `updatedBy` is a plain user id, or the literal `environment` for an env-bootstrap
	 * write — never a `UserLike`, since an env-bootstrap write has no user to describe.
	 */
	'node-type-policy-scope-updated': {
		updatedBy: string;
		kind: string;
		projectId: string | null;
		scopeId: string;
		before: { defaultAction: PolicyAction; version: number } | null;
		after: { defaultAction: PolicyAction; version: number };
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'node-type-policy-document-created': {
		updatedBy: string;
		kind: string;
		policyId: string;
		origin: PolicyWriteOrigin;
		after: { rules: readonly PolicyRule[]; version: number };
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'node-type-policy-document-updated': {
		updatedBy: string;
		kind: string;
		policyId: string;
		origin: PolicyWriteOrigin;
		before: { rules: readonly PolicyRule[]; version: number };
		after: { rules: readonly PolicyRule[]; version: number };
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'node-type-policy-scope-deleted': {
		updatedBy: string;
		kind: string;
		projectId: string;
		scopeId: string;
		before: {
			defaultAction: PolicyAction;
			version: number;
			attachments: readonly PolicyAttachment[];
		};
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	'node-type-policy-document-deleted': {
		updatedBy: string;
		kind: string;
		policyId: string;
		before: { rules: readonly PolicyRule[]; version: number };
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	/**
	 * One composed save of a scope's whole effective policy: its default action and its rules.
	 * Emitted alongside the granular scope and document events, which the audit log needs, so a
	 * consumer that wants one row per save listens to this one instead of joining those two.
	 */
	'node-type-policy-saved': {
		updatedBy: string;
		kind: string;
		projectId: string | null;
		scopeId: string;
		before: { defaultAction: PolicyAction; version: number } | null;
		after: { defaultAction: PolicyAction; version: number };
		rulesBefore: readonly PolicyRule[] | null;
		rulesAfter: readonly PolicyRule[];
		shadowWarningCount: number;
		notLoadedWarningCount: number;
		blockedByInstanceWarningCount: number;
		/** `add-project-policy` is the one-call create of an empty project policy. Absent means a composed save. */
		origin?: 'add-project-policy';
	};

	'node-type-policy-attachments-updated': {
		updatedBy: string;
		kind: string;
		projectId: string | null;
		scopeId: string;
		before: { attachments: readonly PolicyAttachment[]; version: number };
		after: { attachments: readonly PolicyAttachment[]; version: number };
		/** Login of the service account that acted. Absent for people and outside a request. */
		loginId?: string;
		/** Trusted source that issued the login. Absent when `loginId` is absent. */
		loginSourceId?: string;
	};

	// #endregion

	// #region Policy enforcement

	'policy-decision-blocked': PolicyDecisionAudit & AuditedActor;

	// #endregion
} & AiEventMap;
