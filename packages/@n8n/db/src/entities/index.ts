import {
	ActivityEvent,
	activityEventCategories,
	activityResourceTypes,
	type ActivityEventCategory,
	type ActivityResourceType,
} from './activity-event';
import { AgentEvalDataset, type AgentEvalColumnMapping } from './agent-eval-dataset.ee';
import { AgentExecutionStatistics } from './agent-execution-statistics';
import { AgentEvalRating, type AgentEvalVote } from './agent-eval-rating.ee';
import { AgentEvalResult, type AgentEvalResultStatus } from './agent-eval-result.ee';
import { AgentEvalRun, type AgentEvalRunStatus } from './agent-eval-run.ee';
import { AgentCustomFieldValue } from './agent-custom-field-value';
import { AgentTagMapping } from './agent-tag-mapping';
import { AiBuilderTemporaryWorkflow } from './ai-builder-temporary-workflow';
import { AiPreference } from './ai-preference';
import { AnnotationTagEntity } from './annotation-tag-entity.ee';
import { AnnotationTagMapping } from './annotation-tag-mapping.ee';
import { ApiKey } from './api-key';
import { AuthIdentity } from './auth-identity';
import { AuthProviderSyncHistory } from './auth-provider-sync-history';
import { BinaryDataFile, SourceTypeSchema, type SourceType } from './binary-data-file';
import {
	CredentialDependency,
	EXTERNAL_SECRET_PROVIDER_DEPENDENCY_TYPE,
	type CredentialDependencyType,
} from './credential-dependency-entity';
import { CredentialsEntity, type CredentialUsageScope } from './credentials-entity';
import {
	CustomFieldDefinition,
	customFieldResourceTypes,
	customFieldTypes,
	type CustomFieldResourceType,
	type CustomFieldType,
} from './custom-field-definition';
import { CustomFieldOption } from './custom-field-option';
import {
	DeploymentKey,
	OAUTH_JWE_PRIVATE_KEY_TYPE,
	OAUTH_SIGNING_KEY_TYPE,
} from './deployment-key';
import { EvaluationCollection } from './evaluation-collection.ee';
import { EvaluationConfig } from './evaluation-config.ee';
import { ExecutionAnnotation } from './execution-annotation.ee';
import { ExecutionData } from './execution-data';
import { ExecutionEntity } from './execution-entity';
import type { ExecutionDataStorageLocation } from './execution-entity';
import { ExecutionMetadata } from './execution-metadata';
import { Folder } from './folder';
import { FolderTagMapping } from './folder-tag-mapping';
import {
	IdempotencyKey,
	idempotencyKeyStatuses,
	IDEMPOTENCY_KEY_TTL_MS,
	type IdempotencyKeyStatus,
} from './idempotency-key';
import { InstanceCredentialAssignment } from './instance-credential-assignment';
import { InvalidAuthToken } from './invalid-auth-token';
import { Lease } from './lease';
import { LeaseKind } from './lease-kind';
import { LeaseSession } from './lease-session';
import { PollerState } from './poller-state';
import { ProcessedData } from './processed-data';
import { Project } from './project';
import { ProjectPoolSettings } from './project-pool-settings.ee';
import { ProjectWorkflowReviewSettings } from './project-workflow-review-settings.ee';
import { ProjectRelation } from './project-relation';
import { ProjectSecretsProviderAccess } from './project-secrets-provider-access';
import type { SecretsProviderAccessRole } from './project-secrets-provider-access';
import { Role } from './role';
import { RoleMappingRule } from './role-mapping-rule';
import {
	ScheduledJob,
	ScheduledJobKind,
	ScheduledJobKindList,
	ScheduledJobMisfirePolicy,
	type ScheduledJobOwner,
	type ScheduledJobOwnerRef,
	ScheduledJobOwnerType,
} from './scheduled-job';
import {
	ScheduledTask,
	ScheduledTaskStatus,
	ScheduledTaskStatusList,
	type TerminalTaskStatus,
	TerminalTaskStatusList,
} from './scheduled-task';
import { Scope } from './scope';
import { SecretsProviderConnection } from './secrets-provider-connection';
import { Settings } from './settings';
import { SharedCredentials } from './shared-credentials';
import { DeletedCredential } from './deleted-credential';
import { DeletedCredentialSharing } from './deleted-credential-sharing';
import { SharedWorkflow } from './shared-workflow';
import { TagEntity } from './tag-entity';
import { TestCaseExecution } from './test-case-execution.ee';
import { TestRun } from './test-run.ee';
import { Person } from './person';
import { ServiceAccount } from './service-account';
import { ServiceAccountClientCredential } from './service-account-client-credential';
import { ServiceAccountDetails } from './service-account-details';
import { User, type UserKind } from './user';
import { Variables } from './variables';
import { WebhookEntity } from './webhook-entity';
import {
	type CredentialDependencyInfo,
	WorkflowDependency,
	WORKFLOW_DEPENDENCY_INDEX_VERSION,
} from './workflow-dependency-entity';
import { WorkflowEntity } from './workflow-entity';
import { WorkflowHistory } from './workflow-history';
import {
	UNPUBLISH_VERSION_SENTINEL,
	WorkflowPublicationOutbox,
	WorkflowPublicationOutboxStatus,
	WorkflowPublicationReason,
} from './workflow-publication-outbox';
import { WorkflowPublicationRetryState } from './workflow-publication-retry-state';
import { WorkflowTriggerRegistration } from './workflow-trigger-registration';
import {
	WorkflowPublicationTriggerStatus,
	type WorkflowPublicationTriggerStatusType,
	type WorkflowPublicationTriggerKind,
} from './workflow-publication-trigger-status';
import { WorkflowPublishHistory } from './workflow-publish-history';
import { WorkflowPublishedVersion } from './workflow-published-version';
import { WorkflowReviewActivityComment } from './workflow-review-activity-comment.ee';
import { WorkflowReviewActivity } from './workflow-review-activity.ee';
import { WorkflowReviewRequestAuthor } from './workflow-review-request-author.ee';
import { WorkflowReviewRequestReviewer } from './workflow-review-request-reviewer.ee';
import { WorkflowReviewRequestWorkflow } from './workflow-review-request-workflow.ee';
import {
	WorkflowReviewRequest,
	WorkflowReviewRequestDecision,
	WorkflowReviewRequestDecisionList,
	WorkflowReviewRequestState,
	WorkflowReviewRequestStateList,
} from './workflow-review-request.ee';
import { WorkflowCustomFieldValue } from './workflow-custom-field-value';
import { WorkflowStatistics } from './workflow-statistics';
import { WorkflowTagMapping } from './workflow-tag-mapping';

