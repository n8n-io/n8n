// ---------------------------------------------------------------------------
// HTTP client for n8n REST + instance-ai APIs
//
// Used by the evaluation runner to interact with a running n8n instance:
// authenticate, send chat messages, confirm actions, and query the REST API
// for post-run verification.
// ---------------------------------------------------------------------------

import {
	type InstanceAiHandoffContext,
	type InstanceAiSendMessageRequest,
	type AgentConfigResponse,
	type InstanceAiConfirmRequest,
	type InstanceAiRichMessagesResponse,
	type InstanceAiEvalAgentExecutionRequest,
	type InstanceAiEvalAgentExecutionResult,
	type InstanceAiEvalAgentThreadTurn,
	type InstanceAiEvalExecutionResult,
	type InstanceAiEvalExecutionRequest,
	type InstanceAiEvalSimAdminRequest,
	type InstanceAiEvalSimAdminResult,
	type InstanceAiEvalSimRequestRequest,
	type InstanceAiEvalSimRequestResult,
	type InstanceAiEvalSimPollRequest,
	type InstanceAiEvalSimPollResult,
	type InstanceAiRunDebugResponse,
	type InstanceAiEvalThreadMemoryResponse,
	type InstanceAiThreadDebugRunsResponse,
	type InstanceAiThreadStatusResponse,
	type InstanceAiEvalSeedAgent,
	type InstanceAiEvalSeedDataTable,
	type InstanceAiEvalSeedFolder,
	type InstanceAiEvalSeedKnowledgeCollection,
	type InstanceAiEvalSeedWorkflow,
	type InstanceAiResourceAttachment,
	type AgentJsonConfig,
	type AgentSkill,
	type EvaluationConfigDto,
	instanceAiEvalFailedExecutionEnvelopeSchema,
	type InstanceAiEvalFailedExecutionEnvelope,
	type ProjectIcon,
	INSTANCE_AI_EVAL_SCENARIO_HINTS_MAX_LENGTH,
} from '@n8n/api-types';
import type { ExecutionStatus } from 'n8n-workflow';
import { Agent, setGlobalDispatcher } from 'undici';
import { z } from 'zod';

import {
	AssistantAgentsApi,
	readSseUntil,
	type AssistantRuntime,
	type AssistantSseEvent,
} from './assistant-agents-api';
import { recordEvalUsage } from '../../src/utils/eval-usage';

// Disable undici's 300s timeouts — mocked eval runs take minutes; the per-request
// AbortSignal is the real bound. This is process-global: only ever imported by the
// eval CLI harness — never import into the n8n server or shared runtime code.
setGlobalDispatcher(new Agent({ headersTimeout: 0, bodyTimeout: 0 }));

/** Floor for calls that pass no budget: the dispatcher above leaves those
 *  unbounded, so a silent lane would hang rather than fail. Sized for a plain
 *  REST call — slower callers pass their own. */
const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;

/** Eval routes of the Instance AI runtime. The Agents runtime has its own base. */
const INSTANCE_AI_EVAL_BASE = '/rest/instance-ai/eval';

/** Bulk creation of seed workflows + data tables; slower than a plain REST call. */
const RESTORE_THREAD_TIMEOUT_MS = 300_000;

/** How much longer the client waits than the server budget it hands over. */
const CLIENT_ABORT_MARGIN_MS = 5_000;

/** Server gives up just before the client, so the caller gets an in-band error
 *  rather than a bare abort. Uncapped: 15 min truncated `complex` budgets. */
function serverBudgetFor(timeoutMs: number): number {
	return Math.max(timeoutMs - CLIENT_ABORT_MARGIN_MS, 30_000);
}

// -- Invitation response shapes ------------------------------------------------

const InvitedUsersEnvelope = z.object({
	data: z.array(
		z.object({
			user: z.object({
				id: z.string(),
				email: z.string(),
				inviteAcceptUrl: z.string().optional(),
			}),
			error: z.string().optional(),
		}),
	),
});

// -- Conversation seeding response shapes -------------------------------------

const ExportExecutionEnvelope = z.object({
	data: z.object({ envelope: instanceAiEvalFailedExecutionEnvelopeSchema }),
});

const RestoreExecutionEnvelope = z.object({
	data: z.object({ ok: z.literal(true), executionId: z.string().min(1) }),
});

const RestoreThreadEnvelope = z.object({
	data: z.object({
		ok: z.literal(true),
		threadId: z.string(),
		restored: z.number(),
		workflowIds: z.array(z.string()),
		dataTableIds: z.array(z.string()).prefault([]),
		agentIds: z.array(z.string()).prefault([]),
		folderIds: z.array(z.string()).prefault([]),
		knowledgeFileCount: z.number().prefault(0),
		knowledgeCollectionIds: z.array(z.string()).prefault([]),
	}),
});

/** The response defaults the count to 0 for a backend that predates knowledge
 *  file seeding, which would leave the agent without its documents unnoticed. */
function assertKnowledgeFilesAttached(agents: InstanceAiEvalSeedAgent[], attached: number): void {
	const requested = agents.reduce((total, agent) => total + (agent.knowledgeFiles?.length ?? 0), 0);
	if (requested === attached) return;
	throw new Error(
		`Restore was asked to attach ${String(requested)} knowledge file(s) but the response carried ${String(attached)} — the backend likely predates knowledge file seeding.`,
	);
}

/** Same guard for collections: a backend that ignores the field would leave the
 *  agent without the documents the case grades it on. */
function assertKnowledgeCollectionsCreated(
	collections: InstanceAiEvalSeedKnowledgeCollection[],
	createdIds: string[],
): void {
	if (collections.length === createdIds.length) {
		return;
	}

	throw new Error(
		`Expected ${String(collections.length)} knowledge collections after the restore, but n8n created ${String(createdIds.length)}. The n8n instance probably runs a version without knowledge collection seeding. Run the eval against a build that includes it.`,
	);
}

// ---------------------------------------------------------------------------
// Browser-use relay response shapes (Zod-validated to keep the client honest
// about API drift instead of trusting `as` casts). The server owns the CDP
// relay and the extension dials in.
// ---------------------------------------------------------------------------

const BrowserLinkSchema = z.object({
	connectUrl: z.string(),
	expiresAt: z.string().nullable(),
	ttlSeconds: z.number().nullable(),
});
const BrowserLinkEnvelope = z.object({ data: BrowserLinkSchema });
export type BrowserLink = z.infer<typeof BrowserLinkSchema>;

const BrowserStatusSchema = z.object({
	connected: z.boolean(),
	connectedAt: z.string().nullable(),
	toolCategories: z.array(z.object({ name: z.string(), enabled: z.boolean() })),
});
const BrowserStatusEnvelope = z.object({ data: BrowserStatusSchema });
export type BrowserStatus = z.infer<typeof BrowserStatusSchema>;

// ---------------------------------------------------------------------------
// Response shapes from the n8n REST API (wrapped in { data: ... })
// ---------------------------------------------------------------------------

/** A credential as `GET /rest/credentials` returns it. No `data`: the REST read
 *  blanks every password field, so nothing here consumes decrypted credential
 *  data — see the header of `credential-setup-checks.ts`. */
export interface CredentialResponse {
	id: string;
	name: string;
	type: string;
}

/** A node as returned by the n8n REST API — the fields eval code reads. */
export interface WorkflowNodeResponse {
	id?: string;
	name: string;
	type: string;
	typeVersion?: number;
	position?: [number, number];
	parameters?: Record<string, unknown>;
	executeOnce?: boolean;
	alwaysOutputData?: boolean;
	retryOnFail?: boolean;
	maxTries?: number;
	waitBetweenTries?: number;
	onError?: 'stopWorkflow' | 'continueRegularOutput' | 'continueErrorOutput';
	disabled?: boolean;
	credentials?: Record<string, unknown>;
}

/** A canvas node group as returned by the n8n REST API — members are node *ids*. */
export interface WorkflowNodeGroupResponse {
	id: string;
	name: string;
	nodeIds: string[];
	description?: string;
}

/** A workflow as returned by GET /rest/workflows/:id. */
export interface WorkflowResponse {
	id: string;
	name: string;
	active: boolean;
	versionId: string;
	description?: string;
	nodes: WorkflowNodeResponse[];
	connections: Record<string, unknown>;
	nodeGroups?: WorkflowNodeGroupResponse[];
	pinData?: Record<string, unknown>;
	settings?: Record<string, unknown> | null;
}

