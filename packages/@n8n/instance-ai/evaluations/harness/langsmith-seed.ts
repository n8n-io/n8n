// Reconstruct a conversation seed from a LangSmith trace at run time: pull the
// thread's runs, rebuild the message log, split at the live turn (the last user
// turn, or one pinned by liveTurnRunId — before = seed, that turn = live), and
// reconstruct each seed workflow from its source at the build boundary. Transient:
// traces retain ~14 days.

import {
	DATA_TABLE_TOOL_NAMES,
	isFormerDataTablesTool,
	REMOVED_BUILDER_TOOL_NAMES,
	resolveBuilderToolName,
} from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import { Client } from 'langsmith';
import type { Run } from 'langsmith/schemas';

import type { ConversationSeed, SeedMessage } from './conversation-seed';
import { parseSeedWorkflowCode } from './parse-seed-workflow';
import { COMPILED_WORKFLOW_TRACE_RUN_NAME, DOMAIN_TOOL_IDS } from '../../src/tools/tool-ids';

/** Default project that instance-ai conversations are traced to (same name in
 *  every workspace). Override per case with `seed.project` if it differs. */
const DEFAULT_SOURCE_PROJECT = 'instance-ai';

// Reference the live tool-id so a rename there follows here (or breaks the import).
// Trace tool names are resolved with `resolveTraceToolName` so older traces still match.
const WORKFLOW_BUILD_TOOLS = new Set<string>([
	DOMAIN_TOOL_IDS.BUILD_WORKFLOW,
	REMOVED_BUILDER_TOOL_NAMES.PATCH_WORKFLOW,
	REMOVED_BUILDER_TOOL_NAMES.SUBMIT_WORKFLOW,
]);

/**
 * Resolves a former tool name in a trace run name. Keeps an `[action]` suffix,
 * unless the action now has its own tool.
 */
function resolveTraceToolName(name: string): string {
	const bracket = name.indexOf('[');
	if (bracket === -1) return resolveBuilderToolName(name);
	const base = resolveBuilderToolName(name.slice(0, bracket));
	const action = name.slice(bracket + 1, name.indexOf(']', bracket));
	// A split tool names the action, so the bracket is no longer needed.
	const split = resolveBuilderToolName(base, action);
	return split !== base ? split : base + name.slice(bracket);
}

// Workspace tools (@n8n/agents) whose ops mutate file content we replay. The names
// live here only; a contract test pins them — and the arg keys below — against the
// live tool set + Zod schema, so a rename in @n8n/agents fails CI loudly instead of
// silently no-op'ing a mutation (the same drift class #32545 caused).
const WORKSPACE_TOOL = {
	WRITE: 'workspace_write_file',
	APPEND: 'workspace_append_file',
	STR_REPLACE: 'workspace_str_replace_file',
	EDIT_FILES: 'workspace_edit_files',
	MOVE: 'workspace_move_file',
	COPY: 'workspace_copy_file',
	DELETE: 'workspace_delete_file',
} as const;

/** Input keys the replay reads per tool — pinned against the live Zod schema. */
export const REPLAYED_WORKSPACE_TOOL_ARGS: Record<string, readonly string[]> = {
	[WORKSPACE_TOOL.WRITE]: ['path', 'content'],
	[WORKSPACE_TOOL.APPEND]: ['path', 'content'],
	[WORKSPACE_TOOL.STR_REPLACE]: ['path', 'replacements'],
	[WORKSPACE_TOOL.EDIT_FILES]: ['operations'],
	[WORKSPACE_TOOL.MOVE]: ['src', 'dest'],
	[WORKSPACE_TOOL.COPY]: ['src', 'dest'],
	[WORKSPACE_TOOL.DELETE]: ['path'],
};

/** Live filesystem tools we deliberately don't replay (reads + dir ops) — listed so
 *  the contract test can prove every live filesystem tool is classified. */
export const IGNORED_WORKSPACE_TOOLS: readonly string[] = [
	'workspace_read_file',
	'workspace_read_files',
	'workspace_read_tool_result',
	'workspace_list_files',
	'workspace_file_stat',
	'workspace_mkdir',
	'workspace_rmdir',
];

// The source thread may live in a different workspace than the eval writes to
// (e.g. seed from prod, trace to staging). A PAT spans workspaces, so we
// enumerate them and find the one holding the thread; reads are read-only.
//
// Reads are also dual-tenant: during the US→EU migration a US-sourced case
// carries `seed.endpoint` = the US host, while results always write to the
// home (EU) tenant elsewhere. `configFor` maps an endpoint → host + key via env.

/** The langsmith SDK's default endpoint is the US tenant, so an unset
 *  LANGSMITH_ENDPOINT silently means US. The eval env sets it to the home host. */
const US_DEFAULT_ENDPOINT = 'https://api.smith.langchain.com';

/** Bare host the langsmith Client wants as `apiUrl` (it appends paths itself):
 *  a trailing slash and an optional `/api/v1` suffix stripped. */
function bareHost(raw: string): string {
	return raw.replace(/\/+$/, '').replace(/\/api\/v1$/, '');
}

/**
 * Resolve the LangSmith host + key to READ a seed trace from, by endpoint.
 * Omitted ⇒ the eval's home tenant (its own env), so existing cases are
 * unchanged. The home host uses the home key; the secondary (US) host uses
 * LANGSMITH_API_KEY_US. A non-home host with no configured key THROWS rather
 * than silently read with the home key — which would query the wrong tenant and
 * report the thread as missing. Writes never go through here; they stay home.
 */
