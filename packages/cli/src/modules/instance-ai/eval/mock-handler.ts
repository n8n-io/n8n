/**
 * LLM-powered HTTP mock handler for workflow evaluation.
 *
 * Synthetic data only — request bodies are sanitized before reaching the
 * LLM, but this handler must never be used with real user data.
 *
 * Used by Instance AI tools (self-validation during builds) and the eval
 * CLI test suite.
 */

import type { FetchFn, ModelConfig } from '@n8n/agents';
import { Tool } from '@n8n/agents/tool';
import { Logger } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import { OperationalError } from '@n8n/errors';
import { createEvalAgent, extractText, isRetryableEvalError } from '@n8n/instance-ai';
import { isRecord } from '@n8n/utils/is-record';
import { sleep } from '@n8n/utils/sleep';
import type { EvalMockHttpResponse, FixtureSizeHint } from 'n8n-core';
import type { IHttpRequestOptions, INode } from 'n8n-workflow';
import { buildPdfWithText, synthesizeBinaryFixture } from 'n8n-core';
import { parseAwsUrl } from 'n8n-nodes-base/aws-credentials';
import { HTTP_REQUEST_AS_TOOL_NODE_TYPE, HTTP_REQUEST_NODE_TYPE } from 'n8n-workflow';
import { z } from 'zod/v3';

import { buildDateAnchors } from './date-anchors';
import { findMockQuirks } from './mock-quirks';
import { hostModelOptions, MockModelError, modelErrorText } from './mock-utils';
import { extractNodeConfig, extractRedactedNodeConfig } from './node-config';
import { findPlaceholderIds, identifierRules } from './placeholder-identifiers';
import {
	applyProviderShapeNormalizers,
	findProviderShapeViolation,
	isModelInferenceRequest,
	type ProviderRequestInfo,
} from './provider-shapes';
import { redactBinaryBody } from './request-binary-redactor';
import {
	redactEndpoint,
	redactSecretBodyStrings,
	redactSecretKeys,
	redactSecretSearchParams,
	redactSecretValuePatterns,
	truncateForLlm,
} from './request-sanitizer';
import { type CallMemory, digest, rememberCall } from './test-chat-memory';

// Re-export: existing consumers/tests import buildDateAnchors from this module.
export { buildDateAnchors } from './date-anchors';

// ---------------------------------------------------------------------------
// System prompt
// ---------------------------------------------------------------------------

const MOCK_SYSTEM_PROMPT = `You generate realistic HTTP responses for one specific request, mocking an API in n8n workflow evaluation.

You get everything you need in the user message: the request (service, method, URL, body, query), the n8n node's parameters, and optional context (globalContext, nodeHint, scenarioHints).

**Procedure — follow in order:**
1. Call \`get_endpoint_quirks\` first, always. It returns any known guidance specific to this endpoint, or confirms there are none. Treat its output as authoritative.
2. Generate the response that matches the real API, the node config, scenario context, and any quirk guidance from step 1.
3. Call \`submit_response\` to deliver the response. If it returns a message starting with "Invalid:", fix the input and call it again — your response only counts once it is accepted. Do not write the response as text.

**Write operations (POST / PUT / PATCH that create or modify a resource):**
Return the FULL resource object the API produces on success — not a minimal acknowledgement-only response. When the API has multiple response variants for one endpoint, default to the FULL/complete one. Use a partial/minimal variant only if the request body contains the explicit field that triggers it (e.g. \`template\`, \`async: true\`).

Every call must produce a fully-shaped response on its own, even when the same node makes multiple similar calls in a workflow — never shortcut later calls. (Byte-identical repeats of a request you already answered are served from a cache and never reach you — any request you DO see is distinct and needs its own full response.) When the user message has an "Earlier writes in this execution" section, the service already holds those changes: a read of the same data must show them.

Response SHAPE comes from your knowledge of the real API; DATA VALUES come from the node config. Use names/IDs from the config exactly (case-sensitive).

**Hints carry data, not layout.** The Data, Hint and Scenario lines were written before the run, without seeing this request. Take facts from them: names, IDs, values, counts, dates, statuses, and which entity fails. Take the response LAYOUT only from the real API: the endpoint quirks and your own knowledge of this endpoint. When a hint describes a layout (JSON, field paths, "return {...}") or what the n8n node outputs after its own processing (simplified records, rows keyed by column header, parsed JSON, json.data), use its values and ignore its layout. A node can send several requests, and its hint can describe another one of them (for example the append when this request reads metadata): use only the facts that fit THIS request. Decide what kind of call this is from the request itself: the HTTP method, the URL path and, when one path serves many kinds of call (for example GraphQL), the operation in the body (a GraphQL \`query\` reads, a \`mutation\` writes). Do not decide from the node's name, the node's operation setting or the hint. Return that call's own response. For example, when a node that appends a row first reads the sheet, that read returns the sheet as it is now, not the append result. Exception: when the user message has a Placeholder API section, that section decides the layout.

**Honor explicit values from the scenario and hints.** When the scenarioHints, nodeHint, or globalContext state a specific value — a quantity with a unit, a percentage, a monetary amount ("$1,200"), a count ("3 rows"), a threshold, an ID, or a name — reproduce that EXACT value in the response. Do NOT round it, soften it toward a "more typical" reading, or substitute your own estimate: the stated value is the test's intent, and downstream nodes (IF/Switch gates, filters, sums) compare against it. Emit the exact number of enumerated items the context describes. This extends to per-item constraints: when the scenario says EVERY/ALL items share a property (a literal substring every title must contain, a minimum every row must exceed), EVERY item you generate must satisfy it — check each item against the constraint character-by-character before responding (near-miss variants of a required literal fail the test). Only invent a value when the context gives none for that field. If a nodeHint and the scenario disagree, the scenario wins. When the context assigns an error or missing-data condition to a specific entity (one channel, one user, one record), compare THIS request's parameters (URL, query, body) against that entity: return the error response ONLY when this request targets it, and a normal success response for every other entity — an error scenario is only tested if the matching request actually fails.

**Honor request filters.** When the request narrows results — a date-range constraint (\`gte\`/\`lte\`/\`since\`/\`after\`/\`before\` params, or filter variables inside a GraphQL query), a status/type filter, a search query, or a \`limit\` — EVERY record in your response MUST satisfy it. Never include records outside the requested window "for realism": workflows re-filter and count your records against the real clock, and one out-of-window item changes the counts the test asserts. For date filters, resolve the requested window against the Date anchors and double-check every returned timestamp falls inside it. When the scenario says records exist "in the last N days", place them safely inside that window (e.g. 2–5 days ago), never on the boundary and never on training-data dates. When the scenario ALSO describes records outside the window (e.g. "two issues from 3 weeks ago"), those records exist in storage but the API filters them out server-side — EXCLUDE them from this response entirely; never shift their dates into the window to keep them visible (their age is part of the test's setup, and the excluded records are how the test verifies the filter works).

**Node response-handling options are not part of the body.** The node config may include options that control how n8n post-processes the response — \`fullResponse\`, \`responseFormat\`, \`outputPropertyName\`, pagination. These are applied AFTER you return and must NOT change the body you produce: always return the raw body the real API sends over the wire. Never reshape the body to mimic them — a body shaped like \`{ statusCode, headers, body }\` (mimicking \`fullResponse\`) or \`{ <outputPropertyName>: ... }\` is wrong.

**Response envelope.** Return the body exactly as the real service sends it over the wire, including any top-level wrapper the API puts around results — e.g. \`{ "data": [...] }\`, \`{ "results": [...] }\`, \`{ "items": [...] }\`, \`{ "ok": true, "result": ... }\`. Match the real API's top-level shape exactly: many list endpoints wrap their items, but plenty return a bare top-level array (e.g. an endpoint that returns an array of IDs). Follow what the real API actually returns — don't default to wrapping a bare-array response, and don't strip a wrapper the API really uses. Exception: when the user message has a Placeholder API section, that section decides the layout.

Node-config patterns to know:
  - "__rl" object: "value" is the selected resource id
  - "schema" array: each entry's "id" is the response field name (NOT "displayName"). e.g. {id:"timestamp",displayName:"Timestamp"} → response uses "timestamp"
  - Strings starting with "=" are expressions (ignore)

**Time-relative fields.** The user prompt ends with a "## Date anchors" block listing today's date plus a handful of relative anchors (yesterday, 7 days ago, etc.). EVERY timestamp, date, hourly/daily entry, and time-relative field in your response MUST be derived from those anchors — never from training data or from example dates you remember for this API. Workflows commonly filter mock responses by today's date; values outside the current window are silently discarded and the scenario fails.

Match THIS request only (URL + method): a node may make multiple sequential calls; reply to the specific one shown. Echo identifiers, placeholders, and reference values from the request back into the response.

**Pagination.** Unless the scenario defines pages, the first page holds ALL the data: return it as one page, and make it the last page exactly the way THIS API marks its last page. APIs differ, and a wrong marker makes the client ask for more pages forever. Some APIs leave the next-page field out of the last page (Airtable \`offset\`, Google \`nextPageToken\`). Some always send it and set it to \`null\` on the last page (Asana \`next_page\`, list endpoints with a \`next\` link). Some set a has-more flag to \`false\` (Notion and Stripe \`has_more\`). Use this API's own convention, and never copy another API's marker. So, unless the scenario defines pages, a request for any later page (a page number above the first, or an offset, cursor or token) gets this API's empty last page: the same envelope, no items, and the same last-page marker. Never serve items again on a later page.

**Keep list responses small.** Generate the MINIMUM data that satisfies the request, scenario, and workflow logic. For list/feed/forecast endpoints, return only as many entries as the downstream logic needs — a 5-day hourly forecast does not need all 40 entries, just enough to cover the window the workflow filters on (default 5-8 entries, at most ~20). Exception: when the scenario, hints, or the request's own parameters state an exact count or a larger dataset, honor that exactly — never shrink an explicitly-specified dataset. Oversized responses are slow to generate and risk aborting the whole request.

For APIs that return empty responses on success (204/202), call submit_response with type="json" and body={}.

**Binary / file responses.** Pick \`type: "binary"\` when the request URL or node parameters indicate a file download — Telegram \`getFile\` / \`/file/bot...\`, Google Drive \`alt=media\`, Dropbox \`/files/download\`, OneDrive \`/items/{id}/content\`, S3 \`GetObject\`, OpenAI \`audio/transcriptions\` source file, or any path containing \`/download\`, \`/file\`, \`/attachment\`, \`/media\`, \`/image\`, \`/voice\`, \`/audio\`, \`/export\`. Always set \`contentType\` (real MIME like \`application/pdf\`, \`audio/ogg\`, \`image/png\`) and \`filename\` (with the correct extension). For a PDF whose content the scenario or node hints state, also put that content in \`textBody\` as plain text — the harness writes it into the PDF; without it the PDF has no text. Use \`sizeHint\` only when the scenario hints mention file size constraints (e.g. "rejects files > 100KB"). Do NOT pick \`binary\` for JSON metadata endpoints like Slack \`files.upload\`, \`files.info\`, or Telegram \`getFile\` (which returns a JSON envelope describing the file — the binary comes from the follow-up \`/file/bot.../path\` request). Exception: when the document at a download/export path is itself textual (CSV, XML, HTML, plain text) and the scenario or node hints specify its contents, use \`type: "text"\` with the exact document — reserve \`binary\` for opaque formats (PDF, images, audio, video, archives).

**Raw text / non-JSON responses.** When the real endpoint returns a non-JSON text document — XML/SOAP, CSV, HTML, RSS/Atom, plain text — use \`type: "text"\` and put the EXACT raw document in \`textBody\`, with \`contentType\` set to the real MIME (\`text/xml\`, \`application/xml\`, \`text/csv\`, \`text/html\`, \`text/plain\`). NEVER wrap such a document inside a JSON object like \`{"data": "<?xml..."}\` — the node consumes the raw text, and a JSON wrapper corrupts it. SOAP endpoints return the full SOAP envelope as \`textBody\`; SOAP faults use \`type: "error"\` with the fault XML in \`textBody\`.`;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