interface WorkflowListItem {
	id: string;
	name: string;
	active: boolean;
	nodes: WorkflowNodeResponse[];
	/** The folder the workflow sits in; absent or null at the project root. */
	parentFolder?: { id: string } | null;
}

/** One page of a project's folder list, trimmed to the fields the harness reads. */
const FolderListEnvelope = z.object({
	count: z.number(),
	data: z.array(
		z.object({
			id: z.string(),
			name: z.string(),
			parentFolder: z.object({ id: z.string() }).nullable().optional(),
		}),
	),
});

export interface FolderPlacement {
	id: string;
	name: string;
	/** `null` at the project root. */
	parentFolderId: string | null;
}

interface ExecutionListItem {
	id: string;
	workflowId: string;
	status: string;
}

export interface ExecutionDetail {
	id: string;
	workflowId: string;
	status: ExecutionStatus;
	/** Flatted-serialized execution data (contains error details, run data per node) */
	data: string;
}

/** A data table column as returned by GET .../data-tables/:dataTableId/columns. */
export interface DataTableColumnResponse {
	id: string;
	dataTableId: string;
	name: string;
	type: 'string' | 'number' | 'boolean' | 'date';
	index: number;
	createdAt: string;
	updatedAt: string;
}

export type DataTableColumnsResponse = DataTableColumnResponse[];

/**
 * A data table row as returned by GET .../data-tables/:dataTableId/rows —
 * column values keyed by column name, plus the system `id`/`createdAt`/`updatedAt` fields.
 */
export interface DataTableRowResponse extends Record<string, string | number | boolean | null> {
	id: number;
	createdAt: string;
	updatedAt: string;
}

/** Paginated rows response; see `getDataTableRows` for why the harness only reads page one. */
export interface DataTableRowsResponse {
	count: number;
	data: DataTableRowResponse[];
}

// -- Thread types ------------------------------------------------------------

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

/** Non-2xx API response; `status` lets callers branch on e.g. 404 (missing endpoint). */
export class N8nApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
	}
}

/**
 * The eval endpoints refuse hints over their limit, so every run of the
 * scenario would fail with a 400. Fail it here, before the request, with a
 * message that says what to shorten. Not transient, so it is not retried.
 */
function throwIfHintsTooLong(scenarioHints: string | undefined): void {
	const length = scenarioHints?.length ?? 0;
	if (length <= INSTANCE_AI_EVAL_SCENARIO_HINTS_MAX_LENGTH) return;
	throw new Error(
		`FRAMEWORK ISSUE: the scenario's dataSetup is ${String(length)} characters, and the eval endpoint takes at most ${String(INSTANCE_AI_EVAL_SCENARIO_HINTS_MAX_LENGTH)}. Shorten the dataSetup.`,
	);
}

export class N8nClient {
	private sessionCookie?: string;
	/** Memoized per login: every cleanup, eviction and snapshot asks for it. */
	private personalProjectId?: Promise<string>;
	/** Whether the logged-in user holds `workflow:delete` globally. Read off the
	 *  login payload, and the reason a 403 can be read as "already gone". See
	 *  `isWorkflowGone`. False until `login` says otherwise, so a client that
	 *  never logged in takes the strict path. */
	private hasGlobalWorkflowDelete = false;

	/** The logged-in user's name, when the login payload carries both parts. */
	userName?: { firstName: string; lastName: string };

	/** Which Assistant runtime the thread-tied calls drive. */
	readonly assistantRuntime: AssistantRuntime;

	/** Set only on the Agents runtime. Every thread-tied method checks this one
	 *  field and sends the call to the Agents transport when it is set. */
	private readonly agents?: AssistantAgentsApi;

	/** Public: the browser runtime needs to know where n8n ACTUALLY is, which is
	 *  not always what n8n reports as its own base URL (see `planRelayConnection`). */
	constructor(
		readonly baseUrl: string,
		options: { assistantRuntime?: AssistantRuntime } = {},
	) {
		this.assistantRuntime = options.assistantRuntime ?? 'instance-ai';
		if (this.assistantRuntime === 'agents') {
			this.agents = new AssistantAgentsApi({
				request: async (path, requestOptions) => await this.fetch(path, requestOptions),
				postSseUntil: async (path, body, stop) => await this.postSseUntil(path, body, stop),
			});
		}
	}

	// -- Auth ----------------------------------------------------------------

	/**
	 * Authenticate with the n8n instance via POST /rest/login.
	 * Captures the `n8n-auth` cookie for subsequent requests.
	 */
	async login(email?: string, password?: string): Promise<void> {
		// Defaults match the E2E test owner created by the E2E_TESTS=true bootstrap
		const loginEmail = email ?? process.env.N8N_EVAL_EMAIL ?? 'nathan@n8n.io';
		const loginPassword = password ?? process.env.N8N_EVAL_PASSWORD ?? 'PlaywrightTest123';

		const result = (await this.fetch('/rest/login', {
			method: 'POST',
			body: { emailOrLdapLoginId: loginEmail, password: loginPassword },
		})) as {
			data?: {
				globalScopes?: string[];
				isOwner?: boolean;
				firstName?: string | null;
				lastName?: string | null;
			};
		};

		// `/rest/login` returns the public user with `withScopes: true`. `isOwner`
		// is the fallback for a payload that carries no scope list: an owner always
		// holds the scope, so the two agree wherever both are present.
		this.hasGlobalWorkflowDelete =
			result.data?.globalScopes?.includes('workflow:delete') ?? result.data?.isOwner ?? false;
		const { firstName, lastName } = result.data ?? {};
		this.userName = firstName && lastName ? { firstName, lastName } : undefined;

		if (!this.sessionCookie) {
			throw new Error('Failed to authenticate with n8n — no session cookie received');
		}
	}

	// -- Instance-AI endpoints -----------------------------------------------

	/**
	 * Ensure a conversation thread exists before sending chat messages.
	 * POST /rest/instance-ai/threads body: { threadId, projectId, source }
	 */
	/** `sourceContext` is persisted on the thread and surfaced on the run's
	 *  LangSmith trace (prefixed `source_context.`), so pass what a later reader
	 *  needs to tell one build apart from another — the eval harness sends the
	 *  case slug and iteration. Capped at 2 KB by the API. */
	async ensureThread(
		threadId: string,
		projectId?: string,
		sourceContext?: Record<string, string | number | boolean>,
	): Promise<void> {
		const resolvedProjectId = projectId ?? (await this.getPersonalProjectId());
		if (this.agents) {
			return await this.agents.createThread(threadId, resolvedProjectId, {
				source: 'evals',
				...(sourceContext ? { sourceContext } : {}),
			});
		}
		await this.fetch('/rest/instance-ai/threads', {
			method: 'POST',
			body: {
				threadId,
				projectId: resolvedProjectId,
				source: 'evals',
				origin: 'internal',
				...(sourceContext ? { sourceContext } : {}),
			},
		});
	}

	/**
	 * Send a chat message to the instance-ai agent.
	 * POST /rest/instance-ai/chat/:threadId  body: { message, attachments? }
	 *
	 * `attachments` are resource references the agent resolves with its tools — the
	 *  same channel the editor uses when a user opens the assistant with a workflow
	 *  or Agent in front of them. The assistant receives the resource by id.
	 */
	async sendMessage(
		threadId: string,
		message: string,
		attachments?: InstanceAiResourceAttachment[],
		promptVersion?: string,
		handoffContext?: InstanceAiHandoffContext,
		observerThresholdTokens?: number,
	): Promise<{ runId: string }> {
		if (this.agents) {
			// The Agents runtime sets the overrides once per thread, so a repeat here is ignored.
			await this.agents.sendMessage(threadId, message, {
				attachments,
				context: handoffContext,
				// The Assistant agent has no observer threshold override.
				overrides: promptVersion ? { promptVersion } : {},
			});
			// The Agents runtime has no run id before the turn starts. The events carry the execution id.
			return { runId: '' };
		}
		const result = await this.fetch(`/rest/instance-ai/chat/${threadId}`, {
			method: 'POST',
			body: {
				message,
				...(attachments?.length ? { attachments } : {}),
				...(promptVersion ? { promptVersion } : {}),
				...(handoffContext ? { context: handoffContext } : {}),
				// Per-thread, so other cases in the suite keep the instance default.
				...(observerThresholdTokens ? { observerThresholdTokens } : {}),
			} satisfies InstanceAiSendMessageRequest,
		});
		return this.unwrapRestData<{ runId: string }>(result);
	}