export function configFor(endpoint?: string): { apiUrl: string; apiKey: string } {
	const homeHost = bareHost(
		process.env.LANGSMITH_ENDPOINT ?? process.env.LANGCHAIN_ENDPOINT ?? US_DEFAULT_ENDPOINT,
	);
	const homeKey = process.env.LANGSMITH_API_KEY ?? process.env.LANGCHAIN_API_KEY ?? '';
	if (!endpoint) return { apiUrl: homeHost, apiKey: homeKey };

	const host = bareHost(endpoint);
	if (host === homeHost) return { apiUrl: host, apiKey: homeKey };

	const usHost = bareHost(process.env.LANGSMITH_ENDPOINT_US ?? US_DEFAULT_ENDPOINT);
	if (host === usHost) {
		const usKey = process.env.LANGSMITH_API_KEY_US ?? '';
		if (!usKey) {
			throw new Error(
				`seed.endpoint "${endpoint}" is the secondary (US) tenant but LANGSMITH_API_KEY_US is not set — refusing to read it with the home key. Set LANGSMITH_API_KEY_US.`,
			);
		}
		return { apiUrl: usHost, apiKey: usKey };
	}
	throw new Error(
		`seed.endpoint "${endpoint}" matches no configured LangSmith tenant (home: ${homeHost}; secondary: ${usHost}). Set LANGSMITH_ENDPOINT_US + LANGSMITH_API_KEY_US, or omit endpoint to use the home tenant.`,
	);
}

/** Workspaces a key can access on a host. Returns [] on any failure so the
 *  caller falls back to the key's default workspace. */
async function listAccessibleWorkspaces(
	apiUrl: string,
	apiKey: string,
): Promise<Array<{ id: string; name: string }>> {
	if (!apiKey) return [];
	try {
		const res = await fetch(`${apiUrl}/api/v1/workspaces`, { headers: { 'x-api-key': apiKey } });
		if (!res.ok) return [];
		const data: unknown = await res.json();
		if (!Array.isArray(data)) return [];
		return data.flatMap((entry) => {
			if (typeof entry !== 'object' || entry === null) return [];
			const record = entry as Record<string, unknown>;
			const id = asString(record.id);
			const name = asString(record.display_name) ?? asString(record.name) ?? id;
			return id ? [{ id, name: name ?? id }] : [];
		});
	} catch {
		return [];
	}
}

/** Workspace eval writes are pinned to; resolved to an id by name so no UUID lives in the repo. */
export const EVAL_WORKSPACE_NAME = 'Staging';

/** Eval workspace id by name; undefined for a workspace-scoped key (already locked to one), throws when a PAT lacks it. */
export async function resolveEvalWorkspaceId(
	name: string = EVAL_WORKSPACE_NAME,
): Promise<string | undefined> {
	const { apiUrl, apiKey } = configFor();
	const workspaces = await listAccessibleWorkspaces(apiUrl, apiKey);
	const match = workspaces.find((w) => w.name === name);
	if (match) return match.id;
	if (workspaces.length <= 1) return undefined; // scoped/single-workspace key: nothing to choose
	throw new Error(
		`LangSmith workspace "${name}" not found among [${workspaces.map((w) => w.name).join(', ')}]. Check LANGSMITH_API_KEY (org PAT) + LANGSMITH_ENDPOINT (region).`,
	);
}

/** Seams for unit-testing workspace discovery without the network. */
export interface SeedDiscoveryDeps {
	listWorkspaces: () => Promise<Array<{ id: string; name: string }>>;
	clientForWorkspace: (workspaceId: string) => Client;
	ambientClient: () => Client;
}

/** Build discovery deps bound to one tenant (host + key resolved from the seed
 *  ref's endpoint). All three seams target that host, so cross-workspace
 *  discovery stays within the chosen tenant. */
function discoveryDepsFor(endpoint?: string): SeedDiscoveryDeps {
	const { apiUrl, apiKey } = configFor(endpoint);
	return {
		listWorkspaces: async () => await listAccessibleWorkspaces(apiUrl, apiKey),
		clientForWorkspace: (workspaceId) => new Client({ apiUrl, apiKey, workspaceId }),
		ambientClient: () => new Client({ apiUrl, apiKey }),
	};
}

/** Thrown when a thread has no runs in the queried (workspace, project) — used
 *  as control flow during discovery to advance to the next workspace. */
class ThreadNotInWorkspaceError extends Error {}

export interface SeedThreadRef {
	threadId: string;
	/** Override the LangSmith project to read the source trace from. */
	project?: string;
	/** LangSmith host the source trace lives on. Omit ⇒ the eval's home tenant.
	 *  Maps host→key via env (home key for the home host, LANGSMITH_API_KEY_US for
	 *  the US host); an unknown/unkeyed host throws rather than read the wrong tenant. */
	endpoint?: string;
	/** Pin which user turn is sent live (its LangSmith run id); everything before it
	 *  is seeded. Omit ⇒ the thread's last user turn (default). LangTracer's live-turn
	 *  picker exports this. */
	liveTurnRunId?: string;
}

export interface ReconstructedSeed {
	seed: ConversationSeed;
	/** The thread's last genuine user message — sent live, not seeded. */
	liveTurn: string;
	/** Provenance, for logging. */
	runCount: number;
	sourceProject: string;
	/** Workspace the thread was found in (when auto-discovered). */
	sourceWorkspace?: string;
}

function metadata(run: Run): Record<string, unknown> {
	return ((run.extra ?? {}) as { metadata?: Record<string, unknown> }).metadata ?? {};
}

