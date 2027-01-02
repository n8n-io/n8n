import { EMPTY_CANVAS_GROUPS_FLAG, getMcpClientBrand, getMcpClientType } from '@n8n/api-types';
import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { EventService, PostHogClient, EventRelay } from '@n8n/backend-services';
import { EngineConfig, GlobalConfig } from '@n8n/config';
import {
	CredentialsRepository,
	DbConnection,
	In,
	ProjectRelationRepository,
	SharedWorkflowRepository,
	UserRepository,
	WorkflowHistoryRepository,
	WorkflowRepository,
	type IWorkflowDb,
} from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { hasGlobalScope, PROJECT_OWNER_ROLE_SLUG } from '@n8n/permissions';
import { POLICY_KINDS, TELEMETRY_EVENT, type PolicyKind } from '@n8n/telemetry';
import { checkEngineV2Eligibility } from '@n8n/workflow-engine-check';
import { snakeCase } from 'change-case';
import { BinaryDataConfig, InstanceSettings } from 'n8n-core';
import type {
	ExecutionStatus,
	FeatureFlags,
	INode,
	INodesGraphResult,
	ITelemetryTrackProperties,
	IWorkflowBase,
	JsonValue,
} from 'n8n-workflow';
import {
	ERROR_MESSAGE_REDACTED_MESSAGE,
	getEmptyGroupAnchor,
	hasCredentialChanges,
	pickVersionedSettings,
	hasNonPositionalChanges,
	isExecutionOutputRedacted,
	TelemetryHelpers,
	toExecutionContextEstablishmentHookParameter,
} from 'n8n-workflow';
import os from 'node:os';
import semver from 'semver';

import config from '@/config';
import { N8N_VERSION } from '@/constants';
import { DynamicCredentialsProxy } from '@/credentials/dynamic-credentials-proxy';
import type { RelayEventMap } from '@/events/maps/relay.event-map';
import { determineFinalExecutionStatus } from '@/execution-lifecycle/shared/shared-hook-functions';
import type { IExecutionTrackProperties } from '@/interfaces';
import { License } from '@/license';
import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import {
	CREDENTIAL_TYPES_KIND,
	POLICY_MANAGE_SCOPE,
} from '@/modules/type-availability-policies/constants';
import { flattenRules } from '@/modules/type-availability-policies/effective-policy';
import {
	packageResolverFor,
	policedTypeFor,
} from '@/modules/type-availability-policies/package-resolver';
import {
	partitionTypesByAction,
	type PackageResolver,
	type PolicedType,
} from '@/modules/type-availability-policies/policy-evaluator';
import type {
	PolicyAction,
	PolicyRule,
} from '@/modules/type-availability-policies/policy-rule.types';
import { NodeTypes } from '@/node-types';
import type { PublicApiCaller } from '@/public-api/public-api-client';
import { OwnershipService } from '@/services/ownership.service';
import { getCpuLimit, getMemoryLimit } from '@/utils/container-limits';
import { WorkflowEngineDefaults } from '@/workflows/workflow-engine-defaults';
import { summarizeTimeSaved, type TimeSavedSummary } from '@/workflows/time-saved-summary';
import { detectDbVendor, detectRedisVendor } from '@/utils/detect-managed-services';
import { detectKubernetesProvider, detectRuntime } from '@/utils/detect-runtime';

import { Telemetry } from '../../telemetry';
import { toTrustedSourceTelemetryFacets } from '@n8n/inbound-auth';

// Max size for node_graph_string to avoid exceeding telemetry payload limits (32 KB), leaving room for other fields
const MAX_NODE_GRAPH_STRING_SIZE = 24 * 1024;

/** Each main reports a SCIM rejection reason and operation at most once in this window. */
const SCIM_REJECTION_REPORT_INTERVAL_MS = 60 * 60 * 1000;

function countWorkflowCustomTelemetryTags(workflow: IWorkflowDb | IWorkflowBase): number {
	return workflow.settings?.customTelemetryTags?.length ?? 0;
}

function toTimeSavedProperties(summary: TimeSavedSummary) {
	return {
		time_saved_mode: summary.mode,
		time_saved_per_execution: summary.perExecution,
		time_saved_node_count: summary.nodeModes.once + summary.nodeModes.perItem,
		time_saved_node_modes: { once: summary.nodeModes.once, per_item: summary.nodeModes.perItem },
	};
}

function countNodesWithCustomTelemetryTags(nodes: INode[]): number {
	return nodes.filter((node) => (node.customTelemetryTags?.tag?.length ?? 0) > 0).length;
}

function countNodeCustomTelemetryTags(nodes: INode[]): number {
	return nodes.reduce((total, node) => total + (node.customTelemetryTags?.tag?.length ?? 0), 0);
}

// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
function countPublishedEmptyGroups(workflow: IWorkflowDb): number {
	const publishedVersion = workflow.activeVersion;
	if (!publishedVersion?.nodeGroups || !publishedVersion.nodes) return 0;

	return publishedVersion.nodeGroups.filter(
		(group) => getEmptyGroupAnchor(group, publishedVersion.nodes) !== undefined,
	).length;
}

function policyScope(projectId: string | null): {
	scope: 'instance' | 'project';
	project_id?: string;
} {
	return projectId === null ? { scope: 'instance' } : { scope: 'project', project_id: projectId };
}

/**
 * The domain event keeps `kind` as a plain string, so a later ticket can add controllers for a
 * new kind (e.g. credential types) without changing the service or event map. Telemetry still
 * wants a closed set, so this narrows against the same `POLICY_KINDS` the schema validates
 * against — an unrecognized kind is a bug in the caller (a new kind landed without registering
 * it in the telemetry package), not something to crash telemetry over, so it is dropped rather
 * than reported.
 */
function isPolicyKind(kind: string): kind is PolicyKind {
	return (POLICY_KINDS as readonly string[]).includes(kind);
}

function countRuleActions(rules: readonly PolicyRule[]) {
	return {
		rule_count: rules.length,
		allow_rule_count: rules.filter((rule) => rule.action === 'allow').length,
		deny_rule_count: rules.filter((rule) => rule.action === 'deny').length,
		delegate_rule_count: rules.filter((rule) => rule.action === 'delegate').length,
	};
}

/**
 * A default-deny policy blocks nearly every known type, so an uncapped list would blow the
 * 32 KB payload cap. The counts alongside each list carry the total either way.
 */
const MAX_LISTED_POLICY_TYPES = 100;

/** Keeps a block on a workflow with many blocked nodes under the 32 KB payload cap. */
const MAX_LISTED_VIOLATIONS = 50;

/** Subject types whose subject is a type name. Any other subject is open text and stays out. */
const TYPE_NAME_SUBJECT_TYPES = new Set(['nodeType', 'credentialType']);

/** An agent or credential create has a `null` id, so test for the key's presence, not its value. */
function policedTargetType(
	event: RelayEventMap['policy-decision-blocked'],
): 'workflow' | 'agent' | 'credential' {
	if (event.credentialType !== undefined) return 'credential';
	if (event.agentId !== undefined) return 'agent';
	return 'workflow';
}

/**
 * What a saved policy makes of every type this instance knows, within the policy's own kind
 * (node types or credential types). Runs the same evaluation the node panel runs, once per
 * save rather than once per workflow open.
 */
function summarizeTypeAvailability(
	rules: readonly PolicyRule[],
	defaultAction: PolicyAction,
	types: readonly PolicedType[],
	resolvePackage: PackageResolver,
) {
	const partition = partitionTypesByAction(rules, defaultAction, types, resolvePackage);

	return {
		evaluated_type_count: types.length,
		blocked_type_count: partition.deny.length,
		allowed_type_count: partition.allow.length,
		delegated_type_count: partition.delegate.length,
		blocked_types: partition.deny.slice(0, MAX_LISTED_POLICY_TYPES),
		allowed_types: partition.allow.slice(0, MAX_LISTED_POLICY_TYPES),
	};
}

function countSelectorKinds(rules: readonly PolicyRule[]) {
	return {
		name_selector_count: rules.filter((rule) => rule.selector.kind === 'name').length,
		package_selector_count: rules.filter((rule) => rule.selector.kind === 'package').length,
		extends_selector_count: rules.filter((rule) => rule.selector.kind === 'extends').length,
	};
}

function limitNodeGraphStringSize(nodeGraphString: string): string {
	if (Buffer.byteLength(nodeGraphString, 'utf8') > MAX_NODE_GRAPH_STRING_SIZE) return '{}';

	return nodeGraphString;
}

function getExecutionTelemetryProperties(
	source: RelayEventMap['workflow-post-execute']['source'],
	telemetryMetadata: RelayEventMap['workflow-post-execute']['telemetryMetadata'],
): ITelemetryTrackProperties {
	const executionSource = source ?? 'user';
	const { mockDataSources, personalCredentialsCount } = telemetryMetadata ?? {};
	const personalCredentials = personalCredentialsCount
		? { personal_credentials_count: personalCredentialsCount }
		: {};

	if (executionSource !== 'instance_ai') {
		return { execution_source: executionSource, ...personalCredentials };
	}

	return {
		execution_source: executionSource,
		...(mockDataSources?.length ? { mock_data_sources: mockDataSources.join(',') } : {}),
		...personalCredentials,
	};
}

/**
 * `public_api` keeps its meaning: the call came through a public API route.
 * `public_api_client` tells the editor UI apart from other API clients.
 */
function toPublicApiProperties(publicApi: PublicApiCaller) {
	return publicApi === false
		? { public_api: false }
		: { public_api: true, public_api_client: publicApi };
}

@Service()
export class TelemetryEventRelay extends EventRelay {
	/** Rejections since the last report, and when that report went out, by reason and operation. */
	private readonly scimRejections = new Map<string, { reportedAt: number; count: number }>();

	constructor(
		readonly eventService: EventService,
		private readonly telemetry: Telemetry,
		private readonly license: License,
		private readonly licenseState: LicenseState,
		private readonly globalConfig: GlobalConfig,
		private readonly instanceSettings: InstanceSettings,
		private readonly binaryDataConfig: BinaryDataConfig,
		private readonly workflowRepository: WorkflowRepository,
		private readonly nodeTypes: NodeTypes,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly projectRelationRepository: ProjectRelationRepository,
		private readonly credentialsRepository: CredentialsRepository,
		private readonly dynamicCredentialsProxy: DynamicCredentialsProxy,
		private readonly dbConnection: DbConnection,
		private readonly loadNodesAndCredentials: LoadNodesAndCredentials,
		// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
		private readonly postHogClient: PostHogClient,
		private readonly ownershipService: OwnershipService,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly workflowHistoryRepository: WorkflowHistoryRepository,
		private readonly userRepository: UserRepository,
	) {
		super(eventService);
	}