	/**
	 * Confirm or reject an action requested by the agent.
	 * POST /rest/instance-ai/confirm/:requestId
	 * body: kind-tagged `InstanceAiConfirmRequest` discriminated union.
	 */
	async confirmAction(requestId: string, payload: InstanceAiConfirmRequest): Promise<void> {
		// The Agents runtime answers cards through `/chat/resume` in its wait loop.
		this.assertV1Only('confirmAction');
		await this.fetch(`/rest/instance-ai/confirm/${requestId}`, {
			method: 'POST',
			body: payload,
		});
	}

	/**
	 * Cancel the active run for a thread.
	 * POST /rest/instance-ai/chat/:threadId/cancel
	 */
	async cancelRun(threadId: string): Promise<void> {
		if (this.agents) return await this.agents.cancel(threadId);
		await this.fetch(`/rest/instance-ai/chat/${threadId}/cancel`, {
			method: 'POST',
		});
	}

	/**
	 * Get the current status of a thread (active run, suspended, background tasks).
	 * GET /rest/instance-ai/threads/:threadId/status
	 */
	async getThreadStatus(
		threadId: string,
		timeoutMs?: number,
	): Promise<InstanceAiThreadStatusResponse> {
		this.assertV1Only('getThreadStatus');
		return this.unwrapRestData<InstanceAiThreadStatusResponse>(
			await this.fetch(`/rest/instance-ai/threads/${threadId}/status`, { timeoutMs }),
		);
	}

	/**
	 * Get rich messages for a thread (structured agent trees with tool call results).
	 * GET /rest/instance-ai/threads/:threadId/messages
	 */
	async getThreadMessages(threadId: string): Promise<InstanceAiRichMessagesResponse> {
		// The Agents runtime builds the outcome from the events that the wait loop rebuilds from history.
		if (this.agents) return { threadId, messages: [], nextEventId: 0 };
		const result = (await this.fetch(`/rest/instance-ai/threads/${threadId}/messages`)) as {
			data: InstanceAiRichMessagesResponse;
		};
		return result.data;
	}

	/**
	 * Delete a thread (and its memory + run state).
	 * DELETE /rest/instance-ai/threads/:threadId
	 */
	async deleteThread(threadId: string): Promise<void> {
		if (this.agents) return await this.agents.deleteThread(threadId);
		await this.fetch(`/rest/instance-ai/threads/${threadId}`, { method: 'DELETE' });
	}

	/**
	 * List captured LLM debug runs for a thread.
	 * GET /rest/instance-ai/debug/threads/:threadId/runs
	 */
	async listThreadDebugRuns(
		threadId: string,
		timeoutMs?: number,
	): Promise<InstanceAiThreadDebugRunsResponse> {
		// The Agents runtime has no run debug. `captureThreadRunDebug` reads the usage route instead.
		this.assertV1Only('listThreadDebugRuns');
		return this.unwrapRestData<InstanceAiThreadDebugRunsResponse>(
			await this.fetch(`/rest/instance-ai/debug/threads/${threadId}/runs`, { timeoutMs }),
		);
	}

	/**
	 * Fetch full LLM step debug for a single run.
	 * GET /rest/instance-ai/debug/runs/:runId
	 */
	async getRunDebug(runId: string, timeoutMs?: number): Promise<InstanceAiRunDebugResponse> {
		this.assertV1Only('getRunDebug');
		return this.unwrapRestData<InstanceAiRunDebugResponse>(
			await this.fetch(`/rest/instance-ai/debug/runs/${runId}`, { timeoutMs }),
		);
	}

	/** Live observations + the compaction cursor for a thread. */
	async getThreadMemory(
		threadId: string,
		timeoutMs?: number,
	): Promise<InstanceAiEvalThreadMemoryResponse> {
		// The Assistant agent has no memory read route. Compaction cases are skipped on it.
		this.assertV1Only('getThreadMemory');
		return this.unwrapRestData<InstanceAiEvalThreadMemoryResponse>(
			await this.fetch(`${INSTANCE_AI_EVAL_BASE}/threads/${threadId}/memory`, { timeoutMs }),
		);
	}

	// -- Browser-use relay (extension pairing + status) ----------------------

	/**
	 * Mint a connect URL for the browser-use extension to dial into. This is the
	 * production `mode: 'remote'` path — the server owns the relay.
	 * POST /rest/instance-ai/browser/create-link
	 */
	async createBrowserLink(): Promise<BrowserLink> {
		const result = await this.fetch('/rest/instance-ai/browser/create-link', { method: 'POST' });
		return BrowserLinkEnvelope.parse(result).data;
	}

	/**
	 * Read the browser relay status. Flips to `connected: true` once the
	 * extension has registered.
	 * GET /rest/instance-ai/browser/status
	 */
	async getBrowserStatus(): Promise<BrowserStatus> {
		const result = await this.fetch('/rest/instance-ai/browser/status');
		return BrowserStatusEnvelope.parse(result).data;
	}

	/**
	 * Drop the browser session so the next case starts from a clean relay.
	 * POST /rest/instance-ai/browser/disconnect-session
	 */
	async disconnectBrowserSession(): Promise<void> {
		await this.fetch('/rest/instance-ai/browser/disconnect-session', { method: 'POST' });
	}

	// -- REST API (verification helpers) -------------------------------------

	/**
	 * List all workflows visible to the authenticated user.
	 * GET /rest/workflows
	 */
	async listWorkflows(): Promise<WorkflowListItem[]> {
		const result = (await this.fetch('/rest/workflows')) as { data: WorkflowListItem[] };
		return result.data;
	}

	/** List all workflow IDs visible to the authenticated user. */
	async listWorkflowIds(): Promise<string[]> {
		const workflows = await this.listWorkflows();
		return workflows.map((w) => w.id);
	}

	/**
	 * Create a workflow from a JSON definition.
	 * POST /rest/workflows
	 */
	async createWorkflow(definition: Record<string, unknown>): Promise<{ id: string }> {
		const result = (await this.fetch('/rest/workflows', {
			method: 'POST',
			body: definition,
		})) as { data: { id: string } };
		return { id: result.data.id };
	}

	/**
	 * List all credentials visible to the authenticated user (no secret data).
	 * GET /rest/credentials
	 */
	async listCredentials(): Promise<CredentialResponse[]> {
		const result = (await this.fetch('/rest/credentials')) as { data: CredentialResponse[] };
		return Array.isArray(result.data) ? result.data : [];
	}

	/**
	 * Run a credential's own test request WITHOUT persisting anything.
	 * POST /rest/credentials/test
	 *
	 * Proves the stored secret works without the harness ever reading it back.
	 */
	async testCredential(credential: {
		id: string;
		name: string;
		type: string;
		data: Record<string, unknown>;
	}): Promise<{ status: string; message?: string }> {
		const result = (await this.fetch('/rest/credentials/test', {
			method: 'POST',
			body: { credentials: credential },
		})) as { data?: { status?: string; message?: string } };
		return { status: result.data?.status ?? 'Error', message: result.data?.message };
	}

	/** Read one credential including its (password-blanked) data — the shape the
	 *  test endpoint wants echoed back. */
	async getCredentialForTest(id: string): Promise<{
		id: string;
		name: string;
		type: string;
		data: Record<string, unknown>;
	}> {
		const result = (await this.fetch(`/rest/credentials/${id}?includeData=true`)) as {
			data: { id: string; name: string; type: string; data?: Record<string, unknown> };
		};
		return { ...result.data, data: result.data.data ?? {} };
	}

	/** List all credential IDs visible to the authenticated user. */
	async listCredentialIds(): Promise<string[]> {
		return (await this.listCredentials()).map((c) => c.id);
	}

	/**
	 * Get a single workflow by ID.
	 * GET /rest/workflows/:id
	 */
	async getWorkflow(id: string, timeoutMs?: number): Promise<WorkflowResponse> {
		const result = (await this.fetch(`/rest/workflows/${id}`, { timeoutMs })) as {
			data: WorkflowResponse;
		};
		return result.data;
	}

	/**
	 * Get an agent's JSON config (system prompt, model, tools, skill refs).
	 * GET /rest/projects/:projectId/agents/v2/:agentId/config
	 */
	async getAgentConfig(projectId: string, agentId: string): Promise<AgentJsonConfig> {
		const result = (await this.fetch(
			`/rest/projects/${projectId}/agents/v2/${agentId}/config`,
		)) as { data: AgentConfigResponse };
		return result.data.config;
	}