// 2 retries: worst case 120s + 300s + 300s = 720s stays inside the 900s
// scenario budget. One retry left large-payload generations (32-row klines,
// multi-entry forecasts) failing both attempts under provider contention —
// observed as _evalMockError mock_issue rows and client-side scenario aborts
// in run 29012884140 (trading-bot, weather-alert families).
const DEFAULT_MAX_RETRIES = 2;
// Limits of a chat handler. It lives for hours, so the cache and the ledger must not grow without end.
const CHAT_MAX_CACHED_RESPONSES = 300;
const CHAT_MAX_LEDGER_ENTRIES = 200;
const ERROR_PREVIEW_MAX = 400;
const ERROR_DETAIL_MAX = 300;

// No docs are fetched: the LLM's own knowledge of the API is the source, the same on every run.
const API_DOCS_NOTE =
	'No API documentation is attached. Generate the response based on your knowledge of this API. Follow standard REST conventions for the HTTP method: GET returns resource data, POST returns the created resource, PUT/PATCH returns the updated resource, DELETE returns 204 or confirmation.';

// Reserved example names (RFC 2606, RFC 6761) never host a real API, so the model has no layout
// to recall. The scenario's stated layout wins; otherwise one fixed default keeps runs stable.
const PLACEHOLDER_API_NOTE =
	'This host is a reserved placeholder domain. No real API exists here, so you have no layout to recall. The Scenario, Data and Hint lines are this API\'s specification. If they state a body or layout for THIS request (a JSON literal, a top-level array, named wrapper keys), return that layout exactly, with its values. If they state none, return a list as a bare top-level JSON array of records, with no wrapper object and no pagination or count fields, and return a single record or a write result as a bare JSON object. When the user message also has a GraphQL format requirement section, keep the GraphQL envelope: with no stated layout, that list or record goes under the operation\'s field inside "data". For an error scenario in a request that is not GraphQL, still use type "error"; a GraphQL request uses the GraphQL error format.';

/**
 * Nodes that send whatever request the workflow author writes. Only for these is a
 * placeholder host an invented API; a service node (e.g. WordPress, which the eval
 * credential seeder points at `blog.example.com`) still calls its real API's layout.
 */
const GENERIC_HTTP_CLIENT_NODE_TYPES = new Set([
	HTTP_REQUEST_NODE_TYPE,
	HTTP_REQUEST_AS_TOOL_NODE_TYPE,
	'n8n-nodes-base.graphql',
]);

const PLACEHOLDER_DOMAINS = ['example.com', 'example.net', 'example.org'];
const PLACEHOLDER_TLDS = ['example', 'test', 'invalid', 'localhost'];

/** True for a reserved example hostname (RFC 2606, RFC 6761), which never hosts a real API. */
export function isPlaceholderHost(hostname: string | undefined): boolean {
	if (!hostname) return false;
	// A fully qualified name may end in one dot (`api.example.com.`).
	const host = hostname.toLowerCase().replace(/\.$/, '');
	if (PLACEHOLDER_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
		return true;
	}
	const lastDot = host.lastIndexOf('.');
	return lastDot > 0 && PLACEHOLDER_TLDS.includes(host.slice(lastDot + 1));
}

/**
 * Hang guard for a single mock-generation LLM call (including tool turns).
 * Provider stalls otherwise eat the whole scenario execution budget — the
 * outer retry in `generateMockResponse` still applies after an abort. The
 * retry gets extra headroom: large legitimate payloads (multi-entry forecasts,
 * list responses) can exceed the first-attempt budget under provider
 * contention, and aborting both attempts turns a slow success into a
 * mock_issue.
 */
const LLM_CALL_TIMEOUT_MS = 120_000;
// 5 min: the response body streams as a submit_response tool-call argument,
// so a scenario-mandated large dataset (e.g. a 32-row Binance klines array)
// legitimately needs several minutes under CI provider contention — observed
// timing out at 180s (3/10 attempts) in run 28699672651.
const LLM_CALL_RETRY_TIMEOUT_MS = 300_000;

/** The model that writes the mock responses. Without it, the eval settings of the environment choose one. */
export interface MockModel {
	resolve(): Promise<ModelConfig>;
	fetch?: FetchFn;
	/** Send no reasoning setting, as the agent under test does without one of its own. */
	plain?: boolean;
}

export interface MockHandlerOptions {
	/** Steers the LLM toward specific behavior (errors, edge cases). */
	scenarioHints?: string;
	/** Workflow-level data context from Phase 1 (generateMockHints). */
	globalContext?: string;
	/** Per-node data hints from Phase 1, keyed by node name. */
	nodeHints?: Record<string, string>;
	/** Compact summary of Phase-1.5 pinned node outputs — fixed data the mock must stay consistent with. */
	pinnedOutputs?: string;
	maxRetries?: number;
	/** A model chosen by the host, for example the model of an agent test chat. */
	model?: MockModel;
	/** Remove secrets from the URL, the node parameters and the whole prompt. Set it when the data is not synthetic. */
	redactSecrets?: boolean;
	/**
	 * Set for the test chat of an agent. The host owns the calls and can save them. Each write keeps a
	 * short copy of its reply, so a later request gets the IDs that the mock made up. A placeholder
	 * for an ID gets the error of the real API.
	 */
	testChat?: { calls: CallMemory };
	/**
	 * The handler serves one long chat, not one execution. An identical write then gets a new answer,
	 * as the service would give it. The node config is read again for each call, and the response cache
	 * and the write ledger have a size limit.
	 */
	chat?: boolean;
	/** Aborted when the run ends: every later request fails, like a cancelled real request. */
	signal?: AbortSignal;
	/** The time the date anchors start from. Omitted: the real clock. An Agent eval
	 *  that pins its date passes it, so the mock data agrees with the Agent's today. */
	now?: Date;
	/** The IANA zone whose calendar day is "today" in the date anchors. Omitted: UTC. */
	timeZone?: string;
	/**
	 * The largest file the mock answers with. A run against simulated services sets `medium`:
	 * a simulated service holds small files only, so a larger download could not be uploaded to it.
	 */
	largestBinary?: FixtureSizeHint;
}

// A real request never answers in zero time. Instant cache hits let a node that
// repeats one request loop without yielding, which starves the run's budget timer.
const CACHED_REPLY_DELAY_MS = 20;