	async init() {
		if (!this.globalConfig.diagnostics.enabled) return;

		await this.telemetry.init();

		this.setupListeners({
			'data-table-storage-limit-reached': ({ totalBytes, maxBytes }) => {
				this.telemetry.track('User hit data table storage limit', {
					total_bytes: totalBytes,
					max_bytes: maxBytes,
				});
			},
			'team-project-updated': (event) => this.teamProjectUpdated(event),
			'team-project-deleted': (event) => this.teamProjectDeleted(event),
			'team-project-created': (event) => this.teamProjectCreated(event),
			'source-control-settings-updated': (event) => this.sourceControlSettingsUpdated(event),
			'source-control-environments-version-switched': (event) =>
				this.sourceControlEnvironmentsVersionSwitched(event),
			'source-control-user-started-pull-ui': (event) => this.sourceControlUserStartedPullUi(event),
			'source-control-user-finished-pull-ui': (event) =>
				this.sourceControlUserFinishedPullUi(event),
			'source-control-user-pulled-api': (event) => this.sourceControlUserPulledApi(event),
			'source-control-user-started-push-ui': (event) => this.sourceControlUserStartedPushUi(event),
			'source-control-user-finished-push-ui': (event) =>
				this.sourceControlUserFinishedPushUi(event),
			'license-renewal-attempted': (event) => this.licenseRenewalAttempted(event),
			'license-community-plus-registered': (event) => this.licenseCommunityPlusRegistered(event),
			'variable-created': (event) => this.variableCreated(event),
			'variable-updated': (event) => this.variableUpdated(event),
			'variable-deleted': (event) => this.variableDeleted(event),
			'node-type-policy-saved': async (event) => await this.nodeTypePolicySaved(event),
			'node-type-policy-document-created': async (event) =>
				await this.nodeTypePolicyDocumentCreated(event),
			'node-type-policy-document-updated': async (event) =>
				await this.nodeTypePolicyDocumentUpdated(event),
			'node-type-policy-document-deleted': async (event) =>
				await this.nodeTypePolicyDocumentDeleted(event),
			'node-type-policy-attachments-updated': async (event) =>
				await this.nodeTypePolicyAttachmentsUpdated(event),
			// Stryker disable next-line ArrowFunction: the scope deleted tests kill it; per-test coverage misses this map, which the relay builds once at setup
			'node-type-policy-scope-deleted': async (event) =>
				await this.nodeTypePolicyScopeDeleted(event),
			'policy-decision-blocked': (event) => this.policyDecisionBlocked(event),
			'external-secrets-provider-settings-saved': (event) =>
				this.externalSecretsProviderSettingsSaved(event),
			'external-secrets-provider-reloaded': (event) => this.externalSecretsProviderReloaded(event),
			'external-secrets-connection-created': (event) =>
				this.externalSecretsConnectionCreated(event),
			'external-secrets-connection-updated': (event) =>
				this.externalSecretsConnectionUpdated(event),
			'external-secrets-connection-deleted': (event) =>
				this.externalSecretsConnectionDeleted(event),
			'public-api-invoked': (event) => this.publicApiInvoked(event),
			'public-api-key-created': (event) => this.publicApiKeyCreated(event),
			'public-api-key-deleted': (event) => this.publicApiKeyDeleted(event),
			'public-api-key-rotated': (event) => this.publicApiKeyRotated(event),
			'internal-api-invoked': (event) => this.internalApiInvoked(event),
			'community-package-installed': (event) => this.communityPackageInstalled(event),
			'community-package-updated': (event) => this.communityPackageUpdated(event),
			'community-package-deleted': (event) => this.communityPackageDeleted(event),
			'credentials-created': (event) => this.credentialsCreated(event),
			'credentials-shared': (event) => this.credentialsShared(event),
			'credentials-updated': (event) => this.credentialsUpdated(event),
			'credentials-deleted': (event) => this.credentialsDeleted(event),
			'credentials-user-disconnected': (event) => this.credentialsUserDisconnected(event),
			'credentials-probed': (event) => this.credentialsProbed(event),
			'oauth-client-registered': (event) => this.oauthClientRegistered(event),
			'private-credential-created': (event) => this.privateCredentialCreated(event),
			'private-credential-toggled-to-private': (event) =>
				this.privateCredentialToggledToPrivate(event),
			'private-credential-toggled-to-static': (event) =>
				this.privateCredentialToggledToStatic(event),
			'private-credential-connections-cleared': (event) =>
				this.privateCredentialConnectionsCleared(event),
			'private-credential-deleted': (event) => this.privateCredentialDeleted(event),
			'private-credential-user-connected': (event) => this.privateCredentialUserConnected(event),
			'ldap-general-sync-finished': (event) => this.ldapGeneralSyncFinished(event),
			'ldap-settings-updated': (event) => this.ldapSettingsUpdated(event),
			'ldap-login-sync-failed': (event) => this.ldapLoginSyncFailed(event),
			'login-failed-due-to-ldap-disabled': (event) => this.loginFailedDueToLdapDisabled(event),
			'sso-user-project-access-updated': (event) => this.ssoUserProjectAccessUpdated(event),
			'sso-user-instance-role-updated': (event) => this.ssoUserInstanceRoleUpdated(event),
			'sso-settings-updated': (event) => this.ssoSettingsUpdated(event),
			'provisioning-settings-updated': (event) => this.provisioningSettingsUpdated(event),
			'scim-settings-updated': (event) => this.scimSettingsUpdated(event),
			'scim-request-rejected': (event) => this.scimRequestRejected(event),
			'workflow-created': (event) => this.workflowCreated(event),
			'workflow-archived': (event) => this.workflowArchived(event),
			'workflow-unarchived': (event) => this.workflowUnarchived(event),
			'workflow-deleted': (event) => this.workflowDeleted(event),
			'workflow-sharing-updated': (event) => this.workflowSharingUpdated(event),
			'n8n-package-imported': (event) => this.packageImported(event),
			'n8n-package-exported': (event) => this.packageExported(event),
			'n8n-package-export-failed': (event) => this.packageExportFailed(event),
			'n8n-package-import-failed': (event) => this.packageImportFailed(event),
			'workflow-saved': async (event) => await this.workflowSaved(event),
			'workflow-imported': (event) => this.workflowImported(event),
			'workflow-activated': async (event) => await this.workflowActivated(event),
			'workflow-deactivated': (event) => this.workflowDeactivated(event),
			'server-started': async () => await this.serverStarted(),
			'server-cli-import': (event) => this.serverCliImportCommand(event),
			'server-cli-export': (event) => this.serverCliExportCommand(event),
			'session-started': (event) => this.sessionStarted(event),
			'instance-stopped': () => this.instanceStopped(),
			'instance-owner-setup': async (event) => await this.instanceOwnerSetup(event),
			'first-production-workflow-succeeded': (event) =>
				this.firstProductionWorkflowSucceeded(event),
			'instance-first-production-workflow-failed': (event) =>
				this.instanceFirstProductionWorkflowFailed(event),
			'first-workflow-data-loaded': (event) => this.firstWorkflowDataLoaded(event),
			'workflow-post-execute': async (event) => await this.workflowPostExecute(event),
			'user-changed-role': (event) => this.userChangedRole(event),
			'user-retrieved-user': (event) => this.userRetrievedUser(event),
			'user-retrieved-all-users': (event) => this.userRetrievedAllUsers(event),
			'user-retrieved-execution': (event) => this.userRetrievedExecution(event),
			'user-retrieved-all-executions': (event) => this.userRetrievedAllExecutions(event),
			'user-retrieved-workflow': (event) => this.userRetrievedWorkflow(event),
			'user-retrieved-workflow-version': (event) => this.userRetrievedWorkflowVersion(event),
			'user-retrieved-all-workflows': (event) => this.userRetrievedAllWorkflows(event),
			'user-updated': (event) => this.userUpdated(event),
			'user-deleted': (event) => this.userDeleted(event),
			'user-invited': (event) => this.userInvited(event),
			'user-signed-up': (event) => this.userSignedUp(event),
			'user-mfa-enabled': (event) => this.userMfaEnabled(event),
			'user-mfa-disabled': (event) => this.userMfaDisabled(event),
			'user-logged-out': (event) => this.userLoggedOut(event),
			'user-logged-in': (event) => this.userLoggedIn(event),
			'user-login-failed': (event) => this.userLoginFailed(event),
			'token-exchange-succeeded': (event) => this.tokenExchangeSucceeded(event),
			'token-exchange-failed': (event) => this.tokenExchangeFailed(event),
			'embed-login': (event) => this.embedLogin(event),
			'embed-login-failed': (event) => this.embedLoginFailed(event),
			'user-submitted-personalization-survey': (event) =>
				this.userSubmittedPersonalizationSurvey(event),
			'email-failed': (event) => this.emailFailed(event),
			'user-transactional-email-sent': (event) => this.userTransactionalEmailSent(event),
			'user-invite-email-click': (event) => this.userInviteEmailClick(event),
			'user-password-reset-email-click': (event) => this.userPasswordResetEmailClick(event),
			'user-password-reset-request-click': (event) => this.userPasswordResetRequestClick(event),
			'history-compacted': (event) => this.historyCompacted(event),
			'migration-report-viewed': (event) => this.migrationReportViewed(event),
			'instance-policies-updated': (event) => this.instancePoliciesUpdated(event),
			'execution-data-revealed': (event) => this.executionDataRevealed(event),
			'project-workflow-review-settings-updated': (event) =>
				this.projectWorkflowReviewRequirementUpdated(event, 'required_by_project'),
			'project-workflow-review-required-by-instance-updated': (event) =>
				this.projectWorkflowReviewRequirementUpdated(event, 'required_by_instance'),
			'workflow-review-requested': (event) => this.workflowReviewRequested(event),
			'workflow-review-version-updated': (event) => this.workflowReviewVersionUpdated(event),
			'workflow-review-decided': (event) => this.workflowReviewDecided(event),
			'workflow-review-closed': (event) => this.workflowReviewClosed(event),
			'workflow-review-closed-by-user': (event) => this.workflowReviewClosedByUser(event),
			'workflow-review-comment-created': (event) => this.workflowReviewCommentCreated(event),
			'promotion-provider-created': (event) => this.promotionProviderCreated(event),
			'promotion-environment-created': (event) => this.promotionEnvironmentCreated(event),
			'promotion-provider-updated': (event) => this.promotionProviderUpdated(event),
			'promotion-provider-deleted': (event) => this.promotionProviderDeleted(event),
			'promotion-environment-updated': (event) => this.promotionEnvironmentUpdated(event),
			'promotion-environment-deleted': (event) => this.promotionEnvironmentDeleted(event),
			'promotion-environment-connected': (event) => this.promotionEnvironmentConnected(event),
			'promotion-promoted': (event) => this.promotionPromoted(event),
			'promotion-applied': (event) => this.promotionApplied(event),
			'promotion-merge-request-opened': (event) => this.promotionMergeRequestOpened(event),
			'promotion-review-approved': (event) => this.promotionReviewApproved(event),
			'promotion-review-closed': (event) => this.promotionReviewClosed(event),
			'custom-role-created': (event) => this.customRoleCreated(event),
			'custom-role-updated': (event) => this.customRoleUpdated(event),
			'custom-role-deleted': (event) => this.customRoleDeleted(event),
			'assistant-mcp-connection-created': (event) =>
				this.instanceAiMcpRegistryConnectionCreated(event),
			'assistant-mcp-connection-deleted': (event) =>
				this.instanceAiMcpRegistryConnectionDeleted(event),
			'hitl-response-actioned': (event) => this.hitlResponseActioned(event),
			'runner-disconnected': (event) => this.runnerDisconnected(event),
			'memory-guard-execution-stopped': async (event) =>
				await this.memoryGuardExecutionStopped(event),
			'trusted-source-created': (event) => this.trustedSourceCreated(event),
			'trusted-source-updated': (event) => this.trustedSourceUpdated(event),
			'trusted-source-deleted': (event) => this.trustedSourceDeleted(event),
			'trusted-source-healthy': (event) => this.trustedSourceHealthy(event),
			'trusted-source-unhealthy': (event) => this.trustedSourceUnhealthy(event),
			'sso-trusted-source-changed': (event) => this.ssoTrustedSourceChanged(event),
			'sso-trusted-source-startup-checked': (event) => this.ssoTrustedSourceStartupChecked(event),
			'trusted-source-first-authenticated': (event) => this.trustedSourceFirstAuthenticated(event),
			'oidc-trusted-source-sync-failed': (event) => this.oidcTrustedSourceSyncFailed(event),
			'oidc-login-fallback-used': (event) => this.oidcLoginFallbackUsed(event),
			'app-created': (event) => this.appCreated(event),
			'app-deleted': (event) => this.appDeleted(event),
			'app-published': (event) => this.appPublished(event),
			'app-unpublished': (event) => this.appUnpublished(event),
			'app-build-finished': (event) => this.appBuildFinished(event),
			'app-opened': (event) => this.appOpened(event),
			'app-interacted': (event) => this.appInteracted(event),
			'app-bindings-changed': (event) => this.appBindingsChanged(event),
			'execution-limit-policy-saved': (event) => this.executionLimitPolicySaved(event),
			'execution-limit-policy-assignments-updated': (event) =>
				this.executionLimitPolicyAssignmentsUpdated(event),
			'mcp-server-created': (event) => this.mcpServerCreated(event),
			'mcp-server-updated': (event) => this.mcpServerUpdated(event),
			'mcp-server-url-changed': (event) => this.mcpServerUrlChanged(event),
			'mcp-server-published': (event) => this.mcpServerPublished(event),
			'mcp-server-unpublished': (event) => this.mcpServerUnpublished(event),
			'mcp-server-deleted': (event) => this.mcpServerDeleted(event),
			'mcp-server-tool-added': (event) => this.mcpServerToolAdded(event),
			'mcp-server-tool-updated': (event) => this.mcpServerToolUpdated(event),
			'mcp-server-tool-removed': (event) => this.mcpServerToolRemoved(event),
			'mcp-server-builder-action-failed': (event) => this.mcpServerBuilderActionFailed(event),
			'mcp-server-tool-called': (event) => this.mcpServerToolCalled(event),
			'mcp-server-skill-read': (event) => this.mcpServerSkillRead(event),
			'mcp-server-file-read': (event) => this.mcpServerFileRead(event),
			'mcp-server-agent-run-stopped': (event) => this.mcpServerAgentRunStopped(event),
			'mcp-server-client-initialized': (event) => this.mcpServerClientInitialized(event),
			'mcp-server-connected': (event) => this.mcpServerConnected(event),
			'mcp-server-person-blocked': (event) => this.mcpServerPersonBlocked(event),
			'mcp-server-access-restored': (event) => this.mcpServerAccessRestored(event),
			'mcp-server-share-viewed': (event) => this.mcpServerShareViewed(event),
			'mcp-server-share-clicked': (event) => this.mcpServerShareClicked(event),
			'mcp-server-tool-drafted': (event) => this.mcpServerToolDrafted(event),
			'mcp-server-snapshot': (event) => this.mcpServerSnapshot(event),
			'mcp-server-requests-summary': (event) => this.mcpServerRequestsSummary(event),
		});
	}

	// #region HITL

	private hitlResponseActioned({
		nodeType,
		approved,
		authorized,
	}: RelayEventMap['hitl-response-actioned']) {
		this.telemetry.track('Advanced HITL response actioned', {
			node_type: nodeType,
			is_approved: approved,
			is_authorized: authorized,
		});
	}

	// #endregion

	// #region Instance AI MCP

	private instanceAiMcpRegistryConnectionCreated({
		user,
		serverSlug,
	}: RelayEventMap['assistant-mcp-connection-created']) {
		this.telemetry.track('Instance AI mcp connected', {
			user_id: user.id,
			server_slug: serverSlug,
		});
	}

	private instanceAiMcpRegistryConnectionDeleted({
		user,
		serverSlug,
	}: RelayEventMap['assistant-mcp-connection-deleted']) {
		this.telemetry.track('Instance AI mcp disconnected', {
			user_id: user.id,
			server_slug: serverSlug,
		});
	}

	// #endregion

	// #endregion

	// #region Team

	private teamProjectUpdated({
		userId,
		role,
		members,
		projectId,
		otelProjectCustomTagsCount,
	}: RelayEventMap['team-project-updated']) {
		this.telemetry.track('Project settings updated', {
			user_id: userId,
			role,
			project_id: projectId,
			members: members?.map(({ userId: user_id, role }) => ({ user_id, role })),
			otel_project_custom_tags_count: otelProjectCustomTagsCount,
		});
	}

	private teamProjectDeleted({
		userId,
		role,
		projectId,
		removalType,
		targetProjectId,
	}: RelayEventMap['team-project-deleted']) {
		this.telemetry.track('User deleted project', {
			user_id: userId,
			role,
			project_id: projectId,
			removal_type: removalType,
			target_project_id: targetProjectId,
		});
	}

	private teamProjectCreated({ userId, role, uiContext }: RelayEventMap['team-project-created']) {
		this.telemetry.track('User created project', {
			user_id: userId,
			role,
			uiContext,
		});
	}

	// #endregion

	// #region Source control

	private sourceControlSettingsUpdated({
		branchName,
		readOnlyInstance,
		repoType,
		connected,
		connectionType,
	}: RelayEventMap['source-control-settings-updated']) {
		this.telemetry.track('User updated source control settings', {
			branch_name: branchName,
			read_only_instance: readOnlyInstance,
			repo_type: repoType,
			connected,
			connection_type: connectionType,
		});
	}

	private sourceControlEnvironmentsVersionSwitched({
		userId,
		version,
	}: RelayEventMap['source-control-environments-version-switched']) {
		this.telemetry.track(
			version === 'v2'
				? TELEMETRY_EVENT.PROMOTIONS.USER_SWITCHED_TO_ENVIRONMENTS_V2
				: TELEMETRY_EVENT.PROMOTIONS.USER_SWITCHED_BACK_TO_ENVIRONMENTS_V1,
			{ user_id: userId },
		);
	}

	private sourceControlUserStartedPullUi({
		userId,
		workflowUpdates,
		workflowConflicts,
		credConflicts,
		publicApi,
	}: RelayEventMap['source-control-user-started-pull-ui']) {
		this.telemetry.track('User started pull via UI', {
			user_id: userId,
			workflow_updates: workflowUpdates,
			workflow_conflicts: workflowConflicts,
			cred_conflicts: credConflicts,
			...toPublicApiProperties(publicApi),
		});
	}

	private sourceControlUserFinishedPullUi({
		userId,
		workflowUpdates,
	}: RelayEventMap['source-control-user-finished-pull-ui']) {
		this.telemetry.track('User finished pull via UI', {
			user_id: userId,
			workflow_updates: workflowUpdates,
		});
	}

	private sourceControlUserPulledApi({
		workflowUpdates,
		forced,
	}: RelayEventMap['source-control-user-pulled-api']) {
		this.telemetry.track('User pulled via API', {
			workflow_updates: workflowUpdates,
			forced,
		});
	}

	private sourceControlUserStartedPushUi({
		userId,
		workflowsEligible,
		workflowsEligibleWithConflicts,
		credsEligible,
		credsEligibleWithConflicts,
		variablesEligible,
		publicApi,
	}: RelayEventMap['source-control-user-started-push-ui']) {
		this.telemetry.track('User started push via UI', {
			user_id: userId,
			workflows_eligible: workflowsEligible,
			workflows_eligible_with_conflicts: workflowsEligibleWithConflicts,
			creds_eligible: credsEligible,
			creds_eligible_with_conflicts: credsEligibleWithConflicts,
			variables_eligible: variablesEligible,
			...toPublicApiProperties(publicApi),
		});
	}

	private sourceControlUserFinishedPushUi({
		userId,
		workflowsEligible,
		workflowsPushed,
		credsPushed,
		variablesPushed,
		publicApi,
	}: RelayEventMap['source-control-user-finished-push-ui']) {
		this.telemetry.track('User finished push via UI', {
			user_id: userId,
			workflows_eligible: workflowsEligible,
			workflows_pushed: workflowsPushed,
			creds_pushed: credsPushed,
			variables_pushed: variablesPushed,
			...toPublicApiProperties(publicApi),
		});
	}

	// #endregion

	// #region Execution limits

	private executionLimitPolicySaved(event: RelayEventMap['execution-limit-policy-saved']) {
		this.telemetry.track(TELEMETRY_EVENT.EXECUTION_LIMITS.USER_SAVED_EXECUTION_LIMIT_POLICY, {
			user_id: event.userId,
			action: event.action,
			policy_scope: event.policyScope,
			policy_id: event.policyId,
			period_unit: event.periodUnit,
			max_executions: event.maxExecutions,
			project_count: event.projectCount,
			...toPublicApiProperties(event.publicApi),
		});
	}

	private executionLimitPolicyAssignmentsUpdated(
		event: RelayEventMap['execution-limit-policy-assignments-updated'],
	) {
		this.telemetry.track(
			TELEMETRY_EVENT.EXECUTION_LIMITS.USER_UPDATED_EXECUTION_LIMIT_POLICY_ASSIGNMENTS,
			{
				user_id: event.userId,
				action: event.action,
				target: event.target,
				policy_id: event.policyId,
				project_count: event.projectCount,
				...toPublicApiProperties(event.publicApi),
			},
		);
	}

	// #endregion

	// #region Custom MCP servers

	private mcpServerCreated({
		serverId,
		projectId,
		userId,
		source,
		threadId,
	}: RelayEventMap['mcp-server-created']) {
		this.telemetry.track(TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_CREATED_CUSTOM_MCP_SERVER, {
			server_id: serverId,
			project_id: projectId,
			user_id: userId,
			source,
			thread_id: threadId,
		});
	}

	private mcpServerUpdated({
		serverId,
		userId,
		fields,
		source,
		threadId,
	}: RelayEventMap['mcp-server-updated']) {
		this.telemetry.track(TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_UPDATED_CUSTOM_MCP_SERVER, {
			server_id: serverId,
			user_id: userId,
			fields,
			source,
			thread_id: threadId,
		});
	}

	private mcpServerPublished({
		serverId,
		projectId,
		userId,
		versionNumber,
		capabilityCount,
		changedCapabilityCount,
		firstPublish,
		source,
		threadId,
	}: RelayEventMap['mcp-server-published']) {
		this.telemetry.track(TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_PUBLISHED_CUSTOM_MCP_SERVER, {
			server_id: serverId,
			project_id: projectId,
			user_id: userId,
			version_number: versionNumber,
			capability_count: capabilityCount,
			changed_capability_count: changedCapabilityCount,
			first_publish: firstPublish,
			source,
			thread_id: threadId,
		});
	}

	private mcpServerUnpublished({
		serverId,
		projectId,
		userId,
		versionNumber,
		source,
		threadId,
	}: RelayEventMap['mcp-server-unpublished']) {
		this.telemetry.track(TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_UNPUBLISHED_CUSTOM_MCP_SERVER, {
			server_id: serverId,
			project_id: projectId,
			user_id: userId,
			version_number: versionNumber,
			source,
			thread_id: threadId,
		});
	}

	private mcpServerUrlChanged({
		serverId,
		userId,
		connectionCount,
		source,
		threadId,
	}: RelayEventMap['mcp-server-url-changed']) {
		this.telemetry.track(TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_CHANGED_CUSTOM_MCP_SERVER_URL, {
			server_id: serverId,
			user_id: userId,
			connection_count: connectionCount,
			source,
			thread_id: threadId,
		});
	}

	private mcpServerDeleted({
		serverId,
		projectId,
		userId,
		serverAgeSeconds,
		toolCount,
		source,
		threadId,
	}: RelayEventMap['mcp-server-deleted']) {
		this.telemetry.track(TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_DELETED_CUSTOM_MCP_SERVER, {
			server_id: serverId,
			project_id: projectId,
			user_id: userId,
			server_age_seconds: serverAgeSeconds,
			tool_count: toolCount,
			source,
			thread_id: threadId,
		});
	}

	private mcpServerToolAdded({
		serverId,
		userId,
		toolId,
		source,
		threadId,
		toolKind,
		draftSource,
		workflowTrigger,
	}: RelayEventMap['mcp-server-tool-added']) {
		this.telemetry.track(TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_ADDED_TOOL_TO_CUSTOM_MCP_SERVER, {
			server_id: serverId,
			user_id: userId,
			tool_id: toolId,
			source,
			thread_id: threadId,
			tool_kind: toolKind,
			draft_source: draftSource,
			workflow_trigger: workflowTrigger,
		});
	}

	private mcpServerToolUpdated({
		serverId,
		userId,
		toolId,
		toolKind,
		fields,
		draftSource,
		source,
		threadId,
	}: RelayEventMap['mcp-server-tool-updated']) {
		this.telemetry.track(TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_UPDATED_CUSTOM_MCP_SERVER_TOOL, {
			server_id: serverId,
			user_id: userId,
			tool_id: toolId,
			tool_kind: toolKind,
			fields,
			draft_source: draftSource,
			source,
			thread_id: threadId,
		});
	}

	private mcpServerToolRemoved({
		serverId,
		userId,
		toolId,
		toolKind,
		toolAgeSeconds,
		source,
		threadId,
	}: RelayEventMap['mcp-server-tool-removed']) {
		this.telemetry.track(
			TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_REMOVED_TOOL_FROM_CUSTOM_MCP_SERVER,
			{
				server_id: serverId,
				user_id: userId,
				tool_id: toolId,
				tool_kind: toolKind,
				tool_age_seconds: toolAgeSeconds,
				source,
				thread_id: threadId,
			},
		);
	}