	/**
	 * Get an agent's full skills map (skill content, not just the refs on its config).
	 * GET /rest/projects/:projectId/agents/v2/:agentId/skills
	 */
	async getAgentSkills(projectId: string, agentId: string): Promise<Record<string, AgentSkill>> {
		const result = (await this.fetch(
			`/rest/projects/${projectId}/agents/v2/${agentId}/skills`,
		)) as {
			data: Record<string, AgentSkill>;
		};
		return result.data;
	}

	/**
	 * List the evaluation configs defined on a workflow.
	 * GET /rest/workflows/:workflowId/evaluation-configs
	 */
	async getWorkflowEvaluationConfigs(workflowId: string): Promise<EvaluationConfigDto[]> {
		const result = (await this.fetch(`/rest/workflows/${workflowId}/evaluation-configs`)) as {
			data: EvaluationConfigDto[];
		};
		return result.data;
	}

	/**
	 * List executions, optionally filtered by workflow ID.
	 * GET /rest/executions?workflowId=:id
	 */
	async listExecutions(workflowId?: string): Promise<ExecutionListItem[]> {
		const query = workflowId ? `?workflowId=${workflowId}` : '';
		const result = (await this.fetch(`/rest/executions${query}`)) as {
			data: ExecutionListItem[] | { results: ExecutionListItem[]; count: number };
		};
		// The API may return either a direct array or { results: [...], count }
		return Array.isArray(result.data) ? result.data : result.data.results;
	}

	/**
	 * Execute a workflow manually.
	 * POST /rest/workflows/:id/run  body: { triggerToStartFrom?: { name } }
	 */
	async executeWorkflow(
		workflowId: string,
		triggerNodeName?: string,
		timeoutMs?: number,
	): Promise<{ executionId: string }> {
		const body: Record<string, unknown> = {};
		if (triggerNodeName) {
			body.triggerToStartFrom = { name: triggerNodeName };
		}
		const result = (await this.fetch(`/rest/workflows/${workflowId}/run`, {
			timeoutMs,
			method: 'POST',
			body,
		})) as { data: { executionId: string } };
		return { executionId: result.data.executionId };
	}

	/**
	 * Get a single execution by ID.
	 * GET /rest/executions/:id
	 */
	async getExecution(executionId: string, timeoutMs?: number): Promise<ExecutionDetail> {
		const result = (await this.fetch(`/rest/executions/${executionId}`, { timeoutMs })) as {
			data: ExecutionDetail;
		};
		return result.data;
	}

	/**
	 * Every node type's description (credentials, parameters, groups), as the editor loads it.
	 * GET /types/nodes.json
	 */
	async getNodeTypes(): Promise<unknown> {
		return await this.fetch('/types/nodes.json', { timeoutMs: 120_000 });
	}

	async stopExecution(executionId: string): Promise<void> {
		await this.fetch(`/rest/executions/${executionId}/stop`, { method: 'POST', timeoutMs: 5_000 });
	}

	/**
	 * Update a workflow (partial update).
	 * PATCH /rest/workflows/:id -- used to set/restore pin data for execution eval.
	 */
	async updateWorkflow(id: string, updates: Record<string, unknown>): Promise<WorkflowResponse> {
		const result = (await this.fetch(`/rest/workflows/${id}`, {
			method: 'PATCH',
			body: updates,
		})) as { data: WorkflowResponse };
		return result.data;
	}

	/**
	 * Activate a workflow.
	 * POST /rest/workflows/:id/activate  body: { versionId, name, description }
	 *
	 * The activate endpoint requires the current `versionId` (concurrency
	 * guard) plus optional name/description for the version label. We fetch
	 * the workflow first to read those — the harness creates workflows from
	 * JSON fixtures and never knows the freshly-assigned versionId otherwise.
	 *
	 * Note: PATCH /rest/workflows/:id silently drops `active` from the body
	 * (`workflows.controller.ts:318` filters it from user input), so the old
	 * `PATCH … { active: true }` shape used to no-op rather than activate.
	 */
	async activateWorkflow(id: string): Promise<void> {
		const workflow = await this.getWorkflow(id);
		await this.fetch(`/rest/workflows/${id}/activate`, {
			method: 'POST',
			body: {
				versionId: workflow.versionId,
				name: workflow.name,
				description: workflow.description ?? '',
			},
		});
	}

	/**
	 * Deactivate a workflow.
	 * POST /rest/workflows/:id/deactivate  body: {}
	 */
	async deactivateWorkflow(id: string): Promise<void> {
		await this.fetch(`/rest/workflows/${id}/deactivate`, {
			method: 'POST',
			body: {},
		});
	}

	/**
	 * Call a live webhook endpoint.
	 * Sends an HTTP request to ${baseUrl}/webhook/${path} and returns the
	 * status code and parsed response body. The workflow must be active.
	 */
	async callWebhook(
		path: string,
		method: string,
		body?: Record<string, unknown>,
	): Promise<{ status: number; data: unknown }> {
		const url = `${this.baseUrl}/webhook/${path}`;
		const headers: Record<string, string> = { 'Content-Type': 'application/json' };
		if (this.sessionCookie) {
			headers.cookie = this.sessionCookie;
		}

		const res = await fetch(url, {
			method: method.toUpperCase(),
			headers,
			body: body ? JSON.stringify(body) : undefined,
		});

		let data: unknown;
		const contentType = res.headers.get('content-type') ?? '';
		if (contentType.includes('application/json')) {
			data = await res.json();
		} else {
			data = await res.text();
		}

		return { status: res.status, data };
	}

	/**
	 * Archive a workflow (soft-delete). Required before hard-deleting.
	 * POST /rest/workflows/:id/archive
	 */
	async archiveWorkflow(id: string): Promise<void> {
		await this.fetch(`/rest/workflows/${id}/archive`, { method: 'POST' });
	}

	/**
	 * Delete a workflow by ID. The workflow must be archived first. The archive
	 * step's only 400 is "already archived" (a folder delete archives what the
	 * folder held), so a 400 there goes straight to the delete, which refuses a
	 * live workflow on its own. Refusing here left every such leftover
	 * undeletable by eviction and cleanup alike.
	 *
	 * A workflow that is already gone is a success, not a failure. A cleanup
	 * retry re-runs on the same build, and an eviction deletes what it listed a
	 * moment earlier, so both meet ids another pass already took. See
	 * `isWorkflowGone` for which status says so.
	 * DELETE /rest/workflows/:id
	 */
	async deleteWorkflow(id: string): Promise<void> {
		try {
			await this.archiveWorkflow(id);
		} catch (error: unknown) {
			if (!(error instanceof N8nApiError)) throw error;
			if (this.isWorkflowGone(error.status)) return;
			if (error.status !== 400) throw error;
		}
		try {
			await this.fetch(`/rest/workflows/${id}`, { method: 'DELETE' });
		} catch (error: unknown) {
			if (!(error instanceof N8nApiError && this.isWorkflowGone(error.status))) throw error;
		}
	}

	/**
	 * Whether a failed archive or delete means the workflow is already gone.
	 *
	 * n8n reports a missing workflow differently per user. A user holding
	 * `workflow:delete` globally passes the scope middleware on the global check
	 * alone, so the lookup runs unfiltered and the controller answers the missing
	 * row with `ForbiddenError`, which is a 403. Everyone else reaches the
	 * middleware's own `SharedWorkflow` lookup, which throws `NotFoundError`, a 404.
	 *
	 * So 403 only means gone for the global user. For anyone else it is a real
	 * permission failure on a workflow that exists, and swallowing it would
	 * report a cleanup as clean while leaving the workflow behind.
	 */
	private isWorkflowGone(status: number): boolean {
		if (status === 404) return true;
		return status === 403 && this.hasGlobalWorkflowDelete;
	}

	/**
	 * Create a credential, in `projectId` when given (else the caller's personal project).
	 * POST /rest/credentials  body: { name, type, data, projectId? }
	 */
	async createCredential(
		name: string,
		type: string,
		data: Record<string, unknown>,
		description?: string | null,
		projectId?: string,
	): Promise<{ id: string }> {
		const result = (await this.fetch('/rest/credentials', {
			method: 'POST',
			body: {
				name,
				type,
				data,
				...(description !== undefined ? { description } : {}),
				...(projectId !== undefined ? { projectId } : {}),
			},
		})) as { data: { id: string } };
		return { id: result.data.id };
	}