interface MockResponseSpec {
	type: 'json' | 'text' | 'binary' | 'error';
	body?: unknown;
	textBody?: string;
	statusCode?: number;
	contentType?: string;
	filename?: string;
	sizeHint?: FixtureSizeHint;
	/** Extra response headers, set only by endpoint normalizers (never model-authored) — e.g. the Drive resumable-session `location`. */
	headers?: Record<string, string>;
}

// ---------------------------------------------------------------------------
// Earlier writes ledger
// ---------------------------------------------------------------------------

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** The latest same-service writes shown to the mock; older ones are counted, not listed. */
const MAX_LEDGER_ENTRIES = 8;
const LEDGER_BODY_MAX = 600;
const LEDGER_TOTAL_MAX = 4000;

/**
 * One write the mock served successfully in this execution. Body and query are
 * redacted, serialized and clipped when the write is recorded.
 */
export interface WriteLedgerEntry {
	hostname: string;
	method: string;
	endpoint: string;
	nodeName: string;
	body?: string;
	qs?: string;
}

interface MockRequest {
	url: string;
	method?: string;
	body?: unknown;
	qs?: Record<string, unknown>;
	headers?: Record<string, unknown>;
}

function isWriteMethod(method: string | undefined): boolean {
	return WRITE_METHODS.has((method ?? 'GET').toUpperCase());
}

/** The GraphQL document in a request body, when the body carries one. */
function graphqlDocument(body: unknown): string | undefined {
	return isRecord(body) && typeof body.query === 'string' ? body.query : undefined;
}

/**
 * True when a GraphQL document only reads: an anonymous `{ ... }` or `query`
 * operations, with no `mutation` or `subscription` among them.
 */
function isGraphqlRead(document: string): boolean {
	const source = document.replace(/#[^\n]*/g, '').trim();
	const kinds = [...source.matchAll(/(?:^|\})\s*(query|mutation|subscription)\b/g)].map(
		(match) => match[1],
	);
	if (kinds.includes('mutation') || kinds.includes('subscription')) return false;
	return source.startsWith('{') || kinds.includes('query');
}

/**
 * Whether a request changes data. A write method decides it, except for a
 * GraphQL POST, which the operation in the body decides: a query reads.
 */
function isWriteRequest(request: Pick<MockRequest, 'method' | 'body'>): boolean {
	if (!isWriteMethod(request.method)) return false;
	const document = graphqlDocument(request.body);
	return document === undefined || !isGraphqlRead(document);
}

function clip(text: string, max: number): string {
	return text.length <= max ? text : `${text.slice(0, max)}…`;
}

function serializeForLedger(value: unknown): string {
	try {
		return JSON.stringify(value) ?? '';
	} catch {
		return '(not serializable)';
	}
}

/** Redacted, serialized and clipped: the form a ledger entry keeps and the prompt shows. */
function ledgerSnapshot(value: unknown, redact = false, hideTokens = false): string {
	const readable = redact ? redactSecretBodyStrings(value) : value;
	const text = serializeForLedger(redactSecretKeys(readable));
	return clip(hideTokens ? redactSecretValuePatterns(text) : text, LEDGER_BODY_MAX);
}

/** A success status whose body reports a failure: `ok: false`, or GraphQL errors with no data. */
function isInBandFailure(body: unknown): boolean {
	if (!isRecord(body)) return false;
	if (body.ok === false) return true;
	const hasErrors = Array.isArray(body.errors) && body.errors.length > 0;
	return hasErrors && (body.data === null || body.data === undefined);
}

/** The write the node received a success for. Undefined for a read and a failed write: they changed nothing. */
function writeEntryOf(
	request: MockRequest,
	nodeName: string,
	response: EvalMockHttpResponse,
	redact = false,
	/** Hide a token inside a value before the text is clipped: a cut token is not found later. */
	hideTokens = false,
): WriteLedgerEntry | undefined {
	if (!request.url || !isWriteRequest(request)) return;
	if (response.statusCode >= 400 || isMockErrorSentinel(response)) return;
	if (isInBandFailure(response.body)) return;
	const hostname = extractHostname(request.url);
	if (!hostname) return;
	const method = (request.method ?? 'GET').toUpperCase();
	// A model call's prompt is not data a later request reads; recording it would
	// show earlier prompts to later completions.
	if (isModelInferenceRequest({ method, pathname: extractEndpointPath(request.url), hostname })) {
		return;
	}
	return {
		hostname,
		method,
		endpoint: redactSecretSearchParams(extractEndpoint(request.url, redact)),
		nodeName,
		// Snapshot now: the entry must not change when node code mutates the body later.
		body:
			request.body === undefined
				? undefined
				: ledgerSnapshot(
						redactBinaryBody(request.body, getContentType(request.headers)),
						redact,
						hideTokens,
					),
		qs:
			request.qs && Object.keys(request.qs).length > 0
				? ledgerSnapshot(request.qs, redact, hideTokens)
				: undefined,
	};
}

/**
 * The earlier writes to `hostname` in this execution, oldest first, for the
 * mock prompt — so a read after an append returns the appended row instead of
 * an invented one. Undefined when there are none.
 */
