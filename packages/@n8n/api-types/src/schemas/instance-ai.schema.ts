import { nodeGroupSchema } from '../dto/packages/workflow.schema';
import type { InstanceAiEventLifecycle } from './instance-ai-event-lifecycle';
import {
	autoApprovalPayloadSchema,
	instanceAiApprovalAskReasonSchema,
	instanceAiApprovalDetailsSchema,
} from './instance-ai-approval.schema';
import type { InstanceAiAutoApprovalDecider } from './instance-ai-approval.schema';
import { WorkflowExecuteModeList } from 'n8n-workflow';
import { z } from 'zod';
import { isoDateTime } from './iso-date-time.schema';
import type {
	InstanceAiEvalAgentSubAgentUsage,
	InstanceAiEvalAgentTurnTiming,
	InstanceAiEvalAgentUsage,
} from './instance-ai-eval-agent-usage.schema';

import type { AiPreferenceDto, AiPreferenceScope } from './ai-preference.schema';
import { aiPreferenceScopeSchema } from './ai-preference.schema';
import { assistantArtifactTypeSchema } from './assistant-thread-tabs.schema';
import { appNameSchema, appNamespaceSchema, appPreviewElementSchema } from './app.schema';
import { MAX_APP_BINDINGS, type AppBinding } from './app-binding.schema';
import { folderNameSchema } from './folder.schema';
import type { McpRegistryServerIconResponse } from './mcp-registry.schema';
import { StrictTimeZoneSchema, TimeZoneSchema } from './timezone.schema';
import { AgentJsonConfigSchema, type AgentJsonConfig } from '../agents/agent-json-config.schema';
import {
	AGENT_BUILDER_TOOL_NAMES,
	REMOVED_BUILDER_TOOL_NAMES,
	WORKFLOW_BUILDER_TOOL_NAMES,
	resolveBuilderToolName,
} from '../builder-tool-names';
import { agentSkillSchema } from '../agents/agent-skill.schema';
import type { AgentBackgroundJobDto } from '../agents/background-job';
import { clientMintedAgentIdSchema } from '../agents/dto';
import {
	KNOWLEDGE_COLLECTION_DESCRIPTION_MAX_LENGTH,
	KNOWLEDGE_COLLECTION_NAME_MAX_LENGTH,
} from '../knowledge/collections/create-knowledge-collection.dto';
import type { McpToolPermissions } from './mcp-tool-permissions.schema';
import { threadTitleSearchSchema } from './thread-title-search.schema';
import { Z } from '../zod-class';

// ---------------------------------------------------------------------------
// Credits
// ---------------------------------------------------------------------------

/**
 * Sentinel value returned by `GET /assistant/credits` when the AI service
 * proxy is disabled (credits are not metered). Consumers should treat this as "unlimited".
 */
export const UNLIMITED_CREDITS = -1;

/**
 * The instance's n8n Assistant credit standing, as reported by `GET /assistant/credits`, by the
 * `updateInstanceAiCredits` push and by the internal callers that pass it around.
 *
 * `creditsQuota` is {@link UNLIMITED_CREDITS} when the AI service proxy is disabled.
 */
export type InstanceAiCredits = {
	creditsQuota: number;
	creditsClaimed: number;
};

/**
 * Transient setup-state tag for an AI Gateway managed credential selection.
 * Handlers convert this tag to the Ai Gateway managed credential shape.
 */
export const AI_GATEWAY_MANAGED_TAG = '__AI_GATEWAY_MANAGED__';

// ---------------------------------------------------------------------------
// Session grant keys ("always allow")
// ---------------------------------------------------------------------------

/**
 * Builds the thread-level "always allow" grant key for running a specific workflow.
 *
 * The backend executions tool records and checks this key; the frontend mirrors it for
 * in-session auto-approval. They must produce the identical string or a UI grant won't
 * line up with the persisted one — keeping the format here is the single source of truth.
 * New gated actions (e.g. domain access, data-table ops) should add sibling builders here.
 */
export function buildRunWorkflowSessionGrantKey(workflowId: string): string {
	return `executions:run:${workflowId}`;
}

/** Used to determine resource for nodes that have no resource and operation, like http request node*/
export const NODE_RESOURCE_GRANT_FALLBACK_KEYS = ['mode', 'url', 'query', 'command', 'action'];

/** Width of `instance_ai_thread_grants.grantKey`. */
const MAX_GRANT_KEY_LENGTH = 512;

/**
 * Builds the thread-level grant key for `nodes(action="execute")`. Scoped per
 * node type + resource + operation (the split the generated node TS types use).
 * Extracts the discriminators from the parameters itself so backend and
 * frontend cannot build diverging keys.
 *
 * Null when a fallback discriminator (a long URL, GraphQL query or command) pushes the key
 * past the column width: the call then needs approval every time. Truncating instead would
 * let one approved URL stand for every other URL sharing its prefix.
 */
export function buildExecuteNodeSessionGrantKey(
	nodeType: string,
	parameters?: Record<string, unknown>,
): string | null {
	const resourceParts = [
		nodeType,
		typeof parameters?.resource === 'string' ? parameters.resource : '',
		typeof parameters?.operation === 'string' ? parameters.operation : '',
	].filter(Boolean);
	if (resourceParts.length === 1) {
		for (const name of NODE_RESOURCE_GRANT_FALLBACK_KEYS) {
			if (typeof parameters?.[name] === 'string' && parameters?.[name]) {
				resourceParts.push(parameters?.[name]);
				break;
			}
		}
	}
	const key = `nodes:execute:${resourceParts.join(':')}`;
	return key.length <= MAX_GRANT_KEY_LENGTH ? key : null;
}

/**
 * Builds the thread-level "always allow" grant key for running one node of a
 * workflow ("execute step").
 *
 * Scoped per node, so a debug loop on one node stops re-prompting while the
 * other nodes of the same workflow still need approval. A whole-workflow run
 * grant covers a step of that workflow too — running everything is strictly
 * more than running one node — so the executions tool checks both keys.
 */
export function buildRunStepSessionGrantKey(workflowId: string, nodeName: string): string {
	return `executions:run-step:${workflowId}:${nodeName}`;
}

/**
 * Builds the thread-level grant key for updating a specific workflow without HITL.
 *
 * Written automatically when the agent creates a workflow in this thread, so follow-up
 * edits to that same artifact (same run or later runs in the session) skip the update
 * approval prompt. Foreign workflows still require approval unless the admin policy is
 * `always_allow`.
 */
export function buildUpdateWorkflowSessionGrantKey(workflowId: string): string {
	return `workflows:update:${workflowId}`;
}

/**
 * Workflow actions whose "always allow" grant covers every workflow of the
 * thread. Each one runs once on a workflow, so a per-workflow grant would never
 * apply a second time and a bulk cleanup would ask for each workflow.
 */
const THREAD_WIDE_WORKFLOW_GRANT_ACTIONS = new Set(['delete', 'unpublish']);

/**
 * Builds the thread-level "always allow" grant key for a gated workflow action.
 * Scoped per workflow for actions such as `publish` or `unarchive`, so approving
 * one workflow never approves the same action on another. Archive (`delete`) and
 * `unpublish` are scoped per action.
 */
export function buildWorkflowActionSessionGrantKey(action: string, workflowId: string): string {
	return THREAD_WIDE_WORKFLOW_GRANT_ACTIONS.has(action)
		? `workflows:${action}`
		: `workflows:${action}:${workflowId}`;
}

/**
 * Builds the thread-level "always allow" grant key for a workspace action, such
 * as `tag-workflow` or `create-folder`.
 */
export function buildWorkspaceSessionGrantKey(action: string): string {
	return `workspace:${action}`;
}

/**
 * Builds the thread-level "always allow" grant key for deleting the test
 * executions of one workflow. Scoped per workflow, so approving the cleanup of
 * one workflow never approves it for another.
 */
export function buildCleanupTestExecutionsSessionGrantKey(workflowId: string): string {
	return `workspace:cleanup-test-executions:${workflowId}`;
}

/** Builds the thread-level grant for using a credential with one exact service origin. */
export function buildCredentialDestinationGrantKey(workflowId: string, origin: string): string {
	return `credential-destination:${encodeURIComponent(workflowId)}:${encodeURIComponent(origin)}`;
}

/**
 * Builds the thread-level "always allow" grant key for a data-tables action
 * (e.g. `create`, `insert-rows`). Must match the frontend key
 * `${toolName}:${action}` so UI auto-approve and persisted grants stay aligned.
 */
export function buildDataTablesSessionGrantKey(action: string): string {
	return `data-tables:${action}`;
}

/** Thread grant for a table the Assistant created in this thread. */
export function buildOwnedDataTableGrantKey(dataTableId: string): string {
	return `data-tables:owned:${encodeURIComponent(dataTableId)}`;
}

/**
 * Builds the thread-level "always allow" grant key for binding one resource to
 * one app. The permissions are part of the key, so approving read access never
 * approves write access to the same resource.
 */
export function buildAppBindSessionGrantKey(appId: string, binding: AppBinding): string {
	const resourceId =
		binding.kind === 'workflow'
			? binding.workflowId
			: binding.kind === 'dataTable'
				? binding.dataTableId
				: binding.agentId;
	const permissions = binding.kind === 'workflow' ? [] : [...binding.permissions].sort();
	return `apps:bind:${[appId, binding.kind, resourceId, permissions.join(',')]
		.map(encodeURIComponent)
		.join(':')}`;
}

// --- Workflow-setup skips ---

const SETUP_SKIP_GRANT_PREFIX = 'workflows:setup-skip:';

/**
 * Builds the thread-level key recording that the user passed on a setup card. Unlike its
 * siblings this records a *declined* decision rather than an approval, but it belongs on the
 * same per-thread, per-user store: the setup flow reads it to stop re-opening the blocking
 * setup card for something the user already skipped in this conversation.
 *
 * `subject` is opaque here — what a skip generalises to is the setup flow's call, so the
 * kind-tagged subjects (`cred:<type>`, `node:<workflowId>:<name>`) are built by
 * `setup-skip-state.ts` in the instance-ai package.
 */
export function buildSetupSkipGrantKey(subject: string): string {
	return `${SETUP_SKIP_GRANT_PREFIX}${subject}`;
}

/** The skip subjects recorded for this thread, parsed out of persisted grant keys. */
export function parseSetupSkipGrants(keys: ReadonlySet<string>): Set<string> {
	const skipped = new Set<string>();
	for (const key of keys) {
		if (key.startsWith(SETUP_SKIP_GRANT_PREFIX)) {
			skipped.add(key.slice(SETUP_SKIP_GRANT_PREFIX.length));
		}
	}
	return skipped;
}

// --- Domain-access grants ("always allow" for web access) ---
// These keys mirror the research tool's action names (`fetch-url`, `web-search`) the same
// way `executions:run:<id>` mirrors the executions `run` action, so a persisted grant row
// names the exact tool action the user approved.

/** Grant key for persistently allowing fetches from a specific host. */
export function buildFetchUrlGrantKey(host: string): string {
	return `fetch-url:${host}`;
}

/** Grant key for allowing fetches from any host (blanket allow). */
export const FETCH_URL_ALLOW_ALL_GRANT_KEY = 'fetch-url:*';

/** Grant key for persistently allowing web search. */
export const WEB_SEARCH_GRANT_KEY = 'web-search';

/** Domain-access state reconstructed from a set of persisted grant keys. */
export interface DomainAccessGrants {
	approvedDomains: Set<string>;
	allDomainsApproved: boolean;
	webSearchApproved: boolean;
}

/**
 * Parse persisted grant keys back into domain-access state. Single source of truth for the
 * key format ↔ tracker state mapping; ignores unrelated grant keys (e.g. `executions:run:*`).
 */
export function parseDomainAccessGrants(keys: ReadonlySet<string>): DomainAccessGrants {
	const approvedDomains = new Set<string>();
	let allDomainsApproved = false;
	let webSearchApproved = false;

	const fetchUrlPrefix = 'fetch-url:';
	for (const key of keys) {
		if (key === FETCH_URL_ALLOW_ALL_GRANT_KEY) {
			allDomainsApproved = true;
		} else if (key === WEB_SEARCH_GRANT_KEY) {
			webSearchApproved = true;
		} else if (key.startsWith(fetchUrlPrefix)) {
			approvedDomains.add(key.slice(fetchUrlPrefix.length));
		}
	}

	return { approvedDomains, allDomainsApproved, webSearchApproved };
}

// ---------------------------------------------------------------------------
// Branded ID types — prevent swapping runId/agentId/threadId/toolCallId
// ---------------------------------------------------------------------------

export type RunId = string & { readonly __brand: 'RunId' };
export type AgentId = string & { readonly __brand: 'AgentId' };
export type ThreadId = string & { readonly __brand: 'ThreadId' };
export type ToolCallId = string & { readonly __brand: 'ToolCallId' };

// ---------------------------------------------------------------------------
// Event type enum
// ---------------------------------------------------------------------------

export const instanceAiEventTypeSchema = z.enum([
	'run-start',
	'run-finish',
	'agent-spawned',
	'agent-completed',
	'agent-result-delivered',
	'cloud-browser-window-changed',
	'text-delta',
	'reasoning-delta',
	'text-block',
	'reasoning-block',
	'tool-input-start',
	'tool-call',
	'tool-result',
	'tool-error',
	'tool-interrupted',
	'confirmation-request',
	'auto-approval',
	'instance-context',
	'skill-update',
	'tasks-update',
	'setup-items',
	'workflow-draft',
	'workflow-draft-issues',
	'preferences-applied',
	'preference-card',
	'thread-title-updated',
	'status',
	'error',
]);
export type InstanceAiEventType = z.infer<typeof instanceAiEventTypeSchema>;

/**
 * Live-only event types: never persisted, their SSE frames carry no `id:` line,
 * and the browser's
 * replay cursor never points at them. Deltas are transport, not state: a
 * completed segment replays as a coalesced block fact instead. One list,
 * shared by the writer (what to persist) and the frontend (which frames to
 * dedup by id), so the two sides cannot drift.
 */
export const INSTANCE_AI_EPHEMERAL_EVENT_TYPES: ReadonlySet<InstanceAiEventType> = new Set([
	'text-delta',
	'reasoning-delta',
	'status',
	// Large and stale once the workflow saves; the saved workflow is the durable fact.
	'workflow-draft',
	// Belongs to one draft revision, which is ephemeral too.
	'workflow-draft-issues',
]);

// ---------------------------------------------------------------------------
// Run status
// ---------------------------------------------------------------------------

// 'interrupted' (durable-log RFC, resilience phase): appended by the
// interrupted-run sweep for a run whose process died mid-flight — the fold
// renders every in-flight item as terminated, no walk-and-mutate.
export const instanceAiRunStatusSchema = z.enum(['completed', 'cancelled', 'error', 'interrupted']);
export type InstanceAiRunStatus = z.infer<typeof instanceAiRunStatusSchema>;

// ---------------------------------------------------------------------------
// Confirmation severity
// ---------------------------------------------------------------------------

export const instanceAiConfirmationSeveritySchema = z.enum(['destructive', 'warning', 'info']);
export type InstanceAiConfirmationSeverity = z.infer<typeof instanceAiConfirmationSeveritySchema>;

/**
 * Shared resume envelope for plain-approval HITL tools.
 *
 * Matches the payload fields on the `approval` arm of `InstanceAiConfirmRequestDto`
 * (minus `kind`) that `resumeSuspendedRun` forwards. Tools that only need
 * `approved` still declare these optional keys so checkpointed JSON Schema
 * (`additionalProperties: false`) accepts approve-with-comment / allow-always.
 */
export const instanceAiApprovalResumeSchema = z.object({
	approved: z.boolean(),
	userInput: z.string().optional(),
	/** `'session'` grants the same tool/action without re-asking for the rest of the
	 *  thread ("always allow"). Absent/`'once'` approves this single request only. */
	scope: z.enum(['once', 'session']).optional(),
});
export type InstanceAiApprovalResumeData = z.infer<typeof instanceAiApprovalResumeSchema>;

// ---------------------------------------------------------------------------
// Agent status (frontend rendering state)
// ---------------------------------------------------------------------------

export const instanceAiAgentStatusSchema = z.enum(['active', 'completed', 'cancelled', 'error']);
export type InstanceAiAgentStatus = z.infer<typeof instanceAiAgentStatusSchema>;

export const instanceAiAgentKindSchema = z.enum([
	'builder',
	'data-table',
	'eval-setup',
	'agent-builder',
	'cloud-browser',
]);
export type InstanceAiAgentKind = z.infer<typeof instanceAiAgentKindSchema>;

// ---------------------------------------------------------------------------
// Domain access gating (shared across any tool that fetches external URLs)
// ---------------------------------------------------------------------------

export const domainAccessActionSchema = z.enum(['allow_once', 'allow_domain', 'allow_all']);
export type DomainAccessAction = z.infer<typeof domainAccessActionSchema>;

export const domainAccessMetaSchema = z.object({
	url: z.string(),
	host: z.string(),
});
export type DomainAccessMeta = z.infer<typeof domainAccessMetaSchema>;

export const webSearchMetaSchema = z.object({
	query: z.string(),
});
export type WebSearchMeta = z.infer<typeof webSearchMetaSchema>;

export const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isSafeObjectKey(key: string): boolean {
	return !UNSAFE_OBJECT_KEYS.has(key);
}

// Instance context summary and later reads.

export const instanceContextSurfaceSchema = z.enum([
	'activity-list',
	'activity-expand',
	'node-usage',
	'workflow-read',
]);

export type InstanceContextSurface = z.infer<typeof instanceContextSurfaceSchema>;

/** Each surface has a depth. The map must cover every surface in the schema. */
export const INSTANCE_CONTEXT_SURFACE_DEPTH: Record<InstanceContextSurface, 0 | 1 | 2 | 3> = {
	'activity-list': 1,
	'activity-expand': 2,
	'node-usage': 2,
	'workflow-read': 3,
};

export const instanceContextReachSchema = z.object({
	surfaces: z
		.array(instanceContextSurfaceSchema)
		.describe('Surfaces called this turn, de-duplicated, in first-call order. Empty if none.'),
});

/** Store the surfaces only. Derive depth from the shared map. */
export type InstanceContextReach = z.infer<typeof instanceContextReachSchema>;

export const instanceContextLegsSchema = z.object({
	inventory: z
		.number()
		.int()
		.describe("Workflows named in the inventory leg. Only ever on a thread's opening block."),
	events: z.number().int().describe('Activity entries listed.'),
	runs: z.number().int().describe('Workflows contributing a run summary.'),
});

export type InstanceContextLegs = z.infer<typeof instanceContextLegsSchema>;

/** Keep a failed read distinct from a disabled feature or an empty result. */
export const instanceContextAbsenceReasonSchema = z.enum(['disabled', 'empty', 'failed']);

export type InstanceContextAbsenceReason = z.infer<typeof instanceContextAbsenceReasonSchema>;

/** How much a turn used the Assistant, from the tools that returned a result. */
export const assistantUsageTierSchema = z.enum(['none', 'broad', 'strict']);

export type AssistantUsageTier = z.infer<typeof assistantUsageTierSchema>;

export const instanceContextInjectionSchema = z.discriminatedUnion('state', [
	z.object({
		state: z.literal('injected'),
		isUpdate: z
			.boolean()
			.describe('An addition to a block this thread already saw, rather than a full window.'),
		legs: instanceContextLegsSchema,
		chars: z.number().int().describe('Rendered block length, tag included.'),
	}),
	z.object({ state: z.literal('absent'), reason: instanceContextAbsenceReasonSchema }),
]);

/** What a turn was handed, or why it was handed nothing. */
export type InstanceContextInjection = z.infer<typeof instanceContextInjectionSchema>;

/** Send the summary only. The raw context block stays on the server. */
export const instanceContextPayloadSchema = z.object({
	injection: instanceContextInjectionSchema,
});

// ---------------------------------------------------------------------------
// Event payloads
// ---------------------------------------------------------------------------

export const runStartPayloadSchema = z.object({
	messageId: z.string().describe('Correlates with the user message that triggered this run'),
	traceId: z.string().optional().describe('OpenTelemetry trace ID for correlating logs and errors'),
	messageGroupId: z
		.string()
		.optional()
		.describe(
			'Stable ID for the assistant message group that owns this run. Used to reconnect live activity back to the correct assistant bubble.',
		),
	langsmithRunId: z
		.string()
		.optional()
		.describe('LangSmith root-run ID, so user feedback can annotate the trace after a restart.'),
	langsmithTraceId: z
		.string()
		.optional()
		.describe('LangSmith trace ID paired with langsmithRunId for feedback annotation.'),
});

export const runFinishPayloadSchema = z.object({
	status: instanceAiRunStatusSchema,
	reason: z.string().optional(),
	/** Report all context reads when the turn ends. */
	contextReach: instanceContextReachSchema.optional(),
	/**
	 * Workflow IDs the run-finish reap soft-deleted — intermediate
	 * stepping-stones the agent created but never promoted to the main
	 * deliverable. Surfaced to the UI so the artifacts panel can dim these
	 * entries and label them as archived.
	 */
	archivedWorkflowIds: z.array(z.string()).optional(),
});

export const agentSpawnedTargetResourceSchema = z.object({
	// 'agent'/'config-eval': provisional eval-artifact discovery signals; the assistant doesn't emit them yet.
	type: z.enum(['workflow', 'data-table', 'credential', 'other', 'agent', 'config-eval']),
	id: z.string().optional(),
	name: z.string().optional(),
	projectId: z.string().optional(),
});
export type InstanceAiTargetResource = z.infer<typeof agentSpawnedTargetResourceSchema>;

export const agentActivitySchema = z.enum([
	'creating',
	'editing',
	'exploring',
	'testing',
	'publishing',
	'working',
]);
export type InstanceAiAgentActivity = z.infer<typeof agentActivitySchema>;
export const agentChangeSchema = z.enum(['created', 'updated', 'none']);
export type InstanceAiAgentChange = z.infer<typeof agentChangeSchema>;

export const agentSpawnedPayloadSchema = z.object({
	parentId: z.string().describe("Orchestrator's agentId"),
	role: z.string().describe('Free-form role description'),
	tools: z.array(z.string()).describe('Tool names the sub-agent received'),
	taskId: z.string().optional().describe('Background task ID (only for background agents)'),
	// Display metadata — enriched identity for the UI
	kind: instanceAiAgentKindSchema.optional().describe('Agent kind for card dispatch'),
	activity: agentActivitySchema.optional().describe('Current activity for the Agent card'),
	title: z.string().optional().describe('Short display title, e.g. "Building workflow"'),
	subtitle: z
		.string()
		.optional()
		.describe('Brief task description for distinguishing sibling agents'),
	goal: z.string().optional().describe('Full task description for tooltip/details'),
	targetResource: agentSpawnedTargetResourceSchema
		.optional()
		.describe('Resource this agent works on'),
});

/**
 * A background agent's result reached the orchestrator in a later run. `runId` and `agentId` name
 * the agent, so the payload is empty.
 */
export const agentResultDeliveredPayloadSchema = z.object({});

/**
 * A cloud browser agent's current window changed, for example when a site opened a popup. The
 * client fetches the live view again. The payload is empty, so the live view link never travels
 * in an event.
 */
export const cloudBrowserWindowChangedPayloadSchema = z.object({});