function asString(value: unknown): string | undefined {
	return typeof value === 'string' ? value : undefined;
}

/** A genuine user turn: a 'turn' root with free-text `inputs.message`. System
 *  control inputs (e.g. `<workflow-setup-required>`) are angle-bracket tags —
 *  matched as a leading `<tag>`, not any `<`, so real messages like "<3" stay. */
function userMessageOf(run: Run): string | undefined {
	const message = asString(run.inputs?.message);
	if (run.name !== 'turn' || !message || /^<[a-z][\w-]*>/i.test(message)) return undefined;
	return message;
}

/** LangSmith redacts the `credentials:` key in captured SDK code; restore the
 *  opener so the code parses (secret values were never captured anyway). Only a
 *  marker followed by a `key:` is the opener; other markers are secret values. */
export function unredactCode(code: string): string {
	return code.replace(/\[REDACTED(?::secret)?\](?=\s*[\w$]+\s*:)/g, 'credentials: {');
}

/** A HITL suspend artifact (the pending request, no result) — dropped in favour
 *  of its resume run, which holds both request and answer. */
function isSuspendArtifact(output: unknown): boolean {
	if (!isRecord(output)) return false;
	if (output.deferred === true) return true;
	return isRecord(output.payload) && typeof output.payload.inputType === 'string';
}

/** A HITL request envelope: `{ payload: { requestId, … } }` — emitted by both the
 *  suspend and resume halves of ask_user / setup-card. Used (with the absence of
 *  a pending id) to identify the suspend half to drop. */
function isHitlRequestEnvelope(output: unknown): boolean {
	return (
		isRecord(output) && isRecord(output.payload) && typeof output.payload.requestId === 'string'
	);
}

/** Fields that carry data-table row values across the data-table tools
 *  (insert/upsert/update take `rows`; reads return `data`). */
const DATA_TABLE_ROW_FIELDS = new Set(['rows', 'data']);

/** Replace data-table row arrays with an omission marker, keeping the rest of
 *  the payload — so seeded history carries no real (PII) row values. The batch
 *  tool nests its row payloads in `changes[]`, so redact each change too. */
function redactDataTableRowPayload(value: unknown): Record<string, unknown> {
	if (!isRecord(value)) return {};
	const out: Record<string, unknown> = {};
	for (const [key, val] of Object.entries(value)) {
		out[key] = redactDataTableRowField(key, val);
	}
	return out;
}

function redactDataTableRowField(key: string, value: unknown): unknown {
	if (DATA_TABLE_ROW_FIELDS.has(key) && Array.isArray(value)) {
		return `<${value.length} row(s) omitted>`;
	}
	if (key === 'changes' && Array.isArray(value)) {
		return value.map((change: unknown) =>
			isRecord(change) ? redactDataTableRowPayload(change) : change,
		);
	}
	return value;
}

// Type aliases, not interfaces: seed content blocks are open by design
// (`.passthrough()`), and an interface has no index signature so it isn't
// assignable to that. Converting these back to interfaces breaks the build.
type TextBlock = {
	type: 'text';
	text: string;
};
type ToolCallBlock = {
	type: 'tool-call';
	toolCallId: string;
	toolName: string;
	state: 'resolved';
	input: unknown;
	output: unknown;
};

/**
 * Reconstruct a thread's seed + live turn. The workspace holding the thread is
 * auto-discovered (the user only supplies a thread id); pass an explicit
 * `client` to bypass discovery (tests).
 *
 * Throws when the thread isn't found in any accessible workspace (trace aged out
 * or wrong project), or when the live turn has no prior turn to seed (a lone user
 * turn, or a `liveTurnRunId` pin on the first turn).
 */
export async function reconstructSeedFromThread(
	ref: SeedThreadRef,
	client?: Client,
	deps?: SeedDiscoveryDeps,
): Promise<ReconstructedSeed> {
	const project = ref.project ?? DEFAULT_SOURCE_PROJECT;
	// An explicit client (tests) reads that one source; otherwise auto-discover
	// within the ref's tenant. Explicit deps (tests) override tenant resolution.
	if (client) return await reconstructWithClient(ref, client, project);
	return await discoverAndReconstruct(ref, project, deps ?? discoveryDepsFor(ref.endpoint));
}

/** Find the workspace holding the thread and reconstruct from it. Falls back to
 *  the key's default workspace when workspaces can't be enumerated. */
async function discoverAndReconstruct(
	ref: SeedThreadRef,
	project: string,
	deps: SeedDiscoveryDeps,
): Promise<ReconstructedSeed> {
	const workspaces = await deps.listWorkspaces();
	if (workspaces.length === 0) {
		return await reconstructWithClient(ref, deps.ambientClient(), project);
	}
	const tried: string[] = [];
	for (const workspace of workspaces) {
		tried.push(workspace.name);
		try {
			const result = await reconstructWithClient(
				ref,
				deps.clientForWorkspace(workspace.id),
				project,
			);
			return { ...result, sourceWorkspace: workspace.name };
		} catch (error) {
			// Not in this workspace → try the next; anything else (found but not
			// seedable, drift) is a real problem and propagates.
			if (error instanceof ThreadNotInWorkspaceError) continue;
			throw error;
		}
	}
	throw new Error(
		`Thread ${ref.threadId} not found in project "${project}" across ${String(workspaces.length)} workspace(s): ${tried.join(', ')}. The trace may have aged out (~14-day base retention), or the project name differs (set seed.project).`,
	);
}

