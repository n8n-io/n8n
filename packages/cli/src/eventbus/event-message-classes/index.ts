import type { EventMessageAiNode } from './event-message-ai-node';
import type { EventMessageAudit } from './event-message-audit';
import type { EventMessageExecution } from './event-message-execution';
import type { EventMessageGeneric } from './event-message-generic';
import type { EventMessageMcp } from './event-message-mcp';
import type { EventMessageNode } from './event-message-node';
import type { EventMessageQueue } from './event-message-queue';
import type { EventMessageRunner } from './event-message-runner';
import type { EventMessageWorkflow } from './event-message-workflow';

/**
 * Naming rules for log streaming events:
 *
 * Event names are a public contract with log streaming consumers and cannot be
 * renamed once released. Events that record a user action (logins, grants,
 * tool calls, settings changes) must be named under `n8n.audit.`: external
 * pipelines filter the audit trail by that prefix, and the destination UI
 * groups events by the first two name segments, so a new top-level prefix
 * creates its own opt-in group outside the audit trail. A group can keep its
 * own name list and message class while living under the audit prefix (see
 * `eventNamesMcp`). Introducing a new operational group (like `n8n.runner.`)
 * is a taxonomy decision that needs sign-off from the owning team; the guard
 * test in `__tests__/event-names.test.ts` enforces this.
 */

export const eventNamesAiNodes = [
	'n8n.ai.memory.get.messages',
	'n8n.ai.memory.added.message',
	'n8n.ai.output.parser.parsed',
	'n8n.ai.retriever.get.relevant.documents',
	'n8n.ai.embeddings.embedded.document',
	'n8n.ai.embeddings.embedded.query',
	'n8n.ai.document.processed',
	'n8n.ai.text.splitter.split',
	'n8n.ai.tool.called',
	'n8n.ai.vector.store.searched',
	'n8n.ai.llm.generated',
	'n8n.ai.llm.error',
	'n8n.ai.vector.store.populated',
	'n8n.ai.vector.store.updated',
] as const;

export type EventNamesAiNodesType = (typeof eventNamesAiNodes)[number];

export const eventNamesRunner = [
	'n8n.runner.task.requested',
	'n8n.runner.response.received',
] as const;

export type EventNamesRunnerType = (typeof eventNamesRunner)[number];

export const eventNamesQueue = [
	'n8n.queue.job.enqueued',
	'n8n.queue.job.dequeued',
	'n8n.queue.job.completed',
	'n8n.queue.job.failed',
	'n8n.queue.job.stalled',
] as const;

export type EventNamesQueueType = (typeof eventNamesQueue)[number];

