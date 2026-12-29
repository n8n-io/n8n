import type {
	GeneratedAvatar,
	UserAvatar,
	UserAvatarBackground,
	UserAvatarMimeType,
	UserAvatarSource,
} from '@n8n/api-types';
import type { Scope } from '@n8n/permissions';
import type { FindOperator } from '@n8n/typeorm';
import type express from 'express';
import type {
	ICredentialsEncrypted,
	IRunExecutionData,
	IWorkflowBase,
	WorkflowExecuteMode,
	ExecutionStatus,
	FeatureFlagPayloads,
	FeatureFlags,
	IUserSettings,
	AnnotationVote,
	ExecutionSummary,
	IUser,
	IDataObject,
	IBinaryKeyData,
	IPairedItemData,
	ExecutionTracingContext,
	WorkflowEngineType,
} from 'n8n-workflow';
import { z } from 'zod/v4';

import type { OperationContext } from '../services/transaction';
import type { CredentialUsageScope, CredentialsEntity } from './credentials-entity';
import type { ExecutionDataStorageLocation } from './execution-entity';
import type { Folder } from './folder';
import type { Project } from './project';
import type { SharedCredentials } from './shared-credentials';
import type { SharedWorkflow } from './shared-workflow';
import type { TagEntity } from './tag-entity';
import type { User, UserKind } from './user';
import type { WorkflowEntity } from './workflow-entity';
import type { WorkflowHistory } from './workflow-history';

export type UsageCount = {
	usageCount: number;
};

export interface ITagBase {
	id: string;
	name: string;
}

export interface ICredentialsBase {
	createdAt: Date;
	updatedAt: Date;
}

export interface IExecutionBase {
	id: string;
	mode: WorkflowExecuteMode;
	createdAt: Date; // set by DB
	startedAt: Date;
	stoppedAt?: Date; // empty value means execution is still running
	workflowId: string;

	/**
	 * @deprecated Use `status` instead
	 */
	finished: boolean;
	retryOf?: string; // If it is a retry, the id of the execution it is a retry of.
	retrySuccessId?: string; // If it failed and a retry did succeed. The id of the successful retry.
	status: ExecutionStatus;
	waitTill?: Date | null;
	storedAt: ExecutionDataStorageLocation;
	/**
	 * W3C trace context propagated with the execution so outbound spans can be
	 * correlated across queue-mode boundaries.
	 * @see https://www.w3.org/TR/trace-context/#traceparent-header
	 */
	tracingContext?: ExecutionTracingContext | null;
	deletedAt?: Date | null; // see `ExecutionEntity.deletedAt`
	deduplicationKey?: string | null; // see `ExecutionEntity.deduplicationKey`
	jsonSizeBytes?: number; // see `ExecutionEntity.jsonSizeBytes`
	binaryDataSizeBytes?: number; // see `ExecutionEntity.binaryDataSizeBytes`
	resumeAttempts?: number; // see `ExecutionEntity.resumeAttempts`
	workflowVersionId?: string | null; // see `ExecutionEntity.workflowVersionId`
	usedPrivateCredentials?: boolean; // see `ExecutionEntity.usedPrivateCredentials`
	startedById?: string | null; // see `ExecutionEntity.startedById`
}

// Required by PublicUser
export interface IPersonalizationSurveyAnswers {
	email: string | null;
	codingSkill: string | null;
	companyIndustry: string[];
	companySize: string | null;
	otherCompanyIndustry: string | null;
	otherWorkArea: string | null;
	workArea: string[] | string | null;
}

export type ITagDb = Pick<TagEntity, 'id' | 'name' | 'createdAt' | 'updatedAt'>;

export type ITagWithCountDb = ITagDb & UsageCount;

// Almost identical to editor-ui.Interfaces.ts
export interface IWorkflowDb extends IWorkflowBase {
	triggerCount: number;
	tags?: TagEntity[];
	parentFolder?: Folder | null;
	activeVersion?: WorkflowHistory | null;
}

export interface ICredentialsDb extends ICredentialsBase, ICredentialsEncrypted {
	id: string;
	name: string;
	description?: string | null;
	shared?: SharedCredentials[];
	isGlobal?: boolean;
	isResolvable?: boolean;
	isManaged?: boolean;
	usageScope?: CredentialUsageScope;
}

export interface IExecutionResponse extends IExecutionBase {
	id: string;
	data: IRunExecutionData;
	retryOf?: string;
	retrySuccessId?: string;
	workflowData: IWorkflowBase | WorkflowWithSharingsAndCredentials;
	workflowVersionId?: string | null;
	customData: Record<string, string>;
	annotation: {
		tags: ITagBase[];
	};
	/**
	 * Set when run data was skipped for exceeding `ExecutionsConfig.maxDisplaySize`. `data` is
	 * then an empty run-data object and `jsonSizeBytes` holds the real size.
	 */
	dataTooLargeToDisplay?: boolean;
}