	/**
	 * Seed the MCP registry with the test fixture (Notion + Linear mock servers)
	 * and trigger a synthetic node-type reload. Requires the server to be running
	 * with `E2E_TESTS=true` so the test controller is mounted, and an
	 * authenticated session (`login()` first) — the endpoint rejects
	 * unauthenticated calls.
	 * POST /rest/mcp-registry/test/seed  body: none
	 */
	async seedMcpRegistry(): Promise<{ count: number }> {
		const result = (await this.fetch('/rest/mcp-registry/test/seed', {
			method: 'POST',
		})) as { data: { ok: boolean; count: number } };
		return { count: result.data.count };
	}

	/**
	 * Enable MCP access for this instance (owner scope required).
	 * PATCH /rest/mcp/settings  body: { mcpAccessEnabled: true }
	 *
	 * `/rest/e2e/reset` truncates the settings table and clears the cache, so MCP
	 * access is off after a reset regardless of startup env — the fused
	 * `--build-via-mcp` lane setup calls this after seeding. Throws if the server
	 * reports MCP still disabled (e.g. N8N_MCP_MANAGED_BY_ENV refuses the PATCH).
	 */
	async enableMcpAccess(): Promise<void> {
		const data = this.unwrapRestData<{ mcpAccessEnabled?: boolean }>(
			await this.fetch('/rest/mcp/settings', {
				method: 'PATCH',
				body: { mcpAccessEnabled: true },
			}),
		);
		if (data.mcpAccessEnabled !== true) {
			throw new Error(
				`Failed to enable MCP access (server reported mcpAccessEnabled=${String(data.mcpAccessEnabled)})`,
			);
		}
	}

	/**
	 * Mint a fresh MCP API key for the authenticated user.
	 * POST /rest/mcp/api-key/rotate
	 *
	 * Uses rotate rather than GET /rest/mcp/api-key because the GET only returns
	 * the raw JWT when it creates the key; a pre-existing key comes back redacted
	 * (`******abcd`), which would silently break MCP auth if staged into a
	 * `claude` config. Rotate deletes + recreates, so the response is always
	 * unredacted — at the cost of invalidating any prior MCP key for this user.
	 */
	async rotateMcpApiKey(): Promise<string> {
		const data = this.unwrapRestData<{ apiKey?: string }>(
			await this.fetch('/rest/mcp/api-key/rotate', { method: 'POST' }),
		);
		if (!data.apiKey) {
			throw new Error('MCP api-key rotate endpoint returned no apiKey');
		}
		// JWTs are base64url segments and never contain "*" — its presence means
		// the server redacted the key, which would fail MCP auth downstream.
		if (data.apiKey.includes('*')) {
			throw new Error(
				'MCP api-key rotate endpoint returned a redacted key — cannot stage it for `claude` MCP auth',
			);
		}
		return data.apiKey;
	}

	/**
	 * Expose workflows to MCP. MCP tools skip a workflow whose `availableInMCP`
	 * is off, and a restored seed workflow starts with it off.
	 * PATCH /rest/mcp/workflows/toggle-access
	 */
	async setWorkflowsAvailableInMcp(workflowIds: string[]): Promise<void> {
		await this.fetch('/rest/mcp/workflows/toggle-access', {
			method: 'PATCH',
			body: { availableInMCP: true, workflowIds },
		});
	}

	/**
	 * Expose Agents to MCP, for the same reason as workflows.
	 * PATCH /rest/mcp/agents/toggle-access
	 */
	async setAgentsAvailableInMcp(agentIds: string[]): Promise<void> {
		await this.fetch('/rest/mcp/agents/toggle-access', {
			method: 'PATCH',
			body: { availableInMCP: true, agentIds },
		});
	}

	/**
	 * Delete a credential by ID.
	 * DELETE /rest/credentials/:id
	 */
	async deleteCredential(id: string): Promise<void> {
		await this.fetch(`/rest/credentials/${id}`, { method: 'DELETE' });
	}

	/**
	 * Invite member users in one batched request. Requires an owner session.
	 * Returns one row per invitee, reporting rather than throwing on failure:
	 * n8n creates the user shells before it reports per-invite errors, so the
	 * caller needs every id back to clean up. `acceptToken` is present only when
	 * the invite was not emailed (`inviteAcceptUrl` is the token's only carrier,
	 * and it is withheld when SMTP is configured or N8N_INVITE_LINKS_EMAIL_ONLY
	 * is set).
	 * POST /rest/invitations  body: [{ email, role: 'global:member' }, ...]
	 */
	async inviteMembers(
		emails: string[],
	): Promise<Array<{ id: string; email: string; acceptToken?: string; error?: string }>> {
		if (emails.length === 0) return [];
		const response = InvitedUsersEnvelope.parse(
			await this.fetch('/rest/invitations', {
				method: 'POST',
				body: emails.map((email) => ({ email, role: 'global:member' })),
			}),
		);
		return response.data.map(({ user, error }) => ({
			id: user.id,
			email: user.email,
			acceptToken: user.inviteAcceptUrl
				? (new URL(user.inviteAcceptUrl).searchParams.get('token') ?? undefined)
				: undefined,
			error: error === '' ? undefined : error,
		}));
	}

	/**
	 * Accept an invitation. The response issues the new user's session cookie,
	 * so on a fresh N8nClient this doubles as their login.
	 * POST /rest/invitations/accept
	 */
	async acceptInvitation(opts: {
		token: string;
		firstName: string;
		lastName: string;
		password: string;
	}): Promise<void> {
		await this.fetch('/rest/invitations/accept', { method: 'POST', body: opts });
		if (!this.sessionCookie) {
			throw new Error('Invitation accepted but no session cookie received');
		}
	}

	/**
	 * Delete a user, including the data remaining in their personal project.
	 * DELETE /rest/users/:id
	 */
	async deleteUser(id: string): Promise<void> {
		await this.fetch(`/rest/users/${id}`, { method: 'DELETE' });
	}

	/**
	 * Pin a build thread's credential view to exactly these IDs (empty array =
	 * the thread sees no credentials).
	 * POST /rest/instance-ai/eval/thread-credential-allowlist
	 */
	async setThreadCredentialAllowlist(
		threadId: string,
		credentialIds: string[],
		bypassCredentialTest?: string[],
	): Promise<void> {
		await this.fetch(`${this.threadEvalBase}/thread-credential-allowlist`, {
			method: 'POST',
			// Omit an empty list so the request stays byte-identical to before for
			// threads with no credentials at all.
			body: {
				threadId,
				credentialIds,
				...(bypassCredentialTest?.length ? { bypassCredentialTest } : {}),
			},
		});
	}

	/**
	 * Send the node requests of a build thread to simulated services: the Assistant's lookups,
	 * credential tests and workflow runs then meet the accounts of that AI Gym tenant.
	 * POST /rest/instance-ai/eval/thread-sim
	 */
	async setThreadSim(threadId: string, simTenant: string, services: string[]): Promise<void> {
		await this.fetch(`${this.threadEvalBase}/thread-sim`, {
			method: 'POST',
			body: { threadId, simTenant, services },
		});
	}

	/** Send the thread's connection tests for one credential type to a provider stand-in. */
	async setThreadCredentialTestTarget(
		threadId: string,
		target: { credentialType: string; baseUrl: string; urlField: string },
	): Promise<void> {
		await this.fetch(`${this.threadEvalBase}/thread-credential-test-target`, {
			method: 'POST',
			body: { threadId, ...target },
		});
	}