export const agentCompletedPayloadSchema = z.object({
	role: z.string(),
	result: z.string().describe('Synthesized answer'),
	agentChange: agentChangeSchema.optional().describe('Whether this sub-agent changed its Agent'),
	error: z.string().optional(),
	/**
	 * Terminal state of the sub-agent. Optional: events written before this
	 * field existed (and the backfill migration's synthesized ones) carry only
	 * `error`, and the reducer keeps deriving the status from it for those.
	 */
	status: z.enum(['completed', 'cancelled', 'error']).optional(),
});

export const textDeltaPayloadSchema = z.object({
	text: z.string(),
});

export const reasoningDeltaPayloadSchema = z.object({
	text: z.string(),
});

export const toolCallPayloadSchema = z.object({
	toolCallId: z.string(),
	toolName: z.string(),
	args: z.record(z.string(), z.unknown()),
});

/** Emitted when a tool call's arguments BEGIN streaming — args arrive later
 *  via the `tool-call` event. Lets the UI surface the pending call while
 *  large arguments (e.g. generated workflow code) are still streaming. */
export const toolInputStartPayloadSchema = z.object({
	toolCallId: z.string(),
	toolName: z.string(),
});

export const toolResultPayloadSchema = z.object({
	toolCallId: z.string(),
	result: z.unknown().optional(),
});

export const toolErrorPayloadSchema = z.object({
	toolCallId: z.string(),
	error: z.string(),
});

/** The generic credential type that agent-supplied setup recipes create. */
export const TEMPLATED_CUSTOM_AUTH_CREDENTIAL_TYPE = 'httpTemplatedCustomAuth';

/**
 * Auth types where one credential serves many services.
 */
export const GENERIC_AUTH_CREDENTIAL_TYPES: ReadonlySet<string> = new Set([
	TEMPLATED_CUSTOM_AUTH_CREDENTIAL_TYPE,
	'httpHeaderAuth',
	'httpBearerAuth',
	'httpQueryAuth',
	'httpBasicAuth',
	'httpDigestAuth',
	'httpCustomAuth',
	'oAuth1Api',
	'oAuth2Api',
]);

export const shouldAutoResolveCredential = (
	credentialType: string,
	existingCount: number,
): boolean => {
	return !GENERIC_AUTH_CREDENTIAL_TYPES.has(credentialType) && existingCount === 1;
};
/** One user-provided input of a Templated Custom Auth credential. */
export const credentialPlaceholderDefSchema = z.object({
	/** Marker name referenced by the template as `{{name}}`. */
	name: z.string(),
	/** Input label shown to the user (e.g. "API key"). */
	title: z.string(),
	/** One-line clarification of the value itself (format, which token) —
	 *  never where to obtain it; the AI help thread owns navigation. */
	info: z.string().optional(),
	/** Defaults to `password` (masked input). */
	type: z.enum(['password', 'plain']).optional(),
	/** When true the input may be left empty; template entries referencing an
	 *  empty optional placeholder are omitted from the signed request. */
	optional: z.boolean().optional(),
});
export type InstanceAiCredentialPlaceholderDef = z.infer<typeof credentialPlaceholderDefSchema>;

const exactHttpOriginSchema = z
	.string()
	.max(300)
	.refine((value) => {
		try {
			const url = new URL(value);
			return ['http:', 'https:'].includes(url.protocol) && url.origin === value;
		} catch {
			return false;
		}
	}, 'Expected an exact HTTP origin');

/**
 * Agent-supplied recipe for creating a Templated Custom Auth credential: the
 * auth request parts with `{{placeholder}}` markers where user-provided values
 * go, plus what to ask the user for each marker. Never contains real secrets.
 */
export const credentialSetupHintSchema = z.object({
	template: z.object({
		headers: z.record(z.string(), z.string()).optional(),
		qs: z.record(z.string(), z.string()).optional(),
		body: z.record(z.string(), z.unknown()).optional(),
	}),
	placeholders: z.array(credentialPlaceholderDefSchema).min(1),
	/** The provider page where the user creates/copies the secret. Not rendered
	 *  in the form — handed to the AI help thread so it can point the user at
	 *  the exact page the recipe research already verified. */
	docsUrl: z.string().optional(),
	suggestedName: z.string().optional(),
	/** GET endpoint the created credential is auth-probed against. */
	testUrl: z.string().optional(),
	/** Status codes the probe must not treat as rejection (only relaxes the
	 *  401/403 default — codes outside that pair never fail a probe anyway). */
	acceptedStatusCodes: z.array(z.number().int()).max(10).optional(),
	/** Host of the API the recipe targets, derived server-side from the node
	 *  being set up (never model-supplied). Stamped into the created credential
	 *  so setup surfaces only offer it to nodes calling the same service. */
	serviceHost: z.string().optional(),
	/** Exact origin of the API the recipe targets, derived server-side from the
	 *  node being set up. Used to bind automatic credential tests to that API. */
	serviceOrigin: exactHttpOriginSchema.optional(),
});
export type InstanceAiCredentialSetupHint = z.infer<typeof credentialSetupHintSchema>;

export const credentialRequestSchema = z.object({
	credentialType: z.string(),
	reason: z.string(),
	existingCredentials: z.array(z.object({ id: z.string(), name: z.string() })),
	suggestedName: z.string().optional(),
	setupHint: credentialSetupHintSchema.optional(),
	preferNew: z.boolean().optional(),
	/** What the credential is for. For `agent`, the picker offers only credentials that Agents can use. */
	target: z.enum(['workflow', 'agent']).optional(),
});

export type InstanceAiCredentialRequest = z.infer<typeof credentialRequestSchema>;

export const credentialFlowSchema = z.object({
	stage: z.enum(['generic', 'finalize']),
});
export type InstanceAiCredentialFlow = z.infer<typeof credentialFlowSchema>;

export const credentialDestinationSchema = z.object({
	origin: exactHttpOriginSchema,
	nodeNames: z.array(z.string().trim().min(1).max(255)).min(1),
});
export type InstanceAiCredentialDestination = z.infer<typeof credentialDestinationSchema>;

export const credentialDestinationDecisionSchema = credentialDestinationSchema.pick({
	origin: true,
});
export type InstanceAiCredentialDestinationDecision = z.infer<
	typeof credentialDestinationDecisionSchema
>;

export const workflowSetupNodeSchema = z.object({
	node: z.object({
		name: z.string(),
		type: z.string(),
		typeVersion: z.number(),
		parameters: z.record(z.string(), z.unknown()),
		// `id` is null only when `__aiGatewayManaged` is true
		credentials: z
			.record(
				z.string(),
				z.union([
					z.object({ id: z.string(), name: z.string() }),
					z.object({ id: z.null(), name: z.string(), __aiGatewayManaged: z.literal(true) }),
				]),
			)
			.optional(),
		position: z.tuple([z.number(), z.number()]),
		id: z.string(),
	}),
	credentialType: z.string().optional(),
	existingCredentials: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
	setupHint: credentialSetupHintSchema.optional(),
	isTrigger: z.boolean(),
	isFirstTrigger: z.boolean().optional(),
	isTestable: z.boolean().optional(),
	isAutoApplied: z.boolean().optional(),
	preferNewCredential: z.boolean().optional(),
	credentialTestResult: z
		.object({
			success: z.boolean(),
			message: z.string().optional(),
		})
		.optional(),
	triggerTestResult: z
		.object({
			status: z.enum(['success', 'error', 'listening']),
			error: z.string().optional(),
		})
		.optional(),
	parameterIssues: z.record(z.string(), z.array(z.string())).optional(),
	editableParameters: z
		.array(
			z.object({
				name: z.string(),
				displayName: z.string(),
				type: z.string(),
				required: z.boolean().optional(),
				default: z.unknown().optional(),
				options: z
					.array(
						z.object({
							name: z.string(),
							value: z.union([z.string(), z.number(), z.boolean()]),
						}),
					)
					.optional(),
			}),
		)
		.optional(),
	needsAction: z
		.boolean()
		.optional()
		.describe(
			'Whether this node still requires user intervention. ' +
				'False when credentials are set and valid, parameters are resolved, etc.',
		),
	credentialNeedsAction: z
		.boolean()
		.optional()
		.describe(
			'Whether the credential slot itself is what needs intervention. False when the node has a ' +
				'resolvable credential and only a parameter is missing — that card asks about a parameter, ' +
				'not about the service, so a skip of it must not be generalised to the credential type.',
		),
});
export type InstanceAiWorkflowSetupNode = z.infer<typeof workflowSetupNodeSchema>;

// ---------------------------------------------------------------------------
// Task list schemas (lightweight checklist for multi-step work)
// ---------------------------------------------------------------------------

export const taskItemSchema = z.object({
	id: z.string().describe('Unique task identifier'),
	description: z.string().describe('What this task accomplishes'),
	detail: z.string().optional().describe('Secondary lifecycle state or evidence for this task'),
	status: z.enum(['todo', 'in_progress', 'done', 'failed', 'cancelled']).describe('Current status'),
});

export type TaskItem = z.infer<typeof taskItemSchema>;

export const taskListSchema = z.object({
	tasks: z.array(taskItemSchema).describe('Ordered list of tasks'),
});

export type TaskList = z.infer<typeof taskListSchema>;

// ── Gateway resource confirmation (instance permission mode) ─────────────────

/** Protocol prefix used by the daemon to signal a resource-access confirmation is required. */
export const GATEWAY_CONFIRMATION_REQUIRED_PREFIX = 'GATEWAY_CONFIRMATION_REQUIRED::';

export const instanceGatewayResourceDecisionSchema = z.enum([
	'denyOnce',
	'allowOnce',
	'allowForSession',
	/** Open the site with the user's saved login for it. Only for `host-with-saved-login`. */
	'allowWithSavedLogin',
	/** Open the site with a new, blank login profile. Only for `host-with-saved-login`. */
	'allowWithoutSavedLogin',
]);
export type InstanceGatewayResourceDecision = z.infer<typeof instanceGatewayResourceDecisionSchema>;

export const gatewayConfirmationRequiredWirePayloadSchema = z.object({
	toolGroup: z.string(),
	/**
	 * What the approval is for: a site to open (`host`), a site to open where the user has a saved
	 * login (`host-with-saved-login`), or a credential to save (`credential-write`).
	 */
	kind: z.enum(['host', 'host-with-saved-login', 'credential-write']).optional(),
	resource: z.string(),
	description: z.string(),
	/** Available decision options. */
	options: z.array(z.string()),
	/** The user's saved login for the site. Only for `host-with-saved-login`. */
	savedLogin: z
		.object({
			/** The site of the saved login, for example "google.com" for "mail.google.com". */
			domain: z.string(),
			/** ISO date. */
			savedAt: z.string(),
		})
		.optional(),
});

export type GatewayConfirmationRequiredWirePayload = z.infer<
	typeof gatewayConfirmationRequiredWirePayloadSchema
>;

export const gatewayConfirmationRequiredPayloadSchema =
	gatewayConfirmationRequiredWirePayloadSchema.extend({
		options: z.array(instanceGatewayResourceDecisionSchema),
	});

export type GatewayConfirmationRequiredPayload = z.infer<
	typeof gatewayConfirmationRequiredPayloadSchema
>;

// ---------------------------------------------------------------------------

export const channelConfigSchema = z.object({
	integrationType: z.string(),
	agentId: z.string(),
});
export type InstanceAiChannelConfig = z.infer<typeof channelConfigSchema>;

export const mcpConnectServerSchema = z.object({
	serverSlug: z.string(),
	title: z.string(),
	tagline: z.string().optional(),
	usesCredentials: z
		.array(
			z.object({
				credentialType: z.string(),
				name: z.string(),
				value: z.string(),
			}),
		)
		.min(1),
});
export type InstanceAiMcpConnectServer = z.infer<typeof mcpConnectServerSchema>;

export const mcpConnectRequestSchema = z.object({
	servers: z.array(mcpConnectServerSchema).min(1),
});
export type InstanceAiMcpConnectRequest = z.infer<typeof mcpConnectRequestSchema>;

export const mcpConnectResumeSchema = z.object({
	approved: z.boolean(),
	connectedSlugs: z.array(z.string()).optional(),
});
export type InstanceAiMcpConnectResume = z.infer<typeof mcpConnectResumeSchema>;

export const confirmationInputTypeSchema = z.enum([
	'approval',
	'text',
	'questions',
	'resource-decision',
	'continue',
	'app-blueprint',
]);
export type InstanceAiConfirmationInputType = z.infer<typeof confirmationInputTypeSchema>;

const appBlueprintBindingBaseSchema = z.object({
	kind: z.enum(['workflow', 'dataTable', 'agent']),
	name: z.string().trim().min(1).max(128),
	description: z.string().trim().min(1).max(500),
});

const appBlueprintBindingSchema = z.discriminatedUnion('status', [
	appBlueprintBindingBaseSchema
		.extend({
			status: z.literal('existing'),
			resourceId: z.string().min(1).max(36),
		})
		.strict(),
	appBlueprintBindingBaseSchema.extend({ status: z.literal('new') }).strict(),
]);

export const appBlueprintSchema = z.object({
	name: appNameSchema,
	namespace: appNamespaceSchema,
	description: z.string().trim().min(1).max(500),
	theme: z.enum(['light', 'dark', 'both']),
	bindings: z.array(appBlueprintBindingSchema).max(MAX_APP_BINDINGS).optional(),
	additionalInstructions: z.string().trim().min(1).max(2000).optional(),
});
export type AppBlueprint = z.infer<typeof appBlueprintSchema>;

export const appBlueprintResumeSchema = z.object({
	approved: z.boolean(),
	blueprint: appBlueprintSchema,
});
export type AppBlueprintResume = z.infer<typeof appBlueprintResumeSchema>;

export const instanceAiTargetApprovalSchema = z.object({
	toolName: z.string(),
	displayName: z.string().optional(),
	args: z.unknown().optional(),
});
export type InstanceAiTargetApproval = z.infer<typeof instanceAiTargetApprovalSchema>;

/** Test URL card: the assistant armed a trigger's test URL and waits for one request. */
export const testListenerCardSchema = z.object({
	workflowId: z.string().min(1),
	triggers: z
		.array(
			z.object({
				nodeName: z.string().min(1),
				url: z.url(),
				method: z.string().min(1),
			}),
		)
		.min(1),
	/** ISO timestamp at which the listener deregisters itself. */
	deadlineAt: isoDateTime(),
});

/** One question of the ask-user card (`inputType=questions`). */
export const instanceAiQuestionSchema = z.object({
	id: z.string(),
	question: z.string(),
	type: z.enum(['single', 'multi', 'text']),
	options: z.array(z.string()).optional(),
	/** Hides Skip and blocks Next until the question has an answer. */
	required: z.boolean().optional(),
	/** Label of the built-in free-text row; the card shows "Something else" without it. */
	freeTextLabel: z.string().optional(),
	/**
	 * Options that follow an earlier `single` question of the same card: the option selected for
	 * `questionId` picks the list. A free-text or unknown answer falls back to `options`.
	 */
	optionsByAnswer: z
		.object({ questionId: z.string(), options: z.record(z.string(), z.array(z.string())) })
		.optional(),
});
export type InstanceAiQuestion = z.infer<typeof instanceAiQuestionSchema>;

export const confirmationRequestPayloadSchema = z.object({
	requestId: z.string(),
	inputThreadId: z
		.string()
		.optional()
		.describe('Unique ID linking input-related telemetry events in a confirmation session'),
	toolCallId: z.string().describe('Correlates to the tool-call that needs approval'),
	toolName: z.string(),
	args: z.record(z.string(), z.unknown()),
	severity: instanceAiConfirmationSeveritySchema,
	message: z.string().describe('Human-readable description of the action'),
	approvalDetails: instanceAiApprovalDetailsSchema.optional(),
	askReason: instanceAiApprovalAskReasonSchema
		.optional()
		.describe('Why Auto approval mode showed this card. Absent in Manual mode'),
	resourceName: z
		.string()
		.optional()
		.describe(
			'Display name of the workflow or data table the action applies to, shown in the card title',
		),
	targetApproval: instanceAiTargetApprovalSchema
		.optional()
		.describe('Target-agent tool approval details rendered instead of the outer tool call'),
	credentialRequests: z.array(credentialRequestSchema).optional(),
	requireUserSelection: z
		.boolean()
		.optional()
		.describe(
			'When true, the credential setup card must wait for an explicit user choice instead of automatically submitting a preselected existing credential',
		),
	projectId: z
		.string()
		.optional()
		.describe(
			'Target project ID — used to scope actions (e.g. credential creation) to the correct project',
		),
	inputType: confirmationInputTypeSchema
		.optional()
		.describe(
			'UI mode: approval (default) shows approve/deny, text shows a text input, ' +
				'questions shows structured Q&A wizard, ' +
				'resource-decision shows 5-option gateway permission dialog, ' +
				'continue shows a single primary button (used by pause-for-user), ' +
				'app-blueprint shows the editable app proposal card',
		),
	questions: z
		.array(instanceAiQuestionSchema)
		.optional()
		.describe('Structured questions for the Q&A wizard (inputType=questions)'),
	introMessage: z.string().optional().describe('Intro text shown above questions'),
	domainAccess: domainAccessMetaSchema
		.optional()
		.describe('When present, renders domain-access approval UI instead of generic confirm'),
	webSearch: webSearchMetaSchema
		.optional()
		.describe('When present, renders web-search approval UI instead of generic confirm'),
	credentialFlow: credentialFlowSchema
		.optional()
		.describe(
			'Credential flow stage — finalize renders post-verification credential picker with different copy',
		),
	credentialDestination: credentialDestinationSchema
		.optional()
		.describe(
			'Exact destination that must be approved before a workflow credential setup card opens',
		),
	setupRequests: z
		.array(workflowSetupNodeSchema)
		.optional()
		.describe('Per-node setup cards for workflow credential/parameter configuration'),
	workflowId: z
		.string()
		.optional()
		.describe(
			'Workflow ID for setup cards and per-workflow edit approvals (build-workflow / workflows update)',
		),
	resourceDecision: gatewayConfirmationRequiredPayloadSchema
		.optional()
		.describe('Gateway resource-access decision data (inputType=resource-decision)'),
	channelConfig: channelConfigSchema
		.optional()
		.describe(
			'When present, renders agent chat-channel setup UI for this integration type and agent',
		),
	mcpConnectRequest: mcpConnectRequestSchema
		.optional()
		.describe('When present, renders the inline "Available tools" MCP connect card'),
	testListener: testListenerCardSchema
		.optional()
		.describe(
			'When present, renders the "waiting for a test request" card with the armed test URLs',
		),
	appBlueprint: appBlueprintSchema
		.optional()
		.describe('Proposed app for the editable blueprint card (inputType=app-blueprint)'),
});
export type InstanceAiConfirmationRequestPayload = z.infer<typeof confirmationRequestPayloadSchema>;

function isNonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.trim().length > 0;
}

function hasItems<T>(items: T[] | undefined): items is [T, ...T[]] {
	return Array.isArray(items) && items.length > 0;
}

function assertNever(value: never): never {
	throw new Error(`Unhandled confirmation input type: ${String(value)}`);
}

/**
 * True when the current frontend has enough typed confirmation payload to show
 * a meaningful waiting-for-user UI. Correlation metadata alone must not count.
 */
export function isDisplayableConfirmationRequest(
	payload: InstanceAiConfirmationRequestPayload,
): boolean {
	if (hasItems(payload.setupRequests)) return true;
	if (hasItems(payload.credentialRequests)) return true;
	if (payload.domainAccess) return true;
	if (payload.channelConfig) return true;
	if (payload.mcpConnectRequest) return true;
	if (payload.testListener) return true;
	if (payload.appBlueprint) return true;

	const inputType = payload.inputType ?? 'approval';
	switch (inputType) {
		case 'approval':
		case 'text':
		case 'continue':
			return isNonEmptyString(payload.message);
		case 'questions':
			return hasItems(payload.questions);
		case 'resource-decision':
			return payload.resourceDecision !== undefined;
		case 'app-blueprint':
			return payload.appBlueprint !== undefined;
		default:
			return assertNever(inputType);
	}
}

export const statusPayloadSchema = z.object({
	message: z.string().describe('Transient status message. Empty string clears the indicator.'),
});

/** Machine-readable error classes the UI can render a tailored state for. */
export const INSTANCE_AI_ERROR_CODES = ['quota_exhausted'] as const;

export type InstanceAiErrorCode = (typeof INSTANCE_AI_ERROR_CODES)[number];

/** Whether `code` is a class the UI recognizes and has a tailored state for.
 *  Consumers narrow the permissive wire `code` (a plain string, for forward
 *  compatibility) through this before rendering a code-specific state. */
export function isKnownInstanceAiErrorCode(code: string | undefined): code is InstanceAiErrorCode {
	return code !== undefined && INSTANCE_AI_ERROR_CODES.some((known) => known === code);
}

export const errorPayloadSchema = z.object({
	content: z.string(),
	statusCode: z.number().optional(),
	/** Set when the failure maps to a known class (e.g. out of credits) so the UI
	 *  can tailor it. Kept a plain string (not an enum) so an error event carrying
	 *  a code a newer service added still parses on older clients instead of being
	 *  dropped wholesale — recognized codes are matched via isKnownInstanceAiErrorCode. */
	code: z.string().optional(),
	provider: z.string().optional(),
	technicalDetails: z.string().optional(),
});

// ---------------------------------------------------------------------------
// MCP protocol types (used by the filesystem gateway)
// ---------------------------------------------------------------------------

// Plain object schema: { type: "object", properties: { ... } }
const mcpObjectInputSchema = z.object({
	type: z.literal('object'),
	properties: z.record(z.string(), z.unknown()),
	required: z.array(z.string()).optional(),
});

// Union schemas produced by z.discriminatedUnion / z.union via zodToJsonSchema
const mcpAnyOfInputSchema = z.object({ anyOf: z.array(mcpObjectInputSchema) });
const mcpOneOfInputSchema = z.object({ oneOf: z.array(mcpObjectInputSchema) });

const mcpInputSchema = z.union([mcpObjectInputSchema, mcpAnyOfInputSchema, mcpOneOfInputSchema]);

export const mcpToolAnnotationsSchema = z.object({
	/** Tool category — used to route tools to the correct sub-agent (e.g. 'browser', 'filesystem') */
	category: z.string().optional(),
	/** If true, the tool does not modify its environment */
	readOnlyHint: z.boolean().optional(),
	/** If true, the tool may perform destructive updates */
	destructiveHint: z.boolean().optional(),
	/** If true, repeated calls with same args have no additional effect */
	idempotentHint: z.boolean().optional(),
	/** If true, tool interacts with external entities */
	openWorldHint: z.boolean().optional(),
});
export type McpToolAnnotations = z.infer<typeof mcpToolAnnotationsSchema>;

export const mcpToolSchema = z.object({
	name: z.string(),
	description: z.string().optional(),
	inputSchema: mcpInputSchema,
	annotations: mcpToolAnnotationsSchema.optional(),
});
export type McpTool = z.infer<typeof mcpToolSchema>;

export const mcpToolCallRequestSchema = z.object({
	name: z.string(),
	arguments: z.record(z.string(), z.unknown()),
});
export type McpToolCallRequest = z.infer<typeof mcpToolCallRequestSchema>;

const mcpTextContentSchema = z.object({ type: z.literal('text'), text: z.string() });

const mcpImageContentSchema = z.object({
	type: z.literal('image'),
	data: z.string(),
	mimeType: z.string(),
});

const mcpBlobResourceContentSchema = z.object({
	type: z.literal('resource'),
	resource: z.object({
		uri: z.string(),
		mimeType: z.string().optional(),
		blob: z.string(),
	}),
});