export {
	DeletedCredential,
	DeletedCredentialSharing,
	AgentExecutionStatistics,
	Person,
	ServiceAccount,
	ServiceAccountDetails,
	ServiceAccountClientCredential,
	type UserKind,
	ActivityEvent,
	activityEventCategories,
	activityResourceTypes,
	type ActivityEventCategory,
	type ActivityResourceType,
	AgentEvalDataset,
	type AgentEvalColumnMapping,
	AgentEvalRun,
	type AgentEvalRunStatus,
	AgentEvalResult,
	type AgentEvalResultStatus,
	AgentEvalRating,
	type AgentEvalVote,
	AgentTagMapping,
	AgentCustomFieldValue,
	CustomFieldDefinition,
	customFieldResourceTypes,
	customFieldTypes,
	type CustomFieldResourceType,
	type CustomFieldType,
	CustomFieldOption,
	WorkflowCustomFieldValue,
	IdempotencyKey,
	idempotencyKeyStatuses,
	IDEMPOTENCY_KEY_TTL_MS,
	type IdempotencyKeyStatus,
	InvalidAuthToken,
	InstanceCredentialAssignment,
	Lease,
	LeaseKind,
	LeaseSession,
	AiBuilderTemporaryWorkflow,
	PollerState,
	ProcessedData,
	Settings,
	AiPreference,
	Variables,
	ApiKey,
	BinaryDataFile,
	SourceTypeSchema,
	type SourceType,
	type ExecutionDataStorageLocation,
	WebhookEntity,
	AuthIdentity,
	CredentialsEntity,
	type CredentialUsageScope,
	CredentialDependency,
	EXTERNAL_SECRET_PROVIDER_DEPENDENCY_TYPE,
	type CredentialDependencyType,
	DeploymentKey,
	OAUTH_JWE_PRIVATE_KEY_TYPE,
	OAUTH_SIGNING_KEY_TYPE,
	EvaluationCollection,
	EvaluationConfig,
	Folder,
	Project,
	ProjectRelation,
	RoleMappingRule,
	Role,
	ScheduledJob,
	ScheduledJobKind,
	ScheduledJobKindList,
	ScheduledJobMisfirePolicy,
	type ScheduledJobOwner,
	type ScheduledJobOwnerRef,
	ScheduledJobOwnerType,
	ScheduledTask,
	ScheduledTaskStatus,
	ScheduledTaskStatusList,
	type TerminalTaskStatus,
	TerminalTaskStatusList,
	Scope,
	SharedCredentials,
	SharedWorkflow,
	TagEntity,
	User,
	type CredentialDependencyInfo,
	WorkflowDependency,
	WORKFLOW_DEPENDENCY_INDEX_VERSION,
	WorkflowEntity,
	WorkflowStatistics,
	WorkflowTagMapping,
	FolderTagMapping,
	AuthProviderSyncHistory,
	WorkflowHistory,
	WorkflowPublicationOutbox,
	WorkflowPublicationOutboxStatus,
	WorkflowPublicationReason,
	UNPUBLISH_VERSION_SENTINEL,
	WorkflowPublicationRetryState,
	WorkflowTriggerRegistration,
	WorkflowPublicationTriggerStatus,
	type WorkflowPublicationTriggerStatusType,
	type WorkflowPublicationTriggerKind,
	WorkflowPublishedVersion,
	WorkflowPublishHistory,
	WorkflowReviewRequest,
	WorkflowReviewRequestState,
	WorkflowReviewRequestStateList,
	WorkflowReviewRequestDecision,
	WorkflowReviewRequestDecisionList,
	WorkflowReviewRequestWorkflow,
	WorkflowReviewRequestReviewer,
	WorkflowReviewRequestAuthor,
	WorkflowReviewActivity,
	WorkflowReviewActivityComment,
	ExecutionData,
	ExecutionMetadata,
	AnnotationTagEntity,
	ExecutionAnnotation,
	AnnotationTagMapping,
	TestRun,
	TestCaseExecution,
	ExecutionEntity,
	ProjectPoolSettings,
	ProjectWorkflowReviewSettings,
	ProjectSecretsProviderAccess,
	type SecretsProviderAccessRole,
	SecretsProviderConnection,
};

