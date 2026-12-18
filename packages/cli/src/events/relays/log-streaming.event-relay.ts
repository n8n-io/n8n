import { EventService, EventRelay } from '@n8n/backend-services';
import { UserRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import type { JsonValue, RelatedAgentRun, WorkflowExecuteMode } from 'n8n-workflow';
import {
	ERROR_MESSAGE_REDACTED_MESSAGE,
	isExecutionOutputRedacted,
	redactExecutionError,
} from 'n8n-workflow';

import type { EventNamesAuditType } from '@/eventbus/event-message-classes';
import { EventMessageGeneric } from '@/eventbus/event-message-classes/event-message-generic';
import { MessageEventBus } from '@/eventbus/message-event-bus/message-event-bus';
import type { RelayEventMap, UserLike, WorkflowActionSource } from '@/events/maps/relay.event-map';
import { Redactable } from '@/events/relays/redactable';
import type {
	PolicyAttachment,
	PolicyRule,
} from '@/modules/type-availability-policies/policy-rule.types';
import { assertNever } from '@/utils';

const SCIM_SETTINGS_AUDIT_EVENTS = {
	enabled: 'n8n.audit.scim.enabled',
	disabled: 'n8n.audit.scim.disabled',
	token_created: 'n8n.audit.scim.token.created',
	token_rotated: 'n8n.audit.scim.token.rotated',
	token_revoked: 'n8n.audit.scim.token.revoked',
} as const satisfies Record<RelayEventMap['scim-settings-updated']['change'], EventNamesAuditType>;

const EXECUTION_LIMIT_AUDIT_EVENTS = {
	created: 'n8n.audit.execution-limit.policy.created',
	updated: 'n8n.audit.execution-limit.policy.updated',
	deleted: 'n8n.audit.execution-limit.policy.deleted',
	assigned: 'n8n.audit.execution-limit.policy.assigned',
	unassigned: 'n8n.audit.execution-limit.policy.unassigned',
} as const satisfies Record<
	RelayEventMap['execution-limit-audit-recorded']['action'],
	EventNamesAuditType
>;

type WorkflowExecutedEvent = RelayEventMap['workflow-executed'];
type WorkflowExecutedEventWithUser = WorkflowExecutedEvent & { user: UserLike };

function hasUser(event: WorkflowExecutedEvent): event is WorkflowExecutedEventWithUser {
	return event.user !== undefined;
}

function withoutExecutionMetadata(
	event: RelayEventMap['workflow-post-execute'],
): Omit<RelayEventMap['workflow-post-execute'], 'source' | 'telemetryMetadata' | 'parentAgentRun'> {
	const trimmed = { ...event };

	// Execution metadata (provenance, telemetry, the agent tool call) is internal
	// and not part of the log-streaming payload contract.
	delete trimmed.source;
	delete trimmed.telemetryMetadata;
	delete trimmed.parentAgentRun;

	return trimmed;
}

/**
 * The workflow action source for the audit payload. Internally the Assistant still uses the
 * legacy `n8n-ai`; log streaming uses `assistant`, as on `n8n.audit.workflow.executed`.
 */
function auditWorkflowSource(source: WorkflowActionSource | undefined) {
	if (source === undefined) return {};
	return { source: source === 'n8n-ai' ? 'assistant' : source };
}

/** Rebuilds a `readonly PolicyRule[]` as plain mutable JSON, for the audit payload. */
function rulesToJson(rules: readonly PolicyRule[]): JsonValue {
	return rules.map((rule) => ({
		id: rule.id,
		action: rule.action,
		selector: { ...rule.selector },
	}));
}

function policyContentToJson(content: { rules: readonly PolicyRule[]; version: number }) {
	return { rules: rulesToJson(content.rules), version: content.version };
}

function attachmentsContentToJson(content: {
	attachments: readonly PolicyAttachment[];
	version: number;
}) {
	return {
		attachments: content.attachments.map((attachment) => ({
			policyId: attachment.policyId,
			priority: attachment.priority,
			isFloor: attachment.isFloor,
			rules: rulesToJson(attachment.rules),
		})) satisfies JsonValue,
		version: content.version,
	};
}

@Service()
export class LogStreamingEventRelay extends EventRelay {
	constructor(
		readonly eventService: EventService,
		private readonly eventBus: MessageEventBus,
		private readonly instanceSettings: InstanceSettings,
		private readonly userRepository: UserRepository,
	) {
		super(eventService);
	}

	/** Agent fields of a workflow log event. Empty unless an agent with a service account started the run. */
	private agentFieldsOf(
		parentAgentRun: RelatedAgentRun | undefined,
		mode: WorkflowExecuteMode | undefined,
	) {
		// A retry copies the run data of the original execution, but its caller starts it.
		if (mode === 'retry' || !parentAgentRun?.agentServiceAccountId) return {};
		const { agentId, agentServiceAccountId, runId, userId, delegatingAgentId } = parentAgentRun;
		return {
			agentId,
			agentServiceAccountId,
			agentRunId: runId,
			...(userId !== undefined ? { agentRunUserId: userId } : {}),
			...(delegatingAgentId !== undefined ? { delegatingAgentId } : {}),
		};
	}

	init() {
		this.setupListeners({
			'n8n-package-imported': (event) => this.packageImported(event),
			'n8n-package-exported': (event) => this.packageExported(event),
			'n8n-package-export-failed': (event) => this.packageExportFailed(event),
			'n8n-package-import-failed': (event) => this.packageImportFailed(event),
			'workflow-created': (event) => this.workflowCreated(event),
			'workflow-deleted': (event) => this.workflowDeleted(event),
			'workflow-archived': (event) => this.workflowArchived(event),
			'workflow-unarchived': (event) => this.workflowUnarchived(event),
			'agent-archived': (event) => this.agentArchived(event),
			'mcp-server-published': (event) => this.mcpServerPublished(event),
			'mcp-server-unpublished': (event) => this.mcpServerUnpublished(event),
			'agent-unarchived': (event) => this.agentUnarchived(event),
			'agent-service-account-created': (event) => this.agentServiceAccountCreated(event),
			'agent-service-account-deleted': (event) => this.agentServiceAccountDeleted(event),
			'agent-run-started': (event) => this.agentRunStarted(event),
			'service-account-created': (event) => this.serviceAccountCreated(event),
			'service-account-updated': (event) =>
				this.serviceAccountChanged('n8n.audit.service-account.updated', event),
			'service-account-disabled': (event) =>
				this.serviceAccountChanged('n8n.audit.service-account.disabled', event),
			'service-account-enabled': (event) =>
				this.serviceAccountChanged('n8n.audit.service-account.enabled', event),
			'service-account-deleted': (event) =>
				this.serviceAccountChanged('n8n.audit.service-account.deleted', event),
			'service-account-credential-created': (event) =>
				this.serviceAccountChanged('n8n.audit.service-account.credential.created', event),
			'service-account-credential-revoked': (event) =>
				this.serviceAccountChanged('n8n.audit.service-account.credential.revoked', event),
			'workflow-activated': (event) => this.workflowActivated(event),
			'workflow-deactivated': (event) => this.workflowDeactivated(event),
			'workflow-deactivated-by-system': (event) => this.workflowDeactivatedBySystem(event),
			'workflow-saved': (event) => this.workflowSaved(event),
			'workflow-version-updated': (event) => this.workflowVersionUpdated(event),
			'workflow-pre-execute': (event) => this.workflowPreExecute(event),
			'workflow-post-execute': (event) => this.workflowPostExecute(event),
			'workflow-executed': (event) => this.workflowExecuted(event),
			'node-pre-execute': (event) => this.nodePreExecute(event),
			'node-post-execute': (event) => this.nodePostExecute(event),
			'user-deleted': (event) => this.userDeleted(event),
			'user-invited': (event) => this.userInvited(event),
			'user-reinvited': (event) => this.userReinvited(event),
			'user-updated': (event) => this.userUpdated(event),
			'user-mfa-enabled': (event) => this.userMfaEnabled(event),
			'user-mfa-disabled': (event) => this.userMfaDisabled(event),
			'user-signed-up': (event) => this.userSignedUp(event),
			'user-logged-in': (event) => this.userLoggedIn(event),
			'user-logged-out': (event) => this.userLoggedOut(event),
			'user-login-failed': (event) => this.userLoginFailed(event),
			'auth-request-rejected': (event) => this.authRequestRejected(event),
			'user-login-email-conflict': (event) => this.userLoginEmailConflict(event),
			'sso-settings-updated': (event) => this.ssoSettingsUpdated(event),
			'user-invite-email-click': (event) => this.userInviteEmailClick(event),
			'user-password-reset-email-click': (event) => this.userPasswordResetEmailClick(event),
			'user-password-reset-request-click': (event) => this.userPasswordResetRequestClick(event),
			'public-api-key-created': (event) => this.publicApiKeyCreated(event),
			'public-api-key-deleted': (event) => this.publicApiKeyDeleted(event),
			'public-api-key-rotated': (event) => this.publicApiKeyRotated(event),
			'email-failed': (event) => this.emailFailed(event),
			'credentials-created': (event) => this.credentialsCreated(event),
			'credentials-deleted': (event) => this.credentialsDeleted(event),
			'credentials-data-read': (event) => this.credentialsDataRead(event),
			'credentials-list-data-read': (event) => this.credentialsListDataRead(event),
			'credentials-user-disconnected': (event) => this.credentialsUserDisconnected(event),
			'credentials-shared': (event) => this.credentialsShared(event),
			'credentials-updated': (event) => this.credentialsUpdated(event),
			'oauth-callback-binding-rejected': (event) => this.oauthCallbackBindingRejected(event),
			'dynamic-credential-authorize-rejected': (event) =>
				this.dynamicCredentialAuthorizeRejected(event),
			'variable-created': (event) => this.variableCreated(event),
			'variable-updated': (event) => this.variableUpdated(event),
			'variable-deleted': (event) => this.variableDeleted(event),
			'node-type-policy-scope-updated': (event) => this.nodeTypePolicyScopeUpdated(event),
			'node-type-policy-scope-deleted': (event) => this.nodeTypePolicyScopeDeleted(event),
			'node-type-policy-document-created': (event) => this.nodeTypePolicyDocumentCreated(event),
			'node-type-policy-document-updated': (event) => this.nodeTypePolicyDocumentUpdated(event),
			'node-type-policy-document-deleted': (event) => this.nodeTypePolicyDocumentDeleted(event),
			'node-type-policy-attachments-updated': (event) =>
				this.nodeTypePolicyAttachmentsUpdated(event),
			'policy-decision-blocked': (event) => this.policyDecisionBlocked(event),
			'execution-limit-audit-recorded': (event) => this.executionLimitAuditRecorded(event),
			'external-secrets-provider-settings-saved': (event) =>
				this.externalSecretsProviderSettingsSaved(event),
			'external-secrets-provider-reloaded': (event) => this.externalSecretsProviderReloaded(event),
			'external-secrets-connection-created': (event) =>
				this.externalSecretsConnectionCreated(event),
			'external-secrets-connection-updated': (event) =>
				this.externalSecretsConnectionUpdated(event),
			'external-secrets-connection-deleted': (event) =>
				this.externalSecretsConnectionDeleted(event),
			'external-secrets-connection-tested': (event) => this.externalSecretsConnectionTested(event),
			'external-secrets-connection-reloaded': (event) =>
				this.externalSecretsConnectionReloaded(event),
			'community-package-installed': (event) => this.communityPackageInstalled(event),
			'community-package-updated': (event) => this.communityPackageUpdated(event),
			'community-package-deleted': (event) => this.communityPackageDeleted(event),
			'execution-throttled': (event) => this.executionThrottled(event),
			'execution-started-during-bootup': (event) => this.executionStartedDuringBootup(event),
			'execution-cancelled': (event) => this.executionCancelled(event),
			'execution-deleted': (event) => this.executionDeleted(event),
			'execution-waiting': (event) => this.executionWaiting(event),
			'execution-resumed': (event) => this.executionResumed(event),
			'execution-data-revealed': (event) => this.executionDataRevealed(event),
			'execution-data-reveal-failure': (event) => this.executionDataRevealFailure(event),
			'ai-messages-retrieved-from-memory': (event) => this.aiMessagesRetrievedFromMemory(event),
			'ai-message-added-to-memory': (event) => this.aiMessageAddedToMemory(event),
			'ai-output-parsed': (event) => this.aiOutputParsed(event),
			'ai-documents-retrieved': (event) => this.aiDocumentsRetrieved(event),
			'ai-document-embedded': (event) => this.aiDocumentEmbedded(event),
			'ai-query-embedded': (event) => this.aiQueryEmbedded(event),
			'ai-document-processed': (event) => this.aiDocumentProcessed(event),
			'ai-text-split': (event) => this.aiTextSplitIntoChunks(event),
			'ai-tool-called': (event) => this.aiToolCalled(event),
			'ai-vector-store-searched': (event) => this.aiVectorStoreSearched(event),
			'ai-llm-generated-output': (event) => this.aiLlmGeneratedOutput(event),
			'ai-llm-errored': (event) => this.aiLlmErrored(event),
			'ai-vector-store-populated': (event) => this.aiVectorStorePopulated(event),
			'ai-vector-store-updated': (event) => this.aiVectorStoreUpdated(event),
			'runner-task-requested': (event) => this.runnerTaskRequested(event),
			'runner-response-received': (event) => this.runnerResponseReceived(event),
			'job-enqueued': (event) => this.jobEnqueued(event),
			'job-dequeued': (event) => this.jobDequeued(event),
			'job-stalled': (event) => this.jobStalled(event),
			'instance-policies-updated': (event) => this.instancePoliciesUpdated(event),
			'redaction-enforcement-updated': (event) => this.redactionEnforcementUpdated(event),
			'public-api-rate-limit-updated': (event) => this.publicApiRateLimitUpdated(event),
			'promotion-settings-updated': (event) => this.promotionSettingsUpdated(event),
			'project-workflow-review-settings-updated': (event) =>
				this.projectWorkflowReviewSettingsUpdated(event),
			'project-workflow-review-required-by-instance-updated': (event) =>
				this.projectWorkflowReviewRequiredByInstanceUpdated(event),
			'workflow-review-requested': (event) => this.workflowReviewRequested(event),
			'workflow-review-version-updated': (event) => this.workflowReviewVersionUpdated(event),
			'workflow-review-decided': (event) => this.workflowReviewDecided(event),
			'workflow-review-closed': (event) => this.workflowReviewClosed(event),
			'workflow-review-closed-by-user': (event) => this.workflowReviewClosedByUser(event),
			'token-exchange-succeeded': (event) => this.tokenExchangeSucceeded(event),
			'token-exchange-failed': (event) => this.tokenExchangeFailed(event),
			'token-exchange-identity-linked': (event) => this.tokenExchangeIdentityLinked(event),
			'token-exchange-identity-rebound': (event) => this.tokenExchangeIdentityRebound(event),
			'token-exchange-user-provisioned': (event) => this.tokenExchangeUserProvisioned(event),
			'token-exchange-role-updated': (event) => this.tokenExchangeRoleUpdated(event),
			'embed-login': (event) => this.embedLogin(event),
			'embed-login-failed': (event) => this.embedLoginFailed(event),
			'service-account-login-succeeded': (event) => this.serviceAccountLoginSucceeded(event),
			'service-account-login-failed': (event) => this.serviceAccountLoginFailed(event),
			'expression-mapping-roles-resolved': (event) => this.expressionMappingRolesResolved(event),
			'role-mapping-rule-created': (event) => this.roleMappingRuleCreated(event),
			'role-mapping-rule-updated': (event) => this.roleMappingRuleUpdated(event),
			'role-mapping-rule-deleted': (event) => this.roleMappingRuleDeleted(event),
			'role-mapping-rules-bulk-deleted': (event) => this.roleMappingRulesBulkDeleted(event),
			'provisioning-settings-updated': (event) => this.provisioningSettingsUpdated(event),
			'trusted-source-created': (event) => this.trustedSourceCreated(event),
			'trusted-source-updated': (event) => this.trustedSourceUpdated(event),
			'trusted-source-deleted': (event) => this.trustedSourceDeleted(event),
			'trusted-source-service-account-provisioned': (event) =>
				this.trustedSourceServiceAccountProvisioned(event),
			'sso-trusted-source-changed': (event) => this.ssoTrustedSourceChanged(event),
			'scim-settings-updated': (event) => this.scimSettingsUpdated(event),
			'scim-deprovisioning-policy-updated': (event) => this.scimDeprovisioningPolicyUpdated(event),
			'scim-request-rejected': (event) => this.scimRequestRejected(event),
			'promotion-provider-created': (event) => this.promotionProviderCreated(event),
			'promotion-provider-updated': (event) => this.promotionProviderUpdated(event),
			'promotion-provider-deleted': (event) => this.promotionProviderDeleted(event),
			'promotion-environment-created': (event) => this.promotionEnvironmentCreated(event),
			'promotion-environment-updated': (event) => this.promotionEnvironmentUpdated(event),
			'promotion-environment-deleted': (event) => this.promotionEnvironmentDeleted(event),
			'promotion-environment-project-linked': (event) =>
				this.promotionEnvironmentProjectLinked(event),
			'promotion-environment-project-unlinked': (event) =>
				this.promotionEnvironmentProjectUnlinked(event),
			'mcp-oauth-completed': (event) => this.mcpOauthCompleted(event),
			'mcp-tool-called': (event) => this.mcpToolCalled(event),
			'mcp-access-updated': (event) => this.mcpAccessUpdated(event),
			'assistant-admin-settings-saved': (event) => this.assistantSettingsUpdated(event),
			'assistant-approval-mode-updated': (event) => this.assistantPreferencesUpdated(event),
			'assistant-approval-decided': (event) => this.assistantApprovalDecided(event),
			'assistant-thread-created': (event) => this.assistantThreadCreated(event),
			'assistant-thread-deleted': (event) => this.assistantThreadDeleted(event),
			'assistant-message-sent': (event) => this.assistantMessageSent(event),
			'assistant-mcp-connection-created': (event) => this.assistantMcpConnectionCreated(event),
			'assistant-mcp-connection-deleted': (event) => this.assistantMcpConnectionDeleted(event),
			'assistant-mcp-connection-updated': (event) => this.assistantMcpConnectionUpdated(event),
			'instance-report-delivered': () => this.instanceReportDelivered(),
			'instance-report-failed': () => this.instanceReportFailed(),
		});
	}

	// #region Workflow

	@Redactable()
	private packageImported({
		user,
		counts,
		loginId,
		...rest
	}: RelayEventMap['n8n-package-imported']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.n8n-package.import.success',
			payload: { ...user, ...rest, ...(loginId !== undefined && { loginId }) },
		});
	}

	@Redactable()
	private packageExported({
		user,
		counts,
		credentialExportPolicy,
		includeArchived,
		loginId,
		...rest
	}: RelayEventMap['n8n-package-exported']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.n8n-package.export.success',
			payload: { ...user, ...rest, ...(loginId !== undefined && { loginId }) },
		});
	}

	@Redactable()
	private packageExportFailed({
		user,
		loginId,
		...rest
	}: RelayEventMap['n8n-package-export-failed']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.n8n-package.export.failed',
			payload: { ...user, operation: 'export', ...rest, ...(loginId !== undefined && { loginId }) },
		});
	}

	private instanceReportDelivered() {
		void this.eventBus.send(
			new EventMessageGeneric({ eventName: 'n8n.instanceReporting.success' }),
		);
	}

	private instanceReportFailed() {
		void this.eventBus.send(new EventMessageGeneric({ eventName: 'n8n.instanceReporting.failed' }));
	}

	@Redactable()
	private packageImportFailed({
		user,
		loginId,
		...rest
	}: RelayEventMap['n8n-package-import-failed']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.n8n-package.import.failed',
			payload: { ...user, operation: 'import', ...rest, ...(loginId !== undefined && { loginId }) },
		});
	}

	@Redactable()
	private workflowCreated({
		user,
		workflow,
		source,
		loginId,
		loginSourceId,
	}: RelayEventMap['workflow-created']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.workflow.created',
			payload: {
				...user,
				workflowId: workflow.id,
				workflowName: workflow.name,
				...auditWorkflowSource(source),
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	@Redactable()
	private workflowDeleted({
		user,
		workflowId,
		loginId,
		loginSourceId,
	}: RelayEventMap['workflow-deleted']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.workflow.deleted',
			payload: {
				...user,
				workflowId,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	@Redactable()
	private workflowArchived({
		user,
		workflowId,
		source,
		loginId,
		loginSourceId,
	}: RelayEventMap['workflow-archived']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.workflow.archived',
			payload: {
				...user,
				workflowId,
				...auditWorkflowSource(source),
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	@Redactable()
	private workflowUnarchived({
		user,
		workflowId,
		source,
		loginId,
		loginSourceId,
	}: RelayEventMap['workflow-unarchived']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.workflow.unarchived',
			payload: {
				...user,
				workflowId,
				...auditWorkflowSource(source),
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	private mcpServerPublished({
		userId,
		serverId,
		projectId,
		versionNumber,
		source,
	}: RelayEventMap['mcp-server-published']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.mcp-server.published',
			payload: { userId, serverId, projectId, versionNumber, source },
		});
	}

	private mcpServerUnpublished({
		userId,
		serverId,
		projectId,
		versionNumber,
		source,
	}: RelayEventMap['mcp-server-unpublished']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.mcp-server.unpublished',
			payload: { userId, serverId, projectId, versionNumber, source },
		});
	}

	@Redactable()
	private agentArchived({
		user,
		agentId,
		projectId,
		loginId,
		loginSourceId,
	}: RelayEventMap['agent-archived']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.agent.archived',
			payload: {
				...user,
				agentId,
				projectId,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	@Redactable()
	private agentUnarchived({
		user,
		agentId,
		projectId,
		loginId,
		loginSourceId,
	}: RelayEventMap['agent-unarchived']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.agent.unarchived',
			payload: {
				...user,
				agentId,
				projectId,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	@Redactable()
	private agentServiceAccountCreated({
		user,
		source,
		loginId,
		loginSourceId,
		...target
	}: RelayEventMap['agent-service-account-created']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.agent.service-account.created',
			// Without a user, name the system as the actor.
			payload: user
				? {
						...user,
						...target,
						...(loginId !== undefined && { loginId }),
						...(loginSourceId !== undefined && { loginSourceId }),
					}
				: { userId: null, source, ...target },
		});
	}

	private agentRunStarted({ serviceAccountId, ...run }: RelayEventMap['agent-run-started']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.agent.run.started',
			// The agent's account acts, so it is the user of the event.
			payload: { userId: serviceAccountId, serviceAccountId, ...run },
		});
	}

	@Redactable()
	private serviceAccountCreated({
		user,
		loginId,
		...target
	}: RelayEventMap['service-account-created']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.service-account.created',
			payload: { ...user, ...target, ...(loginId !== undefined && { loginId }) },
		});
	}

	@Redactable()
	private serviceAccountChanged(
		eventName:
			| 'n8n.audit.service-account.updated'
			| 'n8n.audit.service-account.disabled'
			| 'n8n.audit.service-account.enabled'
			| 'n8n.audit.service-account.deleted'
			| 'n8n.audit.service-account.credential.created'
			| 'n8n.audit.service-account.credential.revoked',
		{
			user,
			loginId,
			...target
		}: RelayEventMap[
			| 'service-account-updated'
			| 'service-account-disabled'
			| 'service-account-enabled'
			| 'service-account-deleted'
			| 'service-account-credential-created'
			| 'service-account-credential-revoked'],
	) {
		void this.eventBus.sendAuditEvent({
			eventName,
			payload: { ...user, ...target, ...(loginId !== undefined && { loginId }) },
		});
	}

	@Redactable()
	private agentServiceAccountDeleted({
		user,
		source,
		loginId,
		loginSourceId,
		...target
	}: RelayEventMap['agent-service-account-deleted']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.agent.service-account.deleted',
			payload: user
				? {
						...user,
						...target,
						...(source && { source }),
						...(loginId !== undefined && { loginId }),
						...(loginSourceId !== undefined && { loginSourceId }),
					}
				: { userId: null, source, ...target },
		});
	}

	@Redactable()
	private workflowActivated({
		user,
		workflowId,
		workflow,
		source,
		loginId,
		loginSourceId,
	}: RelayEventMap['workflow-activated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.workflow.activated',
			payload: {
				...user,
				workflowId,
				workflowName: workflow.name,
				activeVersionId: workflow.activeVersionId,
				...auditWorkflowSource(source),
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	@Redactable()
	private workflowDeactivated({
		user,
		workflowId,
		workflow,
		deactivatedVersionId,
		source,
		loginId,
		reason,
		projectId,
		loginSourceId,
	}: RelayEventMap['workflow-deactivated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.workflow.deactivated',
			payload: {
				...user,
				workflowId,
				workflowName: workflow.name,
				deactivatedVersionId,
				...auditWorkflowSource(source),
				...(loginId !== undefined && { loginId }),
				...(reason !== undefined && { reason, projectId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	private workflowDeactivatedBySystem({
		workflowId,
		workflowName,
		deactivatedVersionId,
		reason,
	}: RelayEventMap['workflow-deactivated-by-system']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.workflow.deactivated',
			payload: {
				userId: null,
				workflowId,
				workflowName,
				deactivatedVersionId,
				reason,
			},
		});
	}

	@Redactable()
	private workflowSaved({
		user,
		workflow,
		settingsChanged,
		source,
		loginId,
		loginSourceId,
	}: RelayEventMap['workflow-saved']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.workflow.updated',
			payload: {
				...user,
				workflowId: workflow.id,
				workflowName: workflow.name,
				...(settingsChanged && { settingsChanged }),
				...auditWorkflowSource(source),
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	@Redactable()
	private workflowVersionUpdated({
		user,
		workflowId,
		workflowName,
		versionId,
		versionName,
		versionDescription,
		source,
	}: RelayEventMap['workflow-version-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.workflow.version.updated',
			payload: {
				...user,
				workflowId,
				workflowName,
				versionId,
				...(versionName !== undefined && { versionName }),
				...(versionDescription !== undefined && { versionDescription }),
				...auditWorkflowSource(source),
			},
		});
	}

	private workflowPreExecute({
		data,
		executionId,
		userId,
		mode,
		projectId,
		projectName,
		parentAgentRun,
	}: RelayEventMap['workflow-pre-execute']) {
		const payload = {
			executionId,
			userId,
			workflowId: data.id,
			isManual: mode === 'manual',
			mode,
			workflowName: data.name,
			projectId,
			projectName,
			...this.agentFieldsOf(parentAgentRun, mode),
		};

		void this.eventBus.sendWorkflowEvent({
			eventName: 'n8n.workflow.started',
			payload,
		});
	}

	private workflowPostExecute(event: RelayEventMap['workflow-post-execute']) {
		const { runData, workflow, executionId, projectId, projectName, ...rest } =
			withoutExecutionMetadata(event);

		const payload = {
			...rest,
			executionId,
			// oxlint-disable-next-line typescript/no-deprecated
			success: !!runData?.finished, // despite the `success` name, this reports `finished` state
			isManual: runData?.mode === 'manual',
			mode: runData?.mode,
			workflowId: workflow.id,
			workflowName: workflow.name,
			projectId,
			projectName,
			...this.agentFieldsOf(event.parentAgentRun, runData?.mode),
		};

		if (payload.success) {
			void this.eventBus.sendWorkflowEvent({
				eventName: 'n8n.workflow.success',
				payload,
			});

			if (runData?.jobId) {
				void this.eventBus.sendQueueEvent({
					eventName: 'n8n.queue.job.completed',
					payload: {
						executionId,
						workflowId: workflow.id,
						hostId: this.instanceSettings.hostId,
						jobId: runData.jobId.toString(),
					},
				});
			}

			return;
		}

		const error = runData?.data.resultData.error;
		// The error message can carry node output. Under an active redaction policy
		// the destination gets the error type and HTTP status code instead, as the
		// execution view does.
		const redactedError =
			runData && error && isExecutionOutputRedacted(runData.data, workflow.settings, runData.mode)
				? redactExecutionError(error)
				: undefined;
		const errorFields = redactedError
			? {
					errorMessage: ERROR_MESSAGE_REDACTED_MESSAGE,
					errorType: redactedError.type,
					...(redactedError.httpCode ? { errorHttpCode: redactedError.httpCode } : {}),
				}
			: { errorMessage: error?.message.toString() };

		void this.eventBus.sendWorkflowEvent({
			eventName: 'n8n.workflow.failed',
			payload: {
				...payload,
				lastNodeExecuted: runData?.data.resultData.lastNodeExecuted,
				errorNodeType: error && 'node' in error ? error.node?.type : undefined,
				...errorFields,
			},
		});

		if (runData?.jobId) {
			void this.eventBus.sendQueueEvent({
				eventName: 'n8n.queue.job.failed',
				payload: {
					executionId,
					workflowId: workflow.id,
					hostId: this.instanceSettings.hostId,
					jobId: runData.jobId.toString(),
				},
			});
		}
	}

	@Redactable()
	private workflowExecutedWithUser({
		user,
		workflowId,
		workflowName,
		executionId,
		projectId,
		projectName,
		source,
		loginId,
		loginSourceId,
	}: WorkflowExecutedEventWithUser) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.workflow.executed',
			payload: {
				...user,
				workflowId,
				workflowName,
				executionId,
				projectId,
				projectName,
				source,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	private workflowExecutedWithoutUser({
		workflowId,
		workflowName,
		executionId,
		projectId,
		projectName,
		source,
		loginId,
		loginSourceId,
	}: WorkflowExecutedEvent) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.workflow.executed',
			payload: {
				workflowId,
				workflowName,
				executionId,
				projectId,
				projectName,
				source,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	private workflowExecuted(event: WorkflowExecutedEvent) {
		if (hasUser(event)) {
			this.workflowExecutedWithUser(event);
		} else {
			this.workflowExecutedWithoutUser(event);
		}
	}

	// #endregion

	// #region Node

	private nodePreExecute({
		workflow,
		executionId,
		nodeId,
		nodeName,
		nodeType,
	}: RelayEventMap['node-pre-execute']) {
		void this.eventBus.sendNodeEvent({
			eventName: 'n8n.node.started',
			payload: {
				workflowId: workflow.id,
				workflowName: workflow.name,
				executionId,
				nodeType,
				nodeName,
				nodeId,
			},
		});
	}

	private nodePostExecute({
		workflow,
		executionId,
		nodeType,
		nodeName,
		nodeId,
	}: RelayEventMap['node-post-execute']) {
		void this.eventBus.sendNodeEvent({
			eventName: 'n8n.node.finished',
			payload: {
				workflowId: workflow.id,
				workflowName: workflow.name,
				executionId,
				nodeType,
				nodeName,
				nodeId,
			},
		});
	}

	// #endregion

	// #region User

	@Redactable()
	private userDeleted({
		user,
		source,
		targetUserId,
		targetUserKind,
		loginId,
		loginSourceId,
	}: RelayEventMap['user-deleted']) {
		// The deletion of a service account has its own audit event.
		if (targetUserKind === 'service') return;
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.deleted',
			// A system deletion has no acting user, so name the system and the
			// deleted user.
			payload: user
				? {
						...user,
						...(loginId !== undefined && { loginId }),
						...(loginSourceId !== undefined && { loginSourceId }),
					}
				: { userId: null, source, targetUserId },
		});
	}

	@Redactable()
	private userInvited({
		user,
		targetUserId,
		loginId,
		loginSourceId,
	}: RelayEventMap['user-invited']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.invited',
			payload: {
				...user,
				targetUserId,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	@Redactable()
	private userReinvited({ user, targetUserId }: RelayEventMap['user-reinvited']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.reinvited',
			payload: { ...user, targetUserId },
		});
	}

	@Redactable()
	private userUpdated({ user, fieldsChanged }: RelayEventMap['user-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.updated',
			payload: { ...user, fieldsChanged },
		});
	}

	@Redactable()
	private userMfaEnabled({ user }: RelayEventMap['user-mfa-enabled']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.mfa.enabled',
			payload: user,
		});
	}

	@Redactable()
	private userMfaDisabled({ user, disableMethod }: RelayEventMap['user-mfa-disabled']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.mfa.disabled',
			payload: { ...user, disableMethod },
		});
	}

	// #endregion

	// #region Auth

	@Redactable()
	private userSignedUp({ user }: RelayEventMap['user-signed-up']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.signedup',
			payload: user,
		});
	}

	@Redactable()
	private userLoggedIn({ user, authenticationMethod }: RelayEventMap['user-logged-in']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.login.success',
			payload: { ...user, authenticationMethod },
		});
	}

	@Redactable()
	private userLoggedOut({ user }: RelayEventMap['user-logged-out']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.logout',
			payload: user,
		});
	}

	private userLoginFailed(
		event: RelayEventMap['user-login-failed'] /* exception: no `UserLike` to redact */,
	) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.login.failed',
			payload: event,
		});
	}

	@Redactable()
	private userLoginEmailConflict({
		user,
		authenticationMethod,
		assertedEmail,
	}: RelayEventMap['user-login-email-conflict']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.login.emailConflict',
			payload: { ...user, authenticationMethod, _assertedEmail: assertedEmail },
		});
	}

	private authRequestRejected({ user, ...rest }: RelayEventMap['auth-request-rejected']) {
		if (!user) {
			void this.eventBus.sendAuditEvent({
				eventName: 'n8n.audit.auth.request.rejected',
				payload: { userId: null, ...rest },
			});
			return;
		}

		// A gate that only had the user id from the session token hands over just that; the
		// audit event still carries the user fields, so a SIEM can group on them.
		if (user.email !== undefined) {
			this.sendAuthRequestRejected({ ...rest, user });
			return;
		}

		void this.findAuditedUser(user).then((audited) =>
			this.sendAuthRequestRejected({ ...rest, user: audited }),
		);
	}

	@Redactable()
	private sendAuthRequestRejected({
		user,
		...rest
	}: RelayEventMap['auth-request-rejected'] & { user: UserLike }) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.auth.request.rejected',
			payload: { ...user, ...rest },
		});
	}

	@Redactable()
	private ssoSettingsUpdated({
		user,
		protocol,
		loginEnabled,
		fieldsChanged,
		publicApi,
	}: RelayEventMap['sso-settings-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.sso.settings.updated',
			payload: { ...user, protocol, loginEnabled, fieldsChanged, publicApi },
		});
	}

	// #endregion

	// #region Click

	@Redactable('inviter')
	@Redactable('invitee')
	private userInviteEmailClick(event: RelayEventMap['user-invite-email-click']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.invitation.accepted',
			payload: event,
		});
	}

	@Redactable()
	private userPasswordResetEmailClick({ user }: RelayEventMap['user-password-reset-email-click']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.reset',
			payload: user,
		});
	}

	@Redactable()
	private userPasswordResetRequestClick({
		user,
	}: RelayEventMap['user-password-reset-request-click']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.reset.requested',
			payload: user,
		});
	}

	// #endregion

	// #region Public API

	@Redactable()
	private publicApiKeyCreated({ user }: RelayEventMap['public-api-key-created']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.api.created',
			payload: user,
		});
	}

	@Redactable()
	private publicApiKeyDeleted({ user, isOwn }: RelayEventMap['public-api-key-deleted']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.api.deleted',
			payload: { ...user, is_own: isOwn },
		});
	}

	@Redactable()
	private publicApiKeyRotated({ user }: RelayEventMap['public-api-key-rotated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.api.rotated',
			payload: user,
		});
	}

	// #endregion

	// #region Email

	@Redactable()
	private emailFailed({
		user,
		messageType,
		loginId,
		loginSourceId,
	}: RelayEventMap['email-failed']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.email.failed',
			payload: {
				...user,
				messageType,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	// #endregion

	// #region Credentials

	/**
	 * These name every field they publish. The events they read carry more than the audit stream
	 * should, and spreading the rest would widen it again the next time one gains a field.
	 */
	@Redactable()
	private credentialsCreated({
		user,
		credentialType,
		credentialId,
		publicApi,
		projectId,
		projectType,
		isDynamic,
		usesExternalSecrets,
		jweEnabled,
		supportsManagedAuth,
		usesManagedAuth,
		loginId,
		loginSourceId,
	}: RelayEventMap['credentials-created']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.credentials.created',
			payload: {
				...user,
				credentialType,
				credentialId,
				publicApi: publicApi !== false,
				projectId,
				projectType,
				isDynamic,
				usesExternalSecrets,
				jweEnabled,
				supportsManagedAuth,
				usesManagedAuth,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	@Redactable()
	private credentialsDeleted({
		user,
		credentialType,
		credentialId,
		loginId,
		loginSourceId,
	}: RelayEventMap['credentials-deleted']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.credentials.deleted',
			payload: {
				...user,
				credentialType,
				credentialId,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	@Redactable()
	private credentialsDataRead({
		user,
		credentialType,
		credentialId,
		publicApi,
	}: RelayEventMap['credentials-data-read']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.credentials.data.read',
			payload: { ...user, credentialType, credentialId, publicApi: publicApi !== false },
		});
	}

	@Redactable()
	private credentialsListDataRead({
		user,
		credentialIds,
		credentialCount,
		chunk,
		chunkCount,
		publicApi,
	}: RelayEventMap['credentials-list-data-read']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.credentials.list.data.read',
			payload: {
				...user,
				credentialIds,
				credentialCount,
				chunk,
				chunkCount,
				publicApi: publicApi !== false,
			},
		});
	}

	@Redactable()
	private credentialsUserDisconnected({
		user,
		...rest
	}: RelayEventMap['credentials-user-disconnected']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.credentials.userDisconnected',
			payload: { ...user, ...rest },
		});
	}

	@Redactable()
	private credentialsShared({ user, ...rest }: RelayEventMap['credentials-shared']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.credentials.shared',
			payload: { ...user, ...rest },
		});
	}

	@Redactable()
	private credentialsUpdated({
		user,
		credentialType,
		credentialId,
		isDynamic,
		usesExternalSecrets,
		jweEnabled,
		supportsManagedAuth,
		usesManagedAuth,
		loginId,
		loginSourceId,
	}: RelayEventMap['credentials-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.credentials.updated',
			payload: {
				...user,
				credentialType,
				credentialId,
				isDynamic,
				usesExternalSecrets,
				jweEnabled,
				supportsManagedAuth,
				usesManagedAuth,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	private oauthCallbackBindingRejected(
		event: RelayEventMap['oauth-callback-binding-rejected'] /* no user context at OAuth callback time */,
	) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.oauth.callback.binding.rejected',
			payload: event,
		});
	}

	private dynamicCredentialAuthorizeRejected(
		event: RelayEventMap['dynamic-credential-authorize-rejected'] /* no user context: clicker is unauthenticated or mismatched */,
	) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.credentials.authorize.rejected',
			payload: event,
		});
	}

	// #endregion

	// #region Variable

	@Redactable()
	private variableCreated({ user, loginId, ...rest }: RelayEventMap['variable-created']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.variable.created',
			payload: { ...user, ...rest, ...(loginId !== undefined && { loginId }) },
		});
	}

	@Redactable()
	private variableUpdated({ user, loginId, ...rest }: RelayEventMap['variable-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.variable.updated',
			payload: { ...user, ...rest, ...(loginId !== undefined && { loginId }) },
		});
	}

	@Redactable()
	private variableDeleted({ user, loginId, ...rest }: RelayEventMap['variable-deleted']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.variable.deleted',
			payload: { ...user, ...rest, ...(loginId !== undefined && { loginId }) },
		});
	}

	// #endregion

	// #region Node type policy

	private nodeTypePolicyScopeUpdated(event: RelayEventMap['node-type-policy-scope-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.node-type-policy.scope.updated',
			payload: {
				updatedBy: event.updatedBy,
				kind: event.kind,
				projectId: event.projectId,
				scopeId: event.scopeId,
				before: event.before ? { ...event.before } : null,
				after: { ...event.after },
				...(event.loginId !== undefined && { loginId: event.loginId }),
				...(event.loginSourceId !== undefined && { loginSourceId: event.loginSourceId }),
			},
		});
	}

	private nodeTypePolicyScopeDeleted(event: RelayEventMap['node-type-policy-scope-deleted']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.node-type-policy.scope.deleted',
			payload: {
				updatedBy: event.updatedBy,
				kind: event.kind,
				projectId: event.projectId,
				scopeId: event.scopeId,
				before: {
					defaultAction: event.before.defaultAction,
					...attachmentsContentToJson(event.before),
				},
				...(event.loginId !== undefined && { loginId: event.loginId }),
				...(event.loginSourceId !== undefined && { loginSourceId: event.loginSourceId }),
			},
		});
	}

	private executionLimitAuditRecorded(event: RelayEventMap['execution-limit-audit-recorded']) {
		void this.eventBus.sendAuditEvent({
			eventName: EXECUTION_LIMIT_AUDIT_EVENTS[event.action],
			payload: {
				action: event.action,
				policyId: event.policyId,
				projectId: event.projectId,
				scope: event.scope,
				before: event.before ? { ...event.before } : null,
				after: event.after ? { ...event.after } : null,
				updatedBy: event.updatedBy,
				...(event.loginId !== undefined && { loginId: event.loginId }),
			},
		});
	}

	private nodeTypePolicyDocumentCreated(event: RelayEventMap['node-type-policy-document-created']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.node-type-policy.document.created',
			payload: {
				updatedBy: event.updatedBy,
				kind: event.kind,
				policyId: event.policyId,
				after: policyContentToJson(event.after),
				...(event.loginId !== undefined && { loginId: event.loginId }),
				...(event.loginSourceId !== undefined && { loginSourceId: event.loginSourceId }),
			},
		});
	}

	private nodeTypePolicyDocumentUpdated(event: RelayEventMap['node-type-policy-document-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.node-type-policy.document.updated',
			payload: {
				updatedBy: event.updatedBy,
				kind: event.kind,
				policyId: event.policyId,
				before: policyContentToJson(event.before),
				after: policyContentToJson(event.after),
				...(event.loginId !== undefined && { loginId: event.loginId }),
				...(event.loginSourceId !== undefined && { loginSourceId: event.loginSourceId }),
			},
		});
	}

	private nodeTypePolicyDocumentDeleted(event: RelayEventMap['node-type-policy-document-deleted']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.node-type-policy.document.deleted',
			payload: {
				updatedBy: event.updatedBy,
				kind: event.kind,
				policyId: event.policyId,
				before: policyContentToJson(event.before),
				...(event.loginId !== undefined && { loginId: event.loginId }),
				...(event.loginSourceId !== undefined && { loginSourceId: event.loginSourceId }),
			},
		});
	}

	private nodeTypePolicyAttachmentsUpdated(
		event: RelayEventMap['node-type-policy-attachments-updated'],
	) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.node-type-policy.attachments.updated',
			payload: {
				updatedBy: event.updatedBy,
				kind: event.kind,
				projectId: event.projectId,
				scopeId: event.scopeId,
				before: attachmentsContentToJson(event.before),
				after: attachmentsContentToJson(event.after),
				...(event.loginId !== undefined && { loginId: event.loginId }),
				...(event.loginSourceId !== undefined && { loginSourceId: event.loginSourceId }),
			},
		});
	}

	// #endregion

	// #region Policy enforcement

	/** Hosts that know only the user id pass `{ id }`, so read the rest to keep the fields uniform. */
	private policyDecisionBlocked(event: RelayEventMap['policy-decision-blocked']) {
		// The event would go to the destination whose credential was blocked, and block again.
		if (event.actorType === 'system' && event.systemReason === 'log-streaming') return;

		if (event.actorType === 'system' || event.user.email !== undefined) {
			this.sendPolicyDecisionBlocked(event);
			return;
		}

		void this.findAuditedUser(event.user).then((user) =>
			this.sendPolicyDecisionBlocked({ ...event, user }),
		);
	}

	/** Falls back to the id alone, so a failed lookup never drops the event. */
	private async findAuditedUser(user: UserLike): Promise<UserLike> {
		try {
			return (await this.userRepository.findByIdWithRole(user.id)) ?? user;
		} catch {
			return user;
		}
	}

	@Redactable()
	private sendPolicyDecisionBlocked({
		user,
		policyVersions,
		...rest
	}: RelayEventMap['policy-decision-blocked']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.policy.decision.blocked',
			payload: {
				...(user ?? { userId: null }),
				...rest,
				policyVersions: policyVersions?.map((version) => ({ ...version })) ?? [],
			},
		});
	}

	// #endregion

	// #region External Secrets Provider

	private externalSecretsProviderSettingsSaved(
		payload: RelayEventMap['external-secrets-provider-settings-saved'],
	) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.external-secrets.provider.settings.saved',
			payload,
		});
	}

	private externalSecretsProviderReloaded(
		payload: RelayEventMap['external-secrets-provider-reloaded'],
	) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.external-secrets.provider.reloaded',
			payload,
		});
	}

	private externalSecretsConnectionCreated(
		payload: RelayEventMap['external-secrets-connection-created'],
	) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.external-secrets.connection.created',
			payload,
		});
	}

	private externalSecretsConnectionUpdated(
		payload: RelayEventMap['external-secrets-connection-updated'],
	) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.external-secrets.connection.updated',
			payload,
		});
	}

	private externalSecretsConnectionDeleted(
		payload: RelayEventMap['external-secrets-connection-deleted'],
	) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.external-secrets.connection.deleted',
			payload,
		});
	}

	private externalSecretsConnectionTested(
		payload: RelayEventMap['external-secrets-connection-tested'],
	) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.external-secrets.connection.tested',
			payload,
		});
	}

	private externalSecretsConnectionReloaded(
		payload: RelayEventMap['external-secrets-connection-reloaded'],
	) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.external-secrets.connection.reloaded',
			payload,
		});
	}

	// #endregion

	// #region Community package

	@Redactable()
	private communityPackageInstalled({
		user,
		loginId,
		...rest
	}: RelayEventMap['community-package-installed']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.package.installed',
			payload: { ...user, ...rest, ...(loginId !== undefined && { loginId }) },
		});
	}

	@Redactable()
	private communityPackageUpdated({
		user,
		loginId,
		...rest
	}: RelayEventMap['community-package-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.package.updated',
			payload: { ...user, ...rest, ...(loginId !== undefined && { loginId }) },
		});
	}

	@Redactable()
	private communityPackageDeleted({
		user,
		loginId,
		...rest
	}: RelayEventMap['community-package-deleted']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.package.deleted',
			payload: { ...user, ...rest, ...(loginId !== undefined && { loginId }) },
		});
	}

	// #endregion

	// #region Execution

	private executionThrottled({ executionId, type }: RelayEventMap['execution-throttled']) {
		void this.eventBus.sendExecutionEvent({
			eventName: 'n8n.execution.throttled',
			payload: { executionId, type },
		});
	}

	private executionStartedDuringBootup({
		executionId,
	}: RelayEventMap['execution-started-during-bootup']) {
		void this.eventBus.sendExecutionEvent({
			eventName: 'n8n.execution.started-during-bootup',
			payload: { executionId },
		});
	}

	private executionCancelled({
		executionId,
		workflowId,
		workflowName,
		reason,
	}: RelayEventMap['execution-cancelled']) {
		void this.eventBus.sendWorkflowEvent({
			eventName: 'n8n.workflow.cancelled',
			payload: {
				executionId,
				workflowId,
				workflowName,
				reason,
			},
		});
	}

	@Redactable()
	private executionDeleted({
		user,
		executionIds,
		deleteBefore,
	}: RelayEventMap['execution-deleted']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.user.execution.deleted',
			payload: {
				...user,
				executionIds,
				...(deleteBefore && { deleteBefore: deleteBefore.toISOString() }),
			},
		});
	}

	private executionWaiting({ executionId, workflowId }: RelayEventMap['execution-waiting']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.workflow.waiting',
			payload: {
				executionId,
				workflowId,
			},
		});
	}

	private executionResumed({
		executionId,
		workflowId,
		resumeSource,
		responseAt,
	}: RelayEventMap['execution-resumed']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.workflow.resumed',
			payload: {
				executionId,
				workflowId,
				resumeSource,
				responseAt: responseAt.toISOString(),
			},
		});
	}

	@Redactable()
	private executionDataRevealed({
		user,
		executionId,
		workflowId,
		ipAddress,
		userAgent,
		redactionPolicy,
		loginId,
		loginSourceId,
	}: RelayEventMap['execution-data-revealed']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.execution.data.revealed',
			payload: {
				...user,
				executionId,
				workflowId,
				ipAddress,
				userAgent,
				redactionPolicy,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	@Redactable()
	private executionDataRevealFailure({
		user,
		executionId,
		workflowId,
		ipAddress,
		userAgent,
		redactionPolicy,
		rejectionReason,
		loginId,
		loginSourceId,
	}: RelayEventMap['execution-data-reveal-failure']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.execution.data.reveal_failure',
			payload: {
				...user,
				executionId,
				workflowId,
				ipAddress,
				userAgent,
				redactionPolicy,
				rejectionReason,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	// #endregion

	// #region AI

	private aiMessagesRetrievedFromMemory(
		payload: RelayEventMap['ai-messages-retrieved-from-memory'],
	) {
		void this.eventBus.sendAiNodeEvent({
			eventName: 'n8n.ai.memory.get.messages',
			payload,
		});
	}

	private aiMessageAddedToMemory(payload: RelayEventMap['ai-message-added-to-memory']) {
		void this.eventBus.sendAiNodeEvent({
			eventName: 'n8n.ai.memory.added.message',
			payload,
		});
	}

	private aiOutputParsed(payload: RelayEventMap['ai-output-parsed']) {
		void this.eventBus.sendAiNodeEvent({
			eventName: 'n8n.ai.output.parser.parsed',
			payload,
		});
	}

	private aiDocumentsRetrieved(payload: RelayEventMap['ai-documents-retrieved']) {
		void this.eventBus.sendAiNodeEvent({
			eventName: 'n8n.ai.retriever.get.relevant.documents',
			payload,
		});
	}

	private aiDocumentEmbedded(payload: RelayEventMap['ai-document-embedded']) {
		void this.eventBus.sendAiNodeEvent({
			eventName: 'n8n.ai.embeddings.embedded.document',
			payload,
		});
	}

	private aiQueryEmbedded(payload: RelayEventMap['ai-query-embedded']) {
		void this.eventBus.sendAiNodeEvent({
			eventName: 'n8n.ai.embeddings.embedded.query',
			payload,
		});
	}

	private aiDocumentProcessed(payload: RelayEventMap['ai-document-processed']) {
		void this.eventBus.sendAiNodeEvent({
			eventName: 'n8n.ai.document.processed',
			payload,
		});
	}

	private aiTextSplitIntoChunks(payload: RelayEventMap['ai-text-split']) {
		void this.eventBus.sendAiNodeEvent({
			eventName: 'n8n.ai.text.splitter.split',
			payload,
		});
	}

	private aiToolCalled(payload: RelayEventMap['ai-tool-called']) {
		void this.eventBus.sendAiNodeEvent({
			eventName: 'n8n.ai.tool.called',
			payload,
		});
	}

	private aiVectorStoreSearched(payload: RelayEventMap['ai-vector-store-searched']) {
		void this.eventBus.sendAiNodeEvent({
			eventName: 'n8n.ai.vector.store.searched',
			payload,
		});
	}

	private aiLlmGeneratedOutput(payload: RelayEventMap['ai-llm-generated-output']) {
		void this.eventBus.sendAiNodeEvent({
			eventName: 'n8n.ai.llm.generated',
			payload,
		});
	}

	private aiLlmErrored(payload: RelayEventMap['ai-llm-errored']) {
		void this.eventBus.sendAiNodeEvent({
			eventName: 'n8n.ai.llm.error',
			payload,
		});
	}

	private aiVectorStorePopulated(payload: RelayEventMap['ai-vector-store-populated']) {
		void this.eventBus.sendAiNodeEvent({
			eventName: 'n8n.ai.vector.store.populated',
			payload,
		});
	}

	private aiVectorStoreUpdated(payload: RelayEventMap['ai-vector-store-updated']) {
		void this.eventBus.sendAiNodeEvent({
			eventName: 'n8n.ai.vector.store.updated',
			payload,
		});
	}

	// #endregion

	// #region runner

	private runnerTaskRequested(payload: RelayEventMap['runner-task-requested']) {
		void this.eventBus.sendRunnerEvent({
			eventName: 'n8n.runner.task.requested',
			payload,
		});
	}

	private runnerResponseReceived(payload: RelayEventMap['runner-response-received']) {
		void this.eventBus.sendRunnerEvent({
			eventName: 'n8n.runner.response.received',
			payload,
		});
	}

	// #endregion

	// #region queue

	private jobEnqueued(payload: RelayEventMap['job-enqueued']) {
		void this.eventBus.sendQueueEvent({
			eventName: 'n8n.queue.job.enqueued',
			payload,
		});
	}

	private jobDequeued(payload: RelayEventMap['job-dequeued']) {
		void this.eventBus.sendQueueEvent({
			eventName: 'n8n.queue.job.dequeued',
			payload,
		});
	}

	private jobStalled(payload: RelayEventMap['job-stalled']) {
		void this.eventBus.sendQueueEvent({
			eventName: 'n8n.queue.job.stalled',
			payload,
		});
	}

	// #endregion

	// #region Instance Policies

	@Redactable()
	private instancePoliciesUpdated({
		user,
		settingName,
		value,
		loginId,
		loginSourceId,
	}: RelayEventMap['instance-policies-updated']) {
		const payload = {
			...user,
			...(loginId !== undefined && { loginId }),
			...(loginSourceId !== undefined && { loginSourceId }),
		};
		switch (settingName) {
			case 'workflow_publishing':
				void this.eventBus.sendAuditEvent({
					eventName: value
						? 'n8n.audit.personal-publishing-restricted.disabled'
						: 'n8n.audit.personal-publishing-restricted.enabled',
					payload,
				});
				break;
			case 'workflow_sharing':
				void this.eventBus.sendAuditEvent({
					eventName: value
						? 'n8n.audit.personal-sharing-restricted.disabled'
						: 'n8n.audit.personal-sharing-restricted.enabled',
					payload,
				});
				break;
			case '2fa_enforcement':
				void this.eventBus.sendAuditEvent({
					eventName: value
						? 'n8n.audit.2fa-enforcement.enabled'
						: 'n8n.audit.2fa-enforcement.disabled',
					payload,
				});
				break;
			case 'data_redaction_enforcement_floor':
				// Telemetry-only signal. The audit trail for redaction enforcement
				// is emitted separately via 'redaction-enforcement-updated'.
				break;
			case 'promotions_who_can_promote':
			case 'promotions_who_can_approve':
			case 'promotions_who_can_apply':
			case 'promotions_reviews_enabled':
			case 'promotions_require_approval':
			case 'promotions_project_environments':
				// Telemetry-only signal. The audit trail is emitted separately via
				// 'promotion-settings-updated'.
				break;
			case 'workflow_reviews':
				void this.eventBus.sendAuditEvent({
					eventName: value
						? 'n8n.audit.workflow-reviews.enabled'
						: 'n8n.audit.workflow-reviews.disabled',
					payload,
				});
				break;
			case 'workflow_reviews_approval_required':
				void this.eventBus.sendAuditEvent({
					eventName: value
						? 'n8n.audit.workflow-reviews.approval-required.enabled'
						: 'n8n.audit.workflow-reviews.approval-required.disabled',
					payload,
				});
				break;
			case 'public_api_rate_limit':
				void this.eventBus.sendAuditEvent({
					eventName: value
						? 'n8n.audit.public-api-rate-limit.enabled'
						: 'n8n.audit.public-api-rate-limit.disabled',
					payload,
				});
				break;
			default:
				assertNever(settingName);
		}
	}

	@Redactable()
	private redactionEnforcementUpdated({
		user,
		before,
		after,
		loginId,
		loginSourceId,
	}: RelayEventMap['redaction-enforcement-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.redaction-enforcement.updated',
			payload: {
				...user,
				before,
				after,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	@Redactable()
	private publicApiRateLimitUpdated({
		user,
		before,
		after,
	}: RelayEventMap['public-api-rate-limit-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.public-api-rate-limit.updated',
			payload: { ...user, before, after },
		});
	}

	@Redactable()
	private promotionSettingsUpdated({
		user,
		before,
		after,
		loginId,
		loginSourceId,
	}: RelayEventMap['promotion-settings-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.promotion-settings.updated',
			payload: {
				...user,
				before,
				after,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	// #endregion

	// #region Workflow Reviews

	@Redactable()
	private projectWorkflowReviewSettingsUpdated({
		user,
		projectId,
		requiredByProject,
	}: RelayEventMap['project-workflow-review-settings-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: requiredByProject
				? 'n8n.audit.workflow-reviews.project-approval-required.enabled'
				: 'n8n.audit.workflow-reviews.project-approval-required.disabled',
			payload: { ...user, projectId },
		});
	}

	@Redactable()
	private projectWorkflowReviewRequiredByInstanceUpdated({
		user,
		projectId,
		requiredByInstance,
	}: RelayEventMap['project-workflow-review-required-by-instance-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: requiredByInstance
				? 'n8n.audit.workflow-reviews.project-approval-required-by-instance.enabled'
				: 'n8n.audit.workflow-reviews.project-approval-required-by-instance.disabled',
			payload: { ...user, projectId },
		});
	}

	@Redactable()
	private workflowReviewRequested({
		user,
		workflowReviewRequestId,
		projectId,
		workflowId,
		workflowVersionId,
	}: RelayEventMap['workflow-review-requested']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.workflow-review.requested',
			payload: {
				...user,
				projectId,
				workflowId,
				versionId: workflowVersionId,
				workflowReviewRequestId,
			},
		});
	}

	@Redactable()
	private workflowReviewVersionUpdated({
		user,
		workflowReviewRequestId,
		workflowId,
		workflowVersionId,
	}: RelayEventMap['workflow-review-version-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.workflow-review.version-updated',
			payload: { ...user, workflowId, versionId: workflowVersionId, workflowReviewRequestId },
		});
	}

	@Redactable()
	private workflowReviewDecided({
		user,
		workflowReviewRequestId,
		workflowId,
		workflowVersionId,
		decision,
		decidedVia,
	}: RelayEventMap['workflow-review-decided']) {
		void this.eventBus.sendAuditEvent({
			eventName:
				decision === 'approved'
					? 'n8n.audit.workflow-review.approved'
					: 'n8n.audit.workflow-review.changes-requested',
			payload: {
				...user,
				workflowId,
				versionId: workflowVersionId,
				workflowReviewRequestId,
				decidedVia,
			},
		});
	}

	private workflowReviewClosed(
		{
			workflowReviewRequestId,
			cause,
		}: RelayEventMap['workflow-review-closed'] /* not `@Redactable()`: the cause carries a bare id, not a `UserLike` */,
	) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.workflow-review.closed',
			payload: {
				workflowReviewRequestId,
				causeTrigger: cause.trigger,
				causeActorKind: cause.actorKind,
				causeUserId: cause.userId,
			},
		});
	}

	@Redactable()
	private workflowReviewClosedByUser({
		user,
		workflowReviewRequestId,
		workflowId,
		workflowVersionId,
	}: RelayEventMap['workflow-review-closed-by-user']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.workflow-review.closed-by-user',
			payload: { ...user, workflowId, versionId: workflowVersionId, workflowReviewRequestId },
		});
	}

	// #endregion

	// #region Token exchange

	private tokenExchangeSucceeded(event: RelayEventMap['token-exchange-succeeded']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.token-exchange.succeeded',
			payload: event,
		});
	}

	private tokenExchangeFailed(event: RelayEventMap['token-exchange-failed']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.token-exchange.failed',
			payload: event,
		});
	}

	private tokenExchangeIdentityLinked(event: RelayEventMap['token-exchange-identity-linked']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.token-exchange.identity-linked',
			payload: event,
		});
	}

	private tokenExchangeIdentityRebound(event: RelayEventMap['token-exchange-identity-rebound']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.token-exchange.identity-rebound',
			payload: event,
		});
	}

	private tokenExchangeUserProvisioned(event: RelayEventMap['token-exchange-user-provisioned']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.token-exchange.user-provisioned',
			payload: event,
		});
	}

	private tokenExchangeRoleUpdated(event: RelayEventMap['token-exchange-role-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.token-exchange.role-updated',
			payload: event,
		});
	}

	private embedLogin(event: RelayEventMap['embed-login']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.token-exchange.embed-login',
			payload: event,
		});
	}

	private embedLoginFailed(event: RelayEventMap['embed-login-failed']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.token-exchange.embed-login-failed',
			payload: event,
		});
	}

	// #endregion

	// #region Service account login

	private serviceAccountLoginSucceeded(event: RelayEventMap['service-account-login-succeeded']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.service-account.login.succeeded',
			payload: event,
		});
	}

	private serviceAccountLoginFailed(event: RelayEventMap['service-account-login-failed']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.service-account.login.failed',
			payload: event,
		});
	}

	// #endregion

	// #region Role Mapping

	private expressionMappingRolesResolved(
		event: RelayEventMap['expression-mapping-roles-resolved'],
	) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.role-mapping.roles-resolved',
			payload: {
				userId: event.userId,
				userEmail: event.userEmail,
				msg: {
					provider: event.provider,
					instanceRole: event.instanceRole,
					projectRoles: event.projectRoles,
					removedProjectIds: event.removedProjectIds,
				},
			},
		});
	}

	private roleMappingRuleCreated(event: RelayEventMap['role-mapping-rule-created']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.role-mapping.rule.created',
			payload: {
				...event.user,
				msg: {
					ruleId: event.ruleId,
					ruleType: event.ruleType,
					expression: event.expression,
					role: event.role,
				},
				...(event.loginId !== undefined && { loginId: event.loginId }),
				...(event.loginSourceId !== undefined && { loginSourceId: event.loginSourceId }),
			},
		});
	}

	private roleMappingRuleUpdated(event: RelayEventMap['role-mapping-rule-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.role-mapping.rule.updated',
			payload: {
				...event.user,
				msg: {
					ruleId: event.ruleId,
					ruleType: event.ruleType,
					patchedFields: event.patchedFields,
				},
				...(event.loginId !== undefined && { loginId: event.loginId }),
				...(event.loginSourceId !== undefined && { loginSourceId: event.loginSourceId }),
			},
		});
	}

	private roleMappingRuleDeleted(event: RelayEventMap['role-mapping-rule-deleted']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.role-mapping.rule.deleted',
			payload: {
				...event.user,
				msg: {
					ruleId: event.ruleId,
					ruleType: event.ruleType,
				},
				...(event.loginId !== undefined && { loginId: event.loginId }),
				...(event.loginSourceId !== undefined && { loginSourceId: event.loginSourceId }),
			},
		});
	}

	private roleMappingRulesBulkDeleted(event: RelayEventMap['role-mapping-rules-bulk-deleted']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.role-mapping.rules.bulk-deleted',
			payload: {
				msg: {
					ruleType: event.ruleType,
					count: event.count,
					reason: event.reason,
				},
			},
		});
	}

	// #endregion

	// #region Provisioning settings

	@Redactable()
	private provisioningSettingsUpdated({
		user,
		authenticationMethod,
		assignmentMethod,
		roleMappingMethod,
		instanceRuleCount,
		projectRuleCount,
	}: RelayEventMap['provisioning-settings-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.provisioning.settings.updated',
			payload: {
				...user,
				authenticationMethod,
				assignmentMethod,
				roleMappingMethod,
				instanceRuleCount,
				projectRuleCount,
			},
		});
	}

	// #endregion

	// #region Trusted sources

	private trustedSourceServiceAccountProvisioned(
		event: RelayEventMap['trusted-source-service-account-provisioned'],
	) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.service-account.provisioned',
			// No person created the account, so name the system as the actor.
			payload: { userId: null, ...event },
		});
	}

	@Redactable()
	private trustedSourceCreated({
		user,
		sourceId,
		issuer,
	}: RelayEventMap['trusted-source-created']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.trusted-source.created',
			payload: { ...user, sourceId, issuer },
		});
	}

	@Redactable()
	private trustedSourceUpdated({
		user,
		sourceId,
		issuer,
	}: RelayEventMap['trusted-source-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.trusted-source.updated',
			payload: { ...user, sourceId, issuer },
		});
	}

	@Redactable()
	private trustedSourceDeleted({
		user,
		sourceId,
		issuer,
	}: RelayEventMap['trusted-source-deleted']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.trusted-source.deleted',
			payload: { ...user, sourceId, issuer },
		});
	}

	/**
	 * The audit names of the trusted source API, so one rule sees every change to a source. The
	 * actor of a save is in the `n8n.audit.sso.settings.updated` event of the same save. The SSO
	 * startup steps can run while the modules start, before this relay listens, so the audit log can
	 * miss a change at startup. Telemetry and the n8n log record it.
	 */
	private ssoTrustedSourceChanged(
		event: RelayEventMap['sso-trusted-source-changed'] /* exception: no `UserLike` to redact */,
	) {
		const { change, sourceId, issuer, protocol, origin } = event;
		const eventNames = {
			created: 'n8n.audit.trusted-source.created',
			updated: 'n8n.audit.trusted-source.updated',
			'login-removed': 'n8n.audit.trusted-source.updated',
			deleted: 'n8n.audit.trusted-source.deleted',
		} as const;
		void this.eventBus.sendAuditEvent({
			eventName: eventNames[change],
			payload: { sourceId, issuer, origin, protocol, ssoLoginChange: change },
		});
	}

	// #endregion

	// #region SCIM

	@Redactable()
	private scimSettingsUpdated({
		user,
		isActive,
		change,
		source,
	}: RelayEventMap['scim-settings-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: SCIM_SETTINGS_AUDIT_EVENTS[change],
			// n8n turns SCIM off by itself when single sign-on turns off, so then
			// no user acts.
			payload: user ? { ...user, isActive, source } : { userId: null, isActive, source },
		});
	}

	@Redactable()
	private scimDeprovisioningPolicyUpdated({
		user,
		isActive,
		before,
		after,
	}: RelayEventMap['scim-deprovisioning-policy-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.scim.deprovisioning.updated',
			payload: { ...user, isActive, before, after },
		});
	}

	/**
	 * The identity provider is the caller, so no user acts. A 429 and a path
	 * without a route skip the audit log. The IP rate limit already refused a
	 * 429, and a path without a route has no rate limit and no token check.
	 * Thus each of them would let any caller write to every destination.
	 * Telemetry still reports them, at most once an hour.
	 */
	private scimRequestRejected(event: RelayEventMap['scim-request-rejected']) {
		if (event.reason === 'rate_limited' || event.operation === 'other') return;

		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.scim.request.rejected',
			payload: { userId: null, ...event },
		});
	}

	// #endregion

	// #region Promotions

	// Audit only completed changes. The provider create and update events also report failed attempts.

	@Redactable()
	private promotionProviderCreated({
		user,
		providerId,
		providerName,
		providerType,
		authType,
		hostBaseUrl,
		outcome,
		loginId,
		loginSourceId,
	}: RelayEventMap['promotion-provider-created']) {
		if (outcome !== 'success') return;
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.promotions.provider.created',
			payload: {
				...user,
				providerId,
				providerName,
				providerType,
				authType,
				hostBaseUrl,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	@Redactable()
	private promotionProviderUpdated({
		user,
		providerId,
		providerName,
		providerType,
		authType,
		hostBaseUrl,
		changedFields,
		outcome,
		loginId,
		loginSourceId,
	}: RelayEventMap['promotion-provider-updated']) {
		if (outcome !== 'success') return;
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.promotions.provider.updated',
			payload: {
				...user,
				providerId,
				providerName,
				providerType,
				authType,
				hostBaseUrl,
				changedFields,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	@Redactable()
	private promotionProviderDeleted({
		user,
		providerId,
		providerName,
		providerType,
		authType,
		hostBaseUrl,
		loginId,
		loginSourceId,
	}: RelayEventMap['promotion-provider-deleted']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.promotions.provider.deleted',
			payload: {
				...user,
				providerId,
				providerName,
				providerType,
				authType,
				hostBaseUrl,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	@Redactable()
	private promotionEnvironmentCreated({
		user,
		environmentId,
		environmentName,
		providerId,
		providerName,
		repository,
		direction,
		environmentScope,
		loginId,
		loginSourceId,
	}: RelayEventMap['promotion-environment-created']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.promotions.environment.created',
			payload: {
				...user,
				environmentId,
				environmentName,
				providerId,
				providerName,
				repository,
				direction,
				environmentScope,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	@Redactable()
	private promotionEnvironmentUpdated({
		user,
		environmentId,
		environmentName,
		providerId,
		providerName,
		repository,
		direction,
		environmentScope,
		changedFields,
		loginId,
		loginSourceId,
	}: RelayEventMap['promotion-environment-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.promotions.environment.updated',
			payload: {
				...user,
				environmentId,
				environmentName,
				providerId,
				providerName,
				repository,
				direction,
				environmentScope,
				changedFields,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	@Redactable()
	private promotionEnvironmentDeleted({
		user,
		environmentId,
		environmentName,
		providerId,
		providerName,
		repository,
		direction,
		environmentScope,
		loginId,
		loginSourceId,
	}: RelayEventMap['promotion-environment-deleted']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.promotions.environment.deleted',
			payload: {
				...user,
				environmentId,
				environmentName,
				providerId,
				providerName,
				repository,
				direction,
				environmentScope,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	@Redactable()
	private promotionEnvironmentProjectLinked({
		user,
		environmentId,
		environmentName,
		direction,
		projectId,
		instanceEnvironmentId,
		commitSha,
		loginId,
		loginSourceId,
	}: RelayEventMap['promotion-environment-project-linked']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.promotions.environment.project-linked',
			payload: {
				...user,
				environmentId,
				environmentName,
				direction,
				projectId,
				...(instanceEnvironmentId !== undefined && { instanceEnvironmentId }),
				...(commitSha !== undefined && { commitSha }),
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	@Redactable()
	private promotionEnvironmentProjectUnlinked({
		user,
		environmentId,
		environmentName,
		direction,
		projectId,
		loginId,
		loginSourceId,
	}: RelayEventMap['promotion-environment-project-unlinked']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.promotions.environment.project-unlinked',
			payload: {
				...user,
				environmentId,
				environmentName,
				direction,
				projectId,
				...(loginId !== undefined && { loginId }),
				...(loginSourceId !== undefined && { loginSourceId }),
			},
		});
	}

	// #endregion

	// #region MCP server

	private mcpOauthCompleted({
		userId,
		clientId,
		clientName,
	}: RelayEventMap['mcp-oauth-completed']) {
		void this.eventBus.sendMcpEvent({
			eventName: 'n8n.audit.mcp.oauth.completed',
			payload: { userId, clientId, clientName },
		});
	}

	@Redactable()
	private mcpToolCalled({ user, loginId, ...rest }: RelayEventMap['mcp-tool-called']) {
		void this.eventBus.sendMcpEvent({
			eventName: 'n8n.audit.mcp.tool.called',
			payload: { ...user, ...rest, ...(loginId !== undefined && { loginId }) },
		});
	}

	@Redactable()
	private mcpAccessUpdated({ user, ...rest }: RelayEventMap['mcp-access-updated']) {
		void this.eventBus.sendMcpEvent({
			eventName: 'n8n.audit.mcp.access.updated',
			payload: { ...user, ...rest },
		});
	}

	// #endregion

	// #region Assistant

	@Redactable()
	private assistantSettingsUpdated({
		user,
		settingsChanged,
		connectionsUpdated,
	}: RelayEventMap['assistant-admin-settings-saved']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.assistant.settings.updated',
			payload: { ...user, settingsChanged, connectionsUpdated },
		});
	}

	@Redactable()
	private assistantPreferencesUpdated({
		user,
		from,
		to,
	}: RelayEventMap['assistant-approval-mode-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.assistant.preferences.updated',
			payload: { ...user, settingsChanged: { approvalMode: { from, to } } },
		});
	}

	@Redactable()
	private assistantApprovalDecided({
		user,
		approved,
		...rest
	}: RelayEventMap['assistant-approval-decided']) {
		void this.eventBus.sendAuditEvent({
			eventName: approved
				? 'n8n.audit.assistant.approval.granted'
				: 'n8n.audit.assistant.approval.denied',
			payload: { ...user, ...rest },
		});
	}

	@Redactable()
	private assistantThreadCreated({ user, ...rest }: RelayEventMap['assistant-thread-created']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.assistant.thread.created',
			payload: { ...user, ...rest },
		});
	}

	@Redactable()
	private assistantThreadDeleted({ user, ...rest }: RelayEventMap['assistant-thread-deleted']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.assistant.thread.deleted',
			payload: { ...user, ...rest },
		});
	}

	@Redactable()
	private assistantMessageSent({
		user,
		threadId,
		runId,
		projectId,
	}: RelayEventMap['assistant-message-sent']) {
		// Named fields only, so the message text can never reach the audit log.
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.assistant.message.sent',
			payload: { ...user, threadId, runId, projectId },
		});
	}

	@Redactable()
	private assistantMcpConnectionCreated({
		user,
		...rest
	}: RelayEventMap['assistant-mcp-connection-created']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.assistant.mcp-connection.created',
			payload: { ...user, ...rest },
		});
	}

	@Redactable()
	private assistantMcpConnectionDeleted({
		user,
		...rest
	}: RelayEventMap['assistant-mcp-connection-deleted']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.assistant.mcp-connection.deleted',
			payload: { ...user, ...rest },
		});
	}

	@Redactable()
	private assistantMcpConnectionUpdated({
		user,
		...rest
	}: RelayEventMap['assistant-mcp-connection-updated']) {
		void this.eventBus.sendAuditEvent({
			eventName: 'n8n.audit.assistant.mcp-connection.updated',
			payload: { ...user, ...rest },
		});
	}

	// #endregion
}