/** Where the bytes of one stored profile picture live. */
export interface StoredUserAvatarImage {
	storedAt: ExecutionDataStorageLocation;
	storageKey: string;
	mimeType: UserAvatarMimeType;
	/** Content hash; doubles as the cache buster in picture URLs. */
	hash: string;
}

/**
 * The `user.avatar` column. `source` names the picture that is shown; the
 * optional members are every picture the user can switch back to. `null`
 * (or an absent column) means the user never set a picture and clients draw
 * the name-based default.
 */
export interface UserAvatarRecord {
	source: UserAvatarSource;
	background: UserAvatarBackground;
	upload?: StoredUserAvatarImage;
	sso?: StoredUserAvatarImage & {
		/** The identity provider URL the picture was fetched from, so re-syncs can skip unchanged pictures. */
		sourceUrl: string;
		syncedAt: string;
		/** Host of the identity provider, e.g. `accounts.google.com`, so the UI can say where the picture is from. */
		provider?: string;
	};
	generated?: GeneratedAvatar;
}

export interface PublicUser {
	id: string;
	email?: string;
	firstName?: string;
	lastName?: string;
	/** Omitted (not null) when the user has no picture, so clients fall back to the default. */
	avatar?: UserAvatar;
	personalizationAnswers?: IPersonalizationSurveyAnswers | null;
	password?: string;
	passwordResetToken?: string;
	createdAt: Date;
	isPending: boolean;
	role?: string;
	globalScopes?: Scope[];
	signInType: AuthProviderType;
	disabled: boolean;
	settings?: IUserSettings | null; // External type from n8n-workflow
	inviteAcceptUrl?: string;
	isOwner?: boolean;
	featureFlags?: FeatureFlags; // External type from n8n-workflow
	featureFlagPayloads?: FeatureFlagPayloads;
	lastActiveAt?: Date | null;
	mfaAuthenticated?: boolean;
	isManagedByEnv?: boolean;
}

export type UserSettings = Pick<User, 'id' | 'settings'>;

export type SlimProject = Pick<Project, 'id' | 'type' | 'name' | 'icon'> & {
	/** Set on personal projects only: the kind of account that owns the project. */
	accountKind?: UserKind;
	/** Set for a service account only: the project that the account acts for. */
	accountProject?: { id: string; name: string };
};

export interface CredentialUsedByWorkflow {
	id: string;
	name: string;
	type?: string;
	currentUserCanUse: boolean;
	homeProject: SlimProject | null;
	sharedWithProjects: SlimProject[];
}

export interface WorkflowWithSharingsAndCredentials extends Omit<WorkflowEntity, 'shared'> {
	homeProject?: SlimProject;
	sharedWithProjects?: SlimProject[];
	usedCredentials?: CredentialUsedByWorkflow[];
	shared?: SharedWorkflow[];
}

export interface WorkflowWithSharingsMetaDataAndCredentials extends Omit<WorkflowEntity, 'shared'> {
	homeProject?: SlimProject | null;
	sharedWithProjects: SlimProject[];
	usedCredentials?: CredentialUsedByWorkflow[];
}

/** Payload for creating an execution. */
export type CreateExecutionPayload = Omit<
	IExecutionDb,
	| 'id'
	| 'createdAt'
	| 'startedAt'
	| 'storedAt'
	| 'jsonSizeBytes'
	| 'binaryDataSizeBytes'
	| 'workflowVersionId'
> & { startedAt?: Date };

// Data in regular format with references
export interface IExecutionDb extends IExecutionBase {
	data: IRunExecutionData;
	workflowData: IWorkflowBase;
}

export interface IExecutionFlattedDb extends IExecutionBase {
	id: string;
	data: string;
	workflowData: Omit<IWorkflowBase, 'pinData'>;
	customData: Record<string, string>;
}

export namespace ExecutionSummaries {
	export type Query = RangeQuery | CountQuery;

	export type RangeQuery = { kind: 'range' } & FilterFields &
		AccessFields &
		RangeFields &
		OrderFields;

	export type CountQuery = { kind: 'count' } & FilterFields & AccessFields;

	export type FilterFields = Partial<{
		mode: WorkflowExecuteMode;
		status: ExecutionStatus[];
		workflowId: string;
		metadata: Array<{ key: string; value: string; exactMatch?: boolean }>;
		startedAfter: string;
		startedBefore: string;
		annotationTags: string[]; // tag IDs
		vote: AnnotationVote;
		projectId: string;
		workflowVersionId: string;
		isArchived: boolean;
		workflowBooleanSettings: Array<{ key: string; value: boolean }>;
		engine: WorkflowEngineType;
	}>;