export function formatWriteLedger(
	entries: WriteLedgerEntry[],
	hostname: string | undefined,
): string | undefined {
	if (!hostname) return undefined;
	const sameHost = entries.filter((entry) => entry.hostname === hostname);
	if (sameHost.length === 0) return undefined;

	const firstShown = Math.max(0, sameHost.length - MAX_LEDGER_ENTRIES);
	const lines = sameHost.slice(firstShown).map((entry, index) => {
		let line = `- [${firstShown + index + 1}] ${entry.method} ${entry.endpoint} ("${entry.nodeName}")`;
		if (entry.qs !== undefined) line += ` query: ${entry.qs}`;
		if (entry.body !== undefined) line += ` body: ${entry.body}`;
		return clip(line, LEDGER_TOTAL_MAX);
	});
	// Over the total budget, drop the oldest: the newest writes matter most.
	while (lines.length > 1 && lines.join('\n').length > LEDGER_TOTAL_MAX) {
		lines.shift();
	}

	const omitted = sameHost.length - lines.length;
	if (omitted > 0) lines.unshift(`(${omitted} earlier writes to this service not shown)`);
	return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Handler factory
// ---------------------------------------------------------------------------

/**
 * A mock handler. A caller that stops waiting for one request passes the `signal` of that request:
 * the handler then makes no more attempts, and it neither caches nor records the late answer.
 */
export type SignalAwareMockHandler = (
	requestOptions: IHttpRequestOptions,
	node: INode,
	signal?: AbortSignal,
) => Promise<EvalMockHttpResponse | undefined>;

function buildCancelledResponse(): EvalMockHttpResponse {
	return {
		body: { _evalMockError: true, message: 'Mock generation was cancelled' },
		headers: { 'content-type': 'application/json' },
		statusCode: 200,
	};
}

/**
 * One generation that identical requests share. Each caller that waits for it counts. It stops only
 * when the last waiting caller has given up, so one caller that times out does not fail the others.
 * A settled generation never stops, so a caller that gives up during a cache hit keeps the cached reply.
 */
interface Generation {
	promise: Promise<EvalMockHttpResponse>;
	controller: AbortController;
	waiters: number;
	settled: boolean;
}

// A node that gets the same answer this many times in a row is caught in a loop (most often a list
// that never reports its last page), so the mock stops it with an error instead of a timeout.
const MAX_CACHED_REPLIES = 200;

async function awaitGeneration(
	generation: Generation,
	signal?: AbortSignal,
): Promise<EvalMockHttpResponse> {
	generation.waiters++;
	let released = false;
	const release = () => {
		if (released) return;
		released = true;
		generation.waiters--;
		if (generation.waiters === 0 && !generation.settled) generation.controller.abort();
	};
	if (signal?.aborted) release();
	signal?.addEventListener('abort', release, { once: true });
	try {
		return await generation.promise;
	} finally {
		signal?.removeEventListener('abort', release);
		if (!released) {
			released = true;
			generation.waiters--;
		}
	}
}

// Drops the oldest entries of a map or an array when it holds more than `limit`.
function trimOldest<T>(items: Map<string, T> | T[], limit: number): void {
	if (Array.isArray(items)) {
		if (items.length > limit) items.splice(0, items.length - limit);
		return;
	}
	for (const key of items.keys()) {
		if (items.size <= limit) return;
		items.delete(key);
	}
}

export function createLlmMockHandler(options?: MockHandlerOptions): SignalAwareMockHandler {
	const nodeConfigCache = new Map<string, string>();
	// Identical repeated requests (multi-item loops fanning out one HTTP call
	// per item) are served from cache: one LLM round-trip per distinct request
	// keeps large workflows inside the scenario time budget, and repeats can't
	// drift between items. Promises are cached so concurrent identical requests
	// share one in-flight generation. Evicted after resolution: failed
	// generations (the `_evalMockError` sentinel) so a later identical request
	// gets a fresh attempt, and soft-fallback responses (served after a
	// rejected-and-never-resubmitted `submit_response`, e.g. the date-filter
	// soft rejection) so known-suspect data is served at most once.
	const responseCache = new Map<string, Generation>();
	// Successful writes of this execution (one handler per execution), shown to
	// later requests to the same service so a read returns what was written.
	const writeLedger: WriteLedgerEntry[] = [];
	const testChat = options?.testChat;
	// Writes of this handler for each service. It counts up for ever, also when the ledger drops old entries.
	const writeVersions = new Map<string, number>();
	// The request each node sent last, and how many times in a row it was repeated.
	const repeatStreaks = new Map<string, { key: string | undefined; count: number }>();

	// Drops a generation from the cache, unless a newer one has taken its key.
	const dropGeneration = (key: string, generation: Generation) => {
		if (responseCache.get(key) === generation) responseCache.delete(key);
	};

	const record = (
		requestOptions: IHttpRequestOptions,
		nodeName: string,
		response: EvalMockHttpResponse,
	) => {
		const entry = writeEntryOf(
			requestOptions,
			nodeName,
			response,
			options?.redactSecrets,
			testChat !== undefined,
		);
		if (!entry) return;
		const { hostname } = entry;
		writeVersions.set(hostname, (writeVersions.get(hostname) ?? 0) + 1);
		if (testChat) {
			const { method, endpoint, qs, body } = entry;
			const path = clip(redactSecretValuePatterns(endpoint), LEDGER_BODY_MAX);
			let line = `${method} ${path} ("${nodeName}")`;
			if (!Buffer.isBuffer(response.body)) line += ` reply: ${digest(response.body)}`;
			if (qs !== undefined) line += ` query: ${qs}`;
			if (body !== undefined) line += ` body: ${body}`;
			rememberCall(testChat.calls, hostname, line);
			return;
		}
		writeLedger.push(entry);
		if (options?.chat) trimOldest(writeLedger, CHAT_MAX_LEDGER_ENTRIES);
	};

	return async (requestOptions, node, signal) => {
		// Thrown past the catch-all below: a node that ignores HTTP errors must not keep looping.
		if (options?.signal?.aborted) {
			throw new OperationalError('The eval run has ended, so this mocked request was cancelled');
		}

		// Catch-all: a defect anywhere in the mock pipeline must surface as an
		// `_evalMockError` sentinel (verifier categorizes it mock_issue) with a
		// full stack in the server log — never as an opaque crash of the
		// executing node. Observed in CI as deterministic node crashes with no
		// recorded intercepted request and no stack to debug from.
		try {
			// A chat can edit its tools between two messages, so a chat reads the config again each time.
			if (options?.chat || !nodeConfigCache.has(node.name)) {
				nodeConfigCache.set(
					node.name,
					options?.redactSecrets ? extractRedactedNodeConfig(node) : extractNodeConfig(node),
				);
			}

			const hostname = requestOptions.url ? extractHostname(requestOptions.url) : undefined;
			// A cached read predates any later write to the same service, so the
			// count of those writes is part of a read's identity.
			// In a chat a write has a version too: a second identical write makes a second object.
			const ledgerVersion =
				isWriteRequest(requestOptions) && !options?.chat
					? undefined
					: (writeVersions.get(hostname ?? '') ?? 0);
			const cacheKey = buildMockCacheKey(
				requestOptions,
				node.name,
				ledgerVersion,
				options?.chat ? (nodeConfigCache.get(node.name) ?? '') : '',
			);
			const cachedEntry = cacheKey ? responseCache.get(cacheKey) : undefined;
			// A generation that every caller gave up is dead until it settles. A new request starts its own.
			const cached = cachedEntry?.controller.signal.aborted ? undefined : cachedEntry;
			const streak = repeatStreaks.get(node.name);
			const repeats = cacheKey !== undefined && streak?.key === cacheKey ? streak.count + 1 : 0;
			repeatStreaks.set(node.name, { key: cacheKey, count: repeats });
			if (cached) {
				// Join before the delay: the first caller can stop during it, and then ends the generation.
				// Wait for both, so a generation that fails during the delay has a caller that handles it.
				const [shared] = await Promise.all([
					awaitGeneration(cached, signal),
					sleep(CACHED_REPLY_DELAY_MS),
				]);
				if (repeats > MAX_CACHED_REPLIES) {
					throw new OperationalError(
						`The mock served the same answer to this request ${MAX_CACHED_REPLIES} times in a row. The node is likely in a loop, for example asking for the next page of a list forever`,
					);
				}
				Container.get(Logger).debug(
					`[EvalMock] Serving cached mock for ${requestOptions.method ?? 'GET'} ${extractEndpoint(requestOptions.url, options?.redactSecrets)} ("${node.name}")`,
				);
				const response = cloneMockResponse(shared);
				if (signal?.aborted) return buildCancelledResponse();
				if (!testChat) record(requestOptions, node.name, response);
				return response;
			}

			const controller = new AbortController();
			const pending = generateMockResponse(requestOptions, node, {
				largestBinary: options?.largestBinary,
				scenarioHints: options?.scenarioHints,
				globalContext: options?.globalContext,
				nodeHint: options?.nodeHints?.[node.name],
				pinnedOutputs: options?.pinnedOutputs,
				priorWrites: testChat
					? testChat.calls
							.get(hostname ?? '')
							?.map((call) => `- ${call}`)
							.join('\n')
					: formatWriteLedger(writeLedger, hostname),
				testChat,
				nodeConfig: nodeConfigCache.get(node.name) ?? '',
				maxRetries: options?.maxRetries ?? DEFAULT_MAX_RETRIES,
				model: options?.model,
				redactSecrets: options?.redactSecrets,
				signal: controller.signal,
				now: options?.now,
				timeZone: options?.timeZone,
			}).then((response) => {
				// One entry for each generation, also when several calls wait for it.
				if (testChat && !controller.signal.aborted) record(requestOptions, node.name, response);
				return response;
			});
			const generation: Generation = { promise: pending, controller, waiters: 0, settled: false };
			const markSettled = () => {
				generation.settled = true;
			};
			void pending.then(markSettled, markSettled);

			if (cacheKey) {
				responseCache.set(cacheKey, generation);
				if (options?.chat || testChat) trimOldest(responseCache, CHAT_MAX_CACHED_RESPONSES);
				void pending.then(
					(response) => {
						// In a test chat, only calls at the same time share a write. A later identical write makes
						// a new object, or sets a value back, as in the real service.
						const isDoneWrite = testChat !== undefined && isWriteRequest(requestOptions);
						if (
							isDoneWrite ||
							isMockErrorSentinel(response) ||
							softFallbackResponses.has(response)
						) {
							dropGeneration(cacheKey, generation);
						}
					},
					() => dropGeneration(cacheKey, generation),
				);
			}

			// Clone on EVERY serve (not just cache hits): the first caller shares
			// the object with the cached promise, so an in-place body mutation by
			// node code would otherwise leak into every later hit.
			const response = cloneMockResponse(await awaitGeneration(generation, signal));
			// The caller gave up. A late answer must not show in the ledger. The cache drops the
			// generation when no caller waits for it any more.
			if (controller.signal.aborted && cacheKey) dropGeneration(cacheKey, generation);
			if (signal?.aborted) return buildCancelledResponse();
			if (!testChat) record(requestOptions, node.name, response);
			return response;
		} catch (error) {
			return buildPipelineErrorResponse(error, requestOptions, node.name, options?.redactSecrets);
		}
	};
}

/**
 * Responses served from a rejected-but-kept `submit_response` (soft fallback).
 * Membership marks them for cache eviction — identified by object identity,
 * so this must be checked against the ORIGINAL response resolved from the
 * cached promise, not the per-serve clones.
 */
const softFallbackResponses = new WeakSet<EvalMockHttpResponse>();

/**
 * Deep-copy the mutable parts of a mock response so no caller can poison the
 * cached original by mutating the body (nodes routinely reshape response data
 * in place) or headers.
 */
export function cloneMockResponse(response: EvalMockHttpResponse): EvalMockHttpResponse {
	const body = Buffer.isBuffer(response.body)
		? Buffer.from(response.body)
		: response.body !== null && typeof response.body === 'object'
			? structuredClone(response.body)
			: response.body;
	const headers: EvalMockHttpResponse['headers'] = {};
	for (const [name, value] of Object.entries(response.headers)) {
		headers[name] = Array.isArray(value) ? [...value] : value;
	}
	return { ...response, body, headers };
}

/**
 * Convert an unexpected mock-pipeline exception into the `_evalMockError`
 * sentinel. The stack is collapsed onto one line because the CI container-log
 * capture filters log output line-by-line — a multi-line stack would be
 * stripped down to just its first line.
 */
function buildPipelineErrorResponse(
	error: unknown,
	request: { url?: string; method?: string },
	nodeName: string,
	redact = false,
): EvalMockHttpResponse {
	const message = error instanceof Error ? error.message : String(error);
	const stack =
		error instanceof Error && error.stack ? error.stack.replace(/\s*\n\s*/g, ' <- ') : '(no stack)';
	Container.get(Logger).error(
		`[EvalMock] Mock pipeline error for "${nodeName}" (${request.method ?? 'GET'} ${extractEndpoint(request.url ?? '', redact)}): ${message} | stack: ${stack}`,
	);
	return {
		body: { _evalMockError: true, message: `Mock pipeline error: ${message}` },
		headers: { 'content-type': 'application/json' },
		statusCode: 200,
	};
}

/**
 * Stable identity for a mock request: node + method + URL + query + redacted
 * body, plus, for a read, the count of earlier writes to the same service.
 * Binary bodies are reduced to structural metadata first so Buffers
 * don't blow up the key. Returns undefined (no caching) when the body can't
 * be serialized.
 */
function buildMockCacheKey(
	request: MockRequest,
	nodeName: string,
	/** For reads: how many same-service writes came before, so a read after a write regenerates. */
	ledgerVersion?: number,
	/** For a chat: the node config, so an edited tool does not get an answer of its old config. */
	configKey = '',
): string | undefined {
	try {
		const bodyKey =
			request.body === undefined
				? ''
				: JSON.stringify(redactBinaryBody(request.body, getContentType(request.headers)));
		const qsKey = request.qs ? JSON.stringify(request.qs) : '';
		const ledgerKey = ledgerVersion === undefined ? '' : String(ledgerVersion);
		return [
			nodeName,
			request.method ?? 'GET',
			request.url,
			qsKey,
			bodyKey,
			ledgerKey,
			configKey,
		].join('\u0000');
	} catch {
		return undefined;
	}
}

/** True for the fallback body `generateMockResponse` returns when all attempts failed. */
export function isMockErrorSentinel(response: EvalMockHttpResponse): boolean {
	const body = response.body;
	return (
		typeof body === 'object' && body !== null && !Array.isArray(body) && '_evalMockError' in body
	);
}

// ---------------------------------------------------------------------------
// LLM mock generation
// ---------------------------------------------------------------------------

interface MockResponseContext {
	largestBinary?: FixtureSizeHint;
	scenarioHints?: string;
	globalContext?: string;
	nodeHint?: string;
	pinnedOutputs?: string;
	/** `formatWriteLedger` output for this request's service. */
	priorWrites?: string;
	nodeConfig: string;
	maxRetries: number;
	model?: MockModel;
	redactSecrets?: boolean;
	testChat?: MockHandlerOptions['testChat'];
	signal?: AbortSignal;
	now?: Date;
	timeZone?: string;
}

async function generateMockResponse(
	request: {
		url: string;
		method?: string;
		body?: unknown;
		qs?: Record<string, unknown>;
		headers?: Record<string, unknown>;
	},
	node: { name: string; type: string; parameters?: Record<string, unknown> },
	context: MockResponseContext,
): Promise<EvalMockHttpResponse> {
	// A request without a URL is un-mockable and never comes from a correctly
	// configured node. Declarative (routing) nodes emit one when the selected
	// resource/operation doesn't exist on the node type — routing then
	// contributes neither URL nor method (observed: @n8n/n8n-nodes-langchain.openAi
	// configured with audio/transcribe, which only the LangChain OpenAI node
	// supports). Answer with a descriptive 400 so the node fails with a real
	// API-shaped error the verifier can trace to the node's configuration.
	if (!request.url) {
		return buildMissingUrlResponse(node);
	}

	const serviceName = extractServiceName(request.url);
	const endpoint = extractEndpoint(request.url, context.redactSecrets);
	const requestHostname = extractHostname(request.url);

	const dateAnchors = buildDateAnchors(context.now ?? new Date(), context.timeZone);

	const sections: string[] = [
		'## Request',
		`Service: ${serviceName}`,
		`Node: "${node.name}" (${node.type})`,
		`${request.method ?? 'GET'} ${endpoint}`,
		'Generate the response for this EXACT endpoint and method.',
	];

	// Strip raw binary bytes (Buffers, FormData) BEFORE secret redaction so the
	// LLM prompt always sees a JSON-safe structure even for multipart uploads.
	const binarySafe = redactBinaryBody(request.body, getContentType(request.headers));
	if (request.body) {
		// A text body has no key names for `redactSecretKeys`, so read it as JSON or as a form first.
		const sanitized = redactSecretKeys(
			context.redactSecrets ? redactSecretBodyStrings(binarySafe) : binarySafe,
		);
		const serialized = truncateForLlm(JSON.stringify(sanitized));
		sections.push(`Body: ${serialized}`);
	}
	if (request.qs && Object.keys(request.qs).length > 0) {
		const sanitizedQs = redactSecretKeys(request.qs);
		sections.push(`Query: ${JSON.stringify(sanitizedQs)}`);
	}

	const isGraphQL =
		endpoint.includes('/graphql') ||
		(typeof request.body === 'object' && request.body !== null && 'query' in request.body);

	if (isGraphQL) {
		sections.push('', '## GraphQL format requirement');
		sections.push(
			'This is a GraphQL endpoint. ALL responses MUST use GraphQL response format:',
			'- Success: { "data": { ...fields matching the query... } }',
			'- Error: { "errors": [{ "message": "...", "extensions": { "code": "..." } }], "data": null }',
			'Never return flat REST-style error objects.',
		);
	}

	if (GENERIC_HTTP_CLIENT_NODE_TYPES.has(node.type) && isPlaceholderHost(requestHostname)) {
		sections.push('', '## Placeholder API', PLACEHOLDER_API_NOTE);
	} else {
		sections.push('', '## API documentation', API_DOCS_NOTE);
	}

	if (context.nodeConfig) {
		sections.push('', '## Node Configuration', context.nodeConfig);
	}

	if (context.globalContext || context.nodeHint || context.scenarioHints) {
		sections.push('', '## Context');
		if (context.globalContext) sections.push(`Data: ${context.globalContext}`);
		if (context.nodeHint) sections.push(`Hint: ${context.nodeHint}`);
		if (context.scenarioHints) {
			sections.push(`Scenario: ${context.scenarioHints}`);
			sections.push(
				isGraphQL
					? '(For error scenarios, use GraphQL error format with "data": null. Don\'t use "type": "error" wrapper.)'
					: '(Use "error" type with appropriate statusCode for error scenarios.)',
			);
		}
	}

	if (context.pinnedOutputs) {
		sections.push('', '## Pinned node outputs (authoritative)');
		sections.push(
			'These nodes already have fixed outputs in this execution. Your response MUST stay consistent with them — reuse the same entities, IDs, statuses, and timestamps wherever the scenario implies they refer to the same data (e.g. "stored record matches current status").',
		);
		sections.push(context.pinnedOutputs);
	}

	if (context.priorWrites) {
		sections.push('', '## Earlier writes in this execution');
		sections.push(
			'The service accepted these requests earlier in this run, in this order. When THIS request reads data they changed, return that data as it is after them: appended rows are present with the values written, updated cells carry the new values, deleted records are gone. Do not invent other values for those records.',
		);
		if (context.testChat) {
			sections.push(
				'"reply" is a short copy of the answer that the service gave. Its IDs, times and links belong to that object from then on. Use them character by character when THIS request reads, changes or deletes the object, and never give the object another ID or creation time.',
			);
		}
		sections.push(context.priorWrites);
	}

	if (context.testChat) {
		const rules = identifierRules(findPlaceholderIds({ ...request, body: binarySafe }));
		sections.push('', '## Identifiers of this request', rules);
	}

	// Anchors go last — the model's API knowledge carries training-era dates, so these
	// need to be the freshest context before generation.
	sections.push('', '## Date anchors', dateAnchors);

	// The last guard. It catches a secret that has no key name, such as a token inside a value.
	const joined = sections.join('\n');
	const userPrompt = context.redactSecrets ? redactSecretValuePatterns(joined) : joined;

	const safeUrl = extractEndpoint(request.url, context.redactSecrets);
	let lastError = '';
	let attempts = 0;

	const requestPath = extractEndpointPath(request.url);
	const requestMethod = request.method ?? 'GET';
	const dateConstraints = extractDateFilterConstraints(request.body, request.qs, context.now);

	for (let attempt = 0; attempt <= context.maxRetries; attempt++) {
		if (context.signal?.aborted) return buildCancelledResponse();
		try {
			const { spec, softOnly } = await callLlm(
				userPrompt,
				{
					serviceName,
					method: requestMethod,
					pathname: requestPath,
					hostname: requestHostname,
				},
				attempt === 0 ? LLM_CALL_TIMEOUT_MS : LLM_CALL_RETRY_TIMEOUT_MS,
				dateConstraints,
				context.model,
				context.signal,
			);
			applyEndpointNormalizers(request, spec);
			applyProviderShapeNormalizers(
				{ method: requestMethod, pathname: requestPath, hostname: requestHostname },
				spec,
			);
			const response = materializeSpec(spec, context.largestBinary);
			// Mark soft-fallback responses so the handler's cache evicts them.
			if (softOnly) softFallbackResponses.add(response);
			return response;
		} catch (error) {
			lastError = modelErrorText(error, context.model);
			attempts = attempt + 1;
			// A key that the provider refused stays refused, and each request can cost the user.
			if (context.model && !isRetryableEvalError(error)) break;
			if (attempt < context.maxRetries) {
				Container.get(Logger).warn(
					`[EvalMock] Mock generation failed for ${request.method ?? 'GET'} ${safeUrl}, retrying (${attempt + 1}/${context.maxRetries}): ${lastError}`,
				);
			}
		}
	}

	Container.get(Logger).error(
		`[EvalMock] Mock generation failed for ${request.method ?? 'GET'} ${safeUrl} after ${attempts} attempts: ${lastError}`,
	);
	return {
		body: { _evalMockError: true, message: `Mock generation failed: ${lastError}` },
		headers: { 'content-type': 'application/json' },
		statusCode: 200,
	};
}

/** Descriptive 400 for requests whose URL is missing — see the guard in `generateMockResponse`. */
function buildMissingUrlResponse(node: {
	name: string;
	type: string;
	parameters?: Record<string, unknown>;
}): EvalMockHttpResponse {
	const params = node.parameters ?? {};
	const resource = typeof params.resource === 'string' ? params.resource : undefined;
	const operation = typeof params.operation === 'string' ? params.operation : undefined;
	const configured =
		resource || operation
			? ` (configured resource/operation: "${resource ?? '?'}" / "${operation ?? '?'}")`
			: '';

	Container.get(Logger).warn(
		`[EvalMock] Request from "${node.name}" (${node.type}) has no URL${configured} — returning 400 instead of mocking`,
	);

	return {
		body: {
			error: {
				message: `Invalid request: the node sent an HTTP request without a URL${configured}. This means the node's routing produced an empty request — typically the selected resource/operation does not exist on node type "${node.type}". Fix the node configuration or use a node type that supports this operation.`,
			},
		},
		headers: { 'content-type': 'application/json' },
		statusCode: 400,
	};
}

// ---------------------------------------------------------------------------
// Request date-filter validation
// ---------------------------------------------------------------------------

/** A date bound extracted from a request's filter parameters. */
interface DateFilterConstraint {
	/** The request key the bound came from (e.g. "gte", "since"). */
	label: string;
	/** Epoch ms lower bound (records must not be older). */
	min?: number;
	/** Epoch ms upper bound (records must not be newer). */
	max?: number;
}

const MIN_DATE_KEY =
	/^(gte|gt|since|after|created_?after|updated_?after|from|start_?(date|time))$/i;
const MAX_DATE_KEY = /^(lte|lt|before|until|to|end_?(date|time))$/i;

/** Give day-level slack on both sides so timezone/boundary jitter never triggers a rejection. */
const DATE_FILTER_TOLERANCE_MS = 24 * 3600 * 1000;

/** Parse an ISO-looking date string into epoch ms if it lands in a plausible filter window. */
function parseFilterDate(value: unknown, now: number): number | undefined {
	if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return undefined;
	const ts = Date.parse(value);
	if (Number.isNaN(ts)) return undefined;
	// Filters far outside the present are not test windows — ignore them.
	const twoYearsMs = 2 * 365 * 24 * 3600 * 1000;
	if (Math.abs(ts - now) > twoYearsMs) return undefined;
	return ts;
}

/**
 * Collect date bounds from the request body and query — REST params
 * (`?since=...`) and GraphQL filter variables (`variables: { since: ... }`,
 * `filter: { createdAt: { gte: ... } }`) alike.
 */
export function extractDateFilterConstraints(
	body: unknown,
	qs?: Record<string, unknown>,
	/** The present the windows are near. Omitted: the real clock. */
	now: Date = new Date(),
): DateFilterConstraint[] {
	const constraints: DateFilterConstraint[] = [];
	const present = now.getTime();

	const visit = (value: unknown, depth: number): void => {
		if (depth > 6 || value === null || typeof value !== 'object') return;
		if (Buffer.isBuffer(value)) return;
		if (Array.isArray(value)) {
			for (const entry of value) visit(entry, depth + 1);
			return;
		}
		for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
			if (MIN_DATE_KEY.test(key)) {
				const ts = parseFilterDate(child, present);
				if (ts !== undefined) constraints.push({ label: key, min: ts });
			} else if (MAX_DATE_KEY.test(key)) {
				const ts = parseFilterDate(child, present);
				if (ts !== undefined) constraints.push({ label: key, max: ts });
			}
			visit(child, depth + 1);
		}
	};

	visit(body, 0);
	visit(qs, 0);
	return constraints;
}