export const mcpToolCallResultSchema = z.object({
	content: z.array(
		z.union([mcpTextContentSchema, mcpImageContentSchema, mcpBlobResourceContentSchema]),
	),
	structuredContent: z.record(z.string(), z.unknown()).optional(),
	isError: z.boolean().optional(),
});
export type McpToolCallResult = z.infer<typeof mcpToolCallResultSchema>;

// Tool category a local MCP server (the Browser Use session) advertises
export const toolCategorySchema = z.object({
	name: z.string(),
	enabled: z.boolean(),
	writeAccess: z.boolean().optional(),
});
export type ToolCategory = z.infer<typeof toolCategorySchema>;

export interface InstanceAiBrowserCreateLinkResponse {
	connectUrl: string;
	expiresAt: string | null;
	ttlSeconds: number | null;
}

/**
 * The live view of a cloud browser task:
 * - `live`: a session is open. The link lets anyone who has it control the browser, so the
 *   client keeps it in memory only. `windowId` names the window the link shows, so the client
 *   can tell a new window from a new link to the same one. `userHasTakenOver` is set after the
 *   user clicked "Take over", until they give control back. `loginProfile` is where the session
 *   keeps its sign-ins: `domain` is its site, and `savedAt`, an ISO date, is set once it is saved.
 *   `willBeSavedOnSessionEnd` is set once the user chose to save it.
 * - `starting`: a session is opening.
 * - `no-session`: the task runs, but the agent has not opened a session yet.
 * - `disconnected`: the session closed while the task runs. The agent can open a new one.
 * - `not-found`: this instance has no browser for the task. The task finished, n8n restarted, the
 *   task runs on another main, or it is not the user's.
 */
export type InstanceAiCloudBrowserLiveViewResponse =
	| {
			status: 'live';
			liveViewUrl: string;
			windowId: string;
			userHasTakenOver?: boolean;
			loginProfile?: { domain: string; savedAt?: string; willBeSavedOnSessionEnd?: boolean };
	  }
	| { status: 'starting' }
	| { status: 'no-session' }
	| { status: 'disconnected'; reason: 'connectionLost' | 'idleTimeout' | 'userControlTimeout' }
	| { status: 'not-found' };

export interface InstanceAiBrowserStatusResponse {
	connected: boolean;
	connectedAt: string | null;
	toolCategories: ToolCategory[];
}

export const tasksUpdatePayloadSchema = z.object({
	tasks: taskListSchema,
});

/** Host event of an Assistant agent turn with the temporary workflows that the turn end archived. */
export const ASSISTANT_WORKFLOWS_ARCHIVED_EVENT = 'workflows-archived';

/**
 * Transient host event of an Assistant agent turn: the id of the run that the
 * turn belongs to. The turns that resume a card keep the id of their run.
 */
export const ASSISTANT_RUN_EVENT = 'assistant-run';

export const workflowsArchivedPayloadSchema = z.object({
	workflowIds: z.array(z.string()),
});

/** Host event of an Assistant agent turn with the LangSmith ids of the turn's trace. */
export const ASSISTANT_TRACE_EVENT = 'assistant-trace';

export const assistantTracePayloadSchema = z.object({
	/** OTel trace id of the turn's root span. */
	traceId: z.string().optional(),
	langsmithTraceId: z.string(),
	langsmithRunId: z.string(),
	/**
	 * The root of the turn that a resume continues. Feedback on the answer goes
	 * to this root, like on the current Assistant runtime. Only a resume sets it.
	 */
	turnLangsmithTraceId: z.string().optional(),
	turnLangsmithRunId: z.string().optional(),
});

export type AssistantTracePayload = z.infer<typeof assistantTracePayloadSchema>;

const instanceAiNodeVersionValueSchema = z.union([z.string(), z.boolean()]);

/** What a node version change did to one setting. */
const instanceAiNodeVersionOutcomeSchema = z.object({
	kind: z.enum(['setAside', 'changedDefault', 'mapped']),
	/** Parameter path, for example `options.compression`. Shortened. */
	parameter: z.string(),
	/**
	 * UI label: the display name of a top-level parameter, or the labels of each level of a nested
	 * one, for example `Options > Compression`. Shortened.
	 */
	label: z.string(),
	/** A boolean, or masked and shortened text. */
	oldValue: instanceAiNodeVersionValueSchema,
	/** Absent for `setAside`. */
	newValue: instanceAiNodeVersionValueSchema.optional(),
});
export type InstanceAiNodeVersionOutcome = z.infer<typeof instanceAiNodeVersionOutcomeSchema>;

/**
 * One node whose version changed in a save of the Assistant, when the save can compare the two
 * versions (same node type, both versions installed). `outcomes` lists the values that did not
 * carry over, the defaults that changed and the values that the model mapped. It can be empty.
 */
const instanceAiNodeVersionChangeSchema = z.object({
	nodeName: z.string(),
	fromVersion: z.number(),
	toVersion: z.number(),
	outcomes: z.array(instanceAiNodeVersionOutcomeSchema),
	/** Past the limits of a save, the number of rows of this node that are not listed. */
	outcomesOmitted: z.number().optional(),
});
export type InstanceAiNodeVersionChange = z.infer<typeof instanceAiNodeVersionChangeSchema>;

export const instanceAiNodeVersionChangesResultSchema = z.object({
	nodeVersionChanges: z.array(instanceAiNodeVersionChangeSchema).optional(),
});
export type InstanceAiNodeVersionChangesResult = z.infer<
	typeof instanceAiNodeVersionChangesResultSchema
>;

/**
 * One entry of the setup panel checklist. Service-keyed (one row per
 * credential type, fanned out to all nodes that use it via `nodeBindings`),
 * not per-node like the wizard's `workflowSetupNodeSchema`. Carries identity
 * and requirements only — done-ness is always derived client-side (usable
 * credential exists / slot bound / parameter filled), never stored, so
 * replay, refresh, and out-of-band completion stay consistent.
 */
const setupItemBase = {
	/** Stable identity: `${workflowId}:${kind}:${key}` — key = credentialType
	 *  for credential items (`${credentialType}:${nodeName}` for generic auth
	 *  types, where one credential serves many services so items are per
	 *  node), nodeName for parameter items. */
	id: z.string(),
};

/** No 'question' kind in v1 (agent questions stay in chat); arms are additive. */
export const setupItemSchema = z.discriminatedUnion('kind', [
	z.object({
		...setupItemBase,
		kind: z.literal('credential'),
		credentialType: z.string(),
		appDisplayName: z.string().optional(),
		preferNew: z.boolean().optional(),
		nodeBindings: z.array(z.object({ nodeName: z.string() })).optional(),
		setupHint: credentialSetupHintSchema.optional(),
		/** Why the app is needed, e.g. "for the docs search". */
		reason: z.string().optional(),
	}),
	// Parameter names only — values always derive from the workflow.
	z.object({
		...setupItemBase,
		kind: z.literal('parameters'),
		nodeName: z.string(),
		parameterNames: z.array(z.string()),
	}),
]);
export type InstanceAiSetupItem = z.infer<typeof setupItemSchema>;

export const setupItemsPayloadSchema = z.object({
	workflowId: z.string().min(1).max(64),
	/** FULL current list for this workflow. Each event replaces the previous
	 *  snapshot — removal is implicit (an item absent from the next snapshot is
	 *  gone). No delta/retraction protocol. Items that fail to parse (e.g. a
	 *  kind added after this client was built) drop individually instead of
	 *  failing the whole event — deployed clients keep the items they know. */
	items: z
		.array(setupItemSchema.nullable().catch(null))
		.transform((items) => items.filter((item): item is InstanceAiSetupItem => item !== null)),
});

const workflowDraftNodeSchema = z
	.object({
		id: z.string().optional(),
		name: z.string(),
		type: z.string(),
		typeVersion: z.number(),
		position: z.tuple([z.number(), z.number()]),
		parameters: z.record(z.string(), z.unknown()).optional(),
		disabled: z.boolean().optional(),
	})
	.loose();

const workflowDraftConnectionSchema = z.object({
	node: z.string(),
	type: z.string(),
	index: z.number(),
});

/** An unsaved workflow compiled from the builder's source file, shaped for the canvas. */
export const instanceAiWorkflowDraftSchema = z.object({
	name: z.string(),
	nodes: z.array(workflowDraftNodeSchema),
	connections: z.record(
		z.string(),
		z.record(z.string(), z.array(z.array(workflowDraftConnectionSchema).nullable().optional())),
	),
	nodeGroups: z.array(nodeGroupSchema).optional(),
});
export type InstanceAiWorkflowDraft = z.infer<typeof instanceAiWorkflowDraftSchema>;

export const workflowDraftPayloadSchema = z.object({
	/** Workspace-relative source path. Identifies a draft that has no saved workflow yet. */
	filePath: z.string().min(1),
	/** The saved workflow the source file is bound to, when there is one. */
	workflowId: z.string().min(1).max(64).optional(),
	/** Increases for each draft of a file, so a client can drop a stale one. */
	revision: z.number().int().nonnegative(),
	workflow: instanceAiWorkflowDraftSchema,
});
export type InstanceAiWorkflowDraftPayload = z.infer<typeof workflowDraftPayloadSchema>;

export const WORKFLOW_DRAFT_ISSUES_MAX = 50;
export const WORKFLOW_DRAFT_ISSUE_MESSAGE_MAX_LENGTH = 500;

export const workflowDraftIssueSchema = z.object({
	code: z.string().min(1).max(100),
	message: z.string().max(WORKFLOW_DRAFT_ISSUE_MESSAGE_MAX_LENGTH),
	/** The node the issue is on. Absent for an issue of the whole workflow. */
	nodeName: z.string().optional(),
});
export type InstanceAiWorkflowDraftIssue = z.infer<typeof workflowDraftIssueSchema>;

/** The validation issues that blocked the save of one draft revision. */
export const workflowDraftIssuesPayloadSchema = z.object({
	filePath: z.string().min(1),
	revision: z.number().int().nonnegative(),
	issues: z.array(workflowDraftIssueSchema).max(WORKFLOW_DRAFT_ISSUES_MAX),
});
export type InstanceAiWorkflowDraftIssuesPayload = z.infer<typeof workflowDraftIssuesPayloadSchema>;

/** A later fact about a preference the `save_user_preference` tool saved in this run:
 *  the user edited it or undid it from the card. Appended by the card endpoints, not
 *  by the tool, and only while the card is on the latest turn. An edit names the scope
 *  and project the row now has, so the card shows a move after a reload. */
export const preferenceCardPayloadSchema = z.object({
	toolCallId: z.string(),
	preferenceId: z.string(),
	state: z.enum(['edited', 'undone']),
	content: z.string().optional(),
	scope: aiPreferenceScopeSchema.optional(),
	projectId: z.string().nullable().optional(),
});
export type PreferenceCardPayload = z.infer<typeof preferenceCardPayloadSchema>;

export const threadTitleUpdatedPayloadSchema = z.object({
	title: z.string(),
});

/**
 * What the saved AI preferences contributed to one turn.
 *
 * The turn is the only place that knows this. The settings endpoint lists every row the
 * user can see, which is a different question and a different answer: the turn reads a
 * bound project rather than all projects, the read is best effort, the feature flag can be
 * off, and a row can change between the turn and the moment somebody looks. So the chat
 * and the plus menu report this payload instead of deriving one of their own.
 *
 * An empty `preferences` array says that the turn applied none. No event at all says that
 * the code path never ran, which is a different fact.
 *
 * This schema defines that shape. The turn publishes the event that carries it.
 */
const appliedPreferenceSchema = z.object({
	/** Stable row id, so a reader can link to the preference or edit it. */
	id: z.string(),
	scope: aiPreferenceScopeSchema,
	/** Set only for a team project. A personal project reports as `user`. */
	projectId: z.string().optional(),
	projectName: z.string().optional(),
});

const appliedPreferencesBase = {
	preferences: z
		.array(appliedPreferenceSchema)
		.describe('Every preference the request carried, instance first, then personal, then projects'),
	/** Characters in the rendered block. Reviews the caps against real conversations. */
	renderedLength: z.number(),
};

/**
 * `injectedThisTurn: false` means the turn sent no new block. This happens when the block
 * text was unchanged (an earlier block in the conversation still carries it), when no
 * preferences apply, or when the preference read failed. Older stored events can also hold
 * a `carriedFromRunId` key. The schema strips it, so they still parse.
 */
export const aiPreferencesAppliedPayloadSchema = z.object({
	...appliedPreferencesBase,
	injectedThisTurn: z.boolean(),
});

export type AiPreferencesAppliedPayload = z.infer<typeof aiPreferencesAppliedPayloadSchema>;

export const skillUpdatePayloadSchema = z.object({
	skillId: z.string(),
	name: z.string().optional(),
	version: z.string().nullable(),
	/** `restored` also covers older events that resent a skill after compaction. */
	change: z.enum(['updated', 'restored', 'unavailable']),
	/** The note the model saw. Older events contain the full skill content or nothing. */
	content: z.string().optional(),
});
export type InstanceAiSkillUpdatePayload = z.infer<typeof skillUpdatePayloadSchema>;

// ---------------------------------------------------------------------------
// Event schema (Zod discriminated union — single source of truth)
// ---------------------------------------------------------------------------

const eventBase = {
	runId: z.string(),
	agentId: z.string(),
	userId: z.string().optional(),
	/** Anthropic API response ID (msg_01...) — groups events from the same LLM response. */
	responseId: z.string().optional(),
	/** Epoch ms stamped once at publish — replays (SSE reconnect, history
	 *  folds) use it to reconstruct real timing instead of "now". */
	ts: z.number().optional(),
	/** Set on events of an agent that outlives the turn that started it, such as a cloud browser task. */
	detachedFromTurn: z.boolean().optional(),
};

export const instanceAiEventSchema = z.discriminatedUnion('type', [
	z.object({ type: z.literal('run-start'), ...eventBase, payload: runStartPayloadSchema }),
	z.object({ type: z.literal('run-finish'), ...eventBase, payload: runFinishPayloadSchema }),
	z.object({ type: z.literal('agent-spawned'), ...eventBase, payload: agentSpawnedPayloadSchema }),
	z.object({
		type: z.literal('agent-completed'),
		...eventBase,
		payload: agentCompletedPayloadSchema,
	}),
	z.object({
		type: z.literal('agent-result-delivered'),
		...eventBase,
		payload: agentResultDeliveredPayloadSchema,
	}),
	z.object({
		type: z.literal('cloud-browser-window-changed'),
		...eventBase,
		payload: cloudBrowserWindowChangedPayloadSchema,
	}),
	z.object({ type: z.literal('text-delta'), ...eventBase, payload: textDeltaPayloadSchema }),
	z.object({
		type: z.literal('reasoning-delta'),
		...eventBase,
		payload: reasoningDeltaPayloadSchema,
	}),
	z.object({
		type: z.literal('tool-input-start'),
		...eventBase,
		payload: toolInputStartPayloadSchema,
	}),
	// Coalesced full text/reasoning of one streamed segment, produced by the
	// durable event log (deltas are live-only and never persisted). On replay the
	// reducer REPLACES the segment's streamed deltas, so a client that reconnects
	// mid-block cannot see partial text twice.
	z.object({ type: z.literal('text-block'), ...eventBase, payload: textDeltaPayloadSchema }),
	z.object({
		type: z.literal('reasoning-block'),
		...eventBase,
		payload: reasoningDeltaPayloadSchema,
	}),
	z.object({ type: z.literal('tool-call'), ...eventBase, payload: toolCallPayloadSchema }),
	z.object({ type: z.literal('tool-result'), ...eventBase, payload: toolResultPayloadSchema }),
	z.object({ type: z.literal('tool-error'), ...eventBase, payload: toolErrorPayloadSchema }),
	// Durable-log RFC (resilience phase): appended by the interrupted-run sweep
	// for a tool call that was in flight when the process died. Same payload
	// shape as tool-error; the effect is unverified, never re-executed blindly.
	z.object({
		type: z.literal('tool-interrupted'),
		...eventBase,
		payload: toolErrorPayloadSchema,
	}),
	z.object({
		type: z.literal('confirmation-request'),
		...eventBase,
		payload: confirmationRequestPayloadSchema,
	}),
	z.object({ type: z.literal('auto-approval'), ...eventBase, payload: autoApprovalPayloadSchema }),
	z.object({
		type: z.literal('instance-context'),
		...eventBase,
		payload: instanceContextPayloadSchema,
	}),
	z.object({ type: z.literal('skill-update'), ...eventBase, payload: skillUpdatePayloadSchema }),
	z.object({ type: z.literal('tasks-update'), ...eventBase, payload: tasksUpdatePayloadSchema }),
	z.object({ type: z.literal('setup-items'), ...eventBase, payload: setupItemsPayloadSchema }),
	z.object({
		type: z.literal('workflow-draft'),
		...eventBase,
		payload: workflowDraftPayloadSchema,
	}),
	z.object({
		type: z.literal('workflow-draft-issues'),
		...eventBase,
		payload: workflowDraftIssuesPayloadSchema,
	}),
	z.object({
		type: z.literal('preferences-applied'),
		...eventBase,
		payload: aiPreferencesAppliedPayloadSchema,
	}),
	z.object({
		type: z.literal('preference-card'),
		...eventBase,
		payload: preferenceCardPayloadSchema,
	}),
	z.object({ type: z.literal('status'), ...eventBase, payload: statusPayloadSchema }),
	z.object({ type: z.literal('error'), ...eventBase, payload: errorPayloadSchema }),
	z.object({
		type: z.literal('thread-title-updated'),
		...eventBase,
		payload: threadTitleUpdatedPayloadSchema,
	}),
]);

// ---------------------------------------------------------------------------
// Derived event types (from the schema — single source of truth)
// ---------------------------------------------------------------------------

export type InstanceAiEvent = z.infer<typeof instanceAiEventSchema>;

// Named event types as Extract aliases for consumers that need specific types
export type InstanceAiRunStartEvent = Extract<InstanceAiEvent, { type: 'run-start' }>;
export type InstanceAiRunFinishEvent = Extract<InstanceAiEvent, { type: 'run-finish' }>;
export type InstanceAiAgentSpawnedEvent = Extract<InstanceAiEvent, { type: 'agent-spawned' }>;
export type InstanceAiAgentCompletedEvent = Extract<InstanceAiEvent, { type: 'agent-completed' }>;
export type InstanceAiTextDeltaEvent = Extract<InstanceAiEvent, { type: 'text-delta' }>;
export type InstanceAiReasoningDeltaEvent = Extract<InstanceAiEvent, { type: 'reasoning-delta' }>;
export type InstanceAiToolInputStartEvent = Extract<InstanceAiEvent, { type: 'tool-input-start' }>;
export type InstanceAiToolCallEvent = Extract<InstanceAiEvent, { type: 'tool-call' }>;
export type InstanceAiToolResultEvent = Extract<InstanceAiEvent, { type: 'tool-result' }>;
export type InstanceAiToolErrorEvent = Extract<InstanceAiEvent, { type: 'tool-error' }>;
export type InstanceAiConfirmationRequestEvent = Extract<
	InstanceAiEvent,
	{ type: 'confirmation-request' }
>;
export type InstanceAiAutoApprovalEvent = Extract<InstanceAiEvent, { type: 'auto-approval' }>;
export type InstanceAiTasksUpdateEvent = Extract<InstanceAiEvent, { type: 'tasks-update' }>;
export type InstanceAiSetupItemsEvent = Extract<InstanceAiEvent, { type: 'setup-items' }>;
export type InstanceAiWorkflowDraftEvent = Extract<InstanceAiEvent, { type: 'workflow-draft' }>;
export type InstanceAiWorkflowDraftIssuesEvent = Extract<
	InstanceAiEvent,
	{ type: 'workflow-draft-issues' }
>;
export type InstanceAiPreferencesAppliedEvent = Extract<
	InstanceAiEvent,
	{ type: 'preferences-applied' }
>;
export type InstanceAiPreferenceCardEvent = Extract<InstanceAiEvent, { type: 'preference-card' }>;
export type InstanceAiStatusEvent = Extract<InstanceAiEvent, { type: 'status' }>;
export type InstanceAiErrorEvent = Extract<InstanceAiEvent, { type: 'error' }>;
export type InstanceAiThreadTitleUpdatedEvent = Extract<
	InstanceAiEvent,
	{ type: 'thread-title-updated' }
>;

// ---------------------------------------------------------------------------
// API types
// ---------------------------------------------------------------------------

/**
 * Per-file attachment ceiling, in **base64-encoded** bytes.
 *
 * The provider measures an image against its encoded size, and `data` is base64
 * (ASCII), so the string's length is exactly the quantity being limited. Stating
 * this bound in decoded bytes would set it ~4/3 too high and admit payloads the
 * provider then rejects — crashing the LLM call instead of failing validation.
 *
 * Shared so the frontend can warn pre-upload against the same value the backend
 * enforces.
 */
export const MAX_ATTACHMENT_BASE64_BYTES = 10 * 1024 * 1024;

/**
 * Budget for all attachments on a single message, in base64-encoded bytes. The
 * provider rejects requests over 32 MB in total; half of that leaves room for the
 * system prompt, replayed thread history, and tool schemas in the same request.
 */
export const MAX_TOTAL_ATTACHMENT_BASE64_BYTES = 16 * 1024 * 1024;

/**
 * Largest raw file that still fits once base64-encoded — i.e. the ceiling as a user
 * experiences it, since `File.size` and the figure their OS shows are both decoded.
 *
 * Enforcement uses the encoded limit above (that is what the provider measures), but
 * **user-facing copy must quote this**: telling someone with an 8 MB file that it
 * "exceeds the 10 MB limit" is the same decoded-vs-encoded confusion this guard exists
 * to prevent.
 */
export const MAX_ATTACHMENT_DECODED_BYTES = (MAX_ATTACHMENT_BASE64_BYTES / 4) * 3;

/** Combined ceiling across one message's attachments, as raw file size. */
export const MAX_TOTAL_ATTACHMENT_DECODED_BYTES = (MAX_TOTAL_ATTACHMENT_BASE64_BYTES / 4) * 3;