	/**
	 * Seed an existing thread with a previously exported conversation: the
	 * referenced workflows are recreated (node credentials stripped server-side),
	 * any agents it built are recreated at their pinned ids and bound to the
	 * thread, and the native message log is written verbatim, so the thread
	 * continues as if the conversation really happened.
	 *
	 * `uniquifyNames` (default true) appends a unique suffix to each seed data
	 * table's name to dodge the per-project unique-name constraint — safe when the
	 * seed workflow references tables by id (id-remap). Pass false to keep the
	 * EXACT declared names, so a freshly-built workflow's by-name references
	 * resolve (TRUST-311 scenario seeding). `messages`/`workflows` may be empty to
	 * seed only data tables.
	 *
	 * `options.folders` are created first, in the thread's project, and the
	 * seed workflows' `parentFolderId` references resolve to them server-side.
	 * POST /rest/instance-ai/eval/restore-thread
	 */
	async restoreThread(
		threadId: string,
		messages: Array<Record<string, unknown>>,
		workflows: InstanceAiEvalSeedWorkflow[],
		dataTables: InstanceAiEvalSeedDataTable[] = [],
		agents: InstanceAiEvalSeedAgent[] = [],
		options: {
			uniquifyNames?: boolean;
			folders?: InstanceAiEvalSeedFolder[];
			knowledgeCollections?: InstanceAiEvalSeedKnowledgeCollection[];
		} = {},
	): Promise<{
		restored: number;
		workflowIds: string[];
		dataTableIds: string[];
		agentIds: string[];
		folderIds: string[];
		knowledgeFileCount: number;
		knowledgeCollectionIds: string[];
	}> {
		const folders = options.folders ?? [];
		const body: Record<string, unknown> = {
			threadId,
			messages,
			workflows,
			dataTables,
			agents,
			folders,
		};

		const knowledgeCollections = options.knowledgeCollections ?? [];
		// Only sent when used, so a seed without collections works on an older backend.
		if (knowledgeCollections.length > 0) {
			body.knowledgeCollections = knowledgeCollections;
		}

		if (options.uniquifyNames !== undefined) {
			body.uniquifyNames = options.uniquifyNames;
		}

		const result = await this.fetch(`${this.threadEvalBase}/restore-thread`, {
			method: 'POST',
			body,
			timeoutMs: RESTORE_THREAD_TIMEOUT_MS,
		});

		const restored = RestoreThreadEnvelope.parse(result).data;
		// `agentIds` defaults to [] for backends that predate agent seeding, which
		// would read as "restored fine, zero agents" on a backend that just ignored
		// the field. If we asked for agents, insist they came back.
		if (agents.length > 0 && restored.agentIds.length !== agents.length) {
			throw new Error(
				`Restore was asked to seed ${String(agents.length)} agent(s) but the response carried ${String(restored.agentIds.length)} — the backend likely predates agent seeding.`,
			);
		}

		// Same guard for folders: a backend that ignores the field would leave the
		// case grading the agent against a folder that does not exist.
		if (folders.length > 0 && restored.folderIds.length !== folders.length) {
			throw new Error(
				`Restore was asked to seed ${String(folders.length)} folder(s) but the response carried ${String(restored.folderIds.length)} — the backend likely predates folder seeding.`,
			);
		}

		assertKnowledgeFilesAttached(agents, restored.knowledgeFileCount);
		assertKnowledgeCollectionsCreated(knowledgeCollections, restored.knowledgeCollectionIds);

		return restored;
	}

	/** Export one failed execution of the thread's project as a portable envelope. */
	async exportExecution(
		threadId: string,
		executionId: string,
	): Promise<{ envelope: InstanceAiEvalFailedExecutionEnvelope }> {
		const result = await this.fetch(`${this.threadEvalBase}/export-execution`, {
			method: 'POST',
			body: { threadId, executionId },
		});
		return ExportExecutionEnvelope.parse(result).data;
	}

	/** Restore an exported failed execution onto a seeded workflow; returns the new execution id. */
	async restoreExecution(
		threadId: string,
		workflowId: string,
		envelope: InstanceAiEvalFailedExecutionEnvelope,
	): Promise<{ executionId: string }> {
		const result = await this.fetch(`${this.threadEvalBase}/restore-execution`, {
			method: 'POST',
			body: { threadId, workflowId, envelope },
		});
		return RestoreExecutionEnvelope.parse(result).data;
	}

	/**
	 * Reset an existing data table's rows to exactly `rows` (clear-then-insert),
	 * for the per-scenario row seeding of a case that pre-created its tables
	 * before the build turn (TRUST-311). Unlike `restoreThread` (which CREATES
	 * tables), this targets a table that already exists by id, so a scenario can
	 * declare its own row state without disturbing the table the built workflow
	 * bound. `threadId` scopes the table to the run's project server-side.
	 * POST /rest/instance-ai/eval/seed-data-table-rows
	 */
	async seedDataTableRows(
		threadId: string,
		tableId: string,
		rows: Array<Record<string, string | number | boolean | null>>,
		timeoutMs?: number,
	): Promise<void> {
		await this.fetch(`${this.threadEvalBase}/seed-data-table-rows`, {
			timeoutMs,
			method: 'POST',
			body: { threadId, tableId, rows },
		});
	}

	// -- Data tables ---------------------------------------------------------

	/**
	 * Get the personal project ID for the authenticated user.
	 * GET /rest/projects/personal
	 */
	async getPersonalProjectId(): Promise<string> {
		this.personalProjectId ??= (async () => {
			const result = (await this.fetch('/rest/projects/personal')) as {
				data: { id: string };
			};
			if (!result.data?.id) {
				throw new Error('Could not determine personal project ID');
			}
			return result.data.id;
		})().catch((error: unknown) => {
			// A failed lookup must not stick: the next caller retries.
			this.personalProjectId = undefined;
			throw error;
		});
		return await this.personalProjectId;
	}

	/**
	 * Whether the license allows team projects (`quota:maxTeamProjects` is not 0).
	 * GET /rest/settings
	 */
	async canCreateTeamProjects(): Promise<boolean> {
		const result = (await this.fetch('/rest/settings')) as {
			data?: { enterprise?: { projects?: { team?: { limit?: number } } } };
		};
		const limit = result.data?.enterprise?.projects?.team?.limit;
		return limit !== undefined && limit !== 0;
	}

	/**
	 * Create a team project. Used for a build's own project, and to seed the extra
	 * projects a project-scope case needs: a second project the eval user can see
	 * but whose writes are barred, so `isCurrentProject` has something to
	 * distinguish the bound project from.
	 *
	 * Team projects are licensed AND quota'd (`@Licensed('feat:projectRole:admin')`
	 * plus `quota:maxTeamProjects`, which defaults to 0), so this fails on an
	 * unlicensed instance. The error is re-thrown with that hint rather than
	 * swallowed: a case that silently ran without it would grade the agent
	 * against a project list it never saw, and pass for the wrong reason.
	 * POST /rest/projects
	 */
	async createTeamProject(name: string, icon?: ProjectIcon): Promise<{ id: string; name: string }> {
		try {
			const result = (await this.fetch('/rest/projects', {
				method: 'POST',
				body: { name, ...(icon ? { icon } : {}) },
			})) as { data?: { id?: string; name?: string } };
			const id = result.data?.id;
			if (!id) {
				throw new Error(`Project "${name}" was created but the response carried no id`);
			}
			return { id, name: result.data?.name ?? name };
		} catch (error: unknown) {
			if (error instanceof N8nApiError && (error.status === 403 || error.status === 400)) {
				throw new Error(
					`Could not create the team project "${name}" (${String(error.status)}): team projects are licensed ` +
						'and quota-limited, and `quota:maxTeamProjects` defaults to 0.\n' +
						'  - CI/real instance: needs N8N_LICENSE_ACTIVATION_KEY + N8N_LICENSE_CERT.\n' +
						'  - Local run with E2E_TESTS=true: /rest/e2e/reset stubs the license to ALL-FALSE, so a real ' +
						'cert in the env is ignored. Re-enable it after seeding the owner:\n' +
						'      PATCH /rest/e2e/feature {"feature":"feat:projectRole:admin","enabled":true}\n' +
						'      PATCH /rest/e2e/quota   {"feature":"quota:maxTeamProjects","value":-1}\n' +
						`  Original error: ${error.message}`,
				);
			}
			throw error;
		}
	}

	/**
	 * List the team projects the authenticated user can see, so a run can evict a
	 * crashed predecessor's leftover before recreating it. Personal projects
	 * are filtered out — they're never seeded and must never be deleted.
	 * GET /rest/projects
	 */
	async listTeamProjects(): Promise<
		Array<{ id: string; name: string; icon?: ProjectIcon | null }>
	> {
		const result = (await this.fetch('/rest/projects')) as {
			data?: Array<{ id?: string; name?: string; type?: string; icon?: ProjectIcon | null }>;
		};
		return (result.data ?? []).flatMap(({ id, name, type, icon }) =>
			type === 'team' && id !== undefined && name !== undefined ? [{ id, name, icon }] : [],
		);
	}

	/**
	 * Let a user see a team project without writing to it. An MCP build acts as its
	 * own member, who sees no team project the owner did not share.
	 * POST /rest/projects/:projectId/users
	 */
	async addProjectViewer(projectId: string, userId: string): Promise<void> {
		await this.fetch(`/rest/projects/${projectId}/users`, {
			method: 'POST',
			body: { relations: [{ userId, role: 'project:viewer' }] },
		});
	}