/** Pull a thread's runs from one client/project and rebuild the seed + live turn. */
async function reconstructWithClient(
	ref: SeedThreadRef,
	client: Client,
	sourceProject: string,
): Promise<ReconstructedSeed> {
	const runs: Run[] = [];
	// Fetch only the run_types reconstruction uses — root `chain` turns + `tool` runs.
	// Paging every run_type (the llm/nested bulk is usually the majority) multiplied
	// /runs/query calls and tripped LangSmith rate limits on long threads. No is_root
	// filter: tools are non-root, so it can't be expressed as a single boolean.
	for await (const run of client.listRuns({
		projectName: sourceProject,
		filter: `and(eq(thread_id, "${ref.threadId}"), or(eq(run_type, "chain"), eq(run_type, "tool")))`,
	})) {
		runs.push(run);
	}
	if (runs.length === 0) {
		// Recognised by discovery to advance to the next workspace; the message
		// still reads well if it surfaces directly (explicit-client path).
		throw new ThreadNotInWorkspaceError(
			`No runs for thread ${ref.threadId} in LangSmith project "${sourceProject}" — the trace may have aged out (~14-day base retention) or the project name is wrong.`,
		);
	}

	// `?? NaN` keeps the SDK's optional start_time behavior-identical: an absent
	// value still yields NaN comparisons, never a valid epoch-0 date.
	const byStartTime = (a: Run, b: Run) =>
		new Date(a.start_time ?? NaN).getTime() - new Date(b.start_time ?? NaN).getTime();
	const rootRuns = runs.filter((r) => r.run_type === 'chain' && !r.parent_run_id).sort(byStartTime);
	// Real agent tool calls only — the compiled-workflow bookkeeping event is
	// excluded BY NAME (it must never become a tool-call block in the rebuilt
	// transcript, whatever run_type it was emitted with).
	const toolRuns = runs
		.filter((r) => r.run_type === 'tool' && r.name !== COMPILED_WORKFLOW_TRACE_RUN_NAME)
		.sort(byStartTime);
	// Workflow reconstruction additionally scans the compiled-workflow events
	// (chain-typed; matched by name so legacy tool-typed events still count).
	const workflowScanRuns = runs
		.filter((r) => r.run_type === 'tool' || r.name === COMPILED_WORKFLOW_TRACE_RUN_NAME)
		.sort(byStartTime);

	// Split point: the live turn is sent live; everything strictly before it is the
	// seed. Default = the last user turn; a `liveTurnRunId` pin (LangTracer's live-turn
	// picker) moves it earlier, discarding the real turns at/after it.
	const userTurns = rootRuns.filter((r) => userMessageOf(r) !== undefined);
	let liveIndex = userTurns.length - 1; // default: last user turn (unchanged behavior)
	if (ref.liveTurnRunId) {
		const idx = userTurns.findIndex((r) => r.id === ref.liveTurnRunId);
		if (idx === -1) {
			console.warn(
				`[seed] Thread ${ref.threadId}: pinned liveTurnRunId ${ref.liveTurnRunId} not found among ` +
					`${userTurns.length} user turn(s) — falling back to the last user turn. (LangTracer pins the ` +
					"agent_role=message_turn root id; verify it matches the name==='turn' root id.)",
			);
		} else {
			liveIndex = idx;
		}
	}
	if (liveIndex < 1) {
		throw new Error(
			`Thread ${ref.threadId}: the live turn is the first/only user turn — no prior turn to seed. ` +
				'Pin a later turn, or use a plain conversation case.',
		);
	}
	const liveTurnRun = userTurns[liveIndex];
	const boundaryMs = new Date(liveTurnRun.start_time ?? NaN).getTime();
	const liveTurn = userMessageOf(liveTurnRun)!;

	const messages = buildSeedMessages(rootRuns, toolRuns, boundaryMs);
	if (messages.length === 0) {
		throw new Error(
			`Thread ${ref.threadId} reconstructed to zero seed messages before the live turn — the trace shape may have drifted (expected root runs named 'turn' with inputs.message / outputs.response).`,
		);
	}
	const sdkVersion = rootRuns
		.map((r) => asString(metadata(r).workflow_sdk_version))
		.find((v) => v !== undefined);
	const workflows = buildSeedWorkflows(workflowScanRuns, boundaryMs, ref.threadId, sdkVersion);
	const dataTables = buildSeedDataTables(toolRuns, boundaryMs);

	return {
		seed: {
			source: { kind: 'langsmith', threadId: ref.threadId, sourceProject },
			messages,
			workflows,
			dataTables,
			// A trace carries no agent artifacts yet; only authored seeds can seed one.
			agents: [],
			// Likewise no projects: a replayed thread ran in whatever project it ran in,
			// and a seeded project is a fixture an author declares, not something a trace records.
			projects: [],
			// And no folders: a trace records which workflows ran, not where they sat.
			folders: [],
		},
		liveTurn,
		runCount: runs.length,
		sourceProject,
	};
}