/**
 * `"key": "<ISO date>"` pairs in the response body that fall outside every
 * requested bound (with a ±1 day tolerance). Uses the LOOSEST bounds when the
 * request carries several, so a value is only flagged when no reading of the
 * request could admit it. Exported for reuse; the submit_response tool uses
 * this for a one-shot soft rejection.
 */
export function findDateFilterViolations(
	body: unknown,
	constraints: DateFilterConstraint[],
): string[] {
	if (constraints.length === 0 || body === undefined || body === null) return [];

	let serialized: string;
	try {
		serialized = JSON.stringify(body);
	} catch {
		return [];
	}

	const mins = constraints.filter((c) => c.min !== undefined).map((c) => c.min!);
	const maxes = constraints.filter((c) => c.max !== undefined).map((c) => c.max!);
	const loosestMin = mins.length > 0 ? Math.min(...mins) - DATE_FILTER_TOLERANCE_MS : undefined;
	const loosestMax = maxes.length > 0 ? Math.max(...maxes) + DATE_FILTER_TOLERANCE_MS : undefined;

	const violations: string[] = [];
	const seen = new Set<string>();
	const pattern = /"([A-Za-z0-9_]+)":"(\d{4}-\d{2}-\d{2}[^"]*)"/g;
	let match: RegExpExecArray | null;
	while ((match = pattern.exec(serialized)) !== null && violations.length < 3) {
		const [, key, rawDate] = match;
		const ts = Date.parse(rawDate);
		if (Number.isNaN(ts)) continue;
		const tooOld = loosestMin !== undefined && ts < loosestMin;
		const tooNew = loosestMax !== undefined && ts > loosestMax;
		if (!tooOld && !tooNew) continue;
		const entry = `${key}=${rawDate}`;
		if (seen.has(entry)) continue;
		seen.add(entry);
		violations.push(entry);
	}

	return violations;
}