function formatMegabyteLimit(bytes: number): string {
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The per-file limit as a short label for user-facing copy, e.g. `7.5 MB`. */
export function formatAttachmentSizeLimit(): string {
	return formatMegabyteLimit(MAX_ATTACHMENT_DECODED_BYTES);
}

/** The combined per-message limit as a short label for user-facing copy, e.g. `12.0 MB`. */
export function formatTotalAttachmentSizeLimit(): string {
	return formatMegabyteLimit(MAX_TOTAL_ATTACHMENT_DECODED_BYTES);
}

/**
 * Encoded size of `decodedBytes` once base64'd: 3 bytes become 4 characters,
 * padded up to a multiple of 4.
 */
export function base64EncodedSize(decodedBytes: number): number {
	return Math.ceil(decodedBytes / 3) * 4;
}

/**
 * Whether a file of `decodedBytes` (i.e. `File.size`) would breach the per-file
 * limit once encoded.
 *
 * Use this instead of comparing a raw byte count against the limit directly: the
 * limit is denominated in encoded bytes, so a naive comparison passes files ~4/3
 * too large and defers the failure to the provider.
 */
export function exceedsAttachmentSizeLimit(decodedBytes: number): boolean {
	return base64EncodedSize(decodedBytes) > MAX_ATTACHMENT_BASE64_BYTES;
}

/** A binary file the user attached to a message (image, CSV, PDF, …). */
export const instanceAiFileAttachmentSchema = z.object({
	type: z.literal('file'),
	// This message is the copy the user actually sees for a single oversized file:
	// body validation runs before the controller, so it answers first and the
	// controller's richer per-file message never renders on this path.
	data: z.string().max(MAX_ATTACHMENT_BASE64_BYTES, {
		message: `Attachment is too large (limit ${formatAttachmentSizeLimit()}). Attach a smaller file, or resize the image before sending.`,
	}),
	mimeType: z.string().max(100),
	fileName: z.string().max(300),
});
export type InstanceAiFileAttachment = z.infer<typeof instanceAiFileAttachmentSchema>;

/**
 * A workflow reference the editor hands off to a message. Carries no bytes — the
 * agent resolves it with its tools and the FE shows it as an artifact tab.
 */
export const instanceAiWorkflowAttachmentSchema = z.object({
	type: z.literal('workflow'),
	id: z.string().min(1).max(64),
	name: z.string().max(255).optional(),
	/** Execution shown on the editor canvas at hand-off. */
	executionId: z.string().min(1).max(64).optional(),
});
export type InstanceAiWorkflowAttachment = z.infer<typeof instanceAiWorkflowAttachmentSchema>;

/**
 * An agent reference the agents page hands off to a message. Carries no bytes —
 * the agent resolves it with its tools and the FE shows it as an artifact tab.
 */
export const instanceAiAgentAttachmentSchema = z.object({
	type: z.literal('agent'),
	id: z.string().min(1).max(64),
	name: z.string().max(255).optional(),
	/** Project that owns the agent — required so the FE artifact preview can render. */
	projectId: z.string().min(1).max(64),
	/** The New Agent artifact has no persisted agent row yet. */
	pending: z.literal(true).optional(),
});
export type InstanceAiAgentAttachment = z.infer<typeof instanceAiAgentAttachmentSchema>;

export const INSTANCE_AI_APP_TARGETS_METADATA_KEY = 'instanceAiAppTargets';
export const INSTANCE_AI_PENDING_APP_TARGET_METADATA_KEY = 'instanceAiPendingAppTarget';

export const instanceAiAppTargetSchema = z.object({
	appId: z.guid(),
	projectId: z.string().min(1),
	name: z.string().max(255).optional(),
});
export type InstanceAiAppTarget = z.infer<typeof instanceAiAppTargetSchema>;

/** An app that a page hands off to a thread. A pending app has no row yet. */
export const instanceAiAppSubjectSchema = z.object({
	type: z.literal('app'),
	id: z.guid(),
	projectId: z.string().min(1).max(64),
	name: z.string().max(255).optional(),
	/** The first build creates the app under this id. */
	pending: z.literal(true).optional(),
});
export type InstanceAiAppSubject = z.infer<typeof instanceAiAppSubjectSchema>;

/**
 * An agent that a page hands off to a thread. A pending agent has no row yet.
 * It has the same shape as the agent attachment, but only the subject binds.
 */
export const instanceAiAgentSubjectSchema = instanceAiAgentAttachmentSchema;
export type InstanceAiAgentSubject = z.infer<typeof instanceAiAgentSubjectSchema>;

export const INSTANCE_AI_MCP_SERVER_TARGET_METADATA_KEY = 'instanceAiMcpServerTarget';

export const instanceAiMcpServerTargetSchema = z.object({
	serverId: z.guid(),
	projectId: z.string().min(1),
	name: z.string().max(255).optional(),
});
export type InstanceAiMcpServerTarget = z.infer<typeof instanceAiMcpServerTargetSchema>;

/** A custom MCP server that its page hands off to a thread. A thread works on one server. */
export const instanceAiMcpServerSubjectSchema = z.object({
	type: z.literal('mcpServer'),
	id: z.guid(),
	projectId: z.string().min(1).max(64),
	name: z.string().max(255).optional(),
});
export type InstanceAiMcpServerSubject = z.infer<typeof instanceAiMcpServerSubjectSchema>;

/**
 * The resource of the page that opened a thread: an agent, an app, or a custom MCP server. The
 * Assistant agent binds it in the thread metadata, so its tools work on that
 * resource and the page finds the thread again. Only the subject binds a thread:
 * an attached or mentioned resource is a reference for one turn. Add a
 * variant here, with its binding in `withThreadSubject`, for a new kind of page.
 */
export const instanceAiThreadSubjectSchema = z.discriminatedUnion('type', [
	instanceAiAgentSubjectSchema,
	instanceAiAppSubjectSchema,
	instanceAiMcpServerSubjectSchema,
]);
export type InstanceAiThreadSubject = z.infer<typeof instanceAiThreadSubjectSchema>;

const instanceAiNodeRefSchema = z.object({
	id: z.string().min(1).max(64),
	name: z.string().max(255).optional(),
});

export const MAX_INSTANCE_AI_NODES_PER_SET = 50;

const instanceAiNodeSetSchema = z.object({
	/** Ordered from the set's input side to its output side. Length 1 = a single loose node; length > 1 = a chain of connected nodes. */
	nodes: z.array(instanceAiNodeRefSchema).min(1).max(MAX_INSTANCE_AI_NODES_PER_SET),
	/** The node feeding into this set from outside it, if any (absent when the set starts at a trigger/root). */
	inputNode: instanceAiNodeRefSchema.optional(),
	/** The node this set feeds into from outside it, if any (absent when the set ends at a terminal node). */
	outputNode: instanceAiNodeRefSchema.optional(),
	/**
	 * The canvas group this set belongs to, if any. A group has a single entry/exit
	 * (no islands), so a group's own nodes selected alone always resolve to exactly
	 * one set — no merging/collapsing logic is needed elsewhere for this field.
	 */
	canvasGroupId: z.string().min(1).max(64).optional(),
	/** Paired with canvasGroupId so the model's context and the FE chip agree on the same display name. */
	canvasGroupName: z.string().max(255).optional(),
});

/**
 * A reference to one or more sets of canvas-selected nodes the editor hands off to a
 * message. Carries no bytes — the agent resolves node details via its existing
 * workflow tools; only ids/names travel here.
 */
export const instanceAiNodesAttachmentSchema = z.object({
	type: z.literal('nodes'),
	workflowId: z.string().min(1).max(64),
	/** Parent workflow display name, used to rebuild its artifact after hydration. */
	workflowName: z.string().max(255).optional(),
	sets: z.array(instanceAiNodeSetSchema).min(1).max(50),
});
export type InstanceAiNodesAttachment = z.infer<typeof instanceAiNodesAttachmentSchema>;

export const instanceAiElementAttachmentSchema = appPreviewElementSchema.extend({
	type: z.literal('element'),
	appId: z.string().min(1).max(64),
});
export type InstanceAiElementAttachment = z.infer<typeof instanceAiElementAttachmentSchema>;

/** A Gateway credits action that the user selected for a workflow or agent. */
export const instanceAiGatewayActionAttachmentSchema = z.object({
	type: z.literal('gateway-action'),
	/** The MCP registry slug, for example `n8n-connect-search-the-web`. */
	slug: z.string().min(1).max(128),
	nodeTypeName: z.string().min(1).max(255),
	title: z.string().min(1).max(255),
});
export type InstanceAiGatewayActionAttachment = z.infer<
	typeof instanceAiGatewayActionAttachmentSchema
>;

/** A resource reference attachable to a message (as opposed to a binary file). */
export const instanceAiResourceAttachmentSchema = z.discriminatedUnion('type', [
	instanceAiWorkflowAttachmentSchema,
	instanceAiAgentAttachmentSchema,
	instanceAiNodesAttachmentSchema,
	instanceAiElementAttachmentSchema,
	instanceAiGatewayActionAttachmentSchema,
]);
export type InstanceAiResourceAttachment = z.infer<typeof instanceAiResourceAttachmentSchema>;

/** Anything attachable to a message: a binary file or a resource reference. */
export const instanceAiAttachmentSchema = z.discriminatedUnion('type', [
	instanceAiFileAttachmentSchema,
	...instanceAiResourceAttachmentSchema.options,
]);
export type InstanceAiAttachment = z.infer<typeof instanceAiAttachmentSchema>;

export const instanceAiCredentialHandoffContextSchema = z.object({
	source: z.literal('credential-modal'),
	credential: z.object({
		credentialType: z.string().min(1).max(255),
		displayName: z.string().min(1).max(255),
		id: z.string().min(1).max(128).optional(),
		nodeName: z.string().min(1).max(255).optional(),
		nodeType: z.string().min(1).max(255).optional(),
		/** Guided-form input labels of a pre-filled (recipe-created) credential —
		 *  the user only pastes these values, so the thread gives where-to-find
		 *  guidance instead of configuration steps. */
		placeholderTitles: z.array(z.string().min(1).max(255)).max(20).optional(),
		/** The provider's key page from the recipe (where the user creates/copies
		 *  the secret) — distinct from documentationUrl, the n8n docs page of the
		 *  credential type. The thread directs the user there. */
		docsUrl: z.url().max(2048).optional(),
		documentationUrl: z.url().max(2048).optional(),
		oauthRedirectUrl: z.url().max(2048).optional(),
	}),
});
export type InstanceAiCredentialHandoffContext = z.infer<
	typeof instanceAiCredentialHandoffContextSchema
>;

/** Most sessions that one agent-preview hand-off can carry. */
export const AGENT_PREVIEW_HANDOFF_MAX_SESSIONS = 50;

export const instanceAiAgentPreviewHandoffContextSchema = z.object({
	source: z.literal('agent-preview'),
	agentId: z.string().min(1).max(128),
	threadId: z.string().min(1).max(128),
	executionId: z.string().min(1).max(64).optional(),
	/**
	 * More sessions of the same agent for the Assistant to read with `agent-context`.
	 * Includes `threadId` when set. Used to diagnose several flagged sessions in one turn.
	 */
	threadIds: z
		.array(z.string().min(1).max(128))
		.min(1)
		.max(AGENT_PREVIEW_HANDOFF_MAX_SESSIONS)
		.optional(),
	/** Display-only — the target agent's name, surfaced in the context chip. */
	agentName: z.string().max(128).optional(),
	/** Display-only — the target agent's personalisation icon, surfaced in the context chip. */
	agentIcon: z.string().max(64).optional(),
	/** Display-only — the preview session's title, surfaced in the context chip. */
	sessionTitle: z.string().max(200).optional(),
});
export type InstanceAiAgentPreviewHandoffContext = z.infer<
	typeof instanceAiAgentPreviewHandoffContextSchema
>;

/**
 * Sent with the setup panel's synthesized "Execute" user message. Signals the
 * agent to run a test execution of the workflow instead of treating the
 * message as a build request.
 */
export const instanceAiSetupPanelExecuteHandoffContextSchema = z.object({
	source: z.literal('setup-panel-execute'),
	workflowId: z.string().min(1).max(64),
});
export type InstanceAiSetupPanelExecuteHandoffContext = z.infer<
	typeof instanceAiSetupPanelExecuteHandoffContextSchema
>;

/** What an automated migration left for the Assistant. Display text, so every field is length-capped. */
export const instanceAiAutomatedMigrationOutcomeSchema = z.discriminatedUnion('outcome', [
	z.object({
		outcome: z.literal('refused'),
		message: z.string().min(1).max(1000),
		nodeName: z.string().min(1).max(255).optional(),
	}),
	z.object({
		outcome: z.literal('partial'),
		unmapped: z.array(z.string().min(1).max(500)).max(50),
		notes: z.array(z.string().min(1).max(1000)).max(50),
	}),
]);
export type InstanceAiAutomatedMigrationOutcome = z.infer<
	typeof instanceAiAutomatedMigrationOutcomeSchema
>;

/** Opens the Assistant on one migration report finding. The client sends ids only; the server reads the finding. */
export const instanceAiMigrationReportHandoffContextSchema = z.object({
	source: z.literal('migration-report'),
	ruleId: z.string().min(1).max(128),
	workflowId: z.string().min(1).max(64),
	automatedMigration: instanceAiAutomatedMigrationOutcomeSchema.optional(),
});
export type InstanceAiMigrationReportHandoffContext = z.infer<
	typeof instanceAiMigrationReportHandoffContextSchema
>;

// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
/**
 * How close an unpublished workflow is to running on its own, from its last test run
 * (the last full run, or else the last run of single steps):
 * - `ready`: it has a real trigger, and a full run of the current version passed without pinned data
 * - `needsTest`: it has a real trigger and a run passed, but it needs one more full test: only
 *   single steps ran, it changed after the run, or it has pinned data
 * - `manualOnly`: it has only a manual trigger and the run passed
 * - `failed`: the run failed
 */
export const UNPUBLISHED_WORKFLOWS_REMINDER_WORKFLOW_STATUSES = [
	'ready',
	'needsTest',
	'manualOnly',
	'failed',
] as const;
export type UnpublishedWorkflowsReminderWorkflowStatus =
	(typeof UNPUBLISHED_WORKFLOWS_REMINDER_WORKFLOW_STATUSES)[number];

/** The PostHog flag of the unpublished workflows reminder experiment. The editor and the server read it. */
export const UNPUBLISHED_WORKFLOWS_REMINDER_FLAG = '160_unpublished_workflows_reminder';

/** A workflow that the unpublished workflows reminder can offer. */
export interface UnpublishedWorkflowsReminderCandidate {
	id: string;
	name: string;
	/** ISO date. */
	updatedAt: string;
	status: UnpublishedWorkflowsReminderWorkflowStatus;
	/** ISO date of the test run that decided the status. */
	testedAt: string;
}

export interface UnpublishedWorkflowsReminderCandidatesResponse {
	workflows: UnpublishedWorkflowsReminderCandidate[];
	/** The user had a successful production run of a workflow before this check. */
	userActivated: boolean;
}

/** The workflows that the last modal showed, with their current status, in the order of the modal. */
export interface UnpublishedWorkflowsReminderShownResponse {
	workflows: UnpublishedWorkflowsReminderCandidate[];
}

/**
 * Opens the Assistant on one workflow from the unpublished workflows reminder.
 * The server reads the status of the workflow itself.
 */
export const instanceAiUnpublishedWorkflowsReminderHandoffContextSchema = z.object({
	source: z.literal('unpublished-workflows-reminder'),
	workflowId: z.string().min(1).max(64),
});
export type InstanceAiUnpublishedWorkflowsReminderHandoffContext = z.infer<
	typeof instanceAiUnpublishedWorkflowsReminderHandoffContextSchema
>;
// EOF Experiment cleanup

export const instanceAiHandoffContextSchema = z.discriminatedUnion('source', [
	instanceAiCredentialHandoffContextSchema,
	instanceAiAgentPreviewHandoffContextSchema,
	instanceAiSetupPanelExecuteHandoffContextSchema,
	instanceAiMigrationReportHandoffContextSchema,
	instanceAiUnpublishedWorkflowsReminderHandoffContextSchema, // Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
]);
export type InstanceAiHandoffContext = z.infer<typeof instanceAiHandoffContextSchema>;

/**
 * One preview tab in the current Instance AI thread. Ids and names only — the
 * agent resolves contents with its tools. Cap matches the send-message field.
 */
export const instanceAiThreadArtifactSchema = z.object({
	type: assistantArtifactTypeSchema,
	id: z.string().min(1).max(64),
	name: z.string().max(255).optional(),
	projectId: z.string().min(1).max(64).optional(),
	pending: z.literal(true).optional(),
	archived: z.literal(true).optional(),
	/** Execution that the preview of a workflow tab shows. */
	executionId: z.string().min(1).max(64).optional(),
});
export type InstanceAiThreadArtifact = z.infer<typeof instanceAiThreadArtifactSchema>;

/**
 * The tabs open in the thread view, plus which tab is focused when the preview is open.
 * An empty list means no tabs are open.
 */
export const instanceAiThreadArtifactsContextSchema = z.object({
	artifacts: z.array(instanceAiThreadArtifactSchema).max(20),
	activeId: z.string().min(1).max(64).optional(),
});
export type InstanceAiThreadArtifactsContext = z.infer<
	typeof instanceAiThreadArtifactsContextSchema
>;

export const instanceAiPromptConfigurationSchema = z.object({
	version: z.string(),
	systemPromptVersion: z.string(),
	skillVariants: z.array(z.string()),
	skillsHash: z.string(),
	fallbackFrom: z.string().optional(),
});
export type InstanceAiPromptConfiguration = z.infer<typeof instanceAiPromptConfigurationSchema>;

export const MAX_INSTANCE_AI_ATTACHMENTS_PER_MESSAGE = 10;

// Shared by the send-message request and the eval overrides of an Assistant agent thread.
const instanceAiPromptVersionSchema = z.string().trim().min(1).max(128);

export class InstanceAiSendMessageRequest extends Z.class({
	message: z.string().prefault(''),
	attachments: z
		.array(instanceAiAttachmentSchema)
		.max(MAX_INSTANCE_AI_ATTACHMENTS_PER_MESSAGE)
		.optional(),
	context: instanceAiHandoffContextSchema.optional(),
	/** Preview tabs in this thread. The server injects them as a per-turn index. */
	threadArtifacts: instanceAiThreadArtifactsContextSchema.optional(),
	timeZone: TimeZoneSchema,
	pushRef: z.string().optional(),
	/** Whether the client renders the Browser Use entry in the + menu for this
	 *  user. Its device support is only visible there. Omit to advertise none.
	 *  The backend still applies the admin switch, so this can only narrow. */
	browserUseAvailable: z.boolean().optional(),
	/**
	 * The resource of the page that opened the thread. The Assistant agent binds
	 * the thread to it. Sending it again changes nothing, so a page can send it
	 * with each message. The current runtime binds before the thread opens and
	 * does not read it.
	 */
	subject: instanceAiThreadSubjectSchema.optional(),
	/** Pin a published prompt profile. */
	promptVersion: instanceAiPromptVersionSchema.optional(),
	/** Eval override: observer threshold for THIS thread, so driving compaction
	 *  for one case does not lower it for every conversation on the instance. */
	observerThresholdTokens: z.number().int().min(1000).max(1_000_000).optional(),
}) {}

export class InstanceAiCorrectTaskRequest extends Z.class({
	message: z.string().min(1),
}) {}

/**
 * The user hands a cloud browser back to its agent, with what they changed. `shouldSaveLogin`
 * determines whether the login should be saved, after asking the user.
 */
export class InstanceAiCloudBrowserReturnControlRequest extends Z.class({
	note: z.string().trim().max(2000).optional(),
	shouldSaveLogin: z.boolean().optional(),
}) {}

/**
 * The browser is back with its agent. `loginWillBeSaved` is false when the user did not ask to
 * save the login, or when the server could not tell where they signed in.
 */
export interface InstanceAiCloudBrowserReturnControlResponse {
	ok: true;
	loginWillBeSaved: boolean;
}

/** A login the user saved in the cloud browser, for one site. Dates are ISO strings. */
export interface InstanceAiSavedLogin {
	id: string;
	/** The registrable domain the login is for, for example "linkedin.com". */
	domain: string;
	savedAt: string;
	lastUsedAt: string;
}

export interface InstanceAiSavedLoginsResponse {
	savedLogins: InstanceAiSavedLogin[];
}

/**
 * The login the user can save now, before they give control back. `domain` is the site of the
 * login. It is not set when the user cannot save a login, for example when the current page is on
 * another site.
 */
export interface InstanceAiCloudBrowserLoginToSaveResponse {
	domain?: string;
	/** ISO date of the user's saved login for the site, which a save replaces. */
	replacesSavedLoginFrom?: string;
}

/**
 * Entry-point taxonomy for Instance AI thread creation. Every new entry point
 * must register a value here — `InstanceAiEnsureThreadRequest.source` requires
 * it, so missing values fail at the API boundary.
 *
 * - `website-template` — deep-link from n8n.io template pages (`/assistant/new?templateId=…`)
 * - `template-view` — "Start with AI" from the in-app template preview
 * - `canvas_action_button` — Instance AI button on the workflow canvas
 * - `canvas_choice_prompt` — empty-canvas choice prompt that opens Instance AI
 * - `node_error_view` — "Ask AI" from a node error / failed-execution view
 * - `node_version_banner` - "Fix with Assistant" on the banner that shows after a node version change
 * - `workflow_menu` - "Review with Assistant" in the workflow editor's menu
 * - `workflow_error_nudge` — nudge on a workflow error toast that opens the Assistant to fix the run
 * - `credential_edit` — credential setup help from the credential edit modal
 * - `credentials_list` — credential setup help from the credentials list
 * - `executions_list` — "Fix with Assistant" in the menu of a failed execution in the executions list
 * - `execution_preview` — "Fix with Assistant" in the header of a failed execution preview
 * - `agent_builder_page` — Instance AI hand-off from the agent builder
 * - `app_builder_page` — Instance AI hand-off from the app builder
 * - `mcp_server_page` — the Assistant panel or hand-off of a custom MCP server page
 * - `agent_preview` — send a preview chat session to Instance AI
 * - `self_healing_result` — continue from a saved Assistant report in the Inbox
 * - `migration_report`: fix one finding of the major-version migration report
 * - `unpublished_workflows_reminder` — a workflow button in the unpublished workflows reminder (modal or workflow card).
 *   Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
 * - `assistant_page` — first message typed on the Instance AI empty/home page
 * - `onboarding` — seeded "Welcome to n8n" thread for a new user; the greeting is stored before the first user turn
 * - `preferences_empty_state` — "Suggest preferences" on the empty AI preferences page
 * - `empty_canvas_composer` — prompt sent from the composer on an empty canvas (experiment 158)
 * - `evals` — Instance AI evaluation harness / offline eval runners
 * - `playwright` — Playwright E2E helpers that create threads via the REST API
 * Experiment cleanup: remove with openWorkflowInAssistant.
 * - `workflow_list_auto` — treatment redirect: a workflow list card opened in the assistant by default
 * - `workflow_list_button` — deliberate "Edit with n8n Assistant" button on a workflow list card
 */
export const INSTANCE_AI_THREAD_SOURCES = [
	'website-template',
	'template-view',
	'canvas_action_button',
	'canvas_choice_prompt',
	'node_error_view',
	'node_version_banner',
	'workflow_menu',
	'workflow_error_nudge',
	'credential_edit',
	'credentials_list',
	'executions_list',
	'execution_preview',
	'agent_builder_page',
	'app_builder_page',
	'mcp_server_page',
	'agent_preview',
	'self_healing_result',
	'migration_report',
	'unpublished_workflows_reminder', // Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
	'assistant_page',
	'onboarding',
	'preferences_empty_state', // Experiment cleanup (127_preferences_empty_state)
	'empty_canvas_composer', // Experiment cleanup (158_build_manually_by_default)
	// Experiment cleanup: remove with openWorkflowInAssistant.
	'workflow_list_auto',
	'workflow_list_button',
	'evals',
	'playwright',
] as const;
export type InstanceAiThreadSource = (typeof INSTANCE_AI_THREAD_SOURCES)[number];

/** Read-path fallback for threads created before source was required. */
export const INSTANCE_AI_THREAD_SOURCE_FALLBACK = 'unknown';
export type InstanceAiThreadSourcePersisted =
	| InstanceAiThreadSource
	| typeof INSTANCE_AI_THREAD_SOURCE_FALLBACK;

/**
 * Pre-fill taxonomy for Instance AI messages. A pre-fill is message text n8n
 * wrote, not text the user typed: the opener a failed execution, a credential
 * modal, a template card or a suggestion chip puts in the composer. Analytics
 * used to recover the type by string-matching the message body, which broke
 * silently every time a catalog was reworded, so the client states it instead.
 *
 * Every new pre-fill surface must register a value here. The editor's send
 * boundary requires an authorship and its catalogs must declare a type, so a
 * surface that skips this fails typecheck rather than reporting untagged
 * messages. Reported on `User sent builder message` as `prefill_type`.
 *
 * - `handoff_self_healing_report` — continue from a self-healing report in the Inbox
 * - `handoff_execution_error` — "Ask AI" on a failed execution or node error
 * - `handoff_credential_setup` — credential help from the editor, credentials
 *   list, or the workflow artifact in a live thread
 * - `handoff_fix_with_ai` — the in-thread fix-with-AI offer after a failed run
 * - `handoff_setup_panel_execute` — the setup panel's Execute button; lands
 *   mid-thread rather than as a first message
 * - `handoff_agent_change_request` — agent builder hand-off: a fix request or a
 *   change request, dropped into the composer
 * - `handoff_migration_report`: fix one migration report finding, from the
 *   finding row or after an automated migration left work behind
 * - `handoff_node_version_change` - the values and defaults that a node version
 *   change left behind, from the banner in the node settings
 * - `handoff_workflow_review` - a review of the whole workflow, from "Review with
 *   Assistant" in the workflow editor's menu
 * - `handoff_unpublished_workflows_reminder` — get one workflow from the unpublished workflows reminder running
 * - `cloud_onboarding_build` — a Cloud onboarding prompt the owner chooses to send or edit
 * - `template_adjustment` — "start from this template and help me adapt it",
 *   from the in-app template preview or an n8n.io deep link
 * - `template_example` — a featured example card on the empty state
 * - `suggestion_catalog` — a suggestion chip from any catalog; the entry id
 *   travels separately and is already catalog-prefixed
 * - `v1_opener` — the original empty-state openers ("I want to build a new
 *   workflow…")
 * - `workflow_attachment_opener` — legacy: a workflow opened in the assistant
 *   used to send an empty message so the editor context would greet. New
 *   hand-offs stash the attachment and wait for the user's first prompt.
 * - `contextual_followup` — the follow-up the composer offers as a placeholder
 *   after a build, accepted with Tab; lands mid-thread
 * - `preferences_suggestion` — the "Suggest preferences" message from the empty
 *   AI preferences page, put in the composer for the user to send
 * - `post_publish_error_notifications`: "Set up error notifications" in the card
 *   that the thread shows after the agent publishes a workflow; lands mid-thread
 */
export const INSTANCE_AI_PREFILL_TYPES = [
	'handoff_self_healing_report',
	'handoff_execution_error',
	'handoff_credential_setup',
	'handoff_fix_with_ai',
	'handoff_setup_panel_execute',
	'handoff_agent_change_request',
	'handoff_migration_report',
	'handoff_node_version_change',
	'handoff_workflow_review',
	'handoff_unpublished_workflows_reminder', // Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
	// Experiment cleanup (162_onboarding_builds_prompt)
	'cloud_onboarding_build',
	// EOF Experiment cleanup
	'template_adjustment',
	'template_example',
	'suggestion_catalog',
	'v1_opener',
	'workflow_attachment_opener',
	'contextual_followup',
	'preferences_suggestion', // Experiment cleanup (127_preferences_empty_state)
	'mcp_server_build_prompt',
	'mcp_server_suggestion',
	'post_publish_error_notifications',
	'gateway_actions_offer', // Experiment cleanup (171_gateway_credits_adoption_nudges)
] as const;
export type InstanceAiPrefillType = (typeof INSTANCE_AI_PREFILL_TYPES)[number];

/**
 * Read-path fallback, mirroring `INSTANCE_AI_THREAD_SOURCE_FALLBACK`. Only
 * reachable for a pre-fill a previous deploy stashed in the browser, which
 * carries no type. Deliberately outside `INSTANCE_AI_PREFILL_TYPES` so a new
 * surface cannot declare it.
 */
export const INSTANCE_AI_PREFILL_TYPE_FALLBACK = 'unknown';
export type InstanceAiPrefillTypeReported =
	| InstanceAiPrefillType
	| typeof INSTANCE_AI_PREFILL_TYPE_FALLBACK;

/**
 * Payload for putting n8n-authored text into the composer without sending it.
 * The submit attributes the message using `prefillType` (and optional
 * `prefillId`), so pre-fills must go through this shape rather than plain
 * `setText`.
 */
export interface InstanceAiPrefillPayload {
	text: string;
	prefillType: InstanceAiPrefillTypeReported;
	prefillId?: string;
}

export const INSTANCE_AI_THREAD_ORIGINS = ['internal', 'external'] as const;
export type InstanceAiThreadOrigin = (typeof INSTANCE_AI_THREAD_ORIGINS)[number];

const instanceAiSourceContextSchema = z
	.record(z.string(), z.unknown())
	.refine((value) => JSON.stringify(value).length <= 2048, {
		message: 'sourceContext exceeds the maximum allowed size',
	});

export class InstanceAiEnsureThreadRequest extends Z.class({
	threadId: z.guid().optional(),
	projectId: z.string().min(1),
	source: z.enum(INSTANCE_AI_THREAD_SOURCES),
	origin: z.enum(INSTANCE_AI_THREAD_ORIGINS).optional(),
	sourceContext: instanceAiSourceContextSchema.optional(),
}) {}

/**
 * Persist the pending new-agent artifact a thread has open: creates the agent
 * under the id the frontend minted, or adopts it when a concurrent writer got
 * there first, and binds it to the thread in the same request.
 */
export class InstanceAiPersistPendingAgentRequest extends Z.class({
	parentFolderId: z.string().min(1).max(36).nullable().optional(),
	projectId: z.string().min(1),
	agentId: clientMintedAgentIdSchema,
	name: z.string().min(1),
	config: z.record(z.string(), z.unknown()).optional(),
}) {}

export class InstanceAiEventsQuery extends Z.class({
	lastEventId: z.coerce.number().int().nonnegative().optional(),
}) {}

/** Ceilings for a single thread-history read: `limit` bounds the rows (and the
 *  tree hydration hanging off them) one request can pull, `page` bounds the
 *  offset scan behind it. Both sit above any real client — the UI's largest page
 *  is 100 messages, and it loads older pages with `cursor`, not `page` — so they
 *  only ever bite a hand-crafted request. */
export const INSTANCE_AI_THREAD_MESSAGES_DEFAULT_LIMIT = 50;
export const INSTANCE_AI_THREAD_MESSAGES_MAX_LIMIT = 200;
export const INSTANCE_AI_THREAD_MESSAGES_MAX_PAGE = 1000;

export class InstanceAiThreadMessagesQuery extends Z.class({
	limit: z.coerce
		.number()
		.int()
		.min(1)
		.max(INSTANCE_AI_THREAD_MESSAGES_MAX_LIMIT)
		.prefault(INSTANCE_AI_THREAD_MESSAGES_DEFAULT_LIMIT),
	/** Offset paging for `raw` reads. Rich reads page with `cursor`. */
	page: z.coerce.number().int().nonnegative().max(INSTANCE_AI_THREAD_MESSAGES_MAX_PAGE).prefault(0),
	/** `nextCursor` of the previous rich read: returns the messages before it. */
	cursor: z.string().min(1).max(512).optional(),
	raw: z.enum(['true', 'false']).optional(),
}) {}

export interface InstanceAiSendMessageResponse {
	runId: string;
}

/**
 * Both preference-card endpoints hand back the fact they published, so the card
 * that called them renders the new state at once instead of waiting for the
 * stream to deliver the same fact. Applying it twice sets the same fields.
 */
export interface InstanceAiPreferenceCardUndoResponse {
	ok: true;
	event: InstanceAiPreferenceCardEvent;
}

export interface InstanceAiPreferenceCardEditResponse {
	preference: AiPreferenceDto;
	event: InstanceAiPreferenceCardEvent;
}

/**
 * Why a run was refused admission, sent as `meta.reason` on the 429 so the editor can
 * tell the two cases apart. They need different copy and different advice: an instance
 * limit is transient and not the user's fault, so retrying is right; a user limit means
 * they already have runs in flight and retrying is exactly wrong.
 */
export const INSTANCE_AI_RUN_LIMIT_REASONS = ['user_run_limit', 'instance_run_limit'] as const;

export type InstanceAiRunLimitReason = (typeof INSTANCE_AI_RUN_LIMIT_REASONS)[number];

export type InstanceAiRunLimitMeta = {
	reason: InstanceAiRunLimitReason;
	limit: number;
};

// ---------------------------------------------------------------------------
// Frontend store types (shared so both sides agree on structure)
// ---------------------------------------------------------------------------

export type InstanceAiConfirmation = Omit<
	InstanceAiConfirmationRequestPayload,
	'toolCallId' | 'toolName' | 'args'
> & { expired?: boolean };

export interface InstanceAiToolCallState {
	/** Owning run, retained when a message group resumes. */
	runId?: string;
	toolCallId: string;
	toolName: string;
	args: Record<string, unknown>;
	result?: unknown;
	error?: string;
	/** True when the run ended with the call in flight, so its effect is unverified. */
	interrupted?: true;
	isLoading: boolean;
	renderHint?:
		| 'tasks'
		| 'builder'
		| 'researcher'
		| 'data-table'
		| 'eval-setup'
		| 'skill'
		| 'default';
	confirmation?: InstanceAiConfirmation;
	confirmationStatus?: 'pending' | 'approved' | 'denied';
	/** Set when Auto mode ran the call without showing its approval card. */
	autoApproval?: { message: string; reason: string; decidedBy: InstanceAiAutoApprovalDecider };
	/** Set by a `preference-card` fact; absent means the tool result is the state. */
	preferenceCard?: {
		state: 'edited' | 'undone';
		content?: string;
		scope?: AiPreferenceScope;
		projectId?: string | null;
	};
	startedAt?: string;
	completedAt?: string;
}

export type InstanceAiTimelineEntry =
	| { type: 'text'; content: string; responseId?: string }
	| { type: 'reasoning'; content: string; responseId?: string }
	| { type: 'tool-call'; toolCallId: string; responseId?: string }
	| { type: 'child'; agentId: string; responseId?: string }
	| ({ type: 'skill-update'; runId: string; responseId?: string } & InstanceAiSkillUpdatePayload)
	/** Store the context summary in the timeline so normal history replay restores it. */
	| {
			type: 'instance-context';
			/** Match by run ID so each follow-up updates its own row. */
			runId: string;
			injection: InstanceContextInjection;
			/** Absent until the run finishes. */
			reach?: InstanceContextReach;
			responseId?: string;
	  };

export interface InstanceAiAgentNode {
	/** Owning run. The root updates this ID when a follow-up starts. */
	runId?: string;
	/** Root-only terminal facts for reconnect and history hydration. */
	eventLifecycle?: InstanceAiEventLifecycle;
	agentId: string;
	role: string;
	tools?: string[];
	/** Background task ID — present only for background agents. */
	taskId?: string;
	/** The agent outlives the run that started it, so the run's end does not end it. */
	detachedFromTurn?: boolean;
	/** Agent kind for card dispatch (builder, data-table, eval-setup). */
	kind?: InstanceAiAgentKind;
	/** Current activity for the Agent card. */
	activity?: InstanceAiAgentActivity;
	/** Whether this sub-agent changed its Agent. */
	agentChange?: InstanceAiAgentChange;
	/** A finished background agent whose result reached the orchestrator in a later run. */
	resultDelivered?: boolean;
	/** Counts the current window changes of a cloud browser agent, so its live view is fetched again. */
	cloudBrowserWindowChanges?: number;
	/** Short display title, e.g. "Building workflow". */
	title?: string;
	/** Brief task description for distinguishing sibling agents. */
	subtitle?: string;
	/** Full task description for tooltip/details. */
	goal?: string;
	/** Resource this agent works on. */
	targetResource?: InstanceAiTargetResource;
	/** Transient status message (e.g. "Recalling conversation..."). Cleared when empty. */
	statusMessage?: string;
	status: InstanceAiAgentStatus;
	textContent: string;
	/**
	 * Full concatenated reasoning across the run. Kept as an aggregate for
	 * previews and old snapshots — per-stage reasoning lives in `timeline`.
	 */
	reasoning: string;
	toolCalls: InstanceAiToolCallState[];
	children: InstanceAiAgentNode[];
	/** Chronological ordering of text/reasoning segments, tool calls, and sub-agents. */
	timeline: InstanceAiTimelineEntry[];
	/** Latest task list — updated by tasks-update events. */
	tasks?: TaskList;
	/**
	 * Latest setup-panel snapshot per workflow — updated by setup-items events
	 * (last event wins per workflowId). Thread-level state: always folded onto
	 * the ROOT node so history restore, which reads the tree root, sees it
	 * regardless of which agent emitted.
	 */
	setupItemsByWorkflowId?: Record<string, InstanceAiSetupItem[]>;
	/** Latest setup announcement, including its emitting agent and replay-stable time. */
	latestSetupAnnouncement?: { workflowId: string; agentId: string; timestamp: string };
	result?: string;
	error?: string;
	errorDetails?: {
		statusCode?: number;
		/** Mirrors {@link errorPayloadSchema} `code` — lets the UI render a tailored error
		 *  state. A plain string (not the enum) so an unrecognized code from a newer
		 *  service is preserved; recognized codes are matched via isKnownInstanceAiErrorCode. */
		code?: string;
		provider?: string;
		technicalDetails?: string;
	};
	/** Why a `cancelled` run stopped — lets the UI attribute it (user vs timeout vs shutdown). */
	cancellationReason?: InstanceAiCancellationReason;
	/** Root only. When the first run of the message started, as an ISO string. */
	startedAt?: string;
	/** Root only. When the last run of the message finished, as an ISO string. */
	completedAt?: string;
}

/** Semantic cause of a cancelled run, mapped from the backend's run-finish reason. */
export type InstanceAiCancellationReason = 'user' | 'timeout' | 'shutdown' | 'interrupted';

export interface InstanceAiMessage {
	id: string;
	runId?: string;
	/** Stable group ID across auto-follow-up runs within one user turn. */
	messageGroupId?: string;
	/** All runIds in this message group — used to rebuild routing table on restore. */
	runIds?: string[];
	role: 'user' | 'assistant';
	createdAt: string;
	content: string;
	reasoning: string;
	isStreaming: boolean;
	agentTree?: InstanceAiAgentNode;
	attachments?: InstanceAiAttachment[];
	/** Structured handoff context reconstructed from a stored user message. */
	context?: InstanceAiHandoffContext;
}

export interface InstanceAiThreadSummary {
	id: string;
	title: string;
	createdAt: string;
	updatedAt: string;
	metadata?: Record<string, unknown>;
}

export type InstanceAiSSEConnectionState =
	| 'disconnected'
	| 'connecting'
	| 'connected'
	| 'reconnecting';

// ---------------------------------------------------------------------------
// Thread Inspector types (debug panel — raw agent memory inspection)
// ---------------------------------------------------------------------------

export interface InstanceAiThreadInfo {
	id: string;
	title?: string;
	resourceId: string;
	projectId?: string;
	createdAt: string;
	updatedAt: string;
	metadata?: Record<string, unknown>;
}

export interface InstanceAiThreadListResponse {
	threads: InstanceAiThreadInfo[];
	total: number;
	page: number;
	hasMore: boolean;
}

export class InstanceAiThreadHistoryQuery extends Z.class({
	limit: z.coerce.number().int().min(1).max(100).prefault(30),
	search: threadTitleSearchSchema,
	cursor: z.string().min(1).max(256).optional(),
}) {}

export interface InstanceAiThreadHistoryResponse {
	threads: InstanceAiThreadInfo[];
	nextCursor: string | null;
	hasMore: boolean;
}

export interface InstanceAiEnsureThreadResponse {
	thread: InstanceAiThreadInfo;
	created: boolean;
}

export interface InstanceAiStoredMessage {
	id: string;
	role: string;
	content: unknown;
	type?: string;
	createdAt: string;
}

export interface InstanceAiThreadMessagesResponse {
	messages: InstanceAiStoredMessage[];
	threadId: string;
}

// ---------------------------------------------------------------------------
// Run debug buffer (dev panel — orchestrator LLM steps + workflow code)
// ---------------------------------------------------------------------------

export interface InstanceAiRunDebugSummary {
	runId: string;
	threadId: string;
	startedAt: number;
	stepCount: number;
	workflowCodeCount: number;
	label?: string;
}

export interface InstanceAiRunDebugStep {
	stepNumber: number;
	input?: Record<string, unknown>;
	output?: Record<string, unknown>;
}

export interface InstanceAiRunDebugWorkflowCodeSnapshot {
	code: string;
	source: 'full-code' | 'patch';
	patches?: unknown;
	workflowId?: string;
	toolCallId?: string;
	success: boolean;
	errors?: string[];
	capturedAt: number;
}

export interface InstanceAiRunDebugResponse {
	threadId: string;
	runId: string;
	startedAt: number;
	label?: string;
	steps: InstanceAiRunDebugStep[];
	workflowCode: InstanceAiRunDebugWorkflowCodeSnapshot[];
}

export interface InstanceAiThreadDebugRunsResponse {
	runs: InstanceAiRunDebugSummary[];
	threadId: string;
}

// ---------------------------------------------------------------------------
// Rich messages response (session-restored view with agent trees)
// ---------------------------------------------------------------------------

export interface InstanceAiRichMessagesResponse {
	threadId: string;
	projectId?: string;
	messages: InstanceAiMessage[];
	/** Pass as `cursor` to load the older messages. Absent when the page reaches the start of the thread. */
	nextCursor?: string;
	/** Next SSE event ID for this thread — use as cursor to avoid replaying events already covered by these messages. */
	nextEventId: number;
	/**
	 * The latest `preferences-applied` fact of the thread, so a reopened thread can show
	 * which preferences its last turn carried. Absent when no turn has reported any.
	 */
	appliedPreferences?: AiPreferencesAppliedPayload;
}

// ---------------------------------------------------------------------------
// Thread status response (detached task visibility)
// ---------------------------------------------------------------------------

export const INSTANCE_AI_MEMORY_TASK_WAIT_TIMEOUT_MS = 30_000;

export type InstanceAiMemoryTaskKind = 'observer' | 'reflector';

export type InstanceAiMemoryTaskStatus = 'queued' | 'running';

export interface InstanceAiMemoryTaskSnapshot {
	taskId: string;
	taskKind: InstanceAiMemoryTaskKind;
	status: InstanceAiMemoryTaskStatus;
	startedAt?: number;
}

export interface InstanceAiThreadStatusResponse {
	promptConfiguration?: InstanceAiPromptConfiguration;
	hasActiveRun: boolean;
	isSuspended: boolean;
	runId?: string;
	backgroundTasks: Array<{
		taskId: string;
		role: string;
		agentId: string;
		status: 'running' | 'completed' | 'failed' | 'cancelled';
		startedAt: number;
		/** The runId this background task belongs to — used for run-sync on reconnect. */
		runId?: string;
		/** The messageGroupId this task was spawned under. */
		messageGroupId?: string;
		/** The task keeps running after its turn has ended, and the turn does not stay live for it. */
		detachedFromTurn?: boolean;
	}>;
	/** In-flight observational-memory jobs (observer/reflector). Used by eval harnesses. */
	memoryTasks?: InstanceAiMemoryTaskSnapshot[];
}

export interface InstanceAiConfirmResponse {
	ok: true;
	runId?: string;
}

// ---------------------------------------------------------------------------
// Shared utility: maps tool names to render hints (used by both FE and BE)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Settings types (runtime-configurable subset of InstanceAiConfig)
// ---------------------------------------------------------------------------

export const instanceAiPermissionModeSchema = z.enum([
	'require_approval',
	'always_allow',
	'blocked',
]);

export type InstanceAiPermissionMode = z.infer<typeof instanceAiPermissionModeSchema>;

const instanceAiPermissionsSchema = z.object({
	createWorkflow: instanceAiPermissionModeSchema,
	updateWorkflow: instanceAiPermissionModeSchema,
	runWorkflow: instanceAiPermissionModeSchema,
	publishWorkflow: instanceAiPermissionModeSchema,
	deleteWorkflow: instanceAiPermissionModeSchema,
	createCredential: instanceAiPermissionModeSchema,
	deleteCredential: instanceAiPermissionModeSchema,
	createFolder: instanceAiPermissionModeSchema,
	deleteFolder: instanceAiPermissionModeSchema,
	moveWorkflowToFolder: instanceAiPermissionModeSchema,
	tagWorkflow: instanceAiPermissionModeSchema,
	createDataTable: instanceAiPermissionModeSchema,
	deleteDataTable: instanceAiPermissionModeSchema,
	mutateDataTableSchema: instanceAiPermissionModeSchema,
	mutateDataTableRows: instanceAiPermissionModeSchema,
	cleanupTestExecutions: instanceAiPermissionModeSchema,
	fetchUrl: instanceAiPermissionModeSchema,
	webSearch: instanceAiPermissionModeSchema,
	restoreWorkflowVersion: instanceAiPermissionModeSchema,
	executeNode: instanceAiPermissionModeSchema,
	mcpRead: instanceAiPermissionModeSchema,
	mcpWrite: instanceAiPermissionModeSchema,
	createPreference: instanceAiPermissionModeSchema,
	createSkill: instanceAiPermissionModeSchema,
	updateSkill: instanceAiPermissionModeSchema,
	deleteSkill: instanceAiPermissionModeSchema,
	deleteMcpServer: instanceAiPermissionModeSchema,
});

export type InstanceAiPermissions = z.infer<typeof instanceAiPermissionsSchema>;

export const DEFAULT_INSTANCE_AI_PERMISSIONS: InstanceAiPermissions = {
	createWorkflow: 'require_approval',
	updateWorkflow: 'require_approval',
	runWorkflow: 'require_approval',
	publishWorkflow: 'require_approval',
	deleteWorkflow: 'require_approval',
	createCredential: 'require_approval',
	deleteCredential: 'require_approval',
	createFolder: 'require_approval',
	deleteFolder: 'require_approval',
	moveWorkflowToFolder: 'require_approval',
	tagWorkflow: 'require_approval',
	createDataTable: 'require_approval',
	deleteDataTable: 'require_approval',
	mutateDataTableSchema: 'require_approval',
	mutateDataTableRows: 'require_approval',
	cleanupTestExecutions: 'require_approval',
	fetchUrl: 'require_approval',
	webSearch: 'require_approval',
	restoreWorkflowVersion: 'require_approval',
	executeNode: 'require_approval',
	mcpRead: 'always_allow',
	mcpWrite: 'require_approval',
	// The save_user_preference tool writes first and lets the user edit or undo
	// from the chat card, so there is no approval step for require_approval to
	// gate. always_allow is the only workable default; blocked is the feature off.
	createPreference: 'always_allow',
	createSkill: 'require_approval',
	updateSkill: 'require_approval',
	deleteSkill: 'require_approval',
	deleteMcpServer: 'require_approval',
};

/**
 * Permission keys that remain active when branchReadOnly is enabled.
 *
 * These overrides control assistant permissions, not backend authorization.
 * Backend entry points must enforce instance protection separately. The instance
 * MCP server permits only reads and production workflow executions on protected instances.
 *
 * This set mirrors n8n's own backend permission model for protected branches:
 * publish/unpublish, credential delete/update, and workflow update have no
 * hard backend lockout — only project-scope gates. branchReadOnly is a
 * UX-level nudge toward the source-control sync workflow, not a global write
 * block. Skill writes and data-table schema changes have a hard backend lockout.
 * Row writes stay allowed because source control does not carry row data.
 * Trimming this set would make the AI
 * stricter than human users on the same instance.
 *
 * When changing this set, also update the read-only section in
 * `packages/@n8n/instance-ai/src/agent/system-prompt.ts` (`getReadOnlySection`).
 */
const BRANCH_READ_ONLY_SAFE_PERMISSIONS: ReadonlySet<keyof InstanceAiPermissions> = new Set([
	'fetchUrl',
	'webSearch',
	'mcpRead',
	'mcpWrite',
	'publishWorkflow',
	'createCredential',
	'deleteCredential',
	'restoreWorkflowVersion',
	'mutateDataTableRows',
	// Source control does not carry custom MCP servers.
	'deleteMcpServer',
]);

/** Returns a copy of permissions with all write operations set to 'blocked',
 *  except for the safelisted ones that are allowed on read-only instances. */
export function applyBranchReadOnlyOverrides(
	permissions: InstanceAiPermissions,
): InstanceAiPermissions {
	const overridden = { ...permissions };
	for (const key of Object.keys(overridden) as Array<keyof InstanceAiPermissions>) {
		if (!BRANCH_READ_ONLY_SAFE_PERMISSIONS.has(key)) {
			overridden[key] = 'blocked';
		}
	}
	return overridden;
}

export function resolveInstanceAiPermissions(
	persisted: Partial<InstanceAiPermissions>,
): InstanceAiPermissions {
	const resolved = { ...DEFAULT_INSTANCE_AI_PERMISSIONS, ...persisted };
	// Only a saved block carries over; inheriting always_allow would widen the grant.
	if (persisted.executeNode === undefined && persisted.runWorkflow === 'blocked') {
		resolved.executeNode = 'blocked';
	}
	return resolved;
}

// ---------------------------------------------------------------------------
// Admin settings — instance-scoped, admin-only
// ---------------------------------------------------------------------------

export const instanceAiSandboxProviderSchema = z.enum(['n8n-sandbox', 'daytona']);
export type InstanceAiSandboxProvider = z.infer<typeof instanceAiSandboxProviderSchema>;

export function isInstanceAiSandboxProvider(value: unknown): value is InstanceAiSandboxProvider {
	return instanceAiSandboxProviderSchema.safeParse(value).success;
}

export const INSTANCE_AI_MODEL_CREDENTIAL_TYPES = [
	'openAiApi',
	'anthropicApi',
	'googlePalmApi',
	'groqApi',
	'deepSeekApi',
	'mistralCloudApi',
	'xAiApi',
	'openRouterApi',
	'cohereApi',
	'customModelEndpointApi',
	'aws',
	'awsAssumeRole',
	'googleVertexAiApi',
	'azureOpenAiApi',
	'azureEntraCognitiveServicesOAuth2Api',
] as const;

export const INSTANCE_AI_SEARCH_CREDENTIAL_TYPES = ['braveSearchApi', 'searXngApi'] as const;

export const INSTANCE_AI_CATALOG_PROVIDERS = ['anthropic', 'openai', 'openrouter'] as const;
export type InstanceAiCatalogProvider = (typeof INSTANCE_AI_CATALOG_PROVIDERS)[number];

export interface InstanceAiCatalogModel {
	id: string;
	name: string;
	releaseDate?: string;
}

export interface InstanceAiModelCatalogResponse {
	models: Record<InstanceAiCatalogProvider, InstanceAiCatalogModel[]>;
}

export interface InstanceAiEnvManagedFields {
	model: {
		provider: boolean;
		apiKey: boolean;
		baseUrl: boolean;
		model: boolean;
		apiFormat?: boolean;
	};
	sandbox: {
		provider: boolean;
		serviceUrl: boolean;
		apiKey: boolean;
	};
	search: {
		provider: boolean;
		apiKey: boolean;
		url: boolean;
	};
	/** The switches below are set by env vars, which win over saved values. */
	enabled: boolean;
	sandboxEnabled: boolean;
	sandboxEgressEnabled: boolean;
	browserUseEnabled: boolean;
	cloudBrowserEnabled: boolean;
	mcpAccessEnabled: boolean;
	/** The approval settings that an env var sets, which win over saved values. */
	permissions: Array<keyof InstanceAiPermissions>;
}

/**
 * Where users can save cloud browser logins for n8n Assistant to reuse: nowhere, on every site,
 * only on the listed sites, or on every site except the listed ones.
 */
export const instanceAiSavedLoginsModeSchema = z.enum(['off', 'all', 'only', 'except']);
export type InstanceAiSavedLoginsMode = z.infer<typeof instanceAiSavedLoginsModeSchema>;

/**
 * API that an OpenAI model on a custom URL uses. `auto` tries the Responses API
 * and uses Chat Completions when the endpoint has no Responses route.
 */
export const instanceAiModelApiFormatSchema = z.enum(['auto', 'responses', 'chat']);
export type InstanceAiModelApiFormat = z.infer<typeof instanceAiModelApiFormatSchema>;

export interface InstanceAiAdminSettingsResponse {
	enabled: boolean;
	permissions: InstanceAiPermissions;
	mcpAccessEnabled: boolean;
	sandboxEnabled: boolean;
	/** Whether Assistant sandboxes can reach the internet. */
	sandboxEgressEnabled: boolean;
	sandboxProvider: InstanceAiSandboxProvider;
	daytonaCredentialId: string | null;
	n8nSandboxCredentialId: string | null;
	searchCredentialId: string | null;
	modelCredentialId: string | null;
	modelName: string | null;
	/** Missing means `auto`. */
	modelApiFormat?: InstanceAiModelApiFormat;
	modelEnvConfigured: boolean;
	sandboxEnvConfigured: boolean;
	searchEnvConfigured: boolean;
	searchDisabled: boolean;
	searchNative?: boolean;
	/** Whether the current model connection supports native search, independent of permissions. */
	searchNativeAvailable?: boolean;
	n8nSandboxServiceUrl: string | null;
	envManaged: InstanceAiEnvManagedFields;
	browserUseEnabled: boolean;
	cloudBrowserEnabled: boolean;
	cloudBrowserSavedLoginsMode: InstanceAiSavedLoginsMode;
	/** The registrable domains for `cloudBrowserSavedLoginsMode`, for example "github.com". */
	cloudBrowserSavedLoginSites: string[];
}

export type InstanceAiComponentSource = 'ui' | 'env' | 'none';
export type InstanceAiWebSearchSource = InstanceAiComponentSource | 'disabled' | 'native';

export type InstanceAiSetupStateInput = Pick<
	InstanceAiAdminSettingsResponse,
	| 'modelEnvConfigured'
	| 'modelCredentialId'
	| 'modelName'
	| 'sandboxEnabled'
	| 'sandboxEnvConfigured'
	| 'sandboxProvider'
	| 'daytonaCredentialId'
	| 'n8nSandboxCredentialId'
	| 'searchCredentialId'
	| 'searchEnvConfigured'
	| 'searchDisabled'
	| 'searchNative'
>;

export interface InstanceAiSetupState {
	modelSource: InstanceAiComponentSource;
	sandboxSource: InstanceAiComponentSource;
	sandboxType: InstanceAiSandboxProvider | null;
	/** Credential assigned for the selected sandbox provider; a credential for the other provider does not count. */
	sandboxCredentialId: string | null;
	webSearchSource: InstanceAiWebSearchSource;
	/** Model and sandbox configured, and web search decided (configured or explicitly disabled). */
	setupCompleted: boolean;
}

/**
 * How each n8n Assistant setup component is configured, derived from the admin
 * settings response. Single source of truth for the setup gate and the setup
 * telemetry snapshot, on both backend and frontend. The response already
 * resolves precedence (credential ids are null when env config wins), so env
 * before ui here does not shadow a UI selection.
 */
export function deriveInstanceAiSetupState(
	settings: InstanceAiSetupStateInput,
): InstanceAiSetupState {
	const modelSource: InstanceAiComponentSource = settings.modelEnvConfigured
		? 'env'
		: settings.modelCredentialId && settings.modelName
			? 'ui'
			: 'none';
	const sandboxCredentialId =
		settings.sandboxProvider === 'daytona'
			? settings.daytonaCredentialId
			: settings.n8nSandboxCredentialId;
	const sandboxSource: InstanceAiComponentSource = !settings.sandboxEnabled
		? 'none'
		: settings.sandboxEnvConfigured
			? 'env'
			: sandboxCredentialId
				? 'ui'
				: 'none';
	const webSearchSource: InstanceAiWebSearchSource = settings.searchCredentialId
		? 'ui'
		: settings.searchEnvConfigured
			? 'env'
			: settings.searchDisabled
				? 'disabled'
				: settings.searchNative
					? 'native'
					: 'none';
	return {
		modelSource,
		sandboxSource,
		sandboxType: sandboxSource === 'none' ? null : settings.sandboxProvider,
		sandboxCredentialId,
		webSearchSource,
		setupCompleted:
			modelSource !== 'none' && sandboxSource !== 'none' && webSearchSource !== 'none',
	};
}

/**
 * Inline provider-connection payload: the credential type plus its field
 * values. `null` clears the connection (and falls back to env config).
 */
export const instanceAiConnectionSchema = z.object({
	type: z.string().min(1),
	data: z.record(z.string(), z.unknown()),
});
export type InstanceAiConnectionUpdate = z.infer<typeof instanceAiConnectionSchema>;

/** The name of each model connection that n8n saved before connections had names. */
export const INSTANCE_AI_LEGACY_MODEL_CONNECTION_NAME = 'n8n Assistant model';

export const instanceAiModelConnectionSchema = instanceAiConnectionSchema.extend({
	/**
	 * The saved connection that this payload writes to.
	 * A string updates that connection in place. `null` creates a connection.
	 * When the field is missing, the server keeps the rule of older clients.
	 */
	id: z.string().min(1).nullable().optional(),
	/** The name of the connection. When the field is missing, the server keeps the current name. */
	name: z.string().trim().min(3).max(128).optional(),
	/**
	 * `false` saves the connection and its model, and does not switch the Assistant to it.
	 * When the field is missing or `true`, the connection becomes the connection in use.
	 */
	use: z.boolean().optional(),
});
export type InstanceAiModelConnectionUpdate = z.infer<typeof instanceAiModelConnectionSchema>;

export class InstanceAiAdminSettingsUpdateRequest extends Z.class({
	enabled: z.boolean().optional(),
	permissions: instanceAiPermissionsSchema
		.partial()
		.refine((permissions) => permissions.createPreference !== 'require_approval', {
			message: 'createPreference supports always_allow and blocked only',
			path: ['createPreference'],
		})
		.optional(),
	mcpServers: z.string().optional(),
	mcpAccessEnabled: z.boolean().optional(),
	sandboxEnabled: z.boolean().optional(),
	sandboxEgressEnabled: z.boolean().optional(),
	sandboxProvider: instanceAiSandboxProviderSchema.optional(),
	sandboxImage: z.string().optional(),
	sandboxTimeout: z.number().int().positive().optional(),
	daytonaCredentialId: z.string().nullable().optional(),
	n8nSandboxCredentialId: z.string().nullable().optional(),
	searchCredentialId: z.string().nullable().optional(),
	modelCredentialId: z.string().nullable().optional(),
	modelConnection: instanceAiModelConnectionSchema.nullable().optional(),
	sandboxConnection: instanceAiConnectionSchema.nullable().optional(),
	searchConnection: instanceAiConnectionSchema.nullable().optional(),
	modelName: z.string().trim().min(1).nullable().optional(),
	modelApiFormat: instanceAiModelApiFormatSchema.optional(),
	searchDisabled: z.boolean().optional(),
	searchNative: z.boolean().optional(),
	n8nSandboxServiceUrl: z.url().nullable().optional(),
	browserUseEnabled: z.boolean().optional(),
	cloudBrowserEnabled: z.boolean().optional(),
	cloudBrowserSavedLoginsMode: instanceAiSavedLoginsModeSchema.optional(),
	/** Sites or URLs. The server stores the registrable domain of each. */
	cloudBrowserSavedLoginSites: z.array(z.string().trim().min(1).max(2048)).max(500).optional(),
}) {}

export const instanceAiVerificationFailureSchema = z.enum([
	'unauthorized',
	'forbidden',
	'timeout',
	'rate_limited',
	'quota_exceeded',
	'unreachable',
	'invalid_response',
	'provider_error',
]);
export type InstanceAiVerificationFailure = z.infer<typeof instanceAiVerificationFailureSchema>;

export class InstanceAiVerifyModelRequest extends Z.class({
	/** The check reads only `id` of the fields that a model connection adds. */
	connection: instanceAiModelConnectionSchema.optional(),
	/** An instance credential to check before it is assigned. `connection` wins over it. */
	credentialId: z.string().min(1).optional(),
	modelName: z.string().trim().min(1).optional(),
	/** Applies to `connection`. A check without a connection uses the saved configuration. */
	modelApiFormat: instanceAiModelApiFormatSchema.optional(),
}) {}

export class InstanceAiVerifySandboxRequest extends Z.class({
	provider: instanceAiSandboxProviderSchema.optional(),
	connection: instanceAiConnectionSchema.optional(),
	serviceUrl: z.url().optional(),
}) {}

export class InstanceAiVerifySearchRequest extends Z.class({
	native: z.literal(true).optional(),
	connection: instanceAiConnectionSchema.optional(),
}) {}

export type InstanceAiVerificationResponse =
	| {
			ok: true;
			latencyMs?: number;
			startupMs?: number;
			resultCount?: number;
	  }
	| {
			ok: false;
			failure: InstanceAiVerificationFailure;
			/** Sanitized underlying error message, safe to show to the user. */
			error?: string;
	  };

export interface InstanceAiProviderConnection {
	id: string;
	name: string;
	type: string;
	/** Model connections only. The model that the connection ran last. `null` when n8n has no record. */
	modelName?: string | null;
	/** Model connections only. The API format saved with `modelName`. Missing means `auto`. */
	modelApiFormat?: InstanceAiModelApiFormat;
	/**
	 * Model connections only. A value that is not a secret and tells connections of one type apart:
	 * the host of the endpoint, the region, or the project ID. Only for a caller with `credential:manageInstance`.
	 */
	detail?: string | null;
}

// ---------------------------------------------------------------------------
// MCP registry connections — per-user
// ---------------------------------------------------------------------------

export interface InstanceAiMcpConnectionResponse {
	id: string;
	serverSlug: string;
	/** Display title from the registry server (e.g. "Notion"). Falls back to `serverSlug` if the server is no longer in the registry. */
	serverTitle: string;
	/**
	 * Icons for the registry server, with optional `theme` tagging so the FE
	 * can pick a light- or dark-mode variant. Empty if the server is no longer
	 * in the registry.
	 */
	serverIcons: McpRegistryServerIconResponse[];
	credentialId: string;
	credentialName: string;
	credentialType: string;
	toolPermissions: McpToolPermissions;
	createdAt: string;
	updatedAt: string;
}

export interface InstanceAiMcpConnectionToolResponse {
	name: string;
	description?: string;
	category: 'read' | 'write';
}

export type InstanceAiMcpConnectionFailureReason =
	| 'server_unavailable'
	| 'authentication'
	| 'unknown';

export type InstanceAiMcpConnectionToolsResponse =
	| {
			id: string;
			status: 'connected';
			tools: InstanceAiMcpConnectionToolResponse[];
	  }
	| {
			id: string;
			status: 'disconnected';
			tools: InstanceAiMcpConnectionToolResponse[];
			failureReason: InstanceAiMcpConnectionFailureReason;
	  };

export function getRenderHint(rawToolName: string): InstanceAiToolCallState['renderHint'] {
	const toolName = resolveBuilderToolName(rawToolName);
	if (toolName === WORKFLOW_BUILDER_TOOL_NAMES.TASK_CONTROL) return 'tasks';
	if (
		toolName === WORKFLOW_BUILDER_TOOL_NAMES.BUILD_WORKFLOW ||
		toolName === REMOVED_BUILDER_TOOL_NAMES.BUILD_WORKFLOW_WITH_AGENT
	)
		return 'builder';
	if (toolName === REMOVED_BUILDER_TOOL_NAMES.RESEARCH_WITH_AGENT) return 'researcher';
	if (toolName === REMOVED_BUILDER_TOOL_NAMES.EVAL_SETUP_WITH_AGENT) return 'eval-setup';
	if (
		[
			AGENT_BUILDER_TOOL_NAMES.CREATE_SKILLS,
			'list_skills',
			'read_skill',
			AGENT_BUILDER_TOOL_NAMES.UPDATE_SKILL,
			'load_skill',
		].includes(toolName)
	)
		return 'skill';
	return 'default';
}

// ---------------------------------------------------------------------------
// Eval mock execution — request/response types for LLM-based workflow evaluation
// ---------------------------------------------------------------------------

export type InstanceAiEvalNodeExecutionMode = 'mocked' | 'pinned' | 'real';

export interface InstanceAiEvalInterceptedRequest {
	url: string;
	method: string;
	nodeType: string;
	/** The request body sent by the node (if any) */
	requestBody?: unknown;
	/** The mock response body returned by the LLM handler for this request */
	mockResponse?: unknown;
}

export interface InstanceAiEvalNodeResult {
	/** Outputs by connection type → per-branch items. Empty when pinned, errored, or didn't run. */
	outputs: Record<string, unknown[][]>;
	/** Total items across all branches (full untruncated count). */
	outputCount: number;
	/** True when any branch in `outputs` was truncated for size. */
	truncated?: boolean;
	/** Number of times this node ran (>1 inside loops). `outputs` captures the LAST iteration. */
	iterationCount: number;
	/** 0-based index of the first iteration that errored, if any. */
	firstErrorIteration?: number;
	interceptedRequests: InstanceAiEvalInterceptedRequest[];
	executionMode: InstanceAiEvalNodeExecutionMode;
	/** Missing required parameters detected before execution (empty = fully configured) */
	configIssues?: Record<string, string[]>;
	/** Epoch ms when the node started executing — used to sort the execution trace chronologically */
	startTime?: number;
	/** Start (epoch ms) and duration (ms) of each run, oldest first, up to the last 100. */
	runTimes?: Array<{ startTime: number; executionTime: number }>;
}

export interface InstanceAiEvalMockHints {
	globalContext: string;
	triggerContent: Record<string, unknown>;
	nodeHints: Record<string, string>;
	warnings: string[];
	/** Pin data generated for nodes that bypass the HTTP mock layer (AI roots, protocol nodes) */
	bypassPinData: Record<string, Array<{ json: Record<string, unknown> }>>;
}

export interface InstanceAiEvalMockedCredential {
	nodeName: string;
	credentialType: string;
	credentialId?: string;
}

/**
 * PostHog kill-switch flag for the eval vendor SDK interception code path.
 *
 * Resolution semantics (consult `EvalExecutionService.isInterceptionEnabled`
 * for the implementation):
 *   - **Flag set to `true`**, or **unset** (no rule configured in PostHog):
 *     interception is ENABLED. The flag is default-on; operators flip it to
 *     `false` to kill the feature in an emergency.
 *   - **Flag set to `false`**: interception is DISABLED. Requests with
 *     `unpinNodes` are refused with a clear error so vendor traffic can
 *     never reach the real provider — the wire server never boots.
 *   - **Resolution error** (PostHog unreachable/unhealthy): treated as
 *     DISABLED (fail-closed). A kill-switch must work when the flag plane
 *     itself is degraded; an outage is the moment to refuse rather than
 *     silently run the rewrite.
 */
export const EVAL_VENDOR_SDK_INTERCEPTION_FLAG = '085_eval_vendor_sdk_interception';

/** The config-evaluations experiment that surfaces/runs config evals in the UI.
 *  Instance AI's config-based eval tool + skill are gated on it so it can't
 *  create evals the user has no UI to run. Mirrors the editor-ui wizard. */
export const CONFIG_EVALUATIONS_FLAG = '088_config_evaluations';

/** Enabled arm of `CONFIG_EVALUATIONS_FLAG` (matches the editor-ui experiment). */
export const CONFIG_EVALUATIONS_ENABLED_VARIANT = 'variant';

/** Enables the conversation-history tool and the past-conversations first-turn hint */
export const INSTANCE_AI_CONVERSATION_HISTORY_FLAG = '109_instance_ai_conversation_history';

export const INSTANCE_AI_CONVERSATION_HISTORY_ENABLED_VARIANT = 'variant';

/** Shows the workflow on the canvas as soon as the builder writes its source, before the save. */
export const INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_FLAG = '137_instance_ai_draft_workflow_preview';
export const INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_ENABLED_VARIANT = 'variant';

export const INSTANCE_AI_EMPTY_PREFERENCES_NOTE_FLAG = '147_assistant_empty_preferences_note';

export const INSTANCE_AI_SETUP_PANEL_FLAG = '118_instance_ai_setup_overhaul';
export const INSTANCE_AI_SETUP_PANEL_ENABLED_VARIANT = 'variant';

/** Enables the node-usage context surface for Instance AI: the `node-usage`

 *  action and the `nodeTypes` filter on `list_workflows`. */
export const INSTANCE_AI_NODE_USAGE_FLAG = '109_instance_ai_node_usage';

/**
 * Rollout flag of the node version picker. The editor reads the same key. On the backend it
 * gates the node version change list in the save result of the Assistant.
 */
export const NODE_VERSION_PICKER_FLAG = '154_node_version_picker';

/** Rollout gate for cloud browser use in the n8n Assistant. */
export const INSTANCE_AI_CLOUD_BROWSER_FLAG = '129_instance_ai_cloud_browser';

/**
 * Instance-level PostHog flag for the sandbox files of the Assistant on the
 * Agents runtime: import, share and list conversation files in its sandbox.
 * Project agents use `AGENT_SANDBOX_FILES_FLAG`.
 */
export const INSTANCE_AI_SANDBOX_FILES_FLAG = '170_assistant_sandbox_files';

/**
 * Records a credential field that was rewritten (e.g. routed to the eval wire
 * server) during evaluation. Populated for every AI root the server intercepts;
 * empty when the kill-switch is off or every root was auto-/explicit-pinned.
 */
export interface InstanceAiEvalRewrittenCredential {
	nodeName: string;
	credentialType: string;
	credentialId?: string;
	field: string;
}

/** Token usage of the eval's own model calls (mocks, judges, simulated user), per agent and model. */
export interface InstanceAiEvalLlmUsage {
	/** Eval agent name, e.g. `eval-mock-responder`. */
	agent: string;
	model: string;
	calls: number;
	/** Prompt tokens billed at the full input price: cache reads and writes are not included. */
	uncachedInputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	outputTokens: number;
}

export interface InstanceAiEvalExecutionResult {
	executionId: string;
	success: boolean;
	nodeResults: Record<string, InstanceAiEvalNodeResult>;
	errors: string[];
	hints: InstanceAiEvalMockHints;
	mockedCredentials: InstanceAiEvalMockedCredential[];
	rewrittenCredentials?: InstanceAiEvalRewrittenCredential[];
	/** Model usage of the mocks, pin data and hints for this run. */
	llmUsage?: InstanceAiEvalLlmUsage[];
}

/** Longest scenario hint (a scenario's data setup) the eval endpoints take. */
export const INSTANCE_AI_EVAL_SCENARIO_HINTS_MAX_LENGTH = 2000;

const simRunFields = {
	/** Node name → the node's complete parameters for the run (setup fields bound to simulated
	 *  resources included). They replace the stored parameters; they are not merged. */
	nodeParameters: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
	/** The credentials the run's tenant issued; the instance stores them only while the run lasts. */
	credentials: z
		.array(
			z.object({
				nodeName: z.string().min(1).max(256),
				type: z.string().min(1).max(256),
				data: z.record(z.string(), z.unknown()),
			}),
		)
		.max(100)
		.optional(),
	/**
	 * Host patterns of the simulated services that answer in this run (`api.slack.com`,
	 * `*.myshopify.com`). The LLM mock answers a request to any other host, as in mock mode.
	 */
	simHosts: z.array(z.string().min(1).max(256)).max(10_000),
	/**
	 * Nodes whose requests the LLM mock answers, also to one of `simHosts`: a node of a service
	 * that the run has no data for, when a service of the run shares its host (Gmail and Google
	 * Drive both use `www.googleapis.com`).
	 */
	mockNodes: z.array(z.string().min(1).max(256)).max(1000).optional(),
	/** The AI Gym tenant that holds this run's data. */
	simTenant: z.string().min(1).max(64),
	/**
	 * Requests the scenario makes fail. The next `count` requests to one of `hosts` get
	 * `status` and never reach the simulated service. With `contains`, only a request that holds
	 * that text fails (the one email to a given recipient).
	 */
	faults: z
		.array(
			z.object({
				hosts: z.array(z.string().min(1).max(256)).min(1).max(100),
				status: z.number().int().min(400).max(599),
				count: z.number().int().min(1).max(1000),
				contains: z.string().min(1).max(500).optional(),
			}),
		)
		.max(50)
		.optional(),
};

export class InstanceAiEvalExecutionRequest extends Z.class({
	scenarioHints: z.string().max(INSTANCE_AI_EVAL_SCENARIO_HINTS_MAX_LENGTH).optional(),
	/** What the scenario tests. Used only to pick the start trigger when the workflow has several. */
	scenarioDescription: z.string().optional(),
	/**
	 * AI root nodes (Agent, Chain) that should stay pinned — opt-out from the
	 * default-on wire-server interception path. Useful when the caller wants
	 * to keep a specific root on the pinned baseline (e.g. for A/B comparison)
	 * even though its sub-nodes are interceptable.
	 *
	 * The server auto-pins AI roots whose inbound `ai_*` sub-nodes are
	 * incompatible (protocol-binary memory/vector store, unsupported vendor
	 * LLM, configured `options.baseURL` override, shared with another root)
	 * — callers do not need to list those here.
	 *
	 * Validated up front: unknown / disabled / non-AI-root names come back
	 * as an error-shaped `InstanceAiEvalExecutionResult`.
	 */
	pinNodes: z.array(z.string().min(1)).max(50).optional(),
	/**
	 * Budget for the whole run; the server waits indefinitely without it, leaving
	 * the execution running once the caller gives up. Generous ceiling: a per-case
	 * budget can exceed the 15 minutes a plain run takes.
	 */
	timeoutMs: z.number().int().min(30_000).max(3_600_000).optional(),
	/** Data tables the caller reseeded with this scenario's rows. The server keeps
	 *  their rows, and fills every other table the workflow uses itself. */
	seededDataTableIds: z.array(z.string().min(1)).max(20).optional(),
	/** The trigger node the run starts from. Without it, the server picks the trigger. */
	startNodeName: z.string().min(1).max(256).optional(),
	/**
	 * The start node's output items. Without them, the server writes one item from the
	 * scenario. A file is declared as metadata: `binary: { <key>: { mimeType, fileName, text? } }`,
	 * and the server writes its bytes.
	 */
	triggerItems: z.array(z.record(z.string(), z.unknown())).max(200).optional(),
	/**
	 * Simulated services: the AI Gym in the eval instance answers the run's requests to the
	 * services it has data for, and the LLM mock answers every other request. The run uses
	 * the node parameters and the credentials given here in place of the stored ones.
	 */
	sim: z
		.object({
			...simRunFields,
			/**
			 * The polling start node's static data from its first poll (`poll-with-sim`). The
			 * node polls again with it, as an active workflow does, and the run starts from what
			 * it returns.
			 */
			pollState: z.record(z.string(), z.unknown()).optional(),
			/** The simulated services' starting data, so the mock's answers and the Data Table rows agree with it. */
			dataContext: z.string().max(20_000).optional(),
		})
		.optional(),
}) {}

/**
 * One request to the admin API of the AI Gym that runs in the eval instance. The eval
 * harness creates, seeds and reads the tenant of a simulated-services run with it.
 */
export class InstanceAiEvalSimAdminRequest extends Z.class({
	method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
	path: z
		.string()
		.max(1024)
		.regex(/^\/_(sim|gym)\/v1\//),
	body: z.unknown().optional(),
}) {}

export interface InstanceAiEvalSimAdminResult {
	status: number;
	body: unknown;
}

/**
 * One request to a simulated service, sent inside a tenant of the AI Gym that runs in the
 * eval instance. The eval harness reads back the data it seeded the way a workflow reads it.
 */
export class InstanceAiEvalSimRequestRequest extends Z.class({
	tenant: z.string().min(1).max(128),
	method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
	url: z.url().max(4096),
	headers: z.record(z.string(), z.string()).optional(),
	body: z.union([z.record(z.string(), z.unknown()), z.array(z.unknown()), z.string()]).optional(),
}) {}

export interface InstanceAiEvalSimRequestResult {
	status: number;
	body: unknown;
}

/**
 * The first poll of a polling start node against simulated services, as when its workflow
 * is published: the node records where it starts reading. The caller then adds the records
 * that arrive, and runs the workflow with the returned state (`pollState`).
 */
export class InstanceAiEvalSimPollRequest extends Z.class({
	/** The polling trigger node the scenario starts from. */
	startNodeName: z.string().min(1).max(256),
	...simRunFields,
}) {}

export interface InstanceAiEvalSimPollResult {
	/** The workflow's static data after the poll; empty when the poll failed. */
	pollState: Record<string, unknown>;
	error?: string;
}

// ---------------------------------------------------------------------------
// Eval agent execution — run a built first-class Agent for one scenario turn.
// Tool-side HTTP is mocked at the wire (same layer as workflow eval); the
// agent's own model call runs for real and is recorded, not mocked.
// ---------------------------------------------------------------------------

export interface InstanceAiEvalAgentToolCallRecord {
	/** Sanitized tool name — matches what the model called. */
	tool: string;
	/** Where the tool executes. 'other' covers built-ins (skills, todos, environment). */
	kind: 'node' | 'workflow' | 'custom' | 'mcp' | 'other';
	input?: unknown;
	output?: unknown;
	/** Tool-level failure. Unlike workflow node errors, this does NOT flip run `success` — agents may recover. */
	error?: string;
	/** True when at least one outbound HTTP request behind this call was served by the mock layer. */
	mocked: boolean;
	interceptedRequests: InstanceAiEvalInterceptedRequest[];
	/** True when the call required approval and eval auto-approved it. */
	autoApproved?: boolean;
	/** True when the call required approval and the eval denied it (`approvals`). */
	approvalDenied?: boolean;
}

/** One recorded (passthrough) call to the agent's real model provider. Bodies are redacted and truncated. */
export interface InstanceAiEvalAgentModelTurnRecord {
	url: string;
	provider?: string;
	status?: number;
	durationMs?: number;
	streamed: boolean;
	requestBody?: unknown;
	responseBody?: unknown;
	error?: string;
}

/** Phase-1 output for agent scenarios: the opening user message plays the role trigger pin data plays for workflows. */
export interface InstanceAiEvalAgentScenarioSeed {
	openingMessage: string;
	globalContext: string;
	/** Per-tool data hints, keyed by sanitized tool name. */
	toolHints: Record<string, string>;
	warnings: string[];
}

/** A config feature the eval runtime pruned before the run (not yet mockable). */
export interface InstanceAiEvalAgentSkippedFeature {
	feature: string;
	reason: string;
}

export interface InstanceAiEvalObservation {
	marker: 'critical' | 'important' | 'info' | 'completion';
	text: string;
	tokenCount: number;
}

/** What observational memory holds for a thread. The rows themselves, not the rendered
 *  system prompt — a prompt or SDK rename must not read as "never compacted". */
export interface InstanceAiEvalThreadMemoryResponse {
	/** Live observations, oldest first. Empty when nothing has been observed. */
	observations: InstanceAiEvalObservation[];
	/** Null until the observer runs; `lastObservedMessageId` is the compaction
	 *  cursor, so everything up to it is masked out of the agent's window. */
	cursor: { lastObservedMessageId: string; lastObservedAt: string } | null;
}

/**
 * How a direct Agent run treats the seeded config. Shared with the
 * eval harness's `agentRun` case field.
 */
export const instanceAiEvalAgentRunOptionsSchema = z.object({
	/** Keep the Agent's memory config. Omitted or false: memory is stripped.
	 *  The eval harness sets it on every direct Agent run; cases do not. */
	keepMemory: z.boolean().optional(),
	/** Deep-merged onto the Agent config (objects merge, arrays and scalars
	 *  replace), then validated against the Agent JSON config schema. */
	configOverrides: z.record(z.string(), z.unknown()).optional(),
	/** The time the Agent sees as now, so a date-dependent case gives the same
	 *  result on any day. Omitted: the real clock. */
	now: isoDateTime({ offset: true }).optional(),
	/** The timezone the Agent sees with `now`. Omitted: the instance timezone. */
	timezone: StrictTimeZoneSchema.optional(),
	/** Runs the Agent as the builder preview chat: preview chat policy, preview
	 *  approvals and MCP guard, plus any preview-only tools (such as the assistant
	 *  hand-off, AGENT-1689). */
	previewChat: z.boolean().optional(),
});

export type InstanceAiEvalAgentRunOptions = z.infer<typeof instanceAiEvalAgentRunOptionsSchema>;

/** The clock a direct Agent run pins (`agentRun.now` and `agentRun.timezone`). */
export interface InstanceAiEvalAgentPinnedClock {
	now: string;
	timezone?: string;
}

/**
 * What the eval does when a tool call of the Agent asks for approval:
 * `approve` grants every request (the default), `deny` refuses every one, and
 * `{ deny: [...] }` refuses the listed tools and grants the others. Tool names
 * are the names the Agent calls, after `call_tool` resolves them.
 */
export const instanceAiEvalAgentApprovalPolicySchema = z.union([
	z.enum(['approve', 'deny']),
	z.object({ deny: z.array(z.string().min(1)).min(1).max(50) }).strict(),
]);

export type InstanceAiEvalAgentApprovalPolicy = z.infer<
	typeof instanceAiEvalAgentApprovalPolicySchema
>;

export const instanceAiEvalAgentThreadTurnSchema = z.object({
	threadId: z.guid(),
	/** The simulated user. A plain id: integration-style ids turn episodic memory off. */
	resourceId: z.string().min(1).max(255),
	/** The user's message. Required to continue a thread. Omitted on a thread's
	 *  first turn: the seed's generated opening message is sent. */
	message: z.string().min(1).max(20_000).optional(),
	/** The turn this request is, 1-based. 1 opens the thread. A later turn must
	 *  follow the thread the server holds, or it is refused (unknown or expired
	 *  thread, or a turn out of step), so history is never silently lost. */
	expectedTurn: z.number().int().min(1).max(1000),
	/** The scenario's last request for this resource id. After a successful turn
	 *  the server drops the resource's world and threads. Without `message`, on a
	 *  thread it holds: only that release, no turn runs. */
	final: z.boolean().optional(),
});

export type InstanceAiEvalAgentThreadTurn = z.infer<typeof instanceAiEvalAgentThreadTurnSchema>;

/** Where a multi-turn run's turn landed. */
export interface InstanceAiEvalAgentThreadEcho {
	threadId: string;
	resourceId: string;
	/** 1-based count of user messages in the thread, this one included. */
	turn: number;
	/** The message the Agent received this turn. */
	userMessage: string;
}

/** A background memory task that ended during the turn. */
export interface InstanceAiEvalAgentMemoryTask {
	taskKind: 'observer' | 'reflector' | 'episodic';
	outcome: 'completed' | 'skipped' | 'failed';
	error?: string;
}

/** What an eval Agent's memory holds for the simulated user after a turn. */
export interface InstanceAiEvalAgentMemoryState {
	/** Active observations of every thread of the resource, oldest first. */
	observations: Array<{ threadId: string; marker: string; text: string }>;
	/** Active episodic memory entries of the resource, oldest first. */
	episodicEntries: Array<{ content: string; createdAt: string }>;
	/** Flagged memories not yet turned into entries. */
	pendingCandidates: number;
	/** Memory tasks that ended during this turn. */
	tasks: InstanceAiEvalAgentMemoryTask[];
	/** Set by the harness when the last memory turn could not read the store:
	 *  this is the state after an earlier turn. */
	stale?: boolean;
	/** Set by the harness when no memory turn could read the store: the lists
	 *  are empty because nothing was read. */
	unavailable?: boolean;
}

/** One model call made beside the agent loop: title, observer, reflector, episodic. */
export interface InstanceAiEvalAgentSideCallUsage {
	task: 'title' | 'observer' | 'reflector' | 'episodic';
	model: string;
	inputTokens: number;
	outputTokens: number;
	/** USD, when the model has known pricing. */
	cost?: number;
}

/** One parent turn that received the results of settled background jobs. */
export interface InstanceAiEvalAgentBackgroundWake {
	/** The jobs whose results this wake delivered. */
	jobs: Array<Pick<AgentBackgroundJobDto, 'title' | 'status'>>;
	/** The parent's reply in this wake turn. */
	finalText: string;
	/** The entries of `toolCalls` that this wake added. They follow the entries of earlier turns. */
	toolCallCount: number;
}

/** The wake turns that ran after a turn started background jobs. */
export interface InstanceAiEvalAgentBackgroundWakes {
	/** The parent's reply before the first wake, usually a progress message. */
	firstReplyText: string;
	wakes: InstanceAiEvalAgentBackgroundWake[];
}

export interface InstanceAiEvalAgentExecutionResult {
	runId: string;
	/** The run completed without framework/model errors. Tool-level errors live on toolCalls[].error. */
	success: boolean;
	errors: string[];
	/** The agent's final assistant text for the turn. */
	finalText: string;
	/** The model the Agent ran on, as `<provider>/<model>`. */
	model?: string;
	finishReason?: string;
	toolCalls: InstanceAiEvalAgentToolCallRecord[];
	modelTurns: InstanceAiEvalAgentModelTurnRecord[];
	/** The Agent's own model usage over every turn. Absent when no model call returned usage. */
	usage?: InstanceAiEvalAgentUsage;
	/**
	 * One entry per user turn the Agent answered, in order. A turn with
	 * background wakes is one entry, which ends with the last wake.
	 */
	turnTimings?: InstanceAiEvalAgentTurnTiming[];
	seed: InstanceAiEvalAgentScenarioSeed;
	skippedFeatures: InstanceAiEvalAgentSkippedFeature[];
	mockedCredentials: InstanceAiEvalMockedCredential[];
	/** Model usage of the seed and the mocks for this run. The agent's own model call is in `usage`. */
	llmUsage?: InstanceAiEvalLlmUsage[];
	/** Set on a multi-turn request (`thread`). */
	thread?: InstanceAiEvalAgentThreadEcho;
	/** The memory config the run used, after `agentRun.keepMemory` and
	 *  `configOverrides`. Absent: memory was off (stripped or never set). */
	memoryConfig?: AgentJsonConfig['memory'];
	/** Set on a thread turn with memory on: the stored memory after the turn. */
	memory?: InstanceAiEvalAgentMemoryState;
	/** Side-call model usage reported during the turn. Not in `usage`. */
	sideCallUsage?: InstanceAiEvalAgentSideCallUsage[];
	/**
	 * The model calls of the sub-agents the Agent ran, delegated and background.
	 * `usage` does not include them.
	 */
	subAgentUsage?: InstanceAiEvalAgentSubAgentUsage[];
	/** The clock the Agent ran on, when the request pinned one. */
	pinnedClock?: InstanceAiEvalAgentPinnedClock;
	/**
	 * Set when the turn started background jobs and the parent woke to receive
	 * their results. `finalText` is then the reply of the last wake, and
	 * `toolCalls`, `modelTurns` and `usage` include every wake turn.
	 */
	backgroundWakes?: InstanceAiEvalAgentBackgroundWakes;
}

export class InstanceAiEvalAgentExecutionRequest extends Z.class({
	/** Project the agent lives in (agent routes are project-scoped). */
	projectId: z.string().min(1),
	scenarioHints: z.string().max(INSTANCE_AI_EVAL_SCENARIO_HINTS_MAX_LENGTH).optional(),
	/**
	 * Overall run budget. Server default applies when omitted. Shares the workflow
	 * variant's ceiling — the old 900_000 cap truncated a `complex` case's budget.
	 */
	timeoutMs: z.number().int().min(30_000).max(3_600_000).optional(),
	/**
	 * Multi-turn runs. Omitted: one turn, as before. Set: the turn is
	 * part of an eval thread the server keeps between requests. A new `threadId`
	 * opens a thread; a known one continues it. Every thread of one `resourceId`
	 * (the simulated user) shares one generated world (seed + tool mocks).
	 */
	thread: instanceAiEvalAgentThreadTurnSchema.optional(),
	/** Memory and config variants of the run. Omitted: memory stripped. */
	agentRun: instanceAiEvalAgentRunOptionsSchema.optional(),
	/** What to do with tool calls that ask for approval. Omitted: approve all. */
	approvals: instanceAiEvalAgentApprovalPolicySchema.optional(),
	/**
	 * With memory on and `thread` set: before responding, wait for the turn's
	 * background memory work (observer, reflector, episodic) to finish, and fail
	 * the turn with "memory not settled" if flagged memories are still pending.
	 * The harness sets it on the last turn of every session but the final one.
	 */
	awaitMemory: z.boolean().optional(),
}) {}

/**
 * Sends the node requests of a build thread to simulated services: the lookups of a node's
 * options, the credential tests and the workflow runs that the Assistant starts.
 */
export class InstanceAiEvalThreadSimRequest extends Z.class({
	threadId: z.guid(),
	/** The AI Gym tenant that holds the accounts of the thread's user. */
	simTenant: z.string().min(1).max(64),
	/** The simulated services the user has an account on. A request to any other host goes out as usual. */
	services: z.array(z.string().min(1).max(64)).min(1).max(50),
}) {}

export class InstanceAiEvalCredentialAllowlistRequest extends Z.class({
	threadId: z.guid(),
	/**
	 * Credential IDs the thread's builder context may see. `list()` results are
	 * filtered to this set — an empty array means the thread sees no credentials.
	 */
	credentialIds: z.array(z.string().min(1)).max(50),
	/**
	 * Credential IDs whose connection test resolves as successful without
	 * contacting the provider. Lets an eval exercise a flow the product gates
	 * behind a passing test (the workflow setup card won't apply a credential
	 * that fails one) while honouring "no stored provider credentials" — the
	 * seeded token stays a placeholder. Omitted/empty reproduces today's
	 * behaviour, so every existing case is unaffected.
	 */
	bypassCredentialTest: z.array(z.string().min(1)).max(50).optional(),
}) {}

/**
 * Aims the thread's connection tests for one credential type at a provider
 * stand-in, so the eval checks the captured secret without the real provider.
 */
export class InstanceAiEvalCredentialTestTargetRequest extends Z.class({
	threadId: z.guid(),
	credentialType: z.string().min(1),
	baseUrl: z.url(),
	/** Credential field the stand-in URL is written into. */
	urlField: z.string().min(1),
}) {}

/**
 * Creates an Assistant agent thread before its first message, so the eval
 * harness can set up the thread before the first turn.
 */
export class InstanceAiAssistantEvalCreateThreadRequest extends Z.class({
	threadId: z.guid(),
	projectId: z.string().min(1),
	/** Where the thread comes from. The route stores it in the thread metadata for the trace. */
	source: z.enum(INSTANCE_AI_THREAD_SOURCES).optional(),
	sourceContext: instanceAiSourceContextSchema.optional(),
}) {}

/**
 * The turn overrides of an Assistant agent thread. The request replaces all
 * overrides of the thread, so an omitted field clears its override.
 */
export class InstanceAiAssistantEvalThreadOverridesRequest extends Z.class({
	promptVersion: instanceAiPromptVersionSchema.optional(),
}) {}

/** The id an authored seed gives a data table, agent or folder. ≥8 chars: the
 *  restore remaps ids by whole-document string replace, and a short id would risk
 *  corrupting unrelated substrings — so the restore path refuses shorter ids.
 *  Enforcing it here fails a bad fixture at load time instead of after a workflow
 *  has already been built. */
export const instanceAiEvalSeedArtifactIdSchema = z.string().min(8).max(64);

/** A workflow a conversation seed references, recreated at its given id so the
 *  seeded history resolves. Content is opaque here; the server validates it. */
const instanceAiEvalSeedWorkflowSchema = z.object({
	id: z.string().min(1).max(64),
	name: z.string().min(1).max(255),
	nodes: z.array(z.record(z.string(), z.unknown())).max(500),
	connections: z.record(z.string(), z.unknown()),
	/** Publish the workflow once restored, so a case starts from a live automation.
	 *  Its node credentials must name credentials the thread's project holds, or
	 *  activation refuses the workflow and the restore fails. */
	published: z.boolean().optional(),
	/** The seed folder (`folders[].id`) the workflow is created in. Omit for the
	 *  project root. Must name a declared folder; see `findSeedFolderIssues`. */
	parentFolderId: instanceAiEvalSeedArtifactIdSchema.optional(),
	/** Canvas node groups, validated against `nodes` on restore. Restored in the same
	 *  write, so seeding them costs no extra workflow version. */
	nodeGroups: z
		.array(
			z
				.object({
					id: z.string().min(1),
					name: z.string().min(1),
					nodeIds: z.array(z.string()),
					description: z.string().max(155).optional(),
				})
				.strict(),
		)
		.max(100)
		.optional(),
});

export type InstanceAiEvalSeedWorkflow = z.infer<typeof instanceAiEvalSeedWorkflowSchema>;

/** A folder a seed creates in the thread's project before the live turn, so a
 *  case can grade how the agent finds the contents of a folder. The server
 *  generates the real id and maps this one to it. The name is created VERBATIM,
 *  with no seed suffix: the live turn names the folder the way a user would. */
export const instanceAiEvalSeedFolderSchema = z.object({
	id: instanceAiEvalSeedArtifactIdSchema,
	name: z
		.string()
		// Refused rather than trimmed. `folderNameSchema` trims silently, and a
		// trimmed name no longer matches what the case says in prose.
		.refine((name) => name.trim() === name, { message: 'Seed folder name must be trimmed' })
		// `folderNameSchema` refuses it too, but name the reason: the list tool's
		// `folderPath` splits on it, so a name with a slash could never be addressed.
		.refine((name) => !name.includes('/'), {
			message: 'Seed folder name cannot contain "/", the folderPath separator',
		})
		.pipe(folderNameSchema),
	/** The seed folder this one sits in. Omit for a root folder. */
	parentFolderId: instanceAiEvalSeedArtifactIdSchema.optional(),
});

export type InstanceAiEvalSeedFolder = z.infer<typeof instanceAiEvalSeedFolderSchema>;

/**
 * Reference rules for seed folders that no single field can check: ids are
 * unique, every parent is a declared folder, no folder is its own ancestor, and
 * every workflow `parentFolderId` names a declared folder. Returns one message
 * per issue, so a case fails at load with every fault named, not at restore.
 *
 * Shared by the request schema, the restore endpoint and the eval harness, so
 * all three refuse the same seeds.
 */
export function findSeedFolderIssues(payload: {
	folders?: Array<{ id: string; parentFolderId?: string }>;
	workflows?: Array<{ id: string; parentFolderId?: string }>;
}): string[] {
	const issues: string[] = [];
	const folders = payload.folders ?? [];
	const parentOf = new Map<string, string | undefined>();
	for (const folder of folders) {
		if (parentOf.has(folder.id)) {
			issues.push(`Duplicate seed folder id "${folder.id}" — folder ids resolve references`);
			continue;
		}
		parentOf.set(folder.id, folder.parentFolderId);
	}
	for (const folder of folders) {
		if (folder.parentFolderId === undefined) continue;
		if (!parentOf.has(folder.parentFolderId)) {
			issues.push(
				`Seed folder "${folder.id}" names parent "${folder.parentFolderId}", which the seed does not declare`,
			);
		}
	}
	// A cycle (a self-parent included) means no folder in it can be created
	// first. Walk each chain to the root: a return to the start is a cycle, and a
	// repeat elsewhere means the chain leads into one, so this folder cannot be
	// created either. Both are named, so the author sees every folder the fault
	// blocks. Missing parents were reported above.
	for (const folder of folders) {
		const seen = new Set<string>([folder.id]);
		let current = parentOf.get(folder.id);
		while (current !== undefined && parentOf.has(current)) {
			if (seen.has(current)) {
				issues.push(
					current === folder.id
						? `Seed folder "${folder.id}" is in a parent cycle`
						: `Seed folder "${folder.id}" descends from a parent cycle`,
				);
				break;
			}
			seen.add(current);
			current = parentOf.get(current);
		}
	}
	for (const workflow of payload.workflows ?? []) {
		if (workflow.parentFolderId !== undefined && !parentOf.has(workflow.parentFolderId)) {
			issues.push(
				`Seed workflow "${workflow.id}" is placed in folder "${workflow.parentFolderId}", which the seed does not declare`,
			);
		}
	}
	return issues;
}

/** A data table a seed references. Recreated on restore (its id is server-
 *  generated, so the seed workflows' references are rewritten to the new id).
 *  Real conversation seeds send `columns` only — rows are the trace's highest-PII
 *  payload and are never sent for those. Authored eval scenarios (TRUST-311) may
 *  additionally send `rows`, so a string id like `row_001` can be seeded into an
 *  explicitly `string`-typed column instead of being rejected by free-text
 *  `dataSetup` landing it in a `number` column. */
export const instanceAiEvalSeedDataTableSchema = z.object({
	id: instanceAiEvalSeedArtifactIdSchema,
	name: z.string().min(1).max(128),
	columns: z
		.array(
			z.object({
				name: z.string().min(1).max(128),
				type: z.enum(['string', 'number', 'boolean', 'date']),
			}),
		)
		.max(50),
	/** Optional seed rows, keyed by column name. Cell values arrive as JSON
	 *  scalars (dates as ISO strings); the data-table service validates each cell
	 *  against its declared column type on insert. */
	rows: z
		.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])))
		.max(1000)
		.optional(),
});