	/**
	 * Delete a project. Used to tear down seeded projects after a run.
	 * DELETE /rest/projects/:projectId
	 */
	async deleteProject(projectId: string): Promise<void> {
		await this.fetch(`/rest/projects/${projectId}`, { method: 'DELETE' });
	}

	// -- Folders -------------------------------------------------------------

	/**
	 * Every folder in a project, flat, with the parent each one sits under. One
	 * request: the pre-run snapshot, the eviction and the tree delete all derive
	 * what they need (the root level, a subtree) from this list in memory.
	 * GET /rest/projects/:projectId/folders
	 */
	async listFolders(projectId: string): Promise<FolderPlacement[]> {
		// Paged to the end: the eviction must see every folder, and a page that
		// stops short would let a leftover hide behind the cut. No `select`: a custom
		// select that includes `parentFolder` 500s on the server ("column
		// distinctAlias.folder_updatedAt does not exist"), so the default select it is.
		const pageSize = 250;
		const folders: FolderPlacement[] = [];
		for (let skip = 0; ; skip += pageSize) {
			const page = FolderListEnvelope.parse(
				await this.fetch(
					`/rest/projects/${projectId}/folders?take=${String(pageSize)}&skip=${String(skip)}`,
				),
			);
			for (const { id, name, parentFolder } of page.data) {
				folders.push({ id, name, parentFolderId: parentFolder?.id ?? null });
			}
			if (page.data.length < pageSize || folders.length >= page.count) break;
		}
		return folders;
	}

	/**
	 * Delete a folder the run created. n8n archives any workflow still inside
	 * and moves it to the root, so call it after the run's workflows are gone.
	 * DELETE /rest/projects/:projectId/folders/:folderId
	 */
	async deleteFolder(projectId: string, folderId: string): Promise<void> {
		await this.fetch(`/rest/projects/${projectId}/folders/${folderId}`, { method: 'DELETE' });
	}

	/**
	 * Delete a folder the run did NOT create, with everything in it: every
	 * workflow anywhere in its subtree (unpublished and deleted through the
	 * normal path, so no trigger stays registered), then the folder, whose
	 * delete cascades to the emptied subfolders. Used to evict a crashed run's
	 * leftover seed folder. Returns how many workflows it deleted.
	 */
	async deleteFolderTree(projectId: string, folderId: string): Promise<number> {
		const folders = await this.listFolders(projectId);
		// A Set iterates over members added during the loop, so each folder's
		// children join the walk as it reaches them.
		const subtree = new Set<string>([folderId]);
		for (const parentId of subtree) {
			for (const folder of folders) {
				if (folder.parentFolderId === parentId) subtree.add(folder.id);
			}
		}
		const inside = (await this.listWorkflows()).filter(
			(workflow) =>
				workflow.parentFolder?.id !== undefined && subtree.has(workflow.parentFolder.id),
		);
		for (const workflow of inside) {
			await this.deleteWorkflow(workflow.id);
		}
		await this.deleteFolder(projectId, folderId);
		return inside.length;
	}

	/**
	 * List data tables in a project.
	 * GET /rest/projects/:projectId/data-tables
	 */
	async listDataTables(projectId: string): Promise<Array<{ id: string; name: string }>> {
		// The list endpoint paginates: `{ data: { count, data: [...] } }`. Reading
		// `result.data` as the array made this return [] for every project, silently —
		// it has no error path, so every caller just saw "no tables".
		//
		// `take` is explicit because the default page is 10, and every caller here
		// enumerates the WHOLE set (seed eviction, CU cleanup, discovery's pre-existing
		// set) — a short page silently leaves leftovers behind. 250 is the server's
		// per-page cap; a case declares at most 20 tables and eviction runs before
		// every build, so the backlog drains rather than outgrowing one page.
		const result = (await this.fetch(`/rest/projects/${projectId}/data-tables?take=250`)) as {
			data?: { data?: Array<{ id: string; name: string }> } | Array<{ id: string; name: string }>;
		};
		const payload = result.data;
		if (Array.isArray(payload)) return payload;
		return payload?.data ?? [];
	}

	/** List data table IDs for a project. */
	async listDataTableIds(projectId: string): Promise<string[]> {
		const dataTables = await this.listDataTables(projectId);
		return dataTables.map((dt) => dt.id);
	}

	/**
	 * Delete a data table by ID.
	 * DELETE /rest/projects/:projectId/data-tables/:dataTableId
	 */
	async deleteDataTable(projectId: string, dataTableId: string): Promise<void> {
		await this.fetch(`/rest/projects/${projectId}/data-tables/${dataTableId}`, {
			method: 'DELETE',
		});
	}

	/**
	 * Get a data table's column definitions.
	 * GET /rest/projects/:projectId/data-tables/:dataTableId/columns
	 */
	async getDataTableColumns(
		projectId: string,
		dataTableId: string,
	): Promise<DataTableColumnsResponse> {
		const result = (await this.fetch(
			`/rest/projects/${projectId}/data-tables/${dataTableId}/columns`,
		)) as { data: DataTableColumnsResponse };
		return result.data;
	}

	/**
	 * Get a data table's rows.
	 * GET /rest/projects/:projectId/data-tables/:dataTableId/rows
	 *
	 * Paginated via `ListDataTableContentQueryDto`; this fetches only the
	 * default first page — a sample is sufficient for judging, so the harness
	 * doesn't page through the whole table.
	 *
	 * `DataTableService.getManyRowsAndCount` returns `{ count, data }`
	 * directly, and the REST layer wraps every controller return in
	 * `{ data: <value> }` (see `response-helper.ts`'s `send()`), so the raw
	 * payload is double-nested: `{ data: { count, data: rows } }`.
	 */
	async getDataTableRows(projectId: string, dataTableId: string): Promise<DataTableRowsResponse> {
		const result = (await this.fetch(
			`/rest/projects/${projectId}/data-tables/${dataTableId}/rows`,
		)) as { data: DataTableRowsResponse };
		return result.data;
	}

	// -- Eval mock execution -------------------------------------------------

	/**
	 * Execute a workflow with LLM-based HTTP mocking.
	 * The server handles hint generation and mock execution in a single synchronous call.
	 *
	 * AI root nodes (Agent, Chain) default to wire-server interception so their
	 * sub-nodes actually run instead of being short-circuited by pin data;
	 * pass `pinNodes` to keep specific roots on the pinned baseline (e.g. for
	 * A/B comparison). Gated server-side behind the
	 * `085_eval_vendor_sdk_interception` PostHog flag. The server keeps the rows of
	 * `seededDataTableIds` and fills every other Data Table the workflow uses.
	 */
	async executeWithLlmMock(
		workflowId: string,
		scenarioHints?: string,
		timeoutMs: number = 120_000,
		pinNodes?: string[],
		seededDataTableIds?: string[],
		scenarioDescription?: string,
		/** The caller's trigger, and the simulated services that answer in this run (`--mocking sim`). */
		caller: Partial<
			Pick<InstanceAiEvalExecutionRequest, 'startNodeName' | 'triggerItems' | 'sim'>
		> = {},
	): Promise<InstanceAiEvalExecutionResult> {
		const body: Partial<InstanceAiEvalExecutionRequest> = { ...caller };
		throwIfHintsTooLong(scenarioHints);
		if (scenarioHints) body.scenarioHints = scenarioHints;
		if (scenarioDescription) body.scenarioDescription = scenarioDescription;
		if (pinNodes && pinNodes.length > 0) body.pinNodes = pinNodes;
		if (seededDataTableIds && seededDataTableIds.length > 0) {
			body.seededDataTableIds = seededDataTableIds;
		}
		// Forwarded so the server stops the run rather than leaving it burning CPU.
		const serverBudgetMs = serverBudgetFor(timeoutMs);
		body.timeoutMs = serverBudgetMs;

		const result = (await this.fetch(`/rest/instance-ai/eval/execute-with-llm-mock/${workflowId}`, {
			method: 'POST',
			body,
			timeoutMs: serverBudgetMs + CLIENT_ABORT_MARGIN_MS,
		})) as { data: InstanceAiEvalExecutionResult };
		recordEvalUsage(result.data.llmUsage);
		return result.data;
	}