	private mcpServerBuilderActionFailed({
		action,
		errorReason,
		errorName,
		serverId,
		toolKind,
		userId,
		source,
		threadId,
	}: RelayEventMap['mcp-server-builder-action-failed']) {
		this.telemetry.track(
			TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.CUSTOM_MCP_SERVER_BUILDER_ACTION_FAILED,
			{
				action,
				error_reason: errorReason,
				error_name: errorName,
				server_id: serverId,
				tool_kind: toolKind,
				user_id: userId,
				source,
				thread_id: threadId,
			},
		);
	}

	private mcpServerToolCalled({
		serverId,
		userId,
		toolId,
		clientName,
		isCreator,
		toolKind,
		versionNumber,
		isPreview,
		workflowTrigger,
		status,
		errorReason,
		refusalReason,
		durationMs,
		resultBytes,
	}: RelayEventMap['mcp-server-tool-called']) {
		this.telemetry.track(TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_CALLED_CUSTOM_MCP_SERVER_TOOL, {
			server_id: serverId,
			user_id: userId,
			tool_id: toolId,
			client_name: clientName,
			client_brand: getMcpClientBrand(clientName),
			client_type: getMcpClientType(clientName),
			is_creator: isCreator,
			tool_kind: toolKind,
			version_number: versionNumber,
			is_preview: isPreview,
			workflow_trigger: workflowTrigger,
			status,
			error_reason: errorReason,
			refusal_reason: refusalReason,
			duration_ms: durationMs,
			result_bytes: resultBytes,
		});
	}

	private mcpServerSkillRead({
		serverId,
		userId,
		clientName,
		skillId,
	}: RelayEventMap['mcp-server-skill-read']) {
		this.telemetry.track(TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_READ_CUSTOM_MCP_SERVER_SKILL, {
			server_id: serverId,
			user_id: userId,
			client_name: clientName,
			client_brand: getMcpClientBrand(clientName),
			client_type: getMcpClientType(clientName),
			skill_id: skillId,
		});
	}

	private mcpServerFileRead({
		serverId,
		userId,
		clientName,
		fileId,
		via,
	}: RelayEventMap['mcp-server-file-read']) {
		this.telemetry.track(TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_READ_CUSTOM_MCP_SERVER_FILE, {
			server_id: serverId,
			user_id: userId,
			client_name: clientName,
			client_brand: getMcpClientBrand(clientName),
			client_type: getMcpClientType(clientName),
			file_id: fileId,
			via,
		});
	}

	private mcpServerAgentRunStopped({
		serverId,
		userId,
		toolId,
		durationMs,
	}: RelayEventMap['mcp-server-agent-run-stopped']) {
		this.telemetry.track(TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.CUSTOM_MCP_SERVER_AGENT_RUN_STOPPED, {
			server_id: serverId,
			user_id: userId,
			tool_id: toolId,
			duration_ms: durationMs,
		});
	}

	private mcpServerClientInitialized({
		serverId,
		userId,
		clientName,
		clientVersion,
		protocolVersion,
		capabilities,
		extensions,
	}: RelayEventMap['mcp-server-client-initialized']) {
		this.telemetry.track(TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.CUSTOM_MCP_CLIENT_INITIALIZED, {
			server_id: serverId,
			user_id: userId,
			client_name: clientName,
			client_brand: getMcpClientBrand(clientName),
			client_type: getMcpClientType(clientName),
			client_version: clientVersion,
			protocol_version: protocolVersion,
			capabilities,
			extensions,
		});
	}

	private mcpServerConnected({
		serverId,
		userId,
		clientName,
		isCreator,
		target,
	}: RelayEventMap['mcp-server-connected']) {
		this.telemetry.track(TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_CONNECTED_TO_CUSTOM_MCP_SERVER, {
			server_id: serverId,
			user_id: userId,
			client_name: clientName,
			client_brand: getMcpClientBrand(clientName),
			client_type: getMcpClientType(clientName),
			is_creator: isCreator,
			target,
		});
	}

	private mcpServerPersonBlocked({
		serverId,
		userId,
		blockedUserId,
		source,
		threadId,
	}: RelayEventMap['mcp-server-person-blocked']) {
		this.telemetry.track(
			TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_BLOCKED_PERSON_FROM_CUSTOM_MCP_SERVER,
			{
				server_id: serverId,
				user_id: userId,
				blocked_user_id: blockedUserId,
				source,
				thread_id: threadId,
			},
		);
	}

	private mcpServerAccessRestored({
		serverId,
		userId,
		restoredUserId,
		source,
		threadId,
	}: RelayEventMap['mcp-server-access-restored']) {
		this.telemetry.track(
			TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_RESTORED_ACCESS_TO_CUSTOM_MCP_SERVER,
			{
				server_id: serverId,
				user_id: userId,
				restored_user_id: restoredUserId,
				source,
				thread_id: threadId,
			},
		);
	}

	private mcpServerShareViewed({
		serverId,
		userId,
		canConnect,
		result,
	}: RelayEventMap['mcp-server-share-viewed']) {
		this.telemetry.track(TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_VIEWED_MCP_SERVER_SHARE_PAGE, {
			server_id: serverId,
			user_id: userId,
			signed_in: userId !== undefined,
			can_connect: canConnect,
			result,
		});
	}

	private mcpServerShareClicked({
		serverId,
		client,
		method,
	}: RelayEventMap['mcp-server-share-clicked']) {
		this.telemetry.track(
			TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_CLICKED_CLIENT_ON_MCP_SERVER_SHARE_PAGE,
			{
				server_id: serverId,
				client,
				method,
				signed_in: false,
			},
		);
	}

	private mcpServerToolDrafted({
		serverId,
		userId,
		source,
		threadId,
		field,
		stage,
		status,
		durationMs,
	}: RelayEventMap['mcp-server-tool-drafted']) {
		this.telemetry.track(
			TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_DRAFTED_TOOL_OF_CUSTOM_MCP_SERVER,
			{
				server_id: serverId,
				user_id: userId,
				source,
				thread_id: threadId,
				field,
				stage,
				status,
				duration_ms: durationMs,
			},
		);
	}

	private mcpServerSnapshot({
		enabled,
		serverCount,
		projectCount,
		serversWithoutTools,
		toolCountByKind,
		brokenToolCountByReason,
		activeConnectionCount,
		blockedPersonCount,
	}: RelayEventMap['mcp-server-snapshot']) {
		this.telemetry.track(TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.CUSTOM_MCP_SERVERS_SNAPSHOT, {
			enabled,
			server_count: serverCount,
			project_count: projectCount,
			servers_without_tools: serversWithoutTools,
			tool_count_by_kind: toolCountByKind,
			broken_tool_count_by_reason: brokenToolCountByReason,
			active_connection_count: activeConnectionCount,
			blocked_person_count: blockedPersonCount,
		});
	}

	private mcpServerRequestsSummary({
		requests,
		durations,
		oauthSteps,
		serverCountWithRequests,
	}: RelayEventMap['mcp-server-requests-summary']) {
		// JSON text keeps one warehouse column per property, whatever methods and outcomes occur.
		this.telemetry.track(TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.CUSTOM_MCP_SERVER_REQUESTS_SUMMARY, {
			requests: JSON.stringify(requests),
			durations: JSON.stringify(durations),
			oauth: JSON.stringify(oauthSteps),
			server_count_with_requests: serverCountWithRequests,
		});
	}

	// #endregion

	// #region Apps

	private appCreated({ userId, threadId, appId, projectId }: RelayEventMap['app-created']) {
		this.telemetry.track(TELEMETRY_EVENT.APPS.USER_CREATED_APP, {
			app_id: appId,
			project_id: projectId,
			user_id: userId,
			thread_id: threadId,
		});
	}

	private appDeleted({ userId, appId, wasPublished }: RelayEventMap['app-deleted']) {
		this.telemetry.track(TELEMETRY_EVENT.APPS.USER_DELETED_APP, {
			app_id: appId,
			user_id: userId,
			was_published: wasPublished,
		});
	}

	private appPublished({
		userId,
		appId,
		versionId,
		isFirstPublish,
	}: RelayEventMap['app-published']) {
		this.telemetry.track(TELEMETRY_EVENT.APPS.USER_PUBLISHED_APP, {
			app_id: appId,
			version_id: versionId,
			user_id: userId,
			is_first_publish: isFirstPublish,
		});
	}

	private appUnpublished({ userId, appId }: RelayEventMap['app-unpublished']) {
		this.telemetry.track(TELEMETRY_EVENT.APPS.USER_UNPUBLISHED_APP, {
			app_id: appId,
			user_id: userId,
		});
	}

	private appBuildFinished({
		userId,
		threadId,
		appId,
		versionId,
		changeSource,
		status,
		attempts,
		durationMs,
	}: RelayEventMap['app-build-finished']) {
		this.telemetry.track(TELEMETRY_EVENT.APPS.APP_BUILD_FINISHED, {
			app_id: appId,
			version_id: versionId,
			user_id: userId,
			thread_id: threadId,
			change_source: changeSource,
			status,
			attempts,
			duration_ms: durationMs,
		});
	}

	private appOpened({ userId, appId, versionId, isPreview }: RelayEventMap['app-opened']) {
		this.telemetry.track(TELEMETRY_EVENT.APPS.USER_INTERACTED_WITH_APP, {
			app_id: appId,
			version_id: versionId,
			user_id: userId,
			interaction_type: 'app_opened',
			is_preview: isPreview,
		});
	}

	private appBindingsChanged({
		appId,
		projectId,
		versionId,
		userId,
		threadId,
		source,
		workflowCount,
		dataTableCount,
		agentCount,
		addedCount,
		removedCount,
	}: RelayEventMap['app-bindings-changed']) {
		this.telemetry.track(TELEMETRY_EVENT.APPS.USER_CHANGED_APP_BINDINGS, {
			app_id: appId,
			project_id: projectId,
			version_id: versionId,
			user_id: userId,
			thread_id: threadId,
			source,
			workflow_count: workflowCount,
			data_table_count: dataTableCount,
			agent_count: agentCount,
			added_count: addedCount,
			removed_count: removedCount,
		});
	}

	private appInteracted({
		userId,
		appId,
		versionId,
		interactionType,
		isPreview,
	}: RelayEventMap['app-interacted']) {
		this.telemetry.track(TELEMETRY_EVENT.APPS.USER_INTERACTED_WITH_APP, {
			app_id: appId,
			version_id: versionId,
			user_id: userId,
			interaction_type: interactionType,
			is_preview: isPreview,
		});
	}

	// #endregion

	// #region Trusted sources

	private trustedSourceCreated({
		user,
		sourceId,
		facets,
	}: RelayEventMap['trusted-source-created']) {
		this.telemetry.track(TELEMETRY_EVENT.TRUSTED_SOURCES.USER_CREATED_TRUSTED_SOURCE, {
			user_id: user.id,
			source_id: sourceId,
			...toTrustedSourceTelemetryFacets(facets),
		});
	}

	private trustedSourceUpdated({
		user,
		sourceId,
		facets,
	}: RelayEventMap['trusted-source-updated']) {
		this.telemetry.track(TELEMETRY_EVENT.TRUSTED_SOURCES.USER_UPDATED_TRUSTED_SOURCE, {
			user_id: user.id,
			source_id: sourceId,
			...toTrustedSourceTelemetryFacets(facets),
		});
	}

	private trustedSourceDeleted({ sourceId, user }: RelayEventMap['trusted-source-deleted']) {
		this.telemetry.track(TELEMETRY_EVENT.TRUSTED_SOURCES.USER_DELETED_TRUSTED_SOURCE, {
			source_id: sourceId,
			user_id: user.id,
		});
	}

	private trustedSourceHealthy({ sourceId }: RelayEventMap['trusted-source-healthy']) {
		this.telemetry.track(TELEMETRY_EVENT.TRUSTED_SOURCES.TRUSTED_SOURCE_BECAME_HEALTHY, {
			source_id: sourceId,
		});
	}

	private trustedSourceUnhealthy({ sourceId, reason }: RelayEventMap['trusted-source-unhealthy']) {
		this.telemetry.track(TELEMETRY_EVENT.TRUSTED_SOURCES.TRUSTED_SOURCE_BECAME_UNHEALTHY, {
			source_id: sourceId,
			reason,
		});
	}

	private ssoTrustedSourceChanged({
		protocol,
		origin,
		sourceId,
		change,
	}: RelayEventMap['sso-trusted-source-changed']) {
		this.telemetry.track(TELEMETRY_EVENT.TRUSTED_SOURCES.SSO_SETTINGS_CHANGED_TRUSTED_SOURCE, {
			source_id: sourceId,
			protocol,
			origin,
			change,
		});
	}

	private ssoTrustedSourceStartupChecked({
		protocol,
		outcome,
		reason,
		loginEnabled,
	}: RelayEventMap['sso-trusted-source-startup-checked']) {
		this.telemetry.track(
			TELEMETRY_EVENT.TRUSTED_SOURCES.INSTANCE_CHECKED_SSO_TRUSTED_SOURCE_AT_STARTUP,
			{
				protocol,
				outcome,
				reason: reason ?? null,
				login_enabled: loginEnabled,
			},
		);
	}

	private trustedSourceFirstAuthenticated({
		sourceId,
		surface,
	}: RelayEventMap['trusted-source-first-authenticated']) {
		this.telemetry.track(
			TELEMETRY_EVENT.TRUSTED_SOURCES.TRUSTED_SOURCE_AUTHENTICATED_FIRST_REQUEST,
			{
				source_id: sourceId,
				surface,
			},
		);
	}

	private oidcTrustedSourceSyncFailed({
		reason,
		hadSource,
		loginEnabled,
	}: RelayEventMap['oidc-trusted-source-sync-failed']) {
		this.telemetry.track(TELEMETRY_EVENT.TRUSTED_SOURCES.OIDC_TRUSTED_SOURCE_SYNC_FAILED, {
			reason,
			had_source: hadSource,
			login_enabled: loginEnabled,
		});
	}

	private oidcLoginFallbackUsed({ reason, stage }: RelayEventMap['oidc-login-fallback-used']) {
		this.telemetry.track(TELEMETRY_EVENT.TRUSTED_SOURCES.OIDC_LOGIN_USED_FALLBACK, {
			reason,
			stage,
		});
	}

	// #endregion

	// #region License

	private licenseRenewalAttempted({ success }: RelayEventMap['license-renewal-attempted']) {
		this.telemetry.track('Instance attempted to refresh license', {
			success,
		});
	}

	private licenseCommunityPlusRegistered({
		userId,
		email,
		licenseKey,
	}: RelayEventMap['license-community-plus-registered']) {
		this.telemetry.track('User registered for license community plus', {
			user_id: userId,
			email,
			licenseKey,
		});
	}

	// #endregion

	// #region Variable

	private variableCreated({ user, projectId }: RelayEventMap['variable-created']) {
		this.telemetry.track('User created variable', {
			user_id: user.id,
			...(projectId && { project_id: projectId }),
		});
	}

	private variableUpdated({ user, projectId }: RelayEventMap['variable-updated']) {
		this.telemetry.track('User updated variable', {
			user_id: user.id,
			...(projectId && { project_id: projectId }),
		});
	}

	private variableDeleted({ user, projectId }: RelayEventMap['variable-deleted']) {
		this.telemetry.track('User deleted variable', {
			user_id: user.id,
			...(projectId && { project_id: projectId }),
		});
	}

	// #endregion

	// #region Node type policy

	/**
	 * A policy write has no acting user when configuration bootstraps it. `user_id` builds the
	 * RudderStack user, so the literal actor is reported as a source instead of as a user id.
	 * A user without the instance-wide manage scope can write only the policy of a project they
	 * administer, so `project_admin` is correct for them.
	 */
	private async policyActor(
		updatedBy: string,
		kind: PolicyKind,
	): Promise<{
		user_id?: string;
		source: 'user' | 'environment';
		acting_as?: 'instance_admin' | 'project_admin';
	}> {
		if (updatedBy === 'environment') return { source: 'environment' };

		const user = await this.findUserWithRole(updatedBy);
		return {
			user_id: updatedBy,
			source: 'user',
			...(user && {
				acting_as: hasGlobalScope(user, POLICY_MANAGE_SCOPE[kind])
					? 'instance_admin'
					: 'project_admin',
			}),
		};
	}

	/** A failed read leaves out `acting_as`, so it never drops the event. */
	private async findUserWithRole(userId: string) {
		try {
			return await this.userRepository.findByIdWithRole(userId);
		} catch {
			return null;
		}
	}

	private async nodeTypePolicySaved({
		updatedBy,
		kind,
		projectId,
		before,
		after,
		rulesBefore,
		rulesAfter,
		shadowWarningCount,
		notLoadedWarningCount,
		blockedByInstanceWarningCount,
		origin,
	}: RelayEventMap['node-type-policy-saved']) {
		if (!isPolicyKind(kind)) return;

		const typeNames =
			kind === CREDENTIAL_TYPES_KIND
				? Object.keys(this.loadNodesAndCredentials.knownCredentials)
				: Object.keys(this.nodeTypes.getKnownTypes());
		const types = typeNames.map(policedTypeFor(kind, this.nodeTypes, this.loadNodesAndCredentials));
		const resolvePackage = packageResolverFor(kind, this.loadNodesAndCredentials);

		this.telemetry.track(
			TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_SAVED_TYPE_AVAILABILITY_POLICY,
			{
				...(await this.policyActor(updatedBy, kind)),
				kind,
				...policyScope(projectId),
				default_action: after.defaultAction,
				previous_default_action: before?.defaultAction ?? null,
				is_first_write: before === null,
				...countRuleActions(rulesAfter),
				...countSelectorKinds(rulesAfter),
				...summarizeTypeAvailability(rulesAfter, after.defaultAction, types, resolvePackage),
				previous_rule_count: rulesBefore?.length ?? null,
				shadow_warning_count: shadowWarningCount,
				not_loaded_warning_count: notLoadedWarningCount,
				blocked_by_instance_warning_count: blockedByInstanceWarningCount,
				version: after.version,
				origin: origin ?? 'save',
			},
		);
	}