export type InstanceAiEvalSeedDataTable = z.infer<typeof instanceAiEvalSeedDataTableSchema>;

/** A custom tool descriptor as the agent row stores it beside the tool's code. */
const instanceAiEvalAgentToolDescriptorSchema = z
	.object({
		name: z.string().min(1).max(128),
		description: z.string().max(16_384),
		systemInstruction: z.string().max(16_384).nullable(),
		inputSchema: z.record(z.string(), z.unknown()).nullable(),
		outputSchema: z.record(z.string(), z.unknown()).nullable(),
		hasSuspend: z.boolean(),
		hasResume: z.boolean(),
		hasToMessage: z.boolean(),
		requireApproval: z.boolean(),
		outputTrust: z.literal('untrusted').nullable().optional(),
		providerOptions: z.record(z.string(), z.unknown()).nullable(),
	})
	.strict();

/** Custom tool bodies keyed by tool id, in the shape of the agent row's `tools` column. */
export const instanceAiEvalAgentToolBodiesSchema = z.record(
	z.string().min(1).max(128),
	z
		.object({
			code: z.string().max(262_144),
			descriptor: instanceAiEvalAgentToolDescriptorSchema,
		})
		.strict(),
);

/** The most knowledge files one seeded agent can carry. */
export const INSTANCE_AI_EVAL_SEED_KNOWLEDGE_FILE_MAX_COUNT = 10;
/** The largest seeded knowledge file, in UTF-8 bytes. */
export const INSTANCE_AI_EVAL_SEED_KNOWLEDGE_FILE_MAX_BYTES = 200 * 1024;
/** The largest total of seeded knowledge files across all agents of a seed, in
 *  UTF-8 bytes. The case and the restore request carry every file. */