	export type StopExecutionFilterQuery = { workflowId: string } & Pick<
		FilterFields,
		'startedAfter' | 'startedBefore' | 'workflowId' | 'status'
	>; // parsed from query params

	type AccessFields = {
		user?: User;
		sharingOptions?: {
			scopes?: Scope[];
			projectRoles?: string[];
			workflowRoles?: string[];
		};
	};

	type RangeFields = {
		range: {
			limit: number;
			/** ID of the last row of the previous page. The page continues below it. */
			beforeId?: string;
		};
	};

	type OrderFields = {
		order?: {
			top?: ExecutionStatus;
			startedAt?: 'DESC';
		};
	};

	export type ExecutionSummaryWithScopes = ExecutionSummary & { scopes: Scope[] };
}

export namespace ListQueryDb {
	/**
	 * Slim workflow returned from a list query operation.
	 */
	export namespace Workflow {
		type OptionalBaseFields =
			| 'name'
			| 'active'
			| 'versionId'
			| 'activeVersionId'
			| 'createdAt'
			| 'updatedAt'
			| 'tags'
			| 'description';

		type BaseFields = Pick<WorkflowEntity, 'id'> &
			Partial<Pick<WorkflowEntity, OptionalBaseFields>>;

		type SharedField = Partial<Pick<WorkflowEntity, 'shared'>>;

		type SortingField = 'createdAt' | 'updatedAt' | 'name';

		export type SortOrder = `${SortingField}:asc` | `${SortingField}:desc`;

		type OwnedByField = { ownedBy: SlimUser | null; homeProject: SlimProject | null };

		export type Plain = BaseFields;

		export type WithSharing = BaseFields & SharedField;

		export type WithOwnership = BaseFields & OwnedByField;

		type SharedWithField = { sharedWith: SlimUser[]; sharedWithProjects: SlimProject[] };

		export type WithOwnedByAndSharedWith = BaseFields &
			OwnedByField &
			SharedWithField &
			SharedField;

		export type WithScopes = BaseFields & ScopesField & SharedField;
	}

	export namespace Credentials {
		type OwnedByField = { homeProject: SlimProject | null };

		type SharedField = Partial<Pick<CredentialsEntity, 'shared'>>;

		type SharedWithField = { sharedWithProjects: SlimProject[] };

		export type WithSharing = CredentialsEntity & SharedField;

		export type WithOwnedByAndSharedWith = CredentialsEntity &
			OwnedByField &
			SharedWithField &
			SharedField;

		export type WithScopes = CredentialsEntity & ScopesField & SharedField;
	}
}

type SlimUser = Pick<IUser, 'id' | 'email' | 'firstName' | 'lastName'>;

export type ScopesField = { scopes: Scope[] };

export const enum StatisticsNames {
	productionSuccess = 'production_success',
	productionError = 'production_error',
	manualSuccess = 'manual_success',
	manualError = 'manual_error',
	dataLoaded = 'data_loaded',
}

const ALL_AUTH_PROVIDERS = z.enum(['ldap', 'email', 'saml', 'oidc', 'token-exchange']);

export type AuthProviderType = z.infer<typeof ALL_AUTH_PROVIDERS>;

export function isAuthProviderType(value: string): value is AuthProviderType {
	return ALL_AUTH_PROVIDERS.safeParse(value).success;
}

export type FolderWithWorkflowAndSubFolderCount = Folder & {
	workflowCount?: number;
	agentCount?: number;
	subFolderCount?: number;
};

export type FolderWithWorkflowAndSubFolderCountAndPath = FolderWithWorkflowAndSubFolderCount & {
	path?: string[];
};

export type TestRunFinalResult = 'success' | 'error' | 'warning';

export const TestRunErrorCode = {
	TEST_CASES_NOT_FOUND: 'TEST_CASES_NOT_FOUND',
	INTERRUPTED: 'INTERRUPTED',
	UNKNOWN_ERROR: 'UNKNOWN_ERROR',
	EVALUATION_TRIGGER_NOT_FOUND: 'EVALUATION_TRIGGER_NOT_FOUND',
	EVALUATION_TRIGGER_NOT_CONFIGURED: 'EVALUATION_TRIGGER_NOT_CONFIGURED',
	EVALUATION_TRIGGER_DISABLED: 'EVALUATION_TRIGGER_DISABLED',
	EVALUATION_CONFIG_NOT_FOUND: 'EVALUATION_CONFIG_NOT_FOUND',
	COMPILATION_FAILED: 'COMPILATION_FAILED',
	SET_OUTPUTS_NODE_NOT_CONFIGURED: 'SET_OUTPUTS_NODE_NOT_CONFIGURED',
	SET_METRICS_NODE_NOT_FOUND: 'SET_METRICS_NODE_NOT_FOUND',
	SET_METRICS_NODE_NOT_CONFIGURED: 'SET_METRICS_NODE_NOT_CONFIGURED',
	CANT_FETCH_TEST_CASES: 'CANT_FETCH_TEST_CASES',
} as const;