	/** One request to the admin API of the AI Gym that runs in the eval instance. */
	async simAdmin(request: InstanceAiEvalSimAdminRequest): Promise<InstanceAiEvalSimAdminResult> {
		const result = (await this.fetch('/rest/instance-ai/eval/sim-admin', {
			method: 'POST',
			body: request,
		})) as { data: InstanceAiEvalSimAdminResult };
		return result.data;
	}

	/** One request to a simulated service, inside a tenant of the eval instance's AI Gym. */
	async simRequest(
		request: InstanceAiEvalSimRequestRequest,
	): Promise<InstanceAiEvalSimRequestResult> {
		const result = (await this.fetch('/rest/instance-ai/eval/sim-request', {
			method: 'POST',
			body: request,
		})) as { data: InstanceAiEvalSimRequestResult };
		return result.data;
	}

	/** The first poll of a polling start node against simulated services; returns its state. */
	async pollWithSim(
		workflowId: string,
		request: InstanceAiEvalSimPollRequest,
	): Promise<InstanceAiEvalSimPollResult> {
		const result = (await this.fetch(`/rest/instance-ai/eval/poll-with-sim/${workflowId}`, {
			method: 'POST',
			body: request,
		})) as { data: InstanceAiEvalSimPollResult };
		return result.data;
	}

	/**
	 * Run one scenario turn against a built first-class Agent: the agent's own
	 * model call is real, its tools' HTTP is served by the mock layer. Runs for
	 * minutes, like the workflow variant.
	 */
	async executeAgentWithLlmMock(
		agentId: string,
		projectId: string,
		scenarioHints?: string,
		timeoutMs: number = 120_000,
		/** A turn of a multi-turn run. Omitted: single-shot, as before. */
		thread?: InstanceAiEvalAgentThreadTurn,
		/** Memory and config variants, whether to wait for memory, and the approval policy. */
		options: Pick<
			InstanceAiEvalAgentExecutionRequest,
			'agentRun' | 'awaitMemory' | 'approvals'
		> = {},
	): Promise<InstanceAiEvalAgentExecutionResult> {
		const body: Pick<
			InstanceAiEvalAgentExecutionRequest,
			| 'projectId'
			| 'scenarioHints'
			| 'timeoutMs'
			| 'thread'
			| 'agentRun'
			| 'awaitMemory'
			| 'approvals'
		> = { projectId };
		throwIfHintsTooLong(scenarioHints);
		if (scenarioHints) body.scenarioHints = scenarioHints;
		if (thread) body.thread = thread;
		if (options.agentRun) body.agentRun = options.agentRun;
		if (options.awaitMemory) body.awaitMemory = true;
		if (options.approvals) body.approvals = options.approvals;
		const serverBudgetMs = serverBudgetFor(timeoutMs);
		body.timeoutMs = serverBudgetMs;

		const result = (await this.fetch(
			`/rest/instance-ai/eval/execute-agent-with-llm-mock/${agentId}`,
			{
				method: 'POST',
				body,
				timeoutMs: serverBudgetMs + CLIENT_ABORT_MARGIN_MS,
			},
		)) as { data: InstanceAiEvalAgentExecutionResult };
		recordEvalUsage(result.data.llmUsage);
		return result.data;
	}

	async deleteAgent(projectId: string, agentId: string): Promise<void> {
		await this.fetch(`/rest/projects/${projectId}/agents/v2/${agentId}`, {
			method: 'DELETE',
		});
	}

	// -- Knowledge collections ----------------------------------------------

	/** Delete a collection with its files and agent links.
	 *  DELETE /rest/projects/:projectId/knowledge/collections/:collectionId */
	async deleteKnowledgeCollection(projectId: string, collectionId: string): Promise<void> {
		await this.fetch(`/rest/projects/${projectId}/knowledge/collections/${collectionId}`, {
			method: 'DELETE',
		});
	}

	/** Turn the collections admin switch on or off while the instance runs. Off:
	 *  agents lose the collection tools at once, and nothing is deleted. Fails when
	 *  the environment manages the switch.
	 *  PUT /rest/knowledge/collections/settings */
	async setKnowledgeCollectionsEnabled(enabled: boolean): Promise<void> {
		await this.fetch('/rest/knowledge/collections/settings', {
			method: 'PUT',
			body: { enabled },
		});
	}

	/** Read the collections admin switch.
	 *  GET /rest/module-settings (knowledge.collectionsSwitchEnabled) */
	async getKnowledgeCollectionsEnabled(): Promise<boolean> {
		const result = await this.fetch('/rest/module-settings');
		return z
			.object({
				data: z.object({ knowledge: z.object({ collectionsSwitchEnabled: z.boolean() }) }),
			})
			.parse(result).data.knowledge.collectionsSwitchEnabled;
	}

	// -- Runtime switch ------------------------------------------------------

	/** The transport on the Agents runtime, else undefined. The harness code
	 *  outside this client branches on this call only. */
	assistantAgents(): AssistantAgentsApi | undefined {
		return this.agents;
	}

	/** Base of the thread-tied eval routes. Same bodies on both runtimes. */
	private get threadEvalBase(): string {
		return this.agents?.evalBase ?? INSTANCE_AI_EVAL_BASE;
	}

	/** Instance AI routes with no Agents route. Fail loudly when a caller reaches one on the Agents runtime. */
	private assertV1Only(method: string): void {
		if (this.agents) {
			throw new Error(`N8nClient.${method} is not available on the Agents runtime`);
		}
	}

	/** POST and read the SSE response until `stop` accepts an event, then close it. */
	private async postSseUntil(
		path: string,
		body: unknown,
		stop: (event: AssistantSseEvent) => boolean,
	): Promise<AssistantSseEvent | undefined> {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), DEFAULT_REQUEST_TIMEOUT_MS);
		try {
			const res = await fetch(`${this.baseUrl}${path}`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Accept: 'text/event-stream',
					cookie: this.cookie,
				},
				body: JSON.stringify(body),
				signal: controller.signal,
			});
			if (!res.ok || !res.body) {
				const text = await res.text().catch(() => '');
				throw new N8nApiError(`n8n API POST ${path} failed (${res.status}): ${text}`, res.status);
			}
			return await readSseUntil(res.body, stop);
		} finally {
			clearTimeout(timer);
			// Close the stream. The turn runs on the server without it.
			controller.abort();
		}
	}

	// -- SSE helpers ---------------------------------------------------------

	/**
	 * Build the SSE events URL for a given thread.
	 * Used by the SSE client to open a streaming connection.
	 */
	getEventsUrl(threadId: string): string {
		return `${this.baseUrl}/rest/instance-ai/events/${threadId}`;
	}

	/**
	 * Expose the session cookie so the SSE client can authenticate.
	 */
	get cookie(): string {
		if (!this.sessionCookie) {
			throw new Error('Not authenticated — call login() first');
		}
		return this.sessionCookie;
	}

	// -- Internal fetch ------------------------------------------------------

	private unwrapRestData<T>(result: unknown): T {
		if (result && typeof result === 'object' && 'data' in result) {
			return (result as { data: T }).data;
		}
		return result as T;
	}

	private async fetch(
		path: string,
		options: { method?: string; body?: unknown; timeoutMs?: number } = {},
	): Promise<unknown> {
		const headers: Record<string, string> = { 'Content-Type': 'application/json' };

		if (this.sessionCookie) {
			headers.cookie = this.sessionCookie;
		}

		const method = options.method ?? 'GET';

		// A bare `?? DEFAULT` would turn `timeoutMs: 0` into `AbortSignal.timeout(0)` —
		// an instant abort, where the old truthiness check meant "unbounded". No caller
		// passes one, and unbounded is what this path exists to remove, so a
		// non-positive value falls back to the default: bounded either way.
		const timeoutMs =
			options.timeoutMs !== undefined && options.timeoutMs > 0
				? options.timeoutMs
				: DEFAULT_REQUEST_TIMEOUT_MS;

		const res = await fetch(`${this.baseUrl}${path}`, {
			method,
			headers,
			body: options.body ? JSON.stringify(options.body) : undefined,
			signal: AbortSignal.timeout(timeoutMs),
		});

		if (!res.ok) {
			const text = await res.text();
			throw new N8nApiError(
				`n8n API ${method} ${path} failed (${res.status}): ${text}`,
				res.status,
			);
		}

		// Capture auth cookie from login response
		const setCookie = res.headers.get('set-cookie');
		if (setCookie) {
			const match = setCookie.match(/n8n-auth=[^;]+/);
			if (match) {
				this.sessionCookie = match[0];
			}
		}

		return await res.json();
	}
}