export const INSTANCE_AI_EVAL_SEED_KNOWLEDGE_TOTAL_MAX_BYTES = 512 * 1024;

/** A base name before the extension: a bare `.md` has no extension to the knowledge base. */
const SEED_KNOWLEDGE_FILE_EXTENSION = /.\.(md|txt|csv)$/i;

const isControlCharacter = (character: string) => {
	const code = character.charCodeAt(0);
	return code < 32 || code === 127;
};

/** No path separator and no control character, so the name stays one file. */
const isPlainFileName = (name: string) =>
	!/[\\/]/.test(name) && ![...name].some(isControlCharacter);

const utf8ByteLength = (value: string) => new TextEncoder().encode(value).length;

/** A synthetic document attached to a seeded agent as an uploaded knowledge
 *  file. Text only: a seed carries no binary, so a PDF cannot be seeded. */
export const instanceAiEvalSeedKnowledgeFileSchema = z
	.object({
		name: z
			.string()
			.max(255)
			.refine((name) => isPlainFileName(name) && SEED_KNOWLEDGE_FILE_EXTENSION.test(name), {
				message: 'must be a plain file name ending in .md, .txt or .csv',
			}),
		content: z
			.string()
			.min(1)
			.refine(
				(content) => utf8ByteLength(content) <= INSTANCE_AI_EVAL_SEED_KNOWLEDGE_FILE_MAX_BYTES,
				{
					message: `is larger than ${INSTANCE_AI_EVAL_SEED_KNOWLEDGE_FILE_MAX_BYTES / 1024} KB`,
				},
			),
	})
	.strict();