export type TestRunErrorCode = (typeof TestRunErrorCode)[keyof typeof TestRunErrorCode];

export const TestCaseExecutionErrorCode = {
	NO_METRICS_COLLECTED: 'NO_METRICS_COLLECTED',
	MOCKED_NODE_NOT_FOUND: 'MOCKED_NODE_NOT_FOUND', // This will be used when node mocking will be implemented
	FAILED_TO_EXECUTE_WORKFLOW: 'FAILED_TO_EXECUTE_WORKFLOW',
	INVALID_METRICS: 'INVALID_METRICS',
	UNKNOWN_ERROR: 'UNKNOWN_ERROR',
} as const;

export type TestCaseExecutionErrorCode =
	(typeof TestCaseExecutionErrorCode)[keyof typeof TestCaseExecutionErrorCode];

export type AggregatedTestRunMetrics = Record<string, number | boolean>;

// Entity representing a node in a workflow under test, for which data should be mocked during test execution
export type MockedNodeItem = {
	name?: string;
	id: string;
};

export type RunningMode = 'dry' | 'live';

export type SyncStatus = 'success' | 'error';

/** @deprecated This is tech debt. Do not rely on request-level types in repositories. */
export namespace ListQuery {
	export type Options = {
		filter?: Record<string, unknown>;
		select?: Record<string, true>;
		skip?: number;
		take?: number;
		sortBy?: string;
	};
}

export interface IGetExecutionsQueryFilter {
	id?: FindOperator<string> | string;
	finished?: boolean;
	mode?: string;
	retryOf?: string;
	retrySuccessId?: string;
	status?: ExecutionStatus[];
	workflowId?: string;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	waitTill?: FindOperator<any> | boolean;
	metadata?: Array<{ key: string; value: string; exactMatch?: boolean }>;
	startedAfter?: string;
	startedBefore?: string;
	engine?: WorkflowEngineType;
}

export type ResourceType = 'folder' | 'workflow';

export type WorkflowFolderUnionFull = (
	| ListQueryDb.Workflow.Plain
	| ListQueryDb.Workflow.WithSharing
	| FolderWithWorkflowAndSubFolderCount
) & {
	resource: ResourceType;
};

export type APIRequest<
	RouteParams = {},
	ResponseBody = {},
	RequestBody = {},
	RequestQuery = {},
> = express.Request<RouteParams, ResponseBody, RequestBody, RequestQuery> & {
	browserId?: string;
};

export type AuthenticationInformation = {
	usedMfa: boolean;
	// Indicates the user is logged in but hasn't completed required MFA enrollment
	mfaEnrollmentRequired?: boolean;
};

/**
 * Permission context carried by a scoped JWT issued via OAuth 2.0 token exchange.
 * Present on AuthenticatedRequest only when authentication was performed via a
 * scoped JWT; absent for API key and session auth.
 *
 * roles:    Role URNs from the issued token (e.g. ['project:editor']) — for audit logging only, not enforcement.
 * scopes:   Concrete scopes resolved from those roles (e.g. ['workflow:create', 'workflow:read']).
 * resource: Optional URN constraining which resource the token may access (e.g. 'urn:n8n:project:abc123').
 * actor:    Actor identity for delegation — present when the token carries an `act` claim.
 */
export interface TokenGrant {
	scopes: string[];
	apiKeyScopes?: string[];
	apiKeyId?: string;
	actor?: User;
	subject: User;
}

export type AuthenticatedRequest<
	RouteParams = {},
	ResponseBody = {},
	RequestBody = {},
	RequestQuery = {},
> = Omit<APIRequest<RouteParams, ResponseBody, RequestBody, RequestQuery>, 'user' | 'cookies'> & {
	user: User;
	authInfo?: AuthenticationInformation;
	cookies: Record<string, string | undefined>;
	headers: express.Request['headers'] & {
		'push-ref': string;
	};
	tokenGrant?: TokenGrant;
	/** Set by the authentication edge; controllers thread it into services as `ctx`. */
	ctx?: OperationContext;
};

export function isAuthenticatedRequest(req: express.Request): req is AuthenticatedRequest {
	return 'user' in req && Object.hasOwn(req, 'user') && req.user !== null;
}

/**
 * Simplified to prevent excessively deep type instantiation error from
 * `INodeExecutionData` in `IPinData` in a TypeORM entity field.
 */
export interface ISimplifiedPinData {
	[nodeName: string]: Array<{
		json: IDataObject;
		binary?: IBinaryKeyData;
		pairedItem?: IPairedItemData | IPairedItemData[] | number;
	}>;
}