	/**
	 * A composed save reports itself, and also emits a document event for the audit log. Only
	 * the advanced document API reaches telemetry here, so one save stays one row.
	 */
	private async nodeTypePolicyDocumentCreated({
		updatedBy,
		kind,
		policyId,
		origin,
		after,
	}: RelayEventMap['node-type-policy-document-created']) {
		if (origin === 'composed-save') return;

		await this.trackPolicyDocument(updatedBy, kind, policyId, 'created', after.rules, null);
	}

	private async nodeTypePolicyDocumentUpdated({
		updatedBy,
		kind,
		policyId,
		origin,
		before,
		after,
	}: RelayEventMap['node-type-policy-document-updated']) {
		if (origin === 'composed-save') return;

		await this.trackPolicyDocument(updatedBy, kind, policyId, 'updated', after.rules, before.rules);
	}

	private async nodeTypePolicyDocumentDeleted({
		updatedBy,
		kind,
		policyId,
		before,
	}: RelayEventMap['node-type-policy-document-deleted']) {
		await this.trackPolicyDocument(updatedBy, kind, policyId, 'deleted', [], before.rules);
	}

	private async trackPolicyDocument(
		updatedBy: string,
		kind: string,
		policyId: string,
		operation: 'created' | 'updated' | 'deleted',
		rulesAfter: readonly PolicyRule[],
		rulesBefore: readonly PolicyRule[] | null,
	) {
		if (!isPolicyKind(kind)) return;

		this.telemetry.track(
			TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_UPDATED_TYPE_AVAILABILITY_POLICY_DOCUMENT,
			{
				...(await this.policyActor(updatedBy, kind)),
				kind,
				operation,
				policy_id: policyId,
				...countRuleActions(rulesAfter),
				previous_rule_count: rulesBefore?.length ?? null,
			},
		);
	}

	private async nodeTypePolicyAttachmentsUpdated({
		updatedBy,
		kind,
		projectId,
		scopeId,
		before,
		after,
	}: RelayEventMap['node-type-policy-attachments-updated']) {
		if (!isPolicyKind(kind)) return;

		this.telemetry.track(
			TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_UPDATED_TYPE_AVAILABILITY_POLICY_ATTACHMENTS,
			{
				...(await this.policyActor(updatedBy, kind)),
				kind,
				...policyScope(projectId),
				scope_id: scopeId,
				attachment_count: after.attachments.length,
				floor_attachment_count: after.attachments.filter((a) => a.isFloor).length,
				previous_attachment_count: before.attachments.length,
			},
		);
	}

	/** Only a project scope can be deleted, so the event always names its project. */
	private async nodeTypePolicyScopeDeleted({
		updatedBy,
		kind,
		projectId,
		before,
	}: RelayEventMap['node-type-policy-scope-deleted']) {
		if (!isPolicyKind(kind)) return;

		this.telemetry.track(
			TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_DELETED_TYPE_AVAILABILITY_POLICY,
			{
				...(await this.policyActor(updatedBy, kind)),
				kind,
				project_id: projectId,
				default_action: before.defaultAction,
				...countRuleActions(flattenRules(before.attachments)),
			},
		);
	}

	// #endregion

	// #region Policy enforcement

	/** Workflow, agent and user names stay in the audit log; only ids and type names leave. */
	private policyDecisionBlocked(event: RelayEventMap['policy-decision-blocked']) {
		this.telemetry.track(TELEMETRY_EVENT.POLICIES.POLICY_BLOCKED_ACTION, {
			...(event.actorType === 'user'
				? { user_id: event.user.id, actor_type: 'user' }
				: { actor_type: 'system', system_reason: event.systemReason }),
			point: event.point,
			outcome: event.outcome,
			duration_ms: event.durationMs,
			check_ids: event.checkIds,
			violation_count: event.violations.length,
			violations: event.violations.slice(0, MAX_LISTED_VIOLATIONS).map((violation) => ({
				check_id: violation.checkId,
				kind: violation.kind,
				subject_type: violation.subjectType,
				subject:
					violation.subjectType !== null && TYPE_NAME_SUBJECT_TYPES.has(violation.subjectType)
						? violation.subject
						: null,
				scope: violation.scope,
				managed_by: violation.managedBy,
				matched_rule: violation.matchedRuleId !== null,
			})),
			target_type: policedTargetType(event),
			workflow_id: event.workflowId,
			agent_id: event.agentId,
			credential_id: event.credentialId,
			credential_type: event.credentialType,
			consumer_node_type: event.consumerNodeType,
			project_id: event.projectId,
			project_type: event.projectType,
		});
	}

	// #endregion

	// #region External secrets

	private externalSecretsProviderSettingsSaved({
		userId,
		vaultType,
		isValid,
		isNew,
		errorMessage,
	}: RelayEventMap['external-secrets-provider-settings-saved']) {
		this.telemetry.track('User updated external secrets settings', {
			user_id: userId,
			vault_type: vaultType,
			is_valid: isValid,
			is_new: isNew,
			error_message: errorMessage,
		});
	}

	private externalSecretsProviderReloaded({
		vaultType,
	}: RelayEventMap['external-secrets-provider-reloaded']) {
		this.telemetry.track('User reloaded external secrets', {
			vault_type: vaultType,
		});
	}

	private externalSecretsConnectionCreated({
		userId,
		userRole,
		vaultType,
		projects,
	}: RelayEventMap['external-secrets-connection-created']) {
		this.telemetry.track('User created external secrets connection', {
			user_id: userId,
			user_role: userRole,
			vault_type: vaultType,
			scope: projects.length === 0 ? 'global' : 'project',
			project_ids: projects.map((project) => project.id),
		});
	}

	private externalSecretsConnectionUpdated({
		userId,
		userRole,
		vaultType,
		projects,
	}: RelayEventMap['external-secrets-connection-updated']) {
		this.telemetry.track('User updated external secrets connection', {
			user_id: userId,
			user_role: userRole,
			vault_type: vaultType,
			scope: projects.length === 0 ? 'global' : 'project',
			project_ids: projects.map((project) => project.id),
		});
	}

	private externalSecretsConnectionDeleted({
		userId,
		userRole,
		vaultType,
		projects,
	}: RelayEventMap['external-secrets-connection-deleted']) {
		this.telemetry.track('User deleted external secrets connection', {
			user_id: userId,
			user_role: userRole,
			vault_type: vaultType,
			scope: projects.length === 0 ? 'global' : 'project',
			project_ids: projects.map((project) => project.id),
		});
	}

	// #endregion

	// #region Public API

	private publicApiInvoked({
		userId,
		userKind,
		route,
		result,
		apiVersion,
		userAgent,
		client,
	}: RelayEventMap['public-api-invoked']) {
		this.telemetry.trackPublicApiInvocation({
			user_id: userId,
			user_kind: userKind,
			route,
			result,
			api_version: apiVersion,
			user_agent: userAgent,
			client,
		});
	}

	private publicApiKeyCreated(event: RelayEventMap['public-api-key-created']) {
		const { user, publicApi } = event;

		this.telemetry.track('API key created', {
			user_id: user.id,
			...toPublicApiProperties(publicApi),
		});
	}

	private publicApiKeyDeleted(event: RelayEventMap['public-api-key-deleted']) {
		const { user, publicApi, isOwn } = event;

		this.telemetry.track('API key deleted', {
			user_id: user.id,
			...toPublicApiProperties(publicApi),
			is_own: isOwn,
		});
	}

	private publicApiKeyRotated(event: RelayEventMap['public-api-key-rotated']) {
		const { user, publicApi } = event;

		this.telemetry.track('API key rotated', {
			user_id: user.id,
			...toPublicApiProperties(publicApi),
		});
	}

	// #endregion

	// #region Internal API

	private internalApiInvoked({ route, client }: RelayEventMap['internal-api-invoked']) {
		this.telemetry.trackInternalApiInvocation({ route, client });
	}

	// #endregion

	// #region Community package

	private communityPackageInstalled({
		user,
		inputString,
		packageName,
		success,
		packageVersion,
		packageNodeNames,
		packageAuthor,
		packageAuthorEmail,
		failureReason,
		source,
	}: RelayEventMap['community-package-installed']) {
		this.telemetry.track('cnr package install finished', {
			user_id: user.id,
			input_string: inputString,
			package_name: packageName,
			success,
			package_version: packageVersion,
			package_node_names: packageNodeNames,
			package_author: packageAuthor,
			package_author_email: packageAuthorEmail,
			failure_reason: failureReason,
			source,
		});
	}

	private communityPackageUpdated({
		user,
		packageName,
		packageVersionCurrent,
		packageVersionNew,
		packageNodeNames,
		packageAuthor,
		packageAuthorEmail,
	}: RelayEventMap['community-package-updated']) {
		this.telemetry.track('cnr package updated', {
			user_id: user.id,
			package_name: packageName,
			package_version_current: packageVersionCurrent,
			package_version_new: packageVersionNew,
			package_node_names: packageNodeNames,
			package_author: packageAuthor,
			package_author_email: packageAuthorEmail,
		});
	}

	private communityPackageDeleted({
		user,
		packageName,
		packageVersion,
		packageNodeNames,
		packageAuthor,
		packageAuthorEmail,
	}: RelayEventMap['community-package-deleted']) {
		this.telemetry.track('cnr package deleted', {
			user_id: user.id,
			package_name: packageName,
			package_version: packageVersion,
			package_node_names: packageNodeNames,
			package_author: packageAuthor,
			package_author_email: packageAuthorEmail,
		});
	}

	// #endregion

	// #region Credentials

	private credentialsCreated({
		user,
		credentialType,
		credentialId,
		credentialDescriptionLength,
		publicApi,
		projectId,
		projectType,
		uiContext,
		isDynamic,
		usesExternalSecrets,
		jweEnabled,
		supportsManagedAuth,
		usesManagedAuth,
		managedAppVersion,
	}: RelayEventMap['credentials-created']) {
		this.telemetry.track(TELEMETRY_EVENT.CREDENTIALS.USER_CREATED_CREDENTIALS, {
			...(credentialDescriptionLength !== undefined && {
				source: 'backend',
				...toPublicApiProperties(publicApi),
			}),
			user_id: user.id,
			user_role: user.role?.slug,
			credential_type: credentialType,
			credential_id: credentialId,
			...(credentialDescriptionLength !== undefined && {
				has_description: credentialDescriptionLength > 0,
				description_length: credentialDescriptionLength,
			}),
			project_id: projectId,
			project_type: projectType,
			uiContext,
			is_private: isDynamic ?? false,
			uses_external_secrets: usesExternalSecrets ?? false,
			jwe_enabled: jweEnabled ?? false,
			credential_supports_managed_auth: supportsManagedAuth ?? false,
			credential_uses_managed_auth: usesManagedAuth ?? false,
			credential_managed_app_version: managedAppVersion,
		});
	}

	private credentialsShared({
		user,
		credentialType,
		credentialId,
		userIdSharer,
		userIdsShareesAdded,
		shareesRemoved,
	}: RelayEventMap['credentials-shared']) {
		this.telemetry.track('User updated cred sharing', {
			user_id: user.id,
			user_role: user.role?.slug,
			credential_type: credentialType,
			credential_id: credentialId,
			user_id_sharer: userIdSharer,
			user_ids_sharees_added: userIdsShareesAdded,
			sharees_removed: shareesRemoved,
		});
	}

	private credentialsUpdated({
		descriptionOnly,
		user,
		credentialId,
		credentialType,
		credentialDescriptionLength,
		isDynamic,
		usesExternalSecrets,
		jweEnabled,
		supportsManagedAuth,
		usesManagedAuth,
		managedAppVersion,
	}: RelayEventMap['credentials-updated']) {
		this.telemetry.track(TELEMETRY_EVENT.CREDENTIALS.USER_UPDATED_CREDENTIALS, {
			...(credentialDescriptionLength !== undefined && { source: 'backend' }),
			user_id: user.id,
			user_role: user.role?.slug,
			credential_type: credentialType,
			credential_id: credentialId,
			...(credentialDescriptionLength !== undefined && {
				has_description: credentialDescriptionLength > 0,
				description_length: credentialDescriptionLength,
			}),
			is_private: isDynamic ?? false,
			...(!descriptionOnly || usesExternalSecrets !== undefined
				? { uses_external_secrets: usesExternalSecrets ?? false }
				: {}),
			...(!descriptionOnly || jweEnabled !== undefined ? { jwe_enabled: jweEnabled ?? false } : {}),
			...(!descriptionOnly || supportsManagedAuth !== undefined
				? { credential_supports_managed_auth: supportsManagedAuth ?? false }
				: {}),
			...(!descriptionOnly || usesManagedAuth !== undefined
				? { credential_uses_managed_auth: usesManagedAuth ?? false }
				: {}),
			credential_managed_app_version: managedAppVersion,
		});
	}

	private credentialsDeleted({
		user,
		credentialId,
		credentialType,
	}: RelayEventMap['credentials-deleted']) {
		this.telemetry.track('User deleted credentials', {
			user_id: user.id,
			user_role: user.role?.slug,
			credential_type: credentialType,
			credential_id: credentialId,
		});
	}

	private credentialsUserDisconnected({
		user,
		credentialId,
		credentialType,
	}: RelayEventMap['credentials-user-disconnected']) {
		this.telemetry.track('User disconnected own credential connection', {
			user_id: user.id,
			user_role: user.role?.slug,
			credential_type: credentialType,
			credential_id: credentialId,
		});
	}

	private credentialsProbed({ user, credentialId, outcome }: RelayEventMap['credentials-probed']) {
		this.telemetry.track(TELEMETRY_EVENT.CREDENTIALS.USER_PROBED_CREDENTIAL, {
			user_id: user.id,
			credential_id: credentialId,
			outcome,
		});
	}

	private oauthClientRegistered(event: RelayEventMap['oauth-client-registered']) {
		this.telemetry.track(TELEMETRY_EVENT.CREDENTIALS.USER_REGISTERED_OAUTH_CLIENT, {
			user_id: event.userId,
			credential_id: event.credentialId,
			credential_type: event.credentialType,
			method: event.method,
			success: event.success,
			cimd_enabled: event.cimdEnabled,
			server_supports_cimd: event.serverSupportsCimd,
			server_supports_dcr: event.serverSupportsDcr,
		});
	}

	private privateCredentialCreated({
		user,
		credentialId,
		credentialType,
		projectId,
		projectType,
	}: RelayEventMap['private-credential-created']) {
		this.telemetry.track('User created end-user credential', {
			user_id: user.id,
			user_role: user.role?.slug,
			credential_type: credentialType,
			credential_id: credentialId,
			project_id: projectId,
			project_type: projectType,
		});
	}

	private privateCredentialToggledToPrivate({
		user,
		credentialId,
		credentialType,
	}: RelayEventMap['private-credential-toggled-to-private']) {
		this.telemetry.track('User made credential end-user', {
			user_id: user.id,
			user_role: user.role?.slug,
			credential_type: credentialType,
			credential_id: credentialId,
		});
	}

	private privateCredentialToggledToStatic({
		user,
		credentialId,
		credentialType,
	}: RelayEventMap['private-credential-toggled-to-static']) {
		this.telemetry.track('User made credential fixed', {
			user_id: user.id,
			user_role: user.role?.slug,
			credential_type: credentialType,
			credential_id: credentialId,
		});
	}

	private privateCredentialConnectionsCleared({
		user,
		credentialId,
		credentialType,
	}: RelayEventMap['private-credential-connections-cleared']) {
		this.telemetry.track('User cleared end-user credential connections', {
			user_id: user.id,
			user_role: user.role?.slug,
			credential_type: credentialType,
			credential_id: credentialId,
		});
	}

	private privateCredentialDeleted({
		user,
		credentialId,
		credentialType,
	}: RelayEventMap['private-credential-deleted']) {
		this.telemetry.track('User deleted end-user credential', {
			user_id: user.id,
			user_role: user.role?.slug,
			credential_type: credentialType,
			credential_id: credentialId,
		});
	}

	private privateCredentialUserConnected({
		user,
		credentialId,
		credentialType,
		supportsManagedAuth,
		usesManagedAuth,
	}: RelayEventMap['private-credential-user-connected']) {
		this.telemetry.track('User connected to end-user credential', {
			user_id: user.id,
			user_role: user.role?.slug,
			credential_type: credentialType,
			credential_id: credentialId,
			credential_supports_managed_auth: supportsManagedAuth ?? false,
			credential_uses_managed_auth: usesManagedAuth ?? false,
		});
	}

	// #endregion

	// #region LDAP

	private ldapGeneralSyncFinished({
		type,
		succeeded,
		usersSynced,
		error,
	}: RelayEventMap['ldap-general-sync-finished']) {
		this.telemetry.track('Ldap general sync finished', {
			type,
			succeeded,
			users_synced: usersSynced,
			error,
		});
	}

	private ldapSettingsUpdated({
		userId,
		loginIdAttribute,
		firstNameAttribute,
		lastNameAttribute,
		emailAttribute,
		ldapIdAttribute,
		searchPageSize,
		searchTimeout,
		synchronizationEnabled,
		synchronizationInterval,
		loginLabel,
		loginEnabled,
	}: RelayEventMap['ldap-settings-updated']) {
		this.telemetry.track('User updated Ldap settings', {
			user_id: userId,
			loginIdAttribute,
			firstNameAttribute,
			lastNameAttribute,
			emailAttribute,
			ldapIdAttribute,
			searchPageSize,
			searchTimeout,
			synchronizationEnabled,
			synchronizationInterval,
			loginLabel,
			loginEnabled,
		});
	}

	private ldapLoginSyncFailed({ error }: RelayEventMap['ldap-login-sync-failed']) {
		this.telemetry.track('Ldap login sync failed', { error });
	}

	private loginFailedDueToLdapDisabled({
		userId,
	}: RelayEventMap['login-failed-due-to-ldap-disabled']) {
		this.telemetry.track('User login failed since ldap disabled', { user_ud: userId });
	}

	// #endregion

	// #region SSO

	private ssoUserProjectAccessUpdated({
		projectsRemoved,
		projectsAdded,
		userId,
	}: RelayEventMap['sso-user-project-access-updated']) {
		this.telemetry.track('Sso user project access update', {
			user_id: userId,
			projects_removed: projectsRemoved,
			projects_added: projectsAdded,
		});
	}