export type InstanceAiEvalSeedKnowledgeFile = z.infer<typeof instanceAiEvalSeedKnowledgeFileSchema>;

const instanceAiEvalSeedKnowledgeFilesSchema = z
	.array(instanceAiEvalSeedKnowledgeFileSchema)
	.max(INSTANCE_AI_EVAL_SEED_KNOWLEDGE_FILE_MAX_COUNT)
	.superRefine((files, ctx) => {
		const seen = new Set<string>();
		for (const [index, file] of files.entries()) {
			if (seen.has(file.name)) {
				ctx.addIssue({
					code: 'custom',
					path: [index, 'name'],
					message: `Duplicate knowledge file name "${file.name}"; an agent's files are named uniquely`,
				});
			}
			seen.add(file.name);
		}
	});

/** An agent a conversation seed references, recreated at its given id in the
 *  thread's project. `config`/`skills` are the shapes the agent's own config and
 *  skills routes return, so a seed can be authored from a fetched agent verbatim.
 *  Credential ids in the config are blanked on restore. */
export const instanceAiEvalSeedAgentSchema = z
	.object({
		id: instanceAiEvalSeedArtifactIdSchema,
		/** Carries the agent's display name as `config.name`. */
		config: AgentJsonConfigSchema,
		/** Skill bodies keyed by the ids `config.skills[].id` references. */
		skills: z.record(z.string(), agentSkillSchema).optional(),
		/** Custom tool bodies keyed by the ids `config.tools[]` custom refs use, as the
		 *  agent row stores them: the key is the tool's descriptor name. */
		tools: instanceAiEvalAgentToolBodiesSchema.optional(),
		/** Documents attached as the agent's uploaded knowledge files, so its
		 *  knowledge tools have something to find. Restoring them needs the agent
		 *  sandbox and the knowledge module. */
		knowledgeFiles: instanceAiEvalSeedKnowledgeFilesSchema.optional(),
	})
	// A reference the seed can't back restores an agent that is missing the
	// capability the case grades, which reads as a build failure rather than a
	// broken fixture. Refuse at authoring time instead.
	.superRefine((agent, ctx) => {
		for (const [index, skill] of (agent.config.skills ?? []).entries()) {
			// Own property only: direct indexing treats inherited names like
			// `constructor` as a present body, restoring an agent with none.
			if (!Object.hasOwn(agent.skills ?? {}, skill.id)) {
				ctx.addIssue({
					code: 'custom',
					path: ['config', 'skills', index, 'id'],
					message: `Seed agent references skill "${skill.id}" but carries no body for it under \`skills\``,
				});
			}
		}
		for (const [index, tool] of (agent.config.tools ?? []).entries()) {
			if (tool.type === 'custom' && !Object.hasOwn(agent.tools ?? {}, tool.id)) {
				ctx.addIssue({
					code: 'custom',
					path: ['config', 'tools', index, 'id'],
					message: `Seed agent references custom tool "${tool.id}" but carries no body for it under \`tools\``,
				});
			}
		}
		for (const [id, body] of Object.entries(agent.tools ?? {})) {
			if (body.descriptor.name !== id) {
				ctx.addIssue({
					code: 'custom',
					path: ['tools', id, 'descriptor', 'name'],
					message: `Seed agent custom tool "${id}" is named "${body.descriptor.name}"; a tool is stored under its own name`,
				});
			}
		}
		if (agent.config.tasks?.length) {
			ctx.addIssue({
				code: 'custom',
				path: ['config', 'tasks'],
				message: 'Seed agent declares tasks, which a seed cannot carry bodies for — remove them',
			});
		}
	});