/** Rebuild the native message log for every run before the seed boundary. */
function buildSeedMessages(rootRuns: Run[], toolRuns: Run[], boundaryMs: number): SeedMessage[] {
	const toolsByRoot = new Map<string, Run[]>();
	for (const tool of toolRuns) {
		const rootId = asString(metadata(tool).langsmith_root_run_id) ?? tool.trace_id ?? '';
		const list = toolsByRoot.get(rootId) ?? [];
		list.push(tool);
		toolsByRoot.set(rootId, list);
	}

	const emittedToolCallIds = new Set<string>();
	// Typed, so the compiler enforces the envelope on the machine-producer side
	// while ConversationSeedSchema enforces it on hand-authored seeds.
	const messages: SeedMessage[] = [];

	for (const root of rootRuns) {
		if (new Date(root.start_time ?? NaN).getTime() >= boundaryMs) break;

		const userText = userMessageOf(root);
		if (userText) {
			messages.push({
				id: `${root.id}-user`,
				role: 'user',
				type: 'llm',
				createdAt: new Date(root.start_time ?? NaN).toISOString(),
				content: [{ type: 'text', text: userText }],
			});
		}

		const content: Array<TextBlock | ToolCallBlock> = [];
		const responseText = asString(root.outputs?.response);
		if (responseText) content.push({ type: 'text', text: responseText });

		for (const tool of toolsByRoot.get(root.id) ?? []) {
			// HITL tools split into a suspend run + a later resume run (no shared id):
			// drop the suspend, keep the resume which holds request + answer.
			if (isSuspendArtifact(tool.outputs)) continue;
			const pendingId = asString(metadata(tool).pending_tool_call_id);
			// Setup-card suspend half (request envelope, no pending id) — its resume is kept.
			if (!pendingId && isHitlRequestEnvelope(tool.outputs)) continue;
			const toolCallId = pendingId ?? tool.id;
			if (emittedToolCallIds.has(toolCallId)) continue;
			emittedToolCallIds.add(toolCallId);
			// Redact data-table row payloads: seeded messages are written to the eval
			// instance + shown to the judge, so real (PII) rows must not ride along.
			const toolName = resolveTraceToolName(tool.name);
			const baseToolName = toolName.split('[')[0];
			const isDataTable =
				DATA_TABLE_TOOL_NAMES.includes(baseToolName) || isFormerDataTablesTool(baseToolName);
			content.push({
				type: 'tool-call',
				toolCallId,
				toolName,
				state: 'resolved',
				input: isDataTable ? redactDataTableRowPayload(tool.inputs) : (tool.inputs ?? {}),
				output: isDataTable ? redactDataTableRowPayload(tool.outputs) : (tool.outputs ?? {}),
			});
		}

		if (content.length > 0) {
			messages.push({
				id: `${root.id}-assistant`,
				role: 'assistant',
				type: 'llm',
				// +1ms so the assistant reply orders after its user turn.
				createdAt: new Date(new Date(root.start_time ?? NaN).getTime() + 1).toISOString(),
				content,
			});
		}
	}

	return messages;
}

function applyWrite(files: Map<string, string>, input: Record<string, unknown>) {
	const path = asString(input.path);
	const content = asString(input.content);
	if (path && content !== undefined) files.set(path, content);
}

/** Returns false when an anchor is absent: the reconstruction has diverged. */
function applyReplace(files: Map<string, string>, input: Record<string, unknown>): boolean {
	// The real tool is atomic — it validates every anchor up front and applies
	// all or nothing (@n8n/ai-utilities TextEditorDocument.executeBatch).
	const path = asString(input.path);
	const current = path !== undefined ? files.get(path) : undefined;
	if (path === undefined || current === undefined) return true;
	const replacements = Array.isArray(input.replacements) ? input.replacements : [];
	let next = current;
	for (const replacement of replacements) {
		if (!isRecord(replacement)) continue;
		const oldStr = asString(replacement.old_str);
		const newStr = asString(replacement.new_str);
		if (!oldStr || newStr === undefined) continue;
		if (!next.includes(oldStr)) return false;
		next = next.replace(oldStr, () => newStr);
	}
	files.set(path, next);
	return true;
}

/** Replay a batch edit. Each operation reports its own result, and a failed one left its file unchanged. */
function replayEditFiles(files: Map<string, string>, divergedPaths: Set<string>, tool: Run) {
	const input = isRecord(tool.inputs) ? tool.inputs : {};
	const operations = Array.isArray(input.operations) ? input.operations : [];
	const results =
		isRecord(tool.outputs) && Array.isArray(tool.outputs.results) ? tool.outputs.results : [];
	operations.forEach((operation: unknown, index) => {
		const result: unknown = results[index];
		if (!isRecord(operation) || (isRecord(result) && result.success === false)) return;
		const path = asString(operation.path);
		if (path === undefined) return;
		if (operation.type === 'write') {
			applyWrite(files, operation);
			divergedPaths.delete(path);
		} else if (operation.type === 'replace' && !applyReplace(files, operation)) {
			divergedPaths.add(path);
		}
	});
}

/** Replay one content-mutating workspace tool onto the reconstructed file map.
 *  Returns false when an edit can't be applied faithfully (a str-replace whose
 *  anchor is absent) — the reconstruction has diverged from the real sandbox. */
function applyFileMutation(files: Map<string, string>, tool: Run): boolean {
	const input = isRecord(tool.inputs) ? tool.inputs : {};
	// A failed edit left the real file unchanged — treat as a no-op (no divergence).
	if (isRecord(tool.outputs) && tool.outputs.success === false) return true;
	if (tool.name === WORKSPACE_TOOL.WRITE) {
		applyWrite(files, input);
		return true;
	}
	if (tool.name === WORKSPACE_TOOL.APPEND) {
		const path = asString(input.path);
		if (path) files.set(path, (files.get(path) ?? '') + (asString(input.content) ?? ''));
		return true;
	}
	if (tool.name === WORKSPACE_TOOL.STR_REPLACE) return applyReplace(files, input);
	if (tool.name === WORKSPACE_TOOL.MOVE || tool.name === WORKSPACE_TOOL.COPY) {
		const src = asString(input.src);
		const dest = asString(input.dest);
		const content = src !== undefined ? files.get(src) : undefined;
		if (src !== undefined && dest !== undefined && content !== undefined) {
			files.set(dest, content);
			if (tool.name === WORKSPACE_TOOL.MOVE) files.delete(src);
		}
		return true;
	}
	if (tool.name === WORKSPACE_TOOL.DELETE) {
		const path = asString(input.path);
		if (path) files.delete(path);
		return true;
	}
	return true; // read/list/grep/etc. — no content change
}