	private ssoUserInstanceRoleUpdated({
		userId,
		role,
	}: RelayEventMap['sso-user-instance-role-updated']) {
		this.telemetry.track('Sso user instance role update', { user_id: userId, role });
	}

	private ssoSettingsUpdated({
		user,
		protocol,
		loginEnabled,
		fieldsChanged,
		publicApi,
	}: RelayEventMap['sso-settings-updated']) {
		this.telemetry.track(TELEMETRY_EVENT.SSO.USER_UPDATED_SSO_SETTINGS, {
			user_id: user.id,
			authentication_method: protocol,
			is_active: loginEnabled,
			fields_changed: fieldsChanged,
			public_api: publicApi,
		});
	}

	private provisioningSettingsUpdated({
		user,
		authenticationMethod,
		assignmentMethod,
		roleMappingMethod,
		instanceRuleCount,
		projectRuleCount,
	}: RelayEventMap['provisioning-settings-updated']) {
		this.telemetry.track(TELEMETRY_EVENT.PROVISIONING.USER_UPDATED_PROVISIONING_SETTINGS, {
			user_id: user.id,
			authentication_method: authenticationMethod,
			assignment_method: assignmentMethod,
			role_mapping_method: roleMappingMethod,
			instance_rule_count: instanceRuleCount,
			project_rule_count: projectRuleCount,
		});
	}

	private scimSettingsUpdated({ user, isActive, change }: RelayEventMap['scim-settings-updated']) {
		this.telemetry.track(TELEMETRY_EVENT.SCIM.USER_UPDATED_SCIM_SETTINGS, {
			// n8n turns SCIM off by itself when single sign-on is off, so then no
			// user acts and RudderStack gets the event under the instance id.
			user_id: user?.id,
			is_active: isActive,
			change,
		});
	}

	/**
	 * An identity provider that is set up wrongly retries on each sync, so
	 * report each reason and operation at most once an hour, with the count
	 * since the last report. The audit log gets each rejection.
	 */
	private scimRequestRejected({
		operation,
		status,
		reason,
	}: RelayEventMap['scim-request-rejected']) {
		const key = `${reason}:${operation}`;
		const now = Date.now();
		const entry = this.scimRejections.get(key);
		const count = (entry?.count ?? 0) + 1;

		if (entry && now - entry.reportedAt < SCIM_REJECTION_REPORT_INTERVAL_MS) {
			entry.count = count;
			return;
		}

		this.scimRejections.set(key, { reportedAt: now, count: 0 });
		this.telemetry.track(TELEMETRY_EVENT.SCIM.SCIM_REQUEST_REJECTED, {
			operation,
			status,
			reason,
			count,
		});
	}

	// #endregion

	// #region Workflow

	private workflowCreated({
		user,
		workflow,
		publicApi,
		projectId,
		projectType,
		uiContext,
		source = 'ui',
	}: RelayEventMap['workflow-created']) {
		// The Assistant reports its builds through its own events.
		if (source === 'n8n-ai') return;

		const { nodeGraph } = TelemetryHelpers.generateNodesGraph(workflow, this.nodeTypes);

		this.telemetry.track('User created workflow', {
			user_id: user.id,
			workflow_id: workflow.id,
			node_graph_string: limitNodeGraphStringSize(JSON.stringify(nodeGraph)),
			...toPublicApiProperties(publicApi),
			project_id: projectId,
			project_type: projectType,
			meta: JSON.stringify(workflow.meta),
			otel_workflow_custom_tags_count: countWorkflowCustomTelemetryTags(workflow),
			otel_nodes_with_custom_tags_count: countNodesWithCustomTelemetryTags(workflow.nodes),
			otel_node_custom_tags_count: countNodeCustomTelemetryTags(workflow.nodes),
			...toTimeSavedProperties(summarizeTimeSaved(workflow)),
			uiContext,
			source,
		});
	}

	private workflowImported({ workflowId, userId, timeSaved }: RelayEventMap['workflow-imported']) {
		this.telemetry.track(TELEMETRY_EVENT.WORKFLOW.INSTANCE_IMPORTED_WORKFLOW, {
			user_id: userId,
			workflow_id: workflowId,
			source: 'source-control',
			...toTimeSavedProperties(timeSaved),
		});
	}

	private workflowArchived({ user, workflowId, publicApi }: RelayEventMap['workflow-archived']) {
		this.telemetry.track('User archived workflow', {
			user_id: user.id,
			workflow_id: workflowId,
			...toPublicApiProperties(publicApi),
		});
	}

	private workflowUnarchived({
		user,
		workflowId,
		publicApi,
	}: RelayEventMap['workflow-unarchived']) {
		this.telemetry.track('User unarchived workflow', {
			user_id: user.id,
			workflow_id: workflowId,
			...toPublicApiProperties(publicApi),
		});
	}

	private workflowDeleted({ user, workflowId, publicApi }: RelayEventMap['workflow-deleted']) {
		this.telemetry.track('User deleted workflow', {
			user_id: user.id,
			workflow_id: workflowId,
			...toPublicApiProperties(publicApi),
		});
	}

	/**
	 * Looks up which private (resolvable) credentials a workflow references by
	 * inspecting node credential ids. Used to report private-credential adoption
	 * on save/activate. Returns zeroed counts when the workflow references none.
	 */
	private async getPrivateCredentialUsage(workflow: IWorkflowBase | IWorkflowDb): Promise<{
		privateCredentialsCount: number;
		privateCredentialTypes: string[];
	}> {
		const empty = {
			privateCredentialsCount: 0,
			privateCredentialTypes: [] as string[],
		};

		// Report zeros when the feature isn't licensed: resolvable rows may persist in the
		// DB (e.g. after a license downgrade) but are inactive, so skip the lookup.
		if (!this.licenseState.isDynamicCredentialsLicensed()) {
			return empty;
		}

		const credentialIds = new Set<string>();
		for (const node of workflow.nodes) {
			for (const credential of Object.values(node.credentials ?? {})) {
				if (credential?.id) credentialIds.add(credential.id);
			}
		}

		if (credentialIds.size === 0) {
			return empty;
		}

		const privateCredentials = await this.credentialsRepository.find({
			where: { id: In([...credentialIds]), isResolvable: true },
			select: ['id', 'type'],
		});

		return {
			privateCredentialsCount: privateCredentials.length,
			privateCredentialTypes: [...new Set(privateCredentials.map((credential) => credential.type))],
		};
	}

	private async workflowActivated({
		user,
		workflowId,
		workflow,
		previousActiveVersionId,
		publicApi,
		source = 'ui',
	}: RelayEventMap['workflow-activated']) {
		const { privateCredentialsCount, privateCredentialTypes } =
			await this.getPrivateCredentialUsage(workflow);
		// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
		const featureFlagUser =
			'createdAt' in user && user.createdAt instanceof Date
				? { id: user.id, createdAt: user.createdAt }
				: undefined;
		const featureFlags = featureFlagUser
			? await this.postHogClient.getFeatureFlags(featureFlagUser).catch((): FeatureFlags => ({}))
			: {};
		const emptyGroupCount =
			featureFlags[EMPTY_CANVAS_GROUPS_FLAG] === true
				? countPublishedEmptyGroups(workflow)
				: undefined;

		this.telemetry.track(TELEMETRY_EVENT.WORKFLOW.USER_ACTIVATED_WORKFLOW, {
			user_id: user.id,
			workflow_id: workflowId,
			...toPublicApiProperties(publicApi),
			source,
			private_credentials_count: privateCredentialsCount,
			private_credential_types: privateCredentialTypes,
			// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
			...(emptyGroupCount !== undefined ? { empty_group_count: emptyGroupCount } : {}),
			...(await this.getPublishedEngineProperties(workflow, previousActiveVersionId)),
		});
	}

	/**
	 * The engine of the published version and of the version that was live before. A change
	 * from v2 to v1 also reports what the engine v2 check finds, to show if an incompatibility
	 * caused the change.
	 */
	private async getPublishedEngineProperties(
		workflow: IWorkflowDb,
		previousActiveVersionId: string | undefined,
	) {
		if (!this.moduleRegistry.isActive('engine-v2') || !workflow.activeVersion) return {};

		const publishedVersion = workflow.activeVersion;
		const engineType = pickVersionedSettings(publishedVersion.settings).engineType;

		let previousEngineType: typeof engineType | undefined;
		if (previousActiveVersionId === publishedVersion.versionId) {
			previousEngineType = engineType;
		} else if (previousActiveVersionId) {
			// A failed lookup must not drop the publish event.
			const previousSettings = await this.workflowHistoryRepository
				.findVersionSettings(previousActiveVersionId)
				.catch(() => null);
			previousEngineType = previousSettings
				? pickVersionedSettings(previousSettings).engineType
				: undefined;
		}

		const engineProperties = {
			engine_type: engineType,
			...(previousEngineType ? { previous_engine_type: previousEngineType } : {}),
		};

		if (previousEngineType !== 'v2' || engineType !== 'v1') return engineProperties;

		const { reasons } = checkEngineV2Eligibility({
			nodes: publishedVersion.nodes,
			connections: publishedVersion.connections,
			settings: { ...workflow.settings, engineType: 'v2' },
		});

		return {
			...engineProperties,
			engine_v2_incompatibilities: reasons.map(({ code, kind, severity }) => ({
				code,
				kind,
				severity,
			})),
		};
	}

	private workflowDeactivated({
		user,
		workflowId,
		publicApi,
		deactivatedVersionId,
		source = 'ui',
		reason,
	}: RelayEventMap['workflow-deactivated']) {
		this.telemetry.track('User deactivated workflow', {
			user_id: user.id,
			workflow_id: workflowId,
			...toPublicApiProperties(publicApi),
			deactivated_version_id: deactivatedVersionId,
			source,
			...(reason !== undefined && { reason }),
		});
	}

	private workflowSharingUpdated({
		workflowId,
		userIdSharer,
		userIdList,
	}: RelayEventMap['workflow-sharing-updated']) {
		this.telemetry.track('User updated workflow sharing', {
			workflow_id: workflowId,
			user_id_sharer: userIdSharer,
			user_id_list: userIdList,
		});
	}

	private packageImported({ user, options, counts }: RelayEventMap['n8n-package-imported']) {
		this.telemetry.track('User imported n8n package', {
			user_id: user.id,
			workflow_conflict_policy: options.workflowConflictPolicy,
			conflict_policy: options.conflictPolicy,
			agent_id_policy: options.agentIdPolicy,
			agent_publishing_policy: options.agentPublishingPolicy,
			agents_created: counts.agents.created,
			agents_updated: counts.agents.updated,
			agents_skipped: counts.agents.skipped,
			skills_created: counts.skills?.created ?? 0,
			skills_updated: counts.skills?.updated ?? 0,
			skills_unchanged: counts.skills?.unchanged ?? 0,
			skills_skipped: counts.skills?.skipped ?? 0,
			skills_deleted: counts.skills?.deleted ?? 0,
			workflow_id_policy: options.workflowIdPolicy,
			credential_matching_mode: options.credentialMatchingMode,
			credential_missing_mode: options.credentialMissingMode,
			credential_conflict_policy: options.credentialConflictPolicy,
			workflow_publishing_policy: options.workflowPublishingPolicy,
			missing_node_type_mode: options.missingNodeTypeMode,
			project_conflict_policy: options.projectConflictPolicy,
			folder_conflict_policy: options.folderConflictPolicy,
			overwrite_deletion_policy: options.overwriteDeletionPolicy,
			data_table_matching_mode: options.dataTableMatchingMode,
			data_table_missing_mode: options.dataTableMissingMode,
			data_table_schema_conflict_policy: options.dataTableSchemaConflictPolicy,
			variable_missing_mode: options.variableMissingMode,
			variable_conflict_policy: options.variableConflictPolicy,
			variable_parent_policy: options.variableParentPolicy,
			tag_missing_mode: options.tagMissingMode,
			tag_conflict_policy: options.tagConflictPolicy,
			workflows_created: counts.workflows.created,
			workflows_updated: counts.workflows.updated,
			workflows_skipped: counts.workflows.skipped,
			workflows_archived: counts.workflows.archived,
			workflows_deleted: counts.workflows.deleted,
			folders_removed: counts.folders.removed,
			credentials_matched: counts.credentials.matched,
			credentials_created: counts.credentials.created,
			credentials_updated: counts.credentials.updated,
			credentials_required: counts.credentials.requirements,
			data_tables_matched: counts.dataTables.matched,
			data_tables_created: counts.dataTables.created,
			data_tables_updated: counts.dataTables.updated,
			data_tables_required: counts.dataTables.requirements,
			variables_matched: counts.variables.matched,
			variables_missing: counts.variables.missing,
			variables_with_value_created: counts.variables.created,
			variables_stubs_created: counts.variables.stubbed,
			variables_updated: counts.variables.updated,
			variables_required: counts.variables.requirements,
			tags_matched: counts.tags.matched,
			tags_created: counts.tags.created,
			tags_renamed: counts.tags.renamed,
			tags_reconciled: counts.tags.reconciled,
			tags_skipped: counts.tags.skipped,
			tags_required: counts.tags.requirements,
		});
	}

	private packageExported({
		user,
		counts,
		credentialExportPolicy,
		includeArchived,
	}: RelayEventMap['n8n-package-exported']) {
		this.telemetry.track('User exported n8n package', {
			user_id: user.id,
			agent_count: counts.agents,
			skill_count: counts.skills ?? 0,
			workflow_count: counts.workflows,
			folder_count: counts.folders,
			credential_count: counts.credentials,
			data_table_count: counts.dataTables,
			variable_count: counts.variables,
			tag_count: counts.tags,
			credential_export_policy: credentialExportPolicy,
			// The property keeps its first name. It now also covers archived agents.
			include_archived_workflows: includeArchived,
		});
	}

	private packageExportFailed({
		user,
		reason,
		agentIds,
		workflowIds,
		folderIds,
		projectIds,
	}: RelayEventMap['n8n-package-export-failed']) {
		this.telemetry.track('User package export failed', {
			user_id: user.id,
			reason,
			agent_count: agentIds?.length ?? 0,
			workflow_count: workflowIds?.length ?? 0,
			folder_count: folderIds?.length ?? 0,
			project_count: projectIds?.length ?? 0,
		});
	}

	private packageImportFailed({ user, reason }: RelayEventMap['n8n-package-import-failed']) {
		this.telemetry.track('User package import failed', {
			user_id: user.id,
			reason,
		});
	}

	private async workflowSaved({
		user,
		workflow,
		publicApi,
		previousWorkflow,
		aiBuilderAssisted,
		settingsChanged,
		source = 'ui',
	}: RelayEventMap['workflow-saved']) {
		const isCloudDeployment = this.globalConfig.deployment.type === 'cloud';

		const { nodeGraph } = TelemetryHelpers.generateNodesGraph(workflow, this.nodeTypes, {
			isCloudDeployment,
		});

		let userRole: 'owner' | 'sharee' | 'member' | undefined = undefined;
		const role = await this.sharedWorkflowRepository.findSharingRole(user.id, workflow.id);
		if (role) {
			userRole = role === 'workflow:owner' ? 'owner' : 'sharee';
		} else {
			const workflowOwner = await this.sharedWorkflowRepository.getWorkflowOwningProject(
				workflow.id,
			);

			if (workflowOwner) {
				const projectRole = await this.projectRelationRepository.findProjectRole({
					userId: user.id,
					projectId: workflowOwner.id,
				});

				if (projectRole && projectRole?.slug !== PROJECT_OWNER_ROLE_SLUG) {
					userRole = 'member';
				}
			}
		}

		const notesCount = Object.keys(nodeGraph.notes).length;
		const overlappingCount = Object.values(nodeGraph.notes).filter(
			(note) => note.overlapping,
		).length;

		let workflowEditedNoPos = false;
		let credentialEdited = false;
		if (previousWorkflow) {
			workflowEditedNoPos = hasNonPositionalChanges(
				previousWorkflow.nodes,
				workflow.nodes,
				previousWorkflow.connections,
				workflow.connections,
			);
			credentialEdited = hasCredentialChanges(previousWorkflow.nodes, workflow.nodes);
		}

		let credentialResolverId: JsonValue | undefined = undefined;

		if (settingsChanged?.credentialResolverId) {
			// Emit the effective resolver id: the override if set, otherwise the system
			// resolver (so cleared overrides report the implicit fallback rather than null).
			credentialResolverId =
				settingsChanged.credentialResolverId.to ??
				this.dynamicCredentialsProxy.getSystemResolverId() ??
				undefined;
		}

		let redactionPolicy: JsonValue | undefined = undefined;

		if (settingsChanged?.redactionPolicy) {
			redactionPolicy = settingsChanged.redactionPolicy.to;
		}

		const identityExtractorChanged = this.detectIdentityExtractorChanges(
			previousWorkflow,
			workflow,
		);

		const { privateCredentialsCount, privateCredentialTypes } =
			await this.getPrivateCredentialUsage(workflow);

		this.telemetry.track('User saved workflow', {
			user_id: user.id,
			workflow_id: workflow.id,
			node_graph_string: limitNodeGraphStringSize(JSON.stringify(nodeGraph)),
			notes_count_overlapping: overlappingCount,
			notes_count_non_overlapping: notesCount - overlappingCount,
			version_cli: N8N_VERSION,
			num_tags: workflow.tags?.length ?? 0,
			...toPublicApiProperties(publicApi),
			sharing_role: userRole,
			meta: JSON.stringify(workflow.meta),
			workflow_edited_no_pos: workflowEditedNoPos,
			credential_edited: credentialEdited,
			ai_builder_assisted: aiBuilderAssisted ?? false,
			credential_resolver_id: credentialResolverId,
			identity_extractor_changed: identityExtractorChanged,
			redaction_policy: redactionPolicy,
			private_credentials_count: privateCredentialsCount,
			private_credential_types: privateCredentialTypes,
			otel_workflow_custom_tags_count: countWorkflowCustomTelemetryTags(workflow),
			otel_nodes_with_custom_tags_count: countNodesWithCustomTelemetryTags(workflow.nodes),
			otel_node_custom_tags_count: countNodeCustomTelemetryTags(workflow.nodes),
			...toTimeSavedProperties(summarizeTimeSaved(workflow)),
			source,
		});
	}