export const eventNamesWorkflow = [
	'n8n.workflow.started',
	'n8n.workflow.success',
	'n8n.workflow.failed',
	'n8n.workflow.cancelled',
] as const;
export const eventNamesGeneric = ['n8n.worker.started', 'n8n.worker.stopped'] as const;
export const eventNamesInstanceReporting = [
	'n8n.instanceReporting.success',
	'n8n.instanceReporting.failed',
] as const;
export const eventNamesNode = ['n8n.node.started', 'n8n.node.finished'] as const;
export const eventNamesExecution = [
	'n8n.execution.throttled',
	'n8n.execution.started-during-bootup',
] as const;
export const eventNamesAudit = [
	'n8n.audit.user.login.success',
	'n8n.audit.user.login.failed',
	'n8n.audit.user.login.emailConflict',
	'n8n.audit.auth.request.rejected',
	'n8n.audit.user.logout',
	'n8n.audit.user.signedup',
	'n8n.audit.user.updated',
	'n8n.audit.user.deleted',
	'n8n.audit.user.invited',
	'n8n.audit.user.invitation.accepted',
	'n8n.audit.user.reinvited',
	'n8n.audit.user.email.failed',
	'n8n.audit.user.reset.requested',
	'n8n.audit.user.reset',
	'n8n.audit.user.credentials.created',
	'n8n.audit.user.credentials.shared',
	'n8n.audit.user.credentials.updated',
	'n8n.audit.user.credentials.deleted',
	'n8n.audit.user.credentials.userDisconnected',
	'n8n.audit.user.credentials.data.read',
	'n8n.audit.user.credentials.list.data.read',
	'n8n.audit.user.api.created',
	'n8n.audit.user.api.deleted',
	'n8n.audit.user.api.rotated',
	'n8n.audit.user.mfa.enabled',
	'n8n.audit.user.mfa.disabled',
	'n8n.audit.user.execution.deleted',
	'n8n.audit.workflow.executed',
	'n8n.audit.package.installed',
	'n8n.audit.package.updated',
	'n8n.audit.package.deleted',
	'n8n.audit.n8n-package.import.success',
	'n8n.audit.n8n-package.export.success',
	'n8n.audit.n8n-package.export.failed',
	'n8n.audit.n8n-package.import.failed',
	'n8n.audit.workflow.created',
	'n8n.audit.workflow.deleted',
	'n8n.audit.workflow.updated',
	'n8n.audit.workflow.waiting',
	'n8n.audit.workflow.resumed',
	'n8n.audit.workflow.archived',
	'n8n.audit.workflow.unarchived',
	'n8n.audit.agent.archived',
	'n8n.audit.mcp-server.published',
	'n8n.audit.agent.unarchived',
	'n8n.audit.agent.service-account.created',
	'n8n.audit.agent.service-account.deleted',
	'n8n.audit.agent.run.started',
	'n8n.audit.service-account.created',
	'n8n.audit.service-account.updated',
	'n8n.audit.service-account.disabled',
	'n8n.audit.service-account.enabled',
	'n8n.audit.service-account.deleted',
	'n8n.audit.service-account.credential.created',
	'n8n.audit.service-account.credential.revoked',
	'n8n.audit.workflow.activated',
	'n8n.audit.workflow.deactivated',
	'n8n.audit.workflow.version.updated',
	'n8n.audit.variable.created',
	'n8n.audit.variable.updated',
	'n8n.audit.variable.deleted',
	'n8n.audit.external-secrets.provider.settings.saved',
	'n8n.audit.external-secrets.provider.reloaded',
	'n8n.audit.external-secrets.connection.created',
	'n8n.audit.external-secrets.connection.updated',
	'n8n.audit.external-secrets.connection.deleted',
	'n8n.audit.external-secrets.connection.tested',
	'n8n.audit.external-secrets.connection.reloaded',
	'n8n.audit.personal-publishing-restricted.enabled',
	'n8n.audit.personal-publishing-restricted.disabled',
	'n8n.audit.personal-sharing-restricted.enabled',
	'n8n.audit.personal-sharing-restricted.disabled',
	'n8n.audit.2fa-enforcement.enabled',
	'n8n.audit.2fa-enforcement.disabled',
	'n8n.audit.redaction-enforcement.updated',
	'n8n.audit.execution.data.revealed',
	'n8n.audit.execution.data.reveal_failure',
	'n8n.audit.token-exchange.succeeded',
	'n8n.audit.token-exchange.failed',
	'n8n.audit.token-exchange.embed-login',
	'n8n.audit.token-exchange.embed-login-failed',
	'n8n.audit.token-exchange.identity-linked',
	'n8n.audit.token-exchange.identity-rebound',
	'n8n.audit.token-exchange.user-provisioned',
	'n8n.audit.token-exchange.role-updated',
	'n8n.audit.service-account.login.succeeded',
	'n8n.audit.service-account.login.failed',
	'n8n.audit.role-mapping.roles-resolved',
	'n8n.audit.role-mapping.rule.created',
	'n8n.audit.role-mapping.rule.updated',
	'n8n.audit.role-mapping.rule.deleted',
	'n8n.audit.role-mapping.rules.bulk-deleted',
	'n8n.audit.sso.settings.updated',
	'n8n.audit.provisioning.settings.updated',
	'n8n.audit.cluster.version-mismatch.detected',
	'n8n.audit.cluster.version-mismatch.resolved',
	'n8n.audit.cluster.hostid-clash.detected',
	'n8n.audit.cluster.hostid-clash.resolved',
	'n8n.audit.cluster.split-brain.detected',
	'n8n.audit.cluster.split-brain.resolved',
	'n8n.audit.cluster.agent-queue-mode-mismatch.detected',
	'n8n.audit.cluster.agent-queue-mode-mismatch.resolved',
	'n8n.audit.cluster.instance-joined',
	'n8n.audit.cluster.instance-left',
	'n8n.audit.oauth.callback.binding.rejected',
	'n8n.audit.credentials.authorize.rejected',
	'n8n.audit.workflow-reviews.enabled',
	'n8n.audit.workflow-reviews.disabled',
	'n8n.audit.workflow-reviews.approval-required.enabled',
	'n8n.audit.workflow-reviews.approval-required.disabled',
	'n8n.audit.workflow-reviews.project-approval-required.enabled',
	'n8n.audit.workflow-reviews.project-approval-required.disabled',
	'n8n.audit.workflow-reviews.project-approval-required-by-instance.enabled',
	'n8n.audit.workflow-reviews.project-approval-required-by-instance.disabled',
	'n8n.audit.public-api-rate-limit.enabled',
	'n8n.audit.public-api-rate-limit.disabled',
	'n8n.audit.public-api-rate-limit.updated',
	'n8n.audit.promotion-settings.updated',
	'n8n.audit.workflow-review.requested',
	'n8n.audit.workflow-review.version-updated',
	'n8n.audit.workflow-review.approved',
	'n8n.audit.workflow-review.changes-requested',
	'n8n.audit.workflow-review.closed',
	'n8n.audit.workflow-review.closed-by-user',
	'n8n.audit.node-type-policy.scope.updated',
	'n8n.audit.node-type-policy.scope.deleted',
	'n8n.audit.node-type-policy.document.created',
	'n8n.audit.node-type-policy.document.updated',
	'n8n.audit.node-type-policy.document.deleted',
	'n8n.audit.node-type-policy.attachments.updated',
	'n8n.audit.execution-limit.policy.created',
	'n8n.audit.execution-limit.policy.updated',
	'n8n.audit.execution-limit.policy.deleted',
	'n8n.audit.execution-limit.policy.assigned',
	'n8n.audit.execution-limit.policy.unassigned',
	'n8n.audit.policy.decision.blocked',
	'n8n.audit.trusted-source.created',
	'n8n.audit.trusted-source.updated',
	'n8n.audit.trusted-source.deleted',
	'n8n.audit.scim.enabled',
	'n8n.audit.scim.disabled',
	'n8n.audit.scim.token.created',
	'n8n.audit.scim.token.rotated',
	'n8n.audit.scim.token.revoked',
	'n8n.audit.scim.deprovisioning.updated',
	'n8n.audit.scim.request.rejected',
	'n8n.audit.promotions.provider.created',
	'n8n.audit.promotions.provider.updated',
	'n8n.audit.promotions.provider.deleted',
	'n8n.audit.promotions.environment.created',
	'n8n.audit.promotions.environment.updated',
	'n8n.audit.promotions.environment.deleted',
	'n8n.audit.promotions.environment.project-linked',
	'n8n.audit.promotions.environment.project-unlinked',
	'n8n.audit.assistant.settings.updated',
	'n8n.audit.assistant.preferences.updated',
	'n8n.audit.assistant.approval.granted',
	'n8n.audit.assistant.approval.denied',
	'n8n.audit.assistant.thread.created',
	'n8n.audit.assistant.thread.deleted',
	'n8n.audit.assistant.message.sent',
	'n8n.audit.assistant.mcp-connection.created',
	'n8n.audit.assistant.mcp-connection.deleted',
	'n8n.audit.assistant.mcp-connection.updated',
] as const;