/** Reconstruct the seed's workflows: the latest successful build per workflow id
 *  before the boundary, excluding any workflow deleted (and not rebuilt) before it.
 *  Post-#32545 the builder builds from a workspace file (`workflow_builder_build_workflow {filePath}`,
 *  no inline code), so the source is that file replayed from the workspace ops; inline
 *  `code` and `get-as-code` are fallbacks. Only files an actual build references become
 *  workflows. */
function buildSeedWorkflows(
	toolRuns: Run[],
	boundaryMs: number,
	threadId: string,
	sdkVersion?: string,
): ConversationSeed['workflows'] {
	const files = new Map<string, string>();
	const divergedPaths = new Set<string>();
	const getAsCodeByWorkflowId = new Map<string, string>();
	// workflowId -> compiled JSON from the build's trace event; supersedes code
	// replay when its sourceHash matches the latest successful build.
	const compiledByWorkflowId = new Map<
		string,
		{ workflow: ParsedSeedWorkflow; sourceHash?: string }
	>();
	// workflowId -> reconstructed source + name + sourceHash at its latest successful build.
	const builtByWorkflowId = new Map<
		string,
		{ code: string; diverged: boolean; name?: string; sourceHash?: string }
	>();
	// Workflow ids with a build-shaped run (source in, success + workflowId out),
	// name-independent — drives the drift tripwire below.
	const buildSignalIds = new Set<string>();

	for (const tool of toolRuns) {
		if (new Date(tool.start_time ?? 0).getTime() >= boundaryMs) continue;

		if (tool.name === COMPILED_WORKFLOW_TRACE_RUN_NAME) {
			const out = isRecord(tool.outputs) ? tool.outputs : {};
			const compiledWorkflowId = asString(out.workflowId);
			if (!compiledWorkflowId) continue;
			// Size gate tripped — an older event must not serve for this id either.
			if (out.truncated === true) {
				compiledByWorkflowId.delete(compiledWorkflowId);
				continue;
			}
			const extracted = extractCompiledWorkflow(out.workflow);
			if (extracted && 'rejected' in extracted) {
				console.warn(
					`[seed] Thread ${threadId}: compiled-workflow event for ${compiledWorkflowId} rejected (${extracted.rejected}) — source replay will be used.`,
				);
				compiledByWorkflowId.delete(compiledWorkflowId);
				continue;
			}
			// Sorted ascending → the latest compiled JSON before the boundary wins.
			if (extracted) {
				compiledByWorkflowId.set(compiledWorkflowId, {
					workflow: extracted.workflow,
					sourceHash: asString(out.sourceHash),
				});
			}
			continue;
		}

		if (tool.name === WORKSPACE_TOOL.EDIT_FILES) {
			replayEditFiles(files, divergedPaths, tool);
			continue;
		}

		if (tool.name.startsWith('workspace_')) {
			const path = asString((isRecord(tool.inputs) ? tool.inputs : {}).path);
			const applied = applyFileMutation(files, tool);
			// A full write replaces the file, healing any earlier divergence.
			if (tool.name === WORKSPACE_TOOL.WRITE) {
				if (path !== undefined) divergedPaths.delete(path);
			} else if (!applied && path !== undefined) {
				divergedPaths.add(path);
			}
			continue;
		}

		// Older traces name the multi-action workflows tool, with the action in the
		// name (`workflows[delete]`) or in the inputs.
		const toolName = resolveBuilderToolName(
			resolveTraceToolName(tool.name),
			isRecord(tool.inputs) ? tool.inputs.action : undefined,
		);

		// An archive drops that id's prior reconstruction. Gated to the archive tool so an
		// unrelated delete-shaped input can't evict a seed workflow, and to success === true so
		// a suspended (HITL) or denied archive keeps it. Chronological loop ⇒ a later rebuild
		// re-adds it.
		if (toolName === DOMAIN_TOOL_IDS.ARCHIVE_WORKFLOW && isRecord(tool.inputs)) {
			const deletedId = asString(tool.inputs.workflowId);
			const deleteSucceeded = isRecord(tool.outputs) && tool.outputs.success === true;
			if (deletedId !== undefined && deleteSucceeded) {
				builtByWorkflowId.delete(deletedId);
				buildSignalIds.delete(deletedId);
				getAsCodeByWorkflowId.delete(deletedId);
				compiledByWorkflowId.delete(deletedId);
			}
			continue;
		}

		const out = isRecord(tool.outputs) ? tool.outputs : {};
		if (toolName === DOMAIN_TOOL_IDS.GET_WORKFLOW_AS_CODE || tool.name.includes('get-as-code')) {
			const code = asString(out.code);
			const workflowId = asString(out.workflowId);
			if (code && workflowId) getAsCodeByWorkflowId.set(workflowId, code);
		}

		const workflowId = asString(out.workflowId);
		if (out.success !== true || workflowId === undefined) continue;
		const input = isRecord(tool.inputs) ? tool.inputs : {};
		const filePath = asString(input.filePath);
		const inlineCode = asString(input.code);
		if (filePath === undefined && inlineCode === undefined) continue;
		// A build happened for this id (even if the tool's name isn't recognised).
		buildSignalIds.add(workflowId);
		if (!WORKFLOW_BUILD_TOOLS.has(resolveTraceToolName(tool.name))) continue;
		// Current builder: the workspace file's content at this build. Legacy: inline code.
		const code = filePath !== undefined ? (files.get(filePath) ?? '') : (inlineCode ?? '');
		const diverged = filePath !== undefined ? divergedPaths.has(filePath) : false;
		// Sorted ascending → the latest successful build wins.
		builtByWorkflowId.set(workflowId, {
			code,
			diverged,
			name: asString(out.workflowName),
			sourceHash: asString(out.sourceHash),
		});
	}

	const workflows: ConversationSeed['workflows'] = [];
	const degraded: string[] = [];
	const skipped: string[] = [];
	// Why each skipped workflow failed (parse error per source) — surfaced in the
	// all-failed tripwire so the real cause is visible instead of a guess.
	const skipReason = new Map<string, string>();
	for (const [workflowId, built] of builtByWorkflowId) {
		const compiled = compiledByWorkflowId.get(workflowId);
		if (compiled) {
			// Drift-immune: the builder's own compiled JSON — used only when it matches
			// the latest build (emission is best-effort; a stale event must not seed).
			const matchesLatestBuild =
				compiled.sourceHash !== undefined &&
				built.sourceHash !== undefined &&
				compiled.sourceHash === built.sourceHash;
			if (matchesLatestBuild) {
				workflows.push({
					id: workflowId,
					name: built.name ?? compiled.workflow.name ?? 'workflow',
					nodes: compiled.workflow.nodes,
					connections: compiled.workflow.connections,
				});
				warnRedactionMarkers(threadId, workflowId, compiled.workflow.nodes);
				continue;
			}
			console.warn(
				`[seed] Thread ${threadId}: compiled-workflow event for ${workflowId} does not match the latest successful build (sourceHash mismatch — stale or missing rebuild event) — falling back to source replay.`,
			);
		}
		const getAsCode = getAsCodeByWorkflowId.get(workflowId) ?? '';
		// Resolve in descending order of trust: clean file replay, then a
		// `get-as-code` capture, then a diverged replay as a last resort.
		const candidates: Array<[string, string]> = [
			['replay', built.diverged ? '' : built.code],
			['get-as-code', getAsCode],
			['diverged-replay', built.diverged ? built.code : ''],
		];
		let resolved: ParsedSeedWorkflow | undefined;
		let via = '';
		const parseErrors: string[] = [];
		for (const [label, code] of candidates) {
			if (code === '') continue;
			const result = tryParseSeedWorkflow(unredactCode(code));
			if ('workflow' in result) {
				resolved = result.workflow;
				via = label;
				break;
			}
			parseErrors.push(`${label}: ${result.error}`);
		}
		if (!resolved) {
			skipped.push(workflowId);
			skipReason.set(workflowId, parseErrors.join('; ') || 'no source could be recovered');
			continue;
		}
		if (via !== 'replay') degraded.push(`${workflowId}→${via}`);
		workflows.push({
			id: workflowId,
			name: built.name ?? resolved.name ?? 'workflow',
			nodes: resolved.nodes,
			connections: resolved.connections,
		});
		warnRedactionMarkers(threadId, workflowId, resolved.nodes);
	}
	if (degraded.length > 0) {
		console.warn(
			`[seed] Thread ${threadId}: ${degraded.length} workflow(s) reconstructed via a fallback source (file replay diverged — likely an untracked shell edit); verify before trusting: ${degraded.join(', ')}`,
		);
	}
	if (skipped.length > 0) {
		console.warn(
			`[seed] Thread ${threadId}: ${skipped.length} built workflow(s) could not be reconstructed and were skipped: ${skipped
				.map((id) => `${id} (${skipReason.get(id) ?? 'unknown'})`)
				.join('; ')}`,
		);
	}

	// Builds happened but we recovered nothing → throw rather than silently seed 0
	// workflows (reported as a framework_issue; the message names the real cause).
	if (buildSignalIds.size > 0 && workflows.length === 0) {
		const details = [...skipReason.entries()].map(([id, why]) => `${id} → ${why}`).join(' | ');
		// Distinguish a parser rejection (SDK subset/version drift) from a missing or
		// renamed build tool — they point at different fixes.
		const sdkRejected = [...skipReason.values()].some((why) =>
			/not an allowed SDK method|Failed to parse workflow code/.test(why),
		);
		const cause = sdkRejected
			? "source was recovered but this harness's @n8n/workflow-sdk parser rejected it — SDK subset/version drift (the trace's builder accepted code the current parser forbids, e.g. native JS like `.join`)"
			: 'the build tool was likely renamed or its input/output shape changed (e.g. inline-code → filePath)';
		throw new Error(
			`Thread ${threadId}: ${buildSignalIds.size} workflow(s) were built in the trace but reconstruction recovered 0${sdkVersion ? ` (trace built with @n8n/workflow-sdk ${sdkVersion})` : ''} — ${cause}. Details: ${details}. Fix: align the @n8n/workflow-sdk parser, or update reconstruction (WORKFLOW_BUILD_TOOLS / source extraction in buildSeedWorkflows).`,
		);
	}
	if (workflows.length < buildSignalIds.size) {
		console.warn(
			`[seed] Thread ${threadId}: reconstructed ${workflows.length}/${buildSignalIds.size} built workflow(s) — partial; check for trace-shape drift if unexpected.`,
		);
	}

	return workflows;
}