export const entities = {
	DeletedCredential,
	DeletedCredentialSharing,
	AgentExecutionStatistics,
	ActivityEvent,
	AgentEvalDataset,
	AgentEvalRun,
	AgentEvalResult,
	AgentEvalRating,
	AgentTagMapping,
	AgentCustomFieldValue,
	CustomFieldDefinition,
	CustomFieldOption,
	WorkflowCustomFieldValue,
	IdempotencyKey,
	InvalidAuthToken,
	InstanceCredentialAssignment,
	Lease,
	LeaseKind,
	LeaseSession,
	AiBuilderTemporaryWorkflow,
	PollerState,
	ProcessedData,
	Settings,
	AiPreference,
	Variables,
	ApiKey,
	BinaryDataFile,
	WebhookEntity,
	AuthIdentity,
	CredentialsEntity,
	CredentialDependency,
	DeploymentKey,
	EvaluationCollection,
	EvaluationConfig,
	Folder,
	Project,
	ProjectRelation,
	RoleMappingRule,
	Scope,
	SharedCredentials,
	SharedWorkflow,
	TagEntity,
	User,
	Person,
	ServiceAccount,
	ServiceAccountDetails,
	ServiceAccountClientCredential,
	WorkflowDependency,
	WorkflowEntity,
	WorkflowStatistics,
	WorkflowTagMapping,
	FolderTagMapping,
	AuthProviderSyncHistory,
	WorkflowHistory,
	WorkflowPublicationOutbox,
	WorkflowPublicationRetryState,
	WorkflowTriggerRegistration,
	WorkflowPublicationTriggerStatus,
	WorkflowPublishedVersion,
	WorkflowPublishHistory,
	WorkflowReviewRequest,
	WorkflowReviewRequestWorkflow,
	WorkflowReviewRequestReviewer,
	WorkflowReviewRequestAuthor,
	WorkflowReviewActivity,
	WorkflowReviewActivityComment,
	ExecutionData,
	ExecutionMetadata,
	AnnotationTagEntity,
	ExecutionAnnotation,
	AnnotationTagMapping,
	TestRun,
	TestCaseExecution,
	ExecutionEntity,
	Role,
	ScheduledJob,
	ScheduledTask,
	ProjectPoolSettings,
	ProjectWorkflowReviewSettings,
	ProjectSecretsProviderAccess,
	SecretsProviderConnection,
};