export type InstanceAiEvalSeedAgent = z.infer<typeof instanceAiEvalSeedAgentSchema>;

/** The most knowledge collections one seed can declare. */
export const INSTANCE_AI_EVAL_SEED_KNOWLEDGE_COLLECTION_MAX_COUNT = 5;

/** The most seed agents one knowledge collection can link to. */
export const INSTANCE_AI_EVAL_SEED_KNOWLEDGE_COLLECTION_MAX_AGENT_COUNT = 5;

/** A shared knowledge collection a seed creates in the thread's project, fills
 *  with text documents, and links to the seed agents named in `agentIds`.
 *  Restoring it needs the collections feature, the knowledge module and the
 *  agent sandbox. */
export const instanceAiEvalSeedKnowledgeCollectionSchema = z
	.object({
		/** The collection name. Unique within the seed, as it is within a project. */
		name: z.string().trim().min(1).max(KNOWLEDGE_COLLECTION_NAME_MAX_LENGTH),
		/** What the agents read to decide when to search the collection. */
		description: z.string().trim().min(1).max(KNOWLEDGE_COLLECTION_DESCRIPTION_MAX_LENGTH),
		files: instanceAiEvalSeedKnowledgeFilesSchema,
		/** Ids of seed agents that get the collection. An empty list leaves it unlinked. */
		agentIds: z
			.array(instanceAiEvalSeedArtifactIdSchema)
			.max(INSTANCE_AI_EVAL_SEED_KNOWLEDGE_COLLECTION_MAX_AGENT_COUNT)
			.prefault([]),
	})
	.strict();

export type InstanceAiEvalSeedKnowledgeCollection = z.infer<
	typeof instanceAiEvalSeedKnowledgeCollectionSchema
>;

/** Cross-field rules of the seed collections: unique names, links to seed agents
 *  only, no agent linked twice, and the total size of all seeded knowledge files
 *  (agent files and collection files together). Empty when the seed is valid. */
export function findSeedKnowledgeCollectionIssues(seed: {
	agents?: Array<Pick<InstanceAiEvalSeedAgent, 'id' | 'knowledgeFiles'>>;
	knowledgeCollections?: InstanceAiEvalSeedKnowledgeCollection[];
}): string[] {
	const collections = seed.knowledgeCollections ?? [];
	const agents = seed.agents ?? [];
	const agentIds = new Set(agents.map((agent) => agent.id));
	const issues: string[] = [];
	const names = new Set<string>();

	for (const collection of collections) {
		const { name } = collection;

		if (names.has(name)) {
			issues.push(
				`Duplicate seed knowledge collection name "${name}"; a project names its collections uniquely`,
			);
		}
		names.add(name);

		const agentsLinkedToCollection = new Set<string>();
		for (const agentId of collection.agentIds) {
			if (!agentIds.has(agentId)) {
				issues.push(
					`Seed knowledge collection "${name}" names agent "${agentId}", which is not included in the seed`,
				);
			}

			if (agentsLinkedToCollection.has(agentId)) {
				issues.push(`Seed knowledge collection "${name}" names agent "${agentId}" more than once`);
			}

			agentsLinkedToCollection.add(agentId);
		}
	}

	const totalFileBytes = [
		...agents.flatMap((agent) => agent.knowledgeFiles ?? []),
		...collections.flatMap((collection) => collection.files),
	].reduce((sum, file) => sum + utf8ByteLength(file.content), 0);

	if (totalFileBytes > INSTANCE_AI_EVAL_SEED_KNOWLEDGE_TOTAL_MAX_BYTES) {
		const filesTotalKB = Math.ceil(totalFileBytes / 1024);
		const maxInstanceKB = INSTANCE_AI_EVAL_SEED_KNOWLEDGE_TOTAL_MAX_BYTES / 1024;
		issues.push(
			`Seed knowledge files total ${filesTotalKB} KB, above the ${maxInstanceKB} KB limit across agents and collections`,
		);
	}
	return issues;
}

/** Cross-agent, so the agent schema can't own it: the total size of the seeded
 *  knowledge files. Empty when the seed is within the limit. */
export function findSeedKnowledgeFileIssues(
	agents: Array<Pick<InstanceAiEvalSeedAgent, 'knowledgeFiles'>>,
): string[] {
	const total = agents
		.flatMap((agent) => agent.knowledgeFiles ?? [])
		.reduce((sum, file) => sum + utf8ByteLength(file.content), 0);
	if (total <= INSTANCE_AI_EVAL_SEED_KNOWLEDGE_TOTAL_MAX_BYTES) return [];
	return [
		`Seed knowledge files total ${Math.ceil(total / 1024)} KB, above the ${INSTANCE_AI_EVAL_SEED_KNOWLEDGE_TOTAL_MAX_BYTES / 1024} KB limit across agents`,
	];
}

export class InstanceAiEvalRestoreThreadRequest extends Z.class({
	threadId: z.guid(),
	/** Native agent message log (ISO `createdAt`), stored verbatim. May be empty
	 *  when the request only seeds data tables (TRUST-311 scenario seeding). */
	messages: z.array(z.record(z.string(), z.unknown())).max(1000),
	/** Folders created first, parents before children, in the thread's project.
	 *  Workflows reference them by `parentFolderId`. The folder-only rules (unique
	 *  ids, declared parents, no cycles) hold here, so any caller of the schema
	 *  refuses a graph that cannot be created; the workflow references need both
	 *  arrays, so the endpoint runs `findSeedFolderIssues` on the whole payload. */
	folders: z
		.array(instanceAiEvalSeedFolderSchema)
		.max(20)
		.optional()
		.superRefine((folders, ctx) => {
			if (!folders) return;
			for (const message of findSeedFolderIssues({ folders })) {
				ctx.addIssue({ code: 'custom', message });
			}
		}),
	/** Data tables the workflows reference; recreated first so ids can be rewritten. */
	dataTables: z.array(instanceAiEvalSeedDataTableSchema).max(20).optional(),
	/** Workflows the history references; recreated. A node credential is kept only
	 *  when the thread's project holds one of the same type and name. */
	workflows: z.array(instanceAiEvalSeedWorkflowSchema).max(50).optional(),
	/** Agents the history references; created at their pinned id, with the thread
	 *  bound to them so the next turn continues one instead of resolving it again. */
	agents: z
		.array(instanceAiEvalSeedAgentSchema)
		.max(5)
		.optional()
		.superRefine((agents, ctx) => {
			if (!agents) return;
			// Unlike `workflows`, this array carries no uniqueness invariant of its own —
			// and the harness remaps ids through a Set, so duplicates collapse to ONE
			// fresh id and the second `create` aborts the whole restore on the pinned id.
			for (const message of findSeedKnowledgeFileIssues(agents)) {
				ctx.addIssue({ code: 'custom', message });
			}
			const seenIds = new Set<string>();
			for (const [index, agent] of agents.entries()) {
				if (seenIds.has(agent.id)) {
					ctx.addIssue({
						code: 'custom',
						path: [index, 'id'],
						message: `Duplicate seed agent id "${agent.id}" — each seeded agent is created at its pinned id, so the second would abort the restore`,
					});
				}
				seenIds.add(agent.id);
			}
			for (const [index, agent] of agents.entries()) {
				for (const [refIndex, ref] of (agent.config.subAgents?.agents ?? []).entries()) {
					const path = [index, 'config', 'subAgents', 'agents', refIndex, 'agentId'];
					if (ref.agentId === agent.id) {
						ctx.addIssue({
							code: 'custom',
							path,
							message: `Seed agent "${agent.id}" cannot use itself as a sub-agent`,
						});
					} else if (!seenIds.has(ref.agentId)) {
						ctx.addIssue({
							code: 'custom',
							path,
							message: `Seed agent "${agent.id}" references sub-agent "${ref.agentId}", which is not included in the seed`,
						});
					}
				}
			}
		}),

	/** Shared knowledge collections created in the thread's project and linked to
	 *  the seed agents. Names are unique and every `agentIds` entry is a seed agent
	 *  id; the endpoint runs `findSeedKnowledgeCollectionIssues` on the whole payload. */
	knowledgeCollections: z
		.array(instanceAiEvalSeedKnowledgeCollectionSchema)
		.max(INSTANCE_AI_EVAL_SEED_KNOWLEDGE_COLLECTION_MAX_COUNT)
		.optional(),

	/** Append a unique suffix to each seed data table's name (default true — safe
	 *  for id-remapped seed workflows). False keeps the EXACT declared name so a
	 *  freshly-built workflow's by-name references resolve. */
	uniquifyNames: z.boolean().optional(),
}) {}

// ---------------------------------------------------------------------------
// Eval failed-execution portability
// ---------------------------------------------------------------------------

export const instanceAiEvalFailedExecutionEnvelopeSchema = z.object({
	format: z.literal('n8n-instance-ai-failed-execution'),
	version: z.literal(1),
	source: z.object({
		executionId: z.string().min(1),
		workflowId: z.string().min(1),
		workflowVersionId: z.string().nullable(),
		createdAt: isoDateTime(),
		startedAt: isoDateTime(),
		stoppedAt: isoDateTime(),
	}),
	execution: z.object({
		mode: z.enum(WorkflowExecuteModeList),
		status: z.enum(['error', 'crashed']),
		finished: z.literal(false),
		workflowData: z.unknown().optional(),
		data: z.string().min(1),
	}),
});

export type InstanceAiEvalFailedExecutionEnvelope = z.infer<
	typeof instanceAiEvalFailedExecutionEnvelopeSchema
>;

export interface InstanceAiEvalFailedExecutionSummary {
	status: 'error' | 'crashed';
	lastNodeExecuted: string | null;
	error: string;
	nodeRunCounts: Record<string, number>;
}

export class InstanceAiEvalExportExecutionRequest extends Z.class({
	threadId: z.guid(),
	executionId: z.string().min(1),
}) {}

export class InstanceAiEvalRestoreExecutionRequest extends Z.class({
	threadId: z.guid(),
	workflowId: z.string().min(1),
	envelope: instanceAiEvalFailedExecutionEnvelopeSchema,
}) {}

/**
 * A seeded agent's workflow tool addresses its workflow by DISPLAY NAME, and the
 * runtime resolves it that way — so a name no seeded workflow carries restores a
 * dead tool, or binds an unrelated ambient workflow that happens to share it. A
 * workflow ID in that field is the common mistake and looks configured.
 *
 * Cross-field, so it can't live on `agents` alone: only the whole request knows
 * which workflows are being seeded alongside.
 */
export function findUnbackedSeedWorkflowTools(payload: {
	workflows?: Array<{ name?: unknown }>;
	agents?: Array<{ id: string; config: { tools?: Array<Record<string, unknown>> } }>;
}): Array<{ agentId: string; target: unknown }> {
	const seeded = new Set(
		(payload.workflows ?? [])
			.map((workflow) => workflow.name)
			.filter((name): name is string => typeof name === 'string'),
	);
	const unbacked: Array<{ agentId: string; target: unknown }> = [];
	for (const agent of payload.agents ?? []) {
		for (const tool of agent.config.tools ?? []) {
			if (tool.type !== 'workflow') continue;
			const target = tool.workflow;
			if (typeof target !== 'string' || !target || !seeded.has(target)) {
				unbacked.push({ agentId: agent.id, target });
			}
		}
	}
	return unbacked;
}

/**
 * Reset an existing data table's rows to exactly `rows` (clear-then-insert).
 * Unlike restore-thread (which CREATES tables), this targets a table that
 * already exists by id — used for the per-scenario row seeding of a case whose
 * tables were created empty before the build turn (TRUST-311 follow-up). The
 * table is scoped to the thread's project server-side.
 */
export class InstanceAiEvalSeedDataTableRowsRequest extends Z.class({
	threadId: z.guid(),
	/** Id of the (already existing) data table whose rows are reset. */
	tableId: z.string().min(8).max(64),
	/** The exact row set the table should hold after seeding (may be empty to
	 *  clear it). Cell values are validated against each column's type on insert. */
	rows: z
		.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])))
		.max(1000),
}) {}

/**
 * Categories of the feedback that the n8n Assistant sends with `send_feedback`.
 * The tool input, the telemetry event and the host adapter share this list.
 */
export const INSTANCE_AI_AGENT_FEEDBACK_CATEGORIES = [
	'unsure',
	'bug',
	'missing_capability',
	'confusing_tool',
	'other',
] as const;
export type InstanceAiAgentFeedbackCategory =
	(typeof INSTANCE_AI_AGENT_FEEDBACK_CATEGORIES)[number];

/** How much the problem in a `send_feedback` report affected the task. */
export const INSTANCE_AI_AGENT_FEEDBACK_SEVERITIES = ['blocked', 'workaround', 'minor'] as const;
export type InstanceAiAgentFeedbackSeverity =
	(typeof INSTANCE_AI_AGENT_FEEDBACK_SEVERITIES)[number];

/**
 * Input of the `send_feedback` tool. The n8n Assistant and n8n Agents share it,
 * so the model sees the same guidance on both.
 */
export const agentFeedbackToolInputSchema = z.object({
	category: z
		.enum(INSTANCE_AI_AGENT_FEEDBACK_CATEGORIES)
		.describe(
			'unsure = no source tells you how to do this. bug = a tool or n8n behaved wrong. missing_capability = n8n or a tool cannot do what the user needs. confusing_tool = a tool description or result misled you.',
		),
	severity: z
		.enum(INSTANCE_AI_AGENT_FEEDBACK_SEVERITIES)
		.describe(
			'blocked = you cannot complete the task. workaround = you continued another way. minor = small friction.',
		),
	summary: z
		.string()
		.min(1)
		.describe(
			'One to three sentences: the goal, what you tried, and where you got stuck. Do not include credentials, personal data, or data copied from the user.',
		),
	toolName: z.string().optional().describe('The tool that the report is about, if any'),
});