type ParsedSeedWorkflow = {
	name?: string;
	nodes: Array<Record<string, unknown>>;
	connections: Record<string, unknown>;
};

/** Markers the trace pipeline substitutes for dropped structure — the compiled
 *  JSON is incomplete when present. */
const STRUCTURAL_PLACEHOLDER =
	/\[array\(\d+\)\]|\[object \d+ keys\]|\[redacted-depth-limit\]|__truncatedKeys/;

/** Extract a compiled workflow from the trace event. `undefined` = not
 *  workflow-shaped, `{ rejected }` = structurally incomplete — callers fall back
 *  to source reconstruction either way. */
function extractCompiledWorkflow(
	value: unknown,
): { workflow: ParsedSeedWorkflow } | { rejected: string } | undefined {
	if (!isRecord(value) || !Array.isArray(value.nodes)) return undefined;
	const marker = STRUCTURAL_PLACEHOLDER.exec(JSON.stringify(value))?.[0];
	if (marker) {
		return {
			rejected: `structural placeholder "${marker}" — the trace pipeline dropped structure`,
		};
	}
	if (!value.nodes.every(isRecord)) {
		return { rejected: 'a node entry is not an object — the trace pipeline degraded it' };
	}
	const nodes = value.nodes.map((node) => {
		// Scrubbed to a string by the exporter — drop; seeding re-attaches credentials.
		if ('credentials' in node && !isRecord(node.credentials)) {
			const { credentials: _dropped, ...rest } = node;
			return rest;
		}
		return node;
	});
	return {
		workflow: {
			name: typeof value.name === 'string' ? value.name : undefined,
			nodes,
			connections: isRecord(value.connections) ? value.connections : {},
		},
	};
}