// Instance MCP server events. Kept as their own list and message class because the payload
// shape differs, but named under `n8n.audit.` so they group with audit events in the UI.
export const eventNamesMcp = [
	'n8n.audit.mcp.oauth.completed',
	'n8n.audit.mcp.tool.called',
	'n8n.audit.mcp.access.updated',
] as const;

export type EventNamesMcpType = (typeof eventNamesMcp)[number];

export type EventNamesWorkflowType = (typeof eventNamesWorkflow)[number];
export type EventNamesAuditType = (typeof eventNamesAudit)[number];
export type EventNamesNodeType = (typeof eventNamesNode)[number];
export type EventNamesExecutionType = (typeof eventNamesExecution)[number];
export type EventNamesGenericType = (typeof eventNamesGeneric)[number];
export type EventNamesInstanceReportingType = (typeof eventNamesInstanceReporting)[number];

export type EventNamesTypes =
	| EventNamesAuditType
	| EventNamesWorkflowType
	| EventNamesNodeType
	| EventNamesExecutionType
	| EventNamesGenericType
	| EventNamesInstanceReportingType
	| EventNamesAiNodesType
	| EventNamesRunnerType
	| EventNamesQueueType
	| EventNamesMcpType
	| 'n8n.destination.test';

export const eventNamesAll = [
	...eventNamesAudit,
	...eventNamesWorkflow,
	...eventNamesNode,
	...eventNamesGeneric,
	...eventNamesInstanceReporting,
	...eventNamesAiNodes,
	...eventNamesRunner,
	...eventNamesQueue,
	...eventNamesMcp,
];

export type EventMessageTypes =
	| EventMessageGeneric
	| EventMessageWorkflow
	| EventMessageAudit
	| EventMessageNode
	| EventMessageExecution
	| EventMessageAiNode
	| EventMessageQueue
	| EventMessageRunner
	| EventMessageMcp;

export const isNodeEventMessage = (message: EventMessageTypes): message is EventMessageNode =>
	message.eventName.startsWith('n8n.node.');