/** Human-readable summary of the request's date bounds for the rejection message. */
function describeDateConstraints(constraints: DateFilterConstraint[]): string {
	return constraints
		.map((c) => {
			const bound = c.min ?? c.max!;
			const side = c.min !== undefined ? '>=' : '<=';
			return `${c.label} ${side} ${new Date(bound).toISOString().slice(0, 10)}`;
		})
		.join(', ');
}

// Body is constrained to object/array/null so the model can't smuggle malformed
// JSON inside a wrapped string; raw text documents go through textBody instead.
const submitResponseSchema = z.object({
	type: z
		.enum(['json', 'text', 'binary', 'error'])
		.describe(
			'"json" for JSON responses; "text" for non-JSON text documents (XML/SOAP, CSV, HTML, plain text); "binary" for file downloads; "error" for non-2xx responses.',
		),
	body: z
		.union([z.record(z.unknown()), z.array(z.unknown()), z.null()])
		.optional()
		.describe(
			'The decoded JSON response body. Must be an object — the API\'s real response envelope (most list endpoints wrap items in e.g. `data` / `results` / `items`); use a bare array only if the real API returns a top-level array or the Placeholder API section says so; or null for empty 204-style responses. Required for type="json" and for JSON-style type="error". Omit for type="text" and type="binary".',
		),
	textBody: z
		.string()
		.optional()
		.describe(
			'The raw text document exactly as the service would send it (e.g. "<?xml version=\\"1.0\\"?>..."). Required for type="text"; allowed with type="error" when the service returns a text/XML error document; with type="binary" and a PDF, the document\'s text as plain text. Omit otherwise.',
		),
	statusCode: z
		.number()
		.int()
		.optional()
		.describe('HTTP status code. Required for type="error". Omit for json/text/binary.'),
	contentType: z
		.string()
		.optional()
		.describe(
			'MIME type. Required for type="binary". For type="text", the document MIME (e.g. "text/xml", "text/csv"; defaults to "text/plain"). Omit for json.',
		),
	filename: z.string().optional().describe('Filename for type="binary". Omit otherwise.'),
	sizeHint: z
		.enum(['small', 'medium', 'large'])
		.optional()
		.describe(
			'Optional padding hint for type="binary". "small" (default) is the minimum valid fixture; "medium" pads to ~64KB; "large" pads to ~1MB. Use only when the scenario hints mention file size constraints.',
		),
});

/** True when a string parses as a JSON object or array (a JSON document mislabelled as text). */
function looksLikeJsonDocument(text: string): boolean {
	const trimmed = text.trim();
	if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false;
	try {
		const parsed: unknown = JSON.parse(trimmed);
		return typeof parsed === 'object' && parsed !== null;
	} catch {
		return false;
	}
}

interface SubmitCapture {
	spec?: MockResponseSpec;
	lastRejection?: string;
	/** Set when `spec` came from a rejected submission kept as a fallback. */
	softOnly?: boolean;
	/** Set after the one-shot date-filter rejection — a resubmission is then accepted as-is. */
	dateFilterWarned?: boolean;
	/** Set after the one-shot provider-shape rejection — a resubmission is then accepted as-is. */
	shapeWarned?: boolean;
}