/** Value-level redaction markers survive into the seed — flag them, since
 *  execution may differ from the original. */
function warnRedactionMarkers(
	threadId: string,
	workflowId: string,
	nodes: Array<Record<string, unknown>>,
): void {
	// Bracketed markers, with or without a category, plus the bare form that
	// older traces carry in query values and path segments.
	const count = (
		JSON.stringify(nodes).match(
			/\[REDACTED(?::[a-z_-]+(?::\d+)?)?\]|\[redacted\]|[=/]REDACTED\b/g,
		) ?? []
	).length;
	if (count > 0) {
		console.warn(
			`[seed] Thread ${threadId}: workflow ${workflowId} carries ${count} redaction marker(s) from trace scrubbing — seeded as-is; execution may differ from the original.`,
		);
	}
}

/** Parse reconstructed SDK code into workflow JSON. Returns the parse error
 *  instead of throwing so a caller can fall back to another source — and so the
 *  real failure reason can be surfaced when every source fails. */
function tryParseSeedWorkflow(code: string): { workflow: ParsedSeedWorkflow } | { error: string } {
	try {
		const { workflow } = parseSeedWorkflowCode(code);
		return {
			workflow: {
				name: workflow.name,
				nodes: (workflow.nodes ?? []) as unknown as Array<Record<string, unknown>>,
				connections: workflow.connections ?? {},
			},
		};
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	}
}

type DataTableColumnType = 'string' | 'number' | 'boolean' | 'date';
const DATA_TABLE_COLUMN_TYPES = new Set<string>(['string', 'number', 'boolean', 'date']);
function isDataTableColumnType(value: string): value is DataTableColumnType {
	return DATA_TABLE_COLUMN_TYPES.has(value);
}

/** Reconstruct the seed's data tables, schema only — enough for a restored
 *  workflow's data-table node to resolve. Rows are deliberately not pulled
 *  (highest-PII payload). Detected by shape (`create` returns `table.id` +
 *  `table.columns`), so a renamed tool still reconstructs. */
function buildSeedDataTables(toolRuns: Run[], boundaryMs: number): ConversationSeed['dataTables'] {
	const created = new Map<string, ConversationSeed['dataTables'][number]>();

	for (const tool of toolRuns) {
		if (new Date(tool.start_time ?? 0).getTime() >= boundaryMs) continue;
		const out = isRecord(tool.outputs) ? tool.outputs : {};

		// A `create`: output carries the new table's id, name and columns.
		const table = isRecord(out.table) ? out.table : undefined;
		if (table) addSeedDataTable(created, table, table.columns);

		// A batch: each applied `create` carries the table, with its columns in `result`.
		// A later `delete` of that table removes it again.
		const applied = Array.isArray(out.applied) ? out.applied : [];
		for (const change of applied) {
			if (!isRecord(change) || !isRecord(change.table)) continue;
			if (change.action === 'create') {
				const result = isRecord(change.result) ? change.result : {};
				addSeedDataTable(created, change.table, result.columns);
			} else if (change.action === 'delete') {
				const deletedId = asString(change.table.id);
				if (deletedId) created.delete(deletedId);
			}
		}
	}

	return [...created.values()];
}

function addSeedDataTable(
	created: Map<string, ConversationSeed['dataTables'][number]>,
	table: Record<string, unknown>,
	rawColumns: unknown,
): void {
	const tableId = asString(table.id);
	if (!tableId || !Array.isArray(rawColumns)) return;
	const columns = rawColumns.flatMap((col: unknown) => {
		if (!isRecord(col)) return [];
		const name = asString(col.name);
		const type = asString(col.type);
		if (!name || !type || !isDataTableColumnType(type)) return [];
		return [{ name, type }];
	});
	created.set(tableId, { id: tableId, name: asString(table.name) ?? 'data table', columns });
}