	// eslint-disable-next-line complexity
	private async workflowPostExecute({
		workflow,
		runData,
		userId,
		source,
		telemetryMetadata,
	}: RelayEventMap['workflow-post-execute']) {
		if (!workflow.id) {
			return;
		}

		const executionTelemetryProperties = getExecutionTelemetryProperties(source, telemetryMetadata);

		// Aggregate per-node private-credential usage. `attemptedDynamicCredentials` is a
		// superset of `usedDynamicCredentials`: it also counts nodes where resolution failed
		// (e.g. the running user had not connected the credential), giving a resolution funnel.
		let privateCredentialsAttemptedCount = 0;
		let privateCredentialsResolvedCount = 0;
		for (const taskDataList of Object.values(runData?.data?.resultData?.runData ?? {})) {
			if (taskDataList.some((taskData) => taskData.attemptedDynamicCredentials)) {
				privateCredentialsAttemptedCount++;
			}
			if (taskDataList.some((taskData) => taskData.usedDynamicCredentials)) {
				privateCredentialsResolvedCount++;
			}
		}

		const telemetryProperties: IExecutionTrackProperties = {
			workflow_id: workflow.id,
			is_manual: false,
			version_cli: N8N_VERSION,
			success: false,
			...executionTelemetryProperties,
			used_end_user_credentials: privateCredentialsAttemptedCount > 0,
			end_user_credentials_attempted_count: privateCredentialsAttemptedCount,
			end_user_credentials_resolved_count: privateCredentialsResolvedCount,
		};

		if (privateCredentialsAttemptedCount > 0) {
			const resolverId = this.dynamicCredentialsProxy.getEffectiveResolverId(workflow.settings);
			if (resolverId) {
				telemetryProperties.credential_resolver_id = resolverId;
			}
		}

		if (userId) {
			telemetryProperties.user_id = userId;
		}

		// Recorded when the execution was created, see `getExecutionOrigin`.
		const caller = telemetryMetadata?.origin?.caller;
		if (caller) {
			telemetryProperties.execution_caller = caller;
		}

		const triggerNodeType = runData?.data.startData?.triggerNodeType;
		if (triggerNodeType) {
			telemetryProperties.trigger_node_type = triggerNodeType;
		}

		if (runData?.data.resultData.error?.message?.includes('canceled')) {
			runData.status = 'canceled';
		}

		// oxlint-disable-next-line typescript/no-deprecated
		telemetryProperties.success = !!runData?.finished;

		// const executionStatus: ExecutionStatus = runData?.status ?? 'unknown';
		const executionStatus: ExecutionStatus = runData
			? determineFinalExecutionStatus(runData)
			: 'unknown';

		if (runData !== undefined) {
			telemetryProperties.execution_mode = runData.mode;
			telemetryProperties.is_manual = runData.mode === 'manual';
			telemetryProperties.crashed = executionStatus === 'crashed';

			let nodeGraphResult: INodesGraphResult | null = null;

			if (!telemetryProperties.success && runData?.data.resultData.error) {
				if (TelemetryHelpers.userInInstanceRanOutOfFreeAiCredits(runData)) {
					this.telemetry.track('User ran out of free AI credits');
				}

				// Under an active redaction policy the message can carry node output.
				telemetryProperties.error_message = isExecutionOutputRedacted(
					runData.data,
					workflow.settings,
					runData.mode,
				)
					? ERROR_MESSAGE_REDACTED_MESSAGE
					: runData.data.resultData.error.message;
				let errorNodeName =
					'node' in runData?.data.resultData.error
						? runData?.data.resultData.error.node?.name
						: undefined;
				telemetryProperties.error_node_type =
					'node' in runData?.data.resultData.error
						? runData?.data.resultData.error.node?.type
						: undefined;

				if (runData.data.resultData.lastNodeExecuted) {
					const lastNode = TelemetryHelpers.getNodeTypeForName(
						workflow,
						runData.data.resultData.lastNodeExecuted,
					);

					if (lastNode !== undefined) {
						telemetryProperties.error_node_type = lastNode.type;
						errorNodeName = lastNode.name;
					}
				}

				if (telemetryProperties.is_manual) {
					nodeGraphResult = TelemetryHelpers.generateNodesGraph(workflow, this.nodeTypes, {
						runData: runData.data.resultData?.runData,
					});
					telemetryProperties.node_graph = nodeGraphResult.nodeGraph;
					telemetryProperties.node_graph_string = limitNodeGraphStringSize(
						JSON.stringify(nodeGraphResult.nodeGraph),
					);

					if (errorNodeName) {
						telemetryProperties.error_node_id = nodeGraphResult.nameIndices[errorNodeName];
					}
				}
			}

			if (telemetryProperties.is_manual) {
				if (!nodeGraphResult) {
					nodeGraphResult = TelemetryHelpers.generateNodesGraph(workflow, this.nodeTypes, {
						runData: runData.data.resultData?.runData,
					});
				}

				let userRole: 'owner' | 'sharee' | undefined = undefined;
				if (userId) {
					const role = await this.sharedWorkflowRepository.findSharingRole(userId, workflow.id);
					if (role) {
						userRole = role === 'workflow:owner' ? 'owner' : 'sharee';
					}
				}

				const manualExecEventProperties: ITelemetryTrackProperties = {
					user_id: userId,
					workflow_id: workflow.id,
					status: executionStatus,
					executionStatus: runData?.status ?? 'unknown',
					error_message: telemetryProperties.error_message,
					error_node_type: telemetryProperties.error_node_type,
					node_graph_string: telemetryProperties.node_graph_string,
					error_node_id: telemetryProperties.error_node_id,
					webhook_domain: null,
					sharing_role: userRole,
					credential_type: null,
					is_managed: false,
					eval_rows_left: null,
					meta: JSON.stringify(workflow.meta),
					used_end_user_credentials: telemetryProperties.used_end_user_credentials,
					end_user_credentials_attempted_count:
						telemetryProperties.end_user_credentials_attempted_count,
					end_user_credentials_resolved_count:
						telemetryProperties.end_user_credentials_resolved_count,
					credential_resolver_id: telemetryProperties.credential_resolver_id,
					...executionTelemetryProperties,
					...TelemetryHelpers.resolveAIMetrics(workflow.nodes, this.nodeTypes),
					...TelemetryHelpers.resolveVectorStoreMetrics(workflow.nodes, this.nodeTypes, runData),
					...TelemetryHelpers.extractLastExecutedNodeStructuredOutputErrorInfo(
						workflow,
						this.nodeTypes,
						runData,
					),
				};

				if (!manualExecEventProperties.node_graph_string) {
					nodeGraphResult = TelemetryHelpers.generateNodesGraph(workflow, this.nodeTypes, {
						runData: runData.data.resultData?.runData,
					});
					manualExecEventProperties.node_graph_string = limitNodeGraphStringSize(
						JSON.stringify(nodeGraphResult.nodeGraph),
					);
				}

				nodeGraphResult?.evaluationTriggerNodeNames?.forEach((name: string) => {
					const rowsLeft =
						runData.data.resultData.runData[name]?.[0]?.data?.main?.[0]?.[0]?.json?._rowsLeft;

					if (typeof rowsLeft === 'number') {
						manualExecEventProperties.eval_rows_left = rowsLeft;
					}
				});

				if (runData.data.startData?.destinationNode) {
					const credentialsData = TelemetryHelpers.extractLastExecutedNodeCredentialData(runData);
					if (credentialsData) {
						manualExecEventProperties.credential_type = credentialsData.credentialType;
						const credential = await this.credentialsRepository.findOneBy({
							id: credentialsData.credentialId,
						});
						if (credential) {
							manualExecEventProperties.is_managed = credential.isManaged;
						}
					}
					const destinationNodeName = runData.data.startData?.destinationNode.nodeName;
					const telemetryPayload: ITelemetryTrackProperties = {
						...manualExecEventProperties,
						node_type: TelemetryHelpers.getNodeTypeForName(workflow, destinationNodeName)?.type,
						node_id: nodeGraphResult.nameIndices[destinationNodeName],
						node_role: TelemetryHelpers.getNodeRole(
							destinationNodeName,
							workflow.connections,
							this.nodeTypes,
							workflow.nodes,
						),
					};

					this.telemetry.track('Manual node exec finished', telemetryPayload);
				} else {
					for (const name of nodeGraphResult.webhookNodeNames) {
						const execJson = runData.data.resultData.runData[name]?.[0]?.data?.main?.[0]?.[0]
							?.json as { headers?: { origin?: string } };
						if (execJson?.headers?.origin && execJson.headers.origin !== '') {
							const { get: pslGet } = await import('psl');
							manualExecEventProperties.webhook_domain = pslGet(
								execJson.headers.origin.replace(/^https?:\/\//, ''),
							);
						}
					}

					this.telemetry.track('Manual workflow exec finished', manualExecEventProperties);
				}
			}
		}

		this.telemetry.trackWorkflowExecution(telemetryProperties);
	}

	// #endregion

	// #region Lifecycle

	private async serverStarted() {
		const cpus = os.cpus();
		const otel = await this.getOtelTelemetryInfo();
		const settingsManagedByEnvVars = this.getSettingsManagedByEnvVarsTelemetryInfo();

		const isS3Selected = this.binaryDataConfig.mode === 's3';
		const isS3Available = this.binaryDataConfig.availableModes.includes('s3');
		// oxlint-disable-next-line typescript/no-deprecated
		const isS3Licensed = this.license.isBinaryDataS3Licensed();
		const authenticationMethod = config.getEnv('userManagement.authenticationMethod');
		const dbVersion = await this.dbConnection.getDbVersion();
		const runtime = detectRuntime(process.env, this.instanceSettings.isDocker);
		const memoryLimit = getMemoryLimit();
		const cpu = getCpuLimit();
		const dbVendor =
			this.globalConfig.database.type === 'postgresdb'
				? detectDbVendor(
						this.globalConfig.database.postgresdb.host,
						await this.dbConnection.getManagedPostgresMarkers(),
					)
				: undefined;
		const redisVendor =
			this.globalConfig.executions.mode === 'queue'
				? detectRedisVendor(
						this.globalConfig.queue.bull.redis.host,
						this.globalConfig.queue.bull.redis.clusterNodes,
					)
				: undefined;

		const engineSetup = Container.get(WorkflowEngineDefaults).getSetup();

		const info = {
			version_cli: N8N_VERSION,
			db_type: this.globalConfig.database.type,
			db_version: dbVersion,
			db_vendor: dbVendor,
			redis_vendor: redisVendor,
			n8n_version_notifications_enabled: this.globalConfig.versionNotifications.enabled,
			n8n_disable_production_main_process:
				this.globalConfig.endpoints.disableProductionWebhooksOnMainProcess,
			system_info: {
				os: {
					type: os.type(),
					version: os.version(),
				},
				memory: os.totalmem() / 1024,
				cpus: {
					count: cpus.length,
					model: cpus[0].model,
					speed: cpus[0].speed,
				},
				is_docker: this.instanceSettings.isDocker,
				memory_limit: memoryLimit === null ? null : memoryLimit / 1024,
				cpu_limit: cpu.limit,
				cpu_limit_source: cpu.source,
				cpu_weight: cpu.weight,
				runtime,
				kubernetes_provider:
					runtime === 'kubernetes' ? detectKubernetesProvider(os.release()) : undefined,
			},
			execution_variables: {
				executions_mode: this.globalConfig.executions.mode,
				executions_timeout: this.globalConfig.executions.timeout,
				executions_timeout_max: this.globalConfig.executions.maxTimeout,
				executions_data_save_on_error: this.globalConfig.executions.saveDataOnError,
				executions_data_save_on_success: this.globalConfig.executions.saveDataOnSuccess,
				executions_data_save_on_progress: this.globalConfig.executions.saveExecutionProgress,
				executions_data_save_manual_executions:
					this.globalConfig.executions.saveDataManualExecutions,
				executions_data_prune: this.globalConfig.executions.pruneData,
				executions_data_max_age: this.globalConfig.executions.pruneDataMaxAge,
			},
			workflow_history: {
				compaction_optimizing_time_window_hours:
					this.globalConfig.workflowHistoryCompaction.optimizingTimeWindowHours,
				compaction_trimming_time_window_days:
					this.globalConfig.workflowHistoryCompaction.trimmingTimeWindowDays,
			},
			n8n_deployment_type: this.globalConfig.deployment.type,
			n8n_deployment_artifact: this.globalConfig.deployment.artifact || undefined,
			n8n_binary_data_mode: this.binaryDataConfig.mode,
			smtp_set_up: this.globalConfig.userManagement.emails.mode === 'smtp',
			ldap_allowed: authenticationMethod === 'ldap',
			saml_enabled: authenticationMethod === 'saml',
			public_api_disabled: this.globalConfig.publicApi.disabled,
			public_api_swagger_ui_disabled: this.globalConfig.publicApi.swaggerUiDisabled,
			license_plan_name: this.license.getPlanName(),
			license_tenant_id: this.globalConfig.license.tenantId,
			binary_data_s3: isS3Available && isS3Selected && isS3Licensed,
			multi_main_setup_enabled: this.globalConfig.multiMainSetup.enabled,
			worker_pools_enabled: this.globalConfig.queue.workerPool.enabled,
			workflow_engine: {
				engine_v2_enabled: engineSetup.engineV2Available,
				new_workflow_engine: engineSetup.newWorkflowEngine,
				engine_v2_mode: engineSetup.engineV2Available
					? Container.get(EngineConfig).mode
					: undefined,
			},
			code_tasks_backend: this.globalConfig.codeExecution.backend,
			instance_ai: {
				// Which model, sandbox and AIA search providers are configured via env vars
				// (booleans/names only, never key values)
				sandbox_enabled: this.globalConfig.instanceAi.sandboxEnabled,
				sandbox_provider: this.globalConfig.instanceAi.sandboxProvider,
				search_brave_set: this.globalConfig.instanceAi.braveSearchApiKey !== '',
				search_searxng_set: this.globalConfig.instanceAi.searxngUrl !== '',
				model_env_set:
					this.globalConfig.instanceAi.modelApiKey !== '' ||
					this.globalConfig.instanceAi.modelUrl !== '',
				model_id: this.globalConfig.instanceAi.model,
			},
			metrics: {
				metrics_enabled: this.globalConfig.endpoints.metrics.enable,
				metrics_category_default: this.globalConfig.endpoints.metrics.includeDefaultMetrics,
				metrics_category_routes: this.globalConfig.endpoints.metrics.includeApiEndpoints,
				metrics_category_cache: this.globalConfig.endpoints.metrics.includeCacheMetrics,
				metrics_category_logs: this.globalConfig.endpoints.metrics.includeMessageEventBusMetrics,
				metrics_category_queue: this.globalConfig.endpoints.metrics.includeQueueMetrics,
				metrics_category_execution_data:
					this.globalConfig.endpoints.metrics.includeExecutionDataMetrics,
				metrics_category_webhooks: this.globalConfig.endpoints.metrics.includeWebhookMetrics,
				metrics_category_forms: this.globalConfig.endpoints.metrics.includeFormMetrics,
				metrics_category_workflow_info:
					this.globalConfig.endpoints.metrics.includeWorkflowInfoMetrics,
			},
		};

		const firstWorkflow = await this.workflowRepository.findOne({
			select: ['createdAt'],
			order: { createdAt: 'ASC' },
			where: {},
		});

		const instanceGroupFacts = await this.getInstanceGroupFacts();

		// Inject instance info on telemetry instance group. PostHog refuses a group
		// update with no real person behind it, so it gets the owner once setup is done.
		this.telemetry.groupIdentify({
			traits: instanceGroupFacts,
			postHog: { userId: await this.getInstanceOwnerId(), traits: instanceGroupFacts },
		});

		this.telemetry.identify(info);
		this.telemetry.track(TELEMETRY_EVENT.INSTANCE.INSTANCE_STARTED, {
			...info,
			earliest_workflow_created: firstWorkflow?.createdAt,
			license_consumer_id: this.getLicenseConsumerId(),
			otel,
			settings_managed_by_env_vars: settingsManagedByEnvVars,
		});
	}

	/**
	 * The license server's consumer ID for this install's license, so the
	 * warehouse can join a license to telemetry. Absent without a license, and
	 * for ephemeral licenses, which all share one placeholder consumer ID.
	 */
	private getLicenseConsumerId(): string | undefined {
		if (this.license.isEphemeral()) return undefined;
		const consumerId = this.license.getConsumerId();
		return consumerId !== 'unknown' ? consumerId : undefined;
	}

	// Instance information available at group level on PostHog & Rudderstack
	private async getInstanceGroupFacts() {
		const versionParts = getSemanticVersioning(N8N_VERSION);
		const authenticationMethod = config.getEnv('userManagement.authenticationMethod');
		const dbVersion = await this.dbConnection.getDbVersion();

		return this.telemetry.sanitizeTelemetryProperties({
			// Main instance settings
			n8n_host: this.globalConfig.host,
			version_cli: N8N_VERSION,
			version_cli_major: versionParts.major,
			version_cli_minor: versionParts.minor,
			version_cli_patch: versionParts.patch,
			release_channel: this.globalConfig.generic.releaseChannel,
			executions_mode: this.globalConfig.executions.mode,
			n8n_deployment_type: this.globalConfig.deployment.type,
			n8n_deployment_artifact: this.globalConfig.deployment.artifact || undefined,
			db_type: this.globalConfig.database.type,
			db_version: dbVersion,

			// Location settings
			timezone: this.globalConfig.generic.timezone,
			default_locale: this.globalConfig.localization.defaultLocale,

			// Feature settings
			personalization_enabled: this.globalConfig.personalization.enabled,
			multi_main_setup_enabled: this.globalConfig.multiMainSetup.enabled,
			// The task runners mode applies only when task runners run Code tasks.
			task_runners_mode:
				this.globalConfig.codeExecution.backend === 'task-runners'
					? this.globalConfig.taskRunners.mode
					: undefined,
			code_tasks_backend: this.globalConfig.codeExecution.backend,
			templates_enabled: this.globalConfig.templates.enabled,
			ai_enabled: this.globalConfig.ai.enabled,

			// Licensing
			license: {
				plan_name: this.license.getPlanName(),
				tenant_id: this.globalConfig.license.tenantId,
				auto_renewal_enabled: this.globalConfig.license.autoRenewalEnabled,
				has_activation_key: !!this.globalConfig.license.activationKey,
				expiry_date: this.license.getExpiryDate()?.toISOString(),
				termination_date: this.license.getTerminationDate()?.toISOString(),
				expiring_in_days: this.license.getExpiringInDays(),
				terminating_in_days: this.license.getTerminatingInDays(),
				features: this.getLicenseFeatures(),
			},

			// Misc instance settings
			smtp_set_up: this.globalConfig.userManagement.emails.mode === 'smtp',
			ldap_allowed: authenticationMethod === 'ldap',
			saml_enabled: authenticationMethod === 'saml',
		});
	}

	/**
	 * Owner of the workflow's personal project, or the instance owner for a team project.
	 * `undefined` when a lookup fails, so the event still goes out, without a user.
	 */
	private async getWorkflowOwnerId(workflowId: string) {
		try {
			const project = await this.ownershipService.getWorkflowProjectCached(workflowId);
			if (project.type === 'personal') {
				const owner = await this.ownershipService.getPersonalProjectOwnerCached(project.id);
				return owner?.id;
			}
			return await this.getInstanceOwnerId();
		} catch {
			return undefined;
		}
	}

	/** Owner user ID once setup is complete, `undefined` while only the placeholder owner row exists. */
	private async getInstanceOwnerId() {
		if (!(await this.ownershipService.hasInstanceOwner())) return undefined;

		return (await this.ownershipService.getInstanceOwner()).id;
	}

	private async getOtelTelemetryInfo() {
		const { OtelConfig } = await import('@/modules/otel/otel.config.js');
		const otelConfig = Container.get(OtelConfig);

		return {
			enabled: otelConfig.enabled,
			include_node_spans: otelConfig.includeNodeSpans,
		};
	}

	private getSettingsManagedByEnvVarsTelemetryInfo() {
		const config = this.globalConfig.instanceSettingsLoader;

		return {
			owner_managed_by_env: config.ownerManagedByEnv,
			sso_managed_by_env: config.ssoManagedByEnv,
			security_policy_managed_by_env: config.securityPolicyManagedByEnv,
			log_streaming_managed_by_env: config.logStreamingManagedByEnv,
			mcp_managed_by_env: config.mcpManagedByEnv,
			community_packages_managed_by_env: config.communityPackagesManagedByEnv,
		};
	}

	private getLicenseFeatures() {
		return {
			// Features
			customRoles: this.licenseState.isCustomRolesLicensed(),
			dynamicCredentials: this.licenseState.isDynamicCredentialsLicensed(),
			personalSpacePolicy: this.licenseState.isPersonalSpacePolicyLicensed(),
			sharing: this.licenseState.isSharingLicensed(),
			logStreaming: this.licenseState.isLogStreamingLicensed(),
			ldap: this.licenseState.isLdapLicensed(),
			saml: this.licenseState.isSamlLicensed(),
			oidc: this.licenseState.isOidcLicensed(),
			mfaEnforcement: this.licenseState.isMFAEnforcementLicensed(),
			apiKeyScopes: this.licenseState.isApiKeyScopesLicensed(),
			aiAssistant: this.licenseState.isAiAssistantLicensed(),
			aiCredits: this.licenseState.isAiCreditsLicensed(),
			advancedExecutionFilters: this.licenseState.isAdvancedExecutionFiltersLicensed(),
			advancedPermissions: this.licenseState.isAdvancedPermissionsLicensed(),
			debugInEditor: this.licenseState.isDebugInEditorLicensed(),
			binaryDataS3: this.licenseState.isBinaryDataS3Licensed(),
			multiMain: this.licenseState.isMultiMainLicensed(),
			variables: this.licenseState.isVariablesLicensed(),
			sourceControl: this.licenseState.isSourceControlLicensed(),
			externalSecrets: this.licenseState.isExternalSecretsLicensed(),
			apiDisabled: this.licenseState.isAPIDisabled(),
			workerView: this.licenseState.isWorkerViewLicensed(),
			projectRoleAdmin: this.licenseState.isProjectRoleAdminLicensed(),
			projectRoleEditor: this.licenseState.isProjectRoleEditorLicensed(),
			projectRoleViewer: this.licenseState.isProjectRoleViewerLicensed(),
			customNpmRegistry: this.licenseState.isCustomNpmRegistryLicensed(),
			folders: this.licenseState.isFoldersLicensed(),
			insightsSummary: this.licenseState.isInsightsSummaryLicensed(),
			insightsDashboard: this.licenseState.isInsightsDashboardLicensed(),
			insightsHourlyData: this.licenseState.isInsightsHourlyDataLicensed(),
			workflowDiffs: this.licenseState.isWorkflowDiffsLicensed(),
			provisioning: this.licenseState.isProvisioningLicensed(),
			workerPools: this.licenseState.isWorkerPoolsLicensed(),

			// Quotas
			maxUsers: this.licenseState.getMaxUsers(),
			maxActiveWorkflows: this.licenseState.getMaxActiveWorkflows(),
			maxVariables: this.licenseState.getMaxVariables(),
			maxAiCredits: this.licenseState.getMaxAiCredits(),
			workflowHistoryPruneQuota: this.licenseState.getWorkflowHistoryPruneQuota(),
			insightsMaxHistory: this.licenseState.getInsightsMaxHistory(),
			insightsRetentionMaxAge: this.licenseState.getInsightsRetentionMaxAge(),
			insightsRetentionPruneInterval: this.licenseState.getInsightsRetentionPruneInterval(),
			maxTeamProjects: this.licenseState.getMaxTeamProjects(),
			maxWorkflowsWithEvaluations: this.licenseState.getMaxWorkflowsWithEvaluations(),
		};
	}

	private sessionStarted({ pushRef }: RelayEventMap['session-started']) {
		this.telemetry.track('Session started', { session_id: pushRef });
	}

	private instanceStopped() {
		this.telemetry.track('User instance stopped');
	}

	private runnerDisconnected({ reason, mode }: RelayEventMap['runner-disconnected']) {
		this.telemetry.track(TELEMETRY_EVENT.PLATFORM.TASK_RUNNER_DISCONNECTED, { reason, mode });
	}

	private async memoryGuardExecutionStopped(
		event: RelayEventMap['memory-guard-execution-stopped'],
	) {
		this.telemetry.track(TELEMETRY_EVENT.PLATFORM.MEMORY_GUARD_STOPPED_EXECUTION, {
			user_id: await this.getWorkflowOwnerId(event.workflowId),
			workflow_id: event.workflowId,
			execution_mode: event.mode,
			reason: event.reason,
			running_node_type: event.runningNodeType,
			largest_data_node_type: event.largestDataNodeType,
			estimated_bytes: event.estimatedBytes,
			memory_used_bytes: event.memoryUsedBytes,
			memory_limit_bytes: event.memoryLimitBytes,
			freed_memory: event.freedMemory,
			workflow_deactivation_started: event.workflowDeactivationStarted,
		});
		// An OOM kill can follow a stop within the flush interval, so send the event now.
		void this.telemetry.flushQueue();
	}

	private async instanceOwnerSetup({ userId }: RelayEventMap['instance-owner-setup']) {
		// Attach owner to instance group on telemetry. PostHog also gets the instance
		// facts now: the startup update skipped them while no owner existed.
		this.telemetry.groupIdentify({
			userId,
			postHog: { userId, traits: await this.getInstanceGroupFacts() },
		});

		this.telemetry.track('Owner finished instance setup', { user_id: userId });
	}

	private firstProductionWorkflowSucceeded({
		projectId,
		workflowId,
		userId,
	}: RelayEventMap['first-production-workflow-succeeded']) {
		this.telemetry.track('Workflow first prod success', {
			project_id: projectId,
			workflow_id: workflowId,
			user_id: userId ?? undefined,
		});
	}

	private instanceFirstProductionWorkflowFailed({
		projectId,
		workflowId,
		userId,
	}: RelayEventMap['instance-first-production-workflow-failed']) {
		this.telemetry.track('Instance first prod failure', {
			project_id: projectId,
			workflow_id: workflowId,
			user_id: userId,
		});
	}

	private firstWorkflowDataLoaded({
		userId,
		workflowId,
		nodeType,
		nodeId,
		credentialType,
		credentialId,
	}: RelayEventMap['first-workflow-data-loaded']) {
		this.telemetry.track('Workflow first data fetched', {
			user_id: userId,
			workflow_id: workflowId,
			node_type: nodeType,
			node_id: nodeId,
			credential_type: credentialType,
			credential_id: credentialId,
		});
	}

	// #endregion

	// #region User

	private userChangedRole({
		userId,
		targetUserId,
		targetUserNewRole,
		publicApi,
	}: RelayEventMap['user-changed-role']) {
		this.telemetry.identify(
			{
				user_role: targetUserNewRole,
			},
			targetUserId,
		);

		this.telemetry.track('User changed role', {
			user_id: userId,
			target_user_id: targetUserId,
			target_user_new_role: targetUserNewRole,
			...toPublicApiProperties(publicApi),
		});
	}

	private userRetrievedUser({ userId, publicApi }: RelayEventMap['user-retrieved-user']) {
		this.telemetry.track('User retrieved user', {
			user_id: userId,
			...toPublicApiProperties(publicApi),
		});
	}

	private userRetrievedAllUsers({ userId, publicApi }: RelayEventMap['user-retrieved-all-users']) {
		this.telemetry.track('User retrieved all users', {
			user_id: userId,
			...toPublicApiProperties(publicApi),
		});
	}

	private userRetrievedExecution({ userId, publicApi }: RelayEventMap['user-retrieved-execution']) {
		this.telemetry.track('User retrieved execution', {
			user_id: userId,
			...toPublicApiProperties(publicApi),
		});
	}

	private userRetrievedAllExecutions({
		userId,
		publicApi,
	}: RelayEventMap['user-retrieved-all-executions']) {
		this.telemetry.track('User retrieved all executions', {
			user_id: userId,
			...toPublicApiProperties(publicApi),
		});
	}

	private userRetrievedWorkflow({ userId, publicApi }: RelayEventMap['user-retrieved-workflow']) {
		this.telemetry.track('User retrieved workflow', {
			user_id: userId,
			...toPublicApiProperties(publicApi),
		});
	}

	private userRetrievedWorkflowVersion({
		userId,
		publicApi,
	}: RelayEventMap['user-retrieved-workflow-version']) {
		this.telemetry.track('User retrieved workflow version', {
			user_id: userId,
			...toPublicApiProperties(publicApi),
		});
	}

	private userRetrievedAllWorkflows({
		userId,
		publicApi,
	}: RelayEventMap['user-retrieved-all-workflows']) {
		this.telemetry.track('User retrieved all workflows', {
			user_id: userId,
			...toPublicApiProperties(publicApi),
		});
	}

	private userUpdated({ user, fieldsChanged, source }: RelayEventMap['user-updated']) {
		this.telemetry.identify(
			{
				user_role: user?.role?.slug,
				...(this.globalConfig.deployment.type === 'cloud' && { user_email: user.email }),
			},
			user.id,
		);

		this.telemetry.track('User changed personal settings', {
			user_id: user.id,
			fields_changed: fieldsChanged,
			// A system change, for example by SCIM, names the system.
			...(source && { source }),
		});
	}

	private userDeleted({
		user,
		source,
		publicApi,
		targetUserOldStatus,
		migrationStrategy,
		targetUserId,
		targetUserKind,
		migrationUserId,
	}: RelayEventMap['user-deleted']) {
		// Telemetry of service accounts has its own ticket.
		if (targetUserKind === 'service') return;
		this.telemetry.track('User deleted user', {
			// A system deletion, for example by SCIM, has no acting user.
			// RudderStack then gets the event under the instance id, PostHog
			// drops it, and `source` names the system.
			user_id: user?.id,
			...(source && { source }),
			...toPublicApiProperties(publicApi),
			target_user_old_status: targetUserOldStatus,
			migration_strategy: migrationStrategy,
			target_user_id: targetUserId,
			migration_user_id: migrationUserId,
		});

		this.telemetry.identify(
			{
				deleted: true,
			},
			targetUserId,
		);
	}

	private userInvited({
		user,
		targetUserId,
		publicApi,
		emailSent,
		inviteeRole,
	}: RelayEventMap['user-invited']) {
		this.telemetry.track('User invited new user', {
			user_id: user.id,
			target_user_id: targetUserId,
			...toPublicApiProperties(publicApi),
			email_sent: emailSent,
			invitee_role: inviteeRole,
		});
	}

	private userSignedUp({
		user,
		userType,
		wasDisabledLdapUser,
		source,
	}: RelayEventMap['user-signed-up']) {
		const payload = {
			user_id: user.id,
			user_type: userType,
			was_disabled_ldap_user: wasDisabledLdapUser,
			...(this.globalConfig.deployment.type === 'cloud' && {
				user_email: user.email,
				user_role: user?.role?.slug,
			}),
		};

		this.telemetry.identify(payload, user.id);

		// Attach new instance user to instance group on telemetry
		this.telemetry.groupIdentify({
			userId: user.id,
		});

		// The source is not a user trait, so only the event carries it.
		this.telemetry.track('User signed up', { ...payload, ...(source && { source }) });
	}

	private userMfaEnabled({ user }: RelayEventMap['user-mfa-enabled']) {
		this.telemetry.track(TELEMETRY_EVENT.AUTH.USER_ENABLED_MFA, { user_id: user.id });
	}

	private userMfaDisabled({ user }: RelayEventMap['user-mfa-disabled']) {
		this.telemetry.track(TELEMETRY_EVENT.AUTH.USER_DISABLED_MFA, { user_id: user.id });
	}

	private userLoggedOut({ user }: RelayEventMap['user-logged-out']) {
		this.telemetry.track(TELEMETRY_EVENT.AUTH.USER_LOGGED_OUT, { user_id: user.id });
	}

	private userLoggedIn({
		user,
		authenticationMethod,
		usedMfa,
		ssoLoginPath,
	}: RelayEventMap['user-logged-in']) {
		// The embedded editor signs in through token exchange and reports its own events.
		if (authenticationMethod === 'token-exchange') return;
		this.telemetry.track(TELEMETRY_EVENT.AUTH.USER_LOGGED_IN, {
			user_id: user.id,
			authentication_method: authenticationMethod,
			used_mfa: usedMfa ?? false,
			...(ssoLoginPath && { sso_login_path: ssoLoginPath }),
		});
	}

	// The email that was tried is not reported: a failed attempt may name an account that does not exist.
	private userLoginFailed({
		authenticationMethod,
		reasonCode,
	}: RelayEventMap['user-login-failed']) {
		if (authenticationMethod === 'token-exchange') return;
		this.telemetry.track(TELEMETRY_EVENT.AUTH.USER_LOGIN_FAILED, {
			authentication_method: authenticationMethod,
			reason: reasonCode,
		});
	}

	private tokenExchangeSucceeded({
		userId,
		jitProvisioned,
		identityLinked,
	}: RelayEventMap['token-exchange-succeeded']) {
		this.telemetry.track(TELEMETRY_EVENT.TOKEN_EXCHANGE.TOKEN_EXCHANGE_SUCCEEDED, {
			user_id: userId,
			jit_provisioned: jitProvisioned,
			identity_linked: identityLinked,
		});
	}

	private tokenExchangeFailed({ failureReason }: RelayEventMap['token-exchange-failed']) {
		this.telemetry.track(TELEMETRY_EVENT.TOKEN_EXCHANGE.TOKEN_EXCHANGE_FAILED, {
			reason: failureReason,
		});
	}

	private embedLogin({ userId, jitProvisioned, identityLinked }: RelayEventMap['embed-login']) {
		this.telemetry.track(TELEMETRY_EVENT.TOKEN_EXCHANGE.EMBED_LOGIN_SUCCEEDED, {
			user_id: userId,
			jit_provisioned: jitProvisioned,
			identity_linked: identityLinked,
		});
	}

	private embedLoginFailed({ failureReason }: RelayEventMap['embed-login-failed']) {
		this.telemetry.track(TELEMETRY_EVENT.TOKEN_EXCHANGE.EMBED_LOGIN_FAILED, {
			reason: failureReason,
		});
	}

	private userSubmittedPersonalizationSurvey({
		userId,
		answers,
	}: RelayEventMap['user-submitted-personalization-survey']) {
		const personalizationSurveyData = { user_id: userId } as Record<string, string | string[]>;

		for (const [camelCaseKey, value] of Object.entries(answers)) {
			if (value) {
				personalizationSurveyData[snakeCase(camelCaseKey)] = value;
			}
		}

		this.telemetry.track('User responded to personalization questions', personalizationSurveyData);
	}

	// #endregion

	// #region Email

	private emailFailed({ user, messageType, publicApi }: RelayEventMap['email-failed']) {
		this.telemetry.track('Instance failed to send transactional email to user', {
			user_id: user.id,
			message_type: messageType,
			...toPublicApiProperties(publicApi),
		});
	}

	private userTransactionalEmailSent({
		userId,
		messageType,
		publicApi,
	}: RelayEventMap['user-transactional-email-sent']) {
		this.telemetry.track('User sent transactional email', {
			user_id: userId,
			message_type: messageType,
			...toPublicApiProperties(publicApi),
		});
	}

	/**
	 * Detects if identity extractor (context establishment hook) parameters changed
	 * between previous and current workflow versions.
	 */
	private detectIdentityExtractorChanges(
		previousWorkflow: IWorkflowDb | undefined,
		currentWorkflow: IWorkflowDb,
	): boolean {
		if (!previousWorkflow) {
			// New workflow - check if any nodes have identity extractors
			return this.hasIdentityExtractors(currentWorkflow.nodes);
		}

		// Create a map of nodes by name for efficient lookup
		const previousNodesMap = new Map<string, INode>();
		for (const node of previousWorkflow.nodes) {
			previousNodesMap.set(node.name, node);
		}

		// Check each node in current workflow
		for (const currentNode of currentWorkflow.nodes) {
			const previousNode = previousNodesMap.get(currentNode.name);

			if (!previousNode) {
				// New node - check if it has identity extractors
				if (this.hasIdentityExtractors([currentNode])) {
					return true;
				}
				continue;
			}

			// Compare identity extractor parameters
			const currentHooks = this.extractIdentityExtractorHooks(currentNode);
			const previousHooks = this.extractIdentityExtractorHooks(previousNode);

			if (JSON.stringify(currentHooks) !== JSON.stringify(previousHooks)) {
				return true;
			}
		}

		// Check if any nodes were removed that had identity extractors
		const currentNodesMap = new Map<string, INode>();
		for (const node of currentWorkflow.nodes) {
			currentNodesMap.set(node.name, node);
		}

		for (const previousNode of previousWorkflow.nodes) {
			if (!currentNodesMap.has(previousNode.name)) {
				// Node was removed - check if it had identity extractors
				if (this.hasIdentityExtractors([previousNode])) {
					return true;
				}
			}
		}

		return false;
	}

	/**
	 * Checks if any nodes have identity extractors configured.
	 */
	private hasIdentityExtractors(nodes: INode[]): boolean {
		for (const node of nodes) {
			const hooks = this.extractIdentityExtractorHooks(node);
			if (hooks.length > 0) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Extracts identity extractor hook configurations from a node's parameters.
	 * Returns the full hook objects including all parameters (hookName, isAllowedToFail, etc.)
	 * to enable detection of any configuration changes.
	 */
	private extractIdentityExtractorHooks(
		node: INode,
	): Array<{ hookName: string; isAllowedToFail?: boolean; [key: string]: unknown }> {
		const hookParamsResult = toExecutionContextEstablishmentHookParameter(node.parameters);
		if (!hookParamsResult || hookParamsResult.error || !hookParamsResult.data) {
			return [];
		}

		return hookParamsResult.data.contextEstablishmentHooks?.hooks ?? [];
	}

	// #endregion

	// #region Click

	private userInviteEmailClick({ invitee }: RelayEventMap['user-invite-email-click']) {
		this.telemetry.track('User clicked invite link from email', {
			user_id: invitee.id,
		});
	}

	private userPasswordResetEmailClick({ user }: RelayEventMap['user-password-reset-email-click']) {
		this.telemetry.track('User clicked password reset link from email', {
			user_id: user.id,
		});
	}

	private userPasswordResetRequestClick({
		user,
	}: RelayEventMap['user-password-reset-request-click']) {
		this.telemetry.track('User requested password reset while logged out', {
			user_id: user.id,
		});
	}

	// #endregion
	// #region workflow history compaction
	private migrationReportViewed({
		user,
		targetVersion,
		refreshed,
		report,
	}: RelayEventMap['migration-report-viewed']) {
		this.telemetry.track(TELEMETRY_EVENT.MIGRATION_REPORT.USER_VIEWED_MIGRATION_REPORT, {
			user_id: user.id,
			target_version: targetVersion,
			refreshed,
			total_workflows: report.totalWorkflows,
			affected_workflows: report.totalAffectedWorkflows,
			// The overview lists only the instance rules that fired.
			affected_instance_rules: report.report.instanceResults.length,
			rules: report.report.workflowResults.map((rule) => ({
				rule_id: rule.ruleId,
				impact: rule.ruleImpact,
				affected_workflows: rule.nbAffectedWorkflows,
			})),
			synced_at: report.report.generatedAt
				? new Date(report.report.generatedAt).toISOString()
				: undefined,
		});
	}

	private historyCompacted({
		workflowsProcessed,
		totalVersionsSeen,
		totalVersionsDeleted,
		compactionStartTime,
		windowEndIso,
		windowStartIso,
		durationMs,
		errorCount,
	}: RelayEventMap['history-compacted']) {
		this.telemetry.track('Instance compacted workflow history', {
			workflows_processed: workflowsProcessed,
			total_versions_seen: totalVersionsSeen,
			total_versions_deleted: totalVersionsDeleted,
			window_start_iso: new Date(windowStartIso),
			window_end_iso: new Date(windowEndIso),
			error_count: errorCount,
			compaction_start_time_iso: compactionStartTime,
			compaction_duration_ms: durationMs,
			compaction_batch_delay_ms: this.globalConfig.workflowHistoryCompaction.batchDelayMs,
			compaction_batch_size: this.globalConfig.workflowHistoryCompaction.batchSize,
			compaction_trimming_optimizing_time_window_hours:
				this.globalConfig.workflowHistoryCompaction.optimizingTimeWindowHours,
			compaction_trimming_time_window_days:
				this.globalConfig.workflowHistoryCompaction.trimmingTimeWindowDays,
		});
	}
	// #endregion

	// #region Instance Policies

	private instancePoliciesUpdated({
		user,
		settingName,
		value,
	}: RelayEventMap['instance-policies-updated']) {
		this.telemetry.track('User updated instance policies', {
			user_id: user.id,
			[settingName]: value,
		});
	}

	private executionDataRevealed({
		user,
		executionId,
		workflowId,
		redactionPolicy,
	}: RelayEventMap['execution-data-revealed']) {
		this.telemetry.track('User confirmed reveal data', {
			user_id: user.id,
			execution_id: executionId,
			workflow_id: workflowId,
			redaction_policy: redactionPolicy,
		});
	}

	// #endregion

	// #region Workflow Reviews

	private projectWorkflowReviewRequirementUpdated(
		{
			user,
			projectId,
			requiredByProject,
			requiredByInstance,
		}: RelayEventMap['project-workflow-review-settings-updated'],
		changedSetting: 'required_by_project' | 'required_by_instance',
	) {
		this.telemetry.track(
			TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_UPDATED_PROJECT_WORKFLOW_REVIEW_REQUIREMENT,
			{
				user_id: user.id,
				user_role: user.role?.slug,
				project_id: projectId,
				changed_setting: changedSetting,
				required_by_project: requiredByProject,
				required_by_instance: requiredByInstance,
			},
		);
	}

	private workflowReviewRequested({
		user,
		workflowReviewRequestId,
		projectId,
		workflowId,
		workflowVersionId,
		reviewerCount,
	}: RelayEventMap['workflow-review-requested']) {
		this.telemetry.track(TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_REQUESTED_WORKFLOW_REVIEW, {
			user_id: user.id,
			workflow_review_request_id: workflowReviewRequestId,
			project_id: projectId,
			workflow_id: workflowId,
			workflow_version_id: workflowVersionId,
			reviewer_count: reviewerCount,
		});
	}

	private workflowReviewVersionUpdated({
		user,
		workflowReviewRequestId,
		workflowId,
		workflowVersionId,
	}: RelayEventMap['workflow-review-version-updated']) {
		this.telemetry.track(
			TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_UPDATED_WORKFLOW_VERSION_UNDER_REVIEW,
			{
				user_id: user.id,
				workflow_review_request_id: workflowReviewRequestId,
				workflow_id: workflowId,
				workflow_version_id: workflowVersionId,
			},
		);
	}

	private workflowReviewDecided({
		user,
		workflowReviewRequestId,
		workflowId,
		workflowVersionId,
		decision,
		decidedVia,
		reviewCreatedAt,
	}: RelayEventMap['workflow-review-decided']) {
		this.telemetry.track(TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_DECIDED_WORKFLOW_REVIEW, {
			user_id: user.id,
			workflow_review_request_id: workflowReviewRequestId,
			workflow_id: workflowId,
			workflow_version_id: workflowVersionId,
			decision,
			decided_via: decidedVia,
			review_created_at: reviewCreatedAt.toISOString(),
		});
	}

	private workflowReviewClosed({
		workflowReviewRequestId,
		cause,
	}: RelayEventMap['workflow-review-closed']) {
		this.telemetry.track(TELEMETRY_EVENT.WORKFLOW_REVIEWS.WORKFLOW_REVIEW_CLOSED, {
			workflow_review_request_id: workflowReviewRequestId,
			cause_trigger: cause.trigger,
			cause_actor_kind: cause.actorKind,
		});
	}

	private workflowReviewClosedByUser({
		user,
		workflowReviewRequestId,
		workflowId,
		workflowVersionId,
	}: RelayEventMap['workflow-review-closed-by-user']) {
		this.telemetry.track(TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_CLOSED_WORKFLOW_REVIEW, {
			user_id: user.id,
			workflow_review_request_id: workflowReviewRequestId,
			workflow_id: workflowId,
			workflow_version_id: workflowVersionId,
		});
	}

	private workflowReviewCommentCreated({
		user,
		workflowReviewRequestId,
	}: RelayEventMap['workflow-review-comment-created']) {
		this.telemetry.track(TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_COMMENTED_ON_WORKFLOW_REVIEW, {
			user_id: user.id,
			workflow_review_request_id: workflowReviewRequestId,
		});
	}

	// #endregion

	// #region Promotions

	private promotionProviderCreated({
		user,
		providerId,
		providerType,
		authType,
		outcome,
		failureKind,
		durationMs,
	}: RelayEventMap['promotion-provider-created']) {
		this.telemetry.track(TELEMETRY_EVENT.PROMOTIONS.USER_CREATED_PROMOTION_PROVIDER, {
			user_id: user.id,
			provider_id: providerId,
			provider_type: providerType,
			auth_type: authType,
			outcome,
			failure_kind: failureKind,
			duration_ms: durationMs,
		});
	}

	private promotionEnvironmentCreated({
		user,
		environmentId,
		providerType,
		direction,
		environmentScope,
		createBranchOnPromotion,
	}: RelayEventMap['promotion-environment-created']) {
		this.telemetry.track(TELEMETRY_EVENT.PROMOTIONS.USER_CREATED_PROMOTION_ENVIRONMENT, {
			user_id: user.id,
			environment_id: environmentId,
			provider_type: providerType,
			direction,
			environment_scope: environmentScope,
			create_branch_on_promotion: createBranchOnPromotion,
		});
	}

	private promotionProviderUpdated({
		user,
		providerId,
		providerType,
		changedFields,
		outcome,
		failureKind,
		durationMs,
	}: RelayEventMap['promotion-provider-updated']) {
		this.telemetry.track(TELEMETRY_EVENT.PROMOTIONS.USER_UPDATED_PROMOTION_PROVIDER, {
			user_id: user.id,
			provider_id: providerId,
			provider_type: providerType,
			changed_fields: changedFields,
			outcome,
			failure_kind: failureKind,
			duration_ms: durationMs,
		});
	}

	private promotionProviderDeleted({
		user,
		providerId,
		providerType,
	}: RelayEventMap['promotion-provider-deleted']) {
		this.telemetry.track(TELEMETRY_EVENT.PROMOTIONS.USER_DELETED_PROMOTION_PROVIDER, {
			user_id: user.id,
			provider_id: providerId,
			provider_type: providerType,
		});
	}

	private promotionEnvironmentUpdated({
		user,
		environmentId,
		direction,
		changedFields,
	}: RelayEventMap['promotion-environment-updated']) {
		this.telemetry.track(TELEMETRY_EVENT.PROMOTIONS.USER_UPDATED_PROMOTION_ENVIRONMENT, {
			user_id: user.id,
			environment_id: environmentId,
			direction,
			changed_fields: changedFields,
		});
	}

	private promotionEnvironmentDeleted({
		user,
		environmentId,
		direction,
		environmentScope,
	}: RelayEventMap['promotion-environment-deleted']) {
		this.telemetry.track(TELEMETRY_EVENT.PROMOTIONS.USER_DELETED_PROMOTION_ENVIRONMENT, {
			user_id: user.id,
			environment_id: environmentId,
			direction,
			environment_scope: environmentScope,
		});
	}

	private promotionEnvironmentConnected({
		user,
		environmentId,
		direction,
		outcome,
		failureKind,
		durationMs,
	}: RelayEventMap['promotion-environment-connected']) {
		this.telemetry.track(TELEMETRY_EVENT.PROMOTIONS.USER_CONNECTED_PROMOTION_ENVIRONMENT, {
			user_id: user.id,
			environment_id: environmentId,
			direction,
			outcome,
			failure_kind: failureKind,
			duration_ms: durationMs,
		});
	}

	private promotionPromoted({
		user,
		environmentId,
		scope,
		projectId,
		outcome,
		failureKind,
		durationMs,
		counts,
		selectedWorkflowCount,
		selectedFolderCount,
		openedReview,
		confirmedMissingDependencyCount,
	}: RelayEventMap['promotion-promoted']) {
		this.telemetry.track(TELEMETRY_EVENT.PROMOTIONS.USER_PROMOTED_CHANGES, {
			user_id: user.id,
			environment_id: environmentId,
			scope,
			project_id: projectId,
			outcome,
			failure_kind: failureKind,
			duration_ms: durationMs,
			workflow_count: counts?.workflows,
			folder_count: counts?.folders,
			credential_count: counts?.credentials,
			data_table_count: counts?.dataTables,
			variable_count: counts?.variables,
			tag_count: counts?.tags,
			selected_workflow_count: selectedWorkflowCount,
			selected_folder_count: selectedFolderCount,
			opened_review: openedReview,
			confirmed_missing_dependency_count: confirmedMissingDependencyCount,
		});
	}

	private promotionApplied({
		user,
		environmentId,
		scope,
		projectId,
		outcome,
		failureKind,
		durationMs,
		workflowsChanged,
		workflowsFailedToPublish,
		foldersChanged,
		projectsChanged,
		confirmedMissingDependencyCount,
	}: RelayEventMap['promotion-applied']) {
		this.telemetry.track(TELEMETRY_EVENT.PROMOTIONS.USER_APPLIED_PROMOTION_CHANGES, {
			user_id: user.id,
			environment_id: environmentId,
			scope,
			project_id: projectId,
			outcome,
			failure_kind: failureKind,
			duration_ms: durationMs,
			workflows_changed: workflowsChanged,
			workflows_failed_to_publish: workflowsFailedToPublish,
			folders_changed: foldersChanged,
			projects_changed: projectsChanged,
			confirmed_missing_dependency_count: confirmedMissingDependencyCount,
		});
	}

	private promotionMergeRequestOpened({
		user,
		environmentId,
		reviewType,
		hasConflicts,
	}: RelayEventMap['promotion-merge-request-opened']) {
		this.telemetry.track(TELEMETRY_EVENT.PROMOTIONS.USER_OPENED_PROMOTION_MERGE_REQUEST, {
			user_id: user.id,
			environment_id: environmentId,
			review_type: reviewType,
			has_conflicts: hasConflicts,
		});
	}

	private promotionReviewApproved({
		user,
		reviewId,
		environmentId,
		reviewType,
		reviewAgeMs,
		outcome,
		failureKind,
		durationMs,
	}: RelayEventMap['promotion-review-approved']) {
		this.telemetry.track(TELEMETRY_EVENT.PROMOTIONS.USER_APPROVED_PROMOTION_REVIEW, {
			user_id: user.id,
			promotion_review_id: reviewId,
			environment_id: environmentId,
			review_type: reviewType,
			review_age_ms: reviewAgeMs,
			outcome,
			failure_kind: failureKind,
			duration_ms: durationMs,
		});
	}

	private promotionReviewClosed({
		user,
		reviewId,
		environmentId,
		reviewType,
		reviewAgeMs,
		hostStatus,
		outcome,
		failureKind,
		durationMs,
	}: RelayEventMap['promotion-review-closed']) {
		this.telemetry.track(TELEMETRY_EVENT.PROMOTIONS.USER_CLOSED_PROMOTION_REVIEW, {
			user_id: user.id,
			promotion_review_id: reviewId,
			environment_id: environmentId,
			review_type: reviewType,
			review_age_ms: reviewAgeMs,
			host_status: hostStatus,
			outcome,
			failure_kind: failureKind,
			duration_ms: durationMs,
		});
	}

	// #endregion

	// #region Custom Roles

	private customRoleCreated({
		userId,
		roleSlug,
		scopes,
		source,
	}: RelayEventMap['custom-role-created']) {
		this.telemetry.track('User created custom role', {
			user_id: userId,
			role_slug: roleSlug,
			scopes,
			source,
		});
	}

	private customRoleUpdated({ userId, roleSlug, scopes }: RelayEventMap['custom-role-updated']) {
		this.telemetry.track('User updated custom role', {
			user_id: userId,
			role_slug: roleSlug,
			scopes,
		});
	}

	private customRoleDeleted({ userId, roleSlug }: RelayEventMap['custom-role-deleted']) {
		this.telemetry.track('User deleted custom role', {
			user_id: userId,
			role_slug: roleSlug,
		});
	}

	// #endregion

	// #region Server CLI

	private serverCliImportCommand({
		activeState,
		workflowCount,
		separate,
		userId,
		workflows,
	}: RelayEventMap['server-cli-import']) {
		this.telemetry.track('User imported workflows via server cli', {
			active_state: activeState,
			workflow_count: workflowCount,
			separate,
		});

		for (const { workflowId, timeSaved } of workflows) {
			this.telemetry.track(TELEMETRY_EVENT.WORKFLOW.INSTANCE_IMPORTED_WORKFLOW, {
				user_id: userId,
				workflow_id: workflowId,
				source: 'cli',
				...toTimeSavedProperties(timeSaved),
			});
		}
	}

	private serverCliExportCommand({
		selector,
		published,
		separate,
		backup,
		workflowCount,
	}: RelayEventMap['server-cli-export']) {
		this.telemetry.track('User exported workflows via server cli', {
			selector,
			published,
			separate,
			backup,
			workflow_count: workflowCount,
		});
	}

	// #endregion
}

export function getSemanticVersioning(versionCli: string): {
	major: number | null;
	minor: number | null;
	patch: number | null;
} {
	try {
		const parsed = semver.parse(versionCli);
		if (!parsed) {
			return { major: null, minor: null, patch: null };
		}
		return {
			major: parsed.major,
			minor: parsed.minor,
			patch: parsed.patch,
		};
	} catch (e) {
		return { major: null, minor: null, patch: null };
	}
}