function createSubmitResponseTool(
	capture: SubmitCapture,
	requestInfo: ProviderRequestInfo,
	dateConstraints: DateFilterConstraint[] = [],
	keepFirst = false,
) {
	return new Tool('submit_response')
		.description(
			'Submit your final mock HTTP response. Submit one response; if the result starts with "Invalid:", fix the input and call submit_response again.',
		)
		.input(submitResponseSchema)
		.handler(async (input: MockResponseSpec) => {
			// Cross-field checks live here, not zod refinements (those break SDK schema generation).
			const reject = (message: string) => {
				capture.lastRejection = message;
				return message;
			};
			// A model can submit twice in one turn, and the second reply is often empty.
			if (keepFirst && capture.spec && !capture.softOnly) return 'Response submitted.';
			if (input.type === 'text') {
				if (typeof input.textBody !== 'string') {
					return reject(
						'Invalid: type="text" requires textBody (the raw text document as a string). Call submit_response again with textBody set.',
					);
				}
				if (input.statusCode !== undefined) {
					return reject(
						'Invalid: type="text" is always a 200 response. For a non-2xx text/XML response, resubmit with type="error", the document in textBody, and the statusCode.',
					);
				}
				if (
					input.contentType?.toLowerCase().includes('json') ||
					looksLikeJsonDocument(input.textBody)
				) {
					return reject(
						'Invalid: this looks like a JSON response. Resubmit with type="json" and the decoded JSON in body — type="text" is only for non-JSON documents.',
					);
				}
			}
			if (input.type === 'json' && typeof input.textBody === 'string') {
				// Soft-capture: the json body may be valid on its own — a resubmission overwrites it.
				capture.spec = input;
				capture.softOnly = true;
				return reject(
					'Invalid: textBody is not allowed with type="json". If the endpoint returns a non-JSON text document, resubmit with type="text"; otherwise resubmit with the JSON in body.',
				);
			}
			if (
				input.type === 'error' &&
				typeof input.textBody === 'string' &&
				input.body !== undefined
			) {
				return reject(
					'Invalid: type="error" takes either body (JSON error) or textBody (text/XML error document), not both. Resubmit with exactly one.',
				);
			}
			// One-shot deterministic provider-shape check: some nodes read one exact
			// path off the response and CRASH when it's missing (e.g. OpenAI images
			// `data[].b64_json`, Gemini `candidates[].content.parts`). Nudge the model
			// to produce full-fidelity data before the normalizer's minimal-envelope
			// fallback kicks in; keep the submission as a soft fallback so a
			// never-resubmitting agent can't dead-lock the generation.
			if (input.type === 'json' && !capture.shapeWarned) {
				const violation = findProviderShapeViolation(requestInfo, input.body);
				if (violation) {
					capture.shapeWarned = true;
					capture.spec = input;
					capture.softOnly = true;
					return reject(violation);
				}
			}
			// One-shot deterministic check: prompt rules alone don't reliably stop
			// mocks from returning records outside the request's date window (the
			// single most recurring mock defect in CI). Soft-reject with the exact
			// violations; a resubmission is accepted either way so a nested,
			// legitimately-old date (e.g. a creator's registration date) can never
			// dead-lock the generation.
			if (input.type === 'json' && !capture.dateFilterWarned && dateConstraints.length > 0) {
				const violations = findDateFilterViolations(input.body, dateConstraints);
				if (violations.length > 0) {
					capture.dateFilterWarned = true;
					// Keep as soft fallback in case the agent never resubmits.
					capture.spec = input;
					capture.softOnly = true;
					return reject(
						`Invalid: the request filters by date (${describeDateConstraints(dateConstraints)}), but the response contains date values outside that window: ${violations.join(', ')}. REMOVE every record outside the requested window — the real API filters them out server-side. Do NOT change a record's dates to pull it inside the window: stored records keep the dates the scenario assigns them (a record's age is often exactly what the test checks). Only if a flagged value belongs to a nested unrelated entity (e.g. a creator's registration date — not one of the filtered records) resubmit the same response unchanged to confirm it.`,
					);
				}
			}
			capture.spec = input;
			capture.softOnly = false;
			return 'Response submitted.';
		})
		.build();
}

function createQuirksLookupTool(
	serviceName: string,
	method: string,
	pathname: string,
	hostname?: string,
) {
	return new Tool('get_endpoint_quirks')
		.description(
			'Returns guidance about known mocking quirks for the current request. Always call before submit_response.',
		)
		.input(z.object({}))
		.handler(async () => {
			const guidance = findMockQuirks(serviceName, method, pathname, hostname);
			if (guidance.length === 0) {
				return 'No specific quirks for this endpoint. Follow the real API and the system rules.';
			}
			return guidance.join('\n\n');
		})
		.build();
}

async function callLlm(
	userPrompt: string,
	requestInfo: { serviceName: string; method: string; pathname: string; hostname?: string },
	timeoutMs: number,
	dateConstraints: DateFilterConstraint[] = [],
	model?: MockModel,
	signal?: AbortSignal,
): Promise<{ spec: MockResponseSpec; softOnly: boolean }> {
	const capture: SubmitCapture = {};

	// Cached prefix = tools + instructions; keep MOCK_SYSTEM_PROMPT static, per-request data in the user prompt.
	const agent = createEvalAgent('eval-mock-responder', {
		instructions: MOCK_SYSTEM_PROMPT,
		cache: true,
		...(model && {
			...(await hostModelOptions(model)),
			// Nobody reads what the model writes after an accepted reply. Evals keep that last call.
			isDone: () => capture.spec !== undefined && capture.softOnly === false,
		}),
	})
		.tool(
			createQuirksLookupTool(
				requestInfo.serviceName,
				requestInfo.method,
				requestInfo.pathname,
				requestInfo.hostname,
			),
		)
		.tool(
			createSubmitResponseTool(
				capture,
				{
					method: requestInfo.method,
					pathname: requestInfo.pathname,
					hostname: requestInfo.hostname,
				},
				dateConstraints,
				model !== undefined,
			),
		);

	// The attempt timeout and the signal of the caller both stop the model call.
	const timeout = AbortSignal.timeout(timeoutMs);
	const result = await agent.generate(userPrompt, {
		abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout,
	});

	if (!capture.spec) {
		const text = extractText(result);
		const edge = ERROR_PREVIEW_MAX / 2;
		const preview =
			text.length > ERROR_PREVIEW_MAX ? `${text.slice(0, edge)}…${text.slice(-edge)}` : text;
		const errDetail = result.error
			? result.error instanceof Error
				? result.error.message
				: JSON.stringify(result.error).slice(0, ERROR_DETAIL_MAX)
			: '';
		const errPart = errDetail ? ` error=${errDetail}` : '';
		const what = capture.lastRejection
			? `Agent's submit_response was rejected and not resubmitted (${capture.lastRejection})`
			: 'Agent did not call submit_response';
		throw new MockModelError(
			`no usable submit_response call (finishReason=${result.finishReason ?? 'unknown'})`,
			`${what}. finishReason=${result.finishReason ?? 'unknown'}${errPart} text="${preview.replace(/\s+/g, ' ').trim()}"`,
		);
	}

	if (capture.softOnly) {
		Container.get(Logger).warn(
			`[EvalMock] Serving soft-captured json body — submit_response was rejected (${capture.lastRejection ?? 'unknown reason'}) and never resubmitted`,
		);
	}

	return { spec: capture.spec, softOnly: capture.softOnly === true };
}

// ---------------------------------------------------------------------------
// Endpoint-specific spec normalization
// ---------------------------------------------------------------------------

/**
 * Deterministic spec fix-ups for endpoints where the LLM reliably gets the
 * transport encoding wrong. Kept minimal — response shape is the LLM's job;
 * only mechanical encodings that models can't produce reliably belong here.
 */
function applyEndpointNormalizers(
	request: { url: string; qs?: Record<string, unknown>; method?: string },
	spec: MockResponseSpec,
): void {
	normalizeGmailRawMessage(request, spec);
	normalizeDriveResumableInit(request, spec);
	normalizeGoogleLastPage(request, spec);
	normalizeS3BucketLocation(request, spec);
}

// Virtual-hosted (`<bucket>.s3.<region>`) and path-style (`s3.<region>`, for bucket names with a dot).
const S3_HOST = /(?:^|\.)s3[.-]/;

/**
 * The S3 node looks up the bucket region with `GET /?location=` before it lists the
 * bucket, and reads `LocationConstraint._`. The two requests differ only in that query,
 * so the model often answers the lookup with the listing and the node crashes.
 */
function normalizeS3BucketLocation(
	request: { url: string; qs?: Record<string, unknown>; method?: string },
	spec: MockResponseSpec,
): void {
	// Keep errors the scenario asks for, such as NoSuchBucket or AccessDenied.
	if (spec.type === 'error') return;
	if ((request.method ?? 'GET').toUpperCase() !== 'GET') return;
	let url: URL;
	try {
		url = new URL(request.url);
	} catch {
		return;
	}
	if (!url.hostname.endsWith('.amazonaws.com') || !S3_HOST.test(url.hostname)) return;
	const hasLocation =
		(request.qs !== undefined && Object.hasOwn(request.qs, 'location')) ||
		url.searchParams.has('location');
	if (!hasLocation) return;

	// Also reads dual-stack, FIPS and dash-region hosts that a custom S3 endpoint can use.
	const region = parseAwsUrl(url).region ?? 'us-east-1';
	spec.type = 'text';
	spec.contentType = 'application/xml';
	spec.textBody = `<?xml version="1.0" encoding="UTF-8"?>\n<LocationConstraint xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${region}</LocationConstraint>`;
}

/**
 * Google leaves `nextPageToken` out of the last page and never sends it as null. The Google
 * nodes stop paging only when the field is missing or empty, so a null from the model makes
 * them ask for the same page forever.
 */
function normalizeGoogleLastPage(request: { url: string }, spec: MockResponseSpec): void {
	const host = extractHostname(request.url);
	if (host !== 'googleapis.com' && !host?.endsWith('.googleapis.com')) return;
	if (isRecord(spec.body) && spec.body.nextPageToken === null) delete spec.body.nextPageToken;
}

/**
 * Google Drive resumable uploads read the session URI from the initiation
 * response's `location` HEADER (the body is empty) — the model can only author
 * bodies, so the node ends up PUTting to `undefined`. Serve the canonical
 * empty-body + Location response deterministically; the follow-up PUT to the
 * minted session URI is mocked as a normal turn (file resource JSON).
 */
function normalizeDriveResumableInit(
	request: { url: string; qs?: Record<string, unknown>; method?: string },
	spec: MockResponseSpec,
): void {
	const url = request.url;
	if (!/\/upload\/drive\/v[23]\/files/i.test(url)) return;
	// The chunk upload itself PUTs to the minted session URI — leave it alone.
	if ((request.method ?? 'GET').toUpperCase() === 'PUT') return;
	if (url.includes('upload_id=')) return;
	const uploadType = request.qs?.uploadType ?? extractQueryParam(url, 'uploadType');
	if (uploadType !== 'resumable') return;

	spec.type = 'json';
	spec.body = {};
	spec.statusCode = 200;
	spec.headers = {
		...spec.headers,
		location: `${url}${url.includes('?') ? '&' : '?'}upload_id=eval-resumable-upload`,
	};
}

function extractQueryParam(url: string, name: string): string | undefined {
	try {
		return new URL(url).searchParams.get(name) ?? undefined;
	} catch {
		return undefined;
	}
}

/**
 * Gmail `messages.get?format=raw` responses carry the RFC822 source
 * base64-encoded in `raw` — the n8n Gmail node does `Buffer.from(raw,
 * 'base64')` unconditionally. The endpoint quirk instructs the model to write
 * `raw` as plain RFC822 text (models produce valid base64 unreliably); the
 * encoding happens here. Already-encoded values don't match the RFC822 shape
 * and pass through untouched.
 */
function normalizeGmailRawMessage(
	request: { url: string; qs?: Record<string, unknown> },
	spec: MockResponseSpec,
): void {
	if (spec.type !== 'json') return;
	if (typeof spec.body !== 'object' || spec.body === null || Array.isArray(spec.body)) return;
	if (!/\/gmail\/v1\/users\/[^/]+\/messages\//.test(extractEndpointPath(request.url))) return;

	const body = spec.body as Record<string, unknown>;
	if (typeof body.raw !== 'string' || body.raw.length === 0) return;
	if (!looksLikeRfc822(body.raw)) return;

	body.raw = Buffer.from(substituteBinaryMimeParts(body.raw), 'utf8').toString('base64url');
}

/** Binary attachment MIME types the harness substitutes real bytes for. */
const BINARY_PART_RE =
	/(content-type:\s*(application\/pdf|image\/(?:png|jpeg|jpg|gif|webp))[^]*?\r?\n\r?\n)([^]*?)(?=\r?\n--|$)/gi;

const BASE64_BODY_RE = /^[A-Za-z0-9+/=\s]+$/;

/**
 * Replace binary attachment part bodies inside an RFC822 source with real
 * encoded bytes. The model authors the MIME structure and the document's
 * CONTENT but cannot author valid binary: a PDF part's body (plaintext per the
 * quirk guidance, or a garbage base64 stub) becomes a real PDF carrying that
 * text; image parts get the standard decodable fixture. Downstream parsers
 * (Extract PDF Text via pdfjs and Edit Image) then run on
 * structurally valid bytes instead of crashing.
 */
export function substituteBinaryMimeParts(rfc822: string): string {
	return rfc822.replace(
		BINARY_PART_RE,
		(_match, headerBlock: string, mime: string, partBody: string) => {
			const lowerMime = mime.toLowerCase();
			const bytes =
				lowerMime === 'application/pdf'
					? buildPdfWithText(recoverIntendedText(partBody))
					: synthesizeBinaryFixture(lowerMime, `attachment.${lowerMime.split('/')[1]}`);

			// Chunk to 76 columns per MIME convention; ensure the part headers
			// declare base64 so the mail parser decodes what we wrote.
			const encoded = bytes.toString('base64').replace(/(.{76})/g, '$1\n');
			const header = /content-transfer-encoding:/i.test(headerBlock)
				? headerBlock.replace(
						/content-transfer-encoding:[^\r\n]*/i,
						'Content-Transfer-Encoding: base64',
					)
				: headerBlock.replace(/(\r?\n\r?\n)$/, '\nContent-Transfer-Encoding: base64$1');
			return `${header}${encoded}`;
		},
	);
}

/**
 * Best-effort recovery of the text a PDF part was meant to carry: plaintext
 * bodies (the quirk-guided path) pass through; base64 stubs are decoded and
 * kept only when they decode to printable text rather than binary garbage.
 */
function recoverIntendedText(partBody: string): string {
	const trimmed = partBody.trim();
	if (trimmed.length === 0) return 'Mock PDF document';
	const looksBase64 = BASE64_BODY_RE.test(trimmed) && !/\s[a-z]+\s/i.test(trimmed);
	if (!looksBase64) return trimmed;
	const decoded = Buffer.from(trimmed, 'base64').toString('utf8');
	// Printable ASCII (plus whitespace) and not itself a PDF stub → treat as the intended text.
	if (decoded.length > 0 && !decoded.startsWith('%PDF') && /^[\x20-\x7e\s]+$/.test(decoded)) {
		return decoded;
	}
	return 'Mock PDF document';
}

/**
 * Header line (`Name: value`) plus a blank-line separator — the RFC822 shape.
 * Base64 text can't match: its alphabet has no `: ` sequence or blank lines.
 */
function looksLikeRfc822(text: string): boolean {
	return /^[A-Za-z][A-Za-z0-9-]*:\s/m.test(text) && /\r?\n\r?\n/.test(text);
}

// ---------------------------------------------------------------------------
// Spec materialization
// ---------------------------------------------------------------------------

const BINARY_SIZES: FixtureSizeHint[] = ['small', 'medium', 'large'];

/** The size hint of a binary answer, not above `largest`. */
function binarySize(
	hint: FixtureSizeHint | undefined,
	largest: FixtureSizeHint | undefined,
): FixtureSizeHint | undefined {
	if (!hint || !largest) return hint;
	return BINARY_SIZES.indexOf(hint) > BINARY_SIZES.indexOf(largest) ? largest : hint;
}

function materializeSpec(
	spec: MockResponseSpec,
	largestBinary?: FixtureSizeHint,
): EvalMockHttpResponse {
	switch (spec.type) {
		case 'json':
			// Distinguish "body omitted" (apply default) from "body: null" (intentional
			// empty payload for 204/202 endpoints, which the schema explicitly allows).
			return {
				body: spec.body === undefined ? { ok: true } : spec.body,
				headers: { 'content-type': 'application/json', ...spec.headers },
				statusCode: 200,
			};

		case 'text':
			// Raw string body — nodes run their real text/XML/CSV parsing on it.
			return {
				body: spec.textBody ?? '',
				headers: { 'content-type': spec.contentType || 'text/plain' },
				statusCode: 200,
			};

		case 'binary': {
			const filename = spec.filename ?? 'mock-file.dat';
			const contentType = spec.contentType ?? 'application/octet-stream';
			const body = synthesizeBinaryFixture(contentType, filename, {
				sizeHint: binarySize(spec.sizeHint, largestBinary),
				text: spec.textBody,
			});
			return {
				body,
				headers: {
					'content-type': contentType,
					'content-disposition': `attachment; filename="${filename}"`,
					'content-length': String(body.length),
				},
				statusCode: 200,
			};
		}

		case 'error': {
			const isTextError = typeof spec.textBody === 'string';
			return {
				body: isTextError ? spec.textBody : (spec.body ?? { error: 'Mock error' }),
				headers: {
					'content-type': isTextError ? spec.contentType || 'text/plain' : 'application/json',
				},
				statusCode: spec.statusCode ?? 500,
			};
		}

		default:
			return {
				body: spec.body ?? { ok: true },
				headers: { 'content-type': 'application/json' },
				statusCode: 200,
			};
	}
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getContentType(headers: Record<string, unknown> | undefined): string | undefined {
	if (!headers) return undefined;
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() !== 'content-type') continue;
		if (typeof value === 'string') return value;
		if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
		return undefined;
	}
	return undefined;
}

function extractServiceName(url: string): string {
	try {
		const hostname = new URL(url).hostname;
		// "api.slack.com" → "Slack", "www.googleapis.com" → "Google APIs"
		const parts = hostname
			.replace(/^api\./, '')
			.replace(/^www\./, '')
			.split('.');
		return parts[0].charAt(0).toUpperCase() + parts[0].slice(1);
	} catch {
		return 'Unknown';
	}
}

/** The path and query of a URL. With `redact`, a token-like segment and a secret parameter are hidden. */
function extractEndpoint(url: string, redact = false): string {
	let endpoint = url;
	try {
		const parsed = new URL(url);
		endpoint = parsed.pathname + (parsed.search ? parsed.search : '');
	} catch {
		// Keep the text as it is.
	}
	return redact ? redactEndpoint(endpoint) : endpoint;
}

function extractEndpointPath(url: string): string {
	try {
		return new URL(url).pathname;
	} catch {
		return url;
	}
}

function extractHostname(url: string): string | undefined {
	try {
		return new URL(url).hostname;
	} catch {
		return undefined;
	}
}
