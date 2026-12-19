import {
	LangSmithTelemetry,
	Telemetry,
	isAbortError,
	raceWithAbort,
	type AttributeValue,
	type BuiltTelemetry,
	type BuiltTool,
	type InterruptibleToolContext,
	type ScopedMemoryTaskEvent,
	type ToolContext,
	type ToolSuspendOptions,
} from '@n8n/agents';
import type { InstanceAiApprovalMode } from '@n8n/api-types';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { isRecord } from '@n8n/utils/is-record';
import {
	ROOT_CONTEXT,
	SpanStatusCode,
	context as otelContext,
	trace as otelTrace,
} from '@opentelemetry/api';
import type { Context as OtelContext, Span as OtelApiSpan } from '@opentelemetry/api';
import { Client } from 'langsmith';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, parse } from 'node:path';

import { createToolRegistry } from '../tool-registry';
import type {
	InstanceAiToolTraceOptions,
	InstanceAiTelemetryOptions,
	InstanceAiTraceContext,
	InstanceAiTraceRun,
	InstanceAiTraceRunFinishOptions,
	InstanceAiTraceRunInit,
	InstanceAiToolRegistry,
	ServiceProxyConfig,
} from '../types';
import {
	formatAgentRoleLabel,
	formatInternalOperationLabel,
	formatResumeReasonLabel,
	formatTelemetryFunctionId,
	formatTraceLabel,
} from './trace-labels';
import {
	GEN_AI_COMPLETION,
	GEN_AI_PROMPT,
	mergeTraceInputs,
	rawTracePayload,
	redactLangSmithTelemetrySpan,
	sanitizeTracePayload,
	type SanitizeTracePayloadOptions,
	sanitizeTraceValue,
	scrubTelemetryText,
	serializeModelIdForTrace,
	toTelemetryAttributeValue,
	toTelemetryMetadata,
} from './trace-payloads';
import type { IdRemapper, TraceIndex, TraceWriter } from './trace-replay';
import { PURE_REPLAY_TOOLS } from './trace-replay';

export {
	buildAgentTraceInputs,
	redactLangSmithTelemetrySpan,
	serializeModelIdForTrace,
} from './trace-payloads';

const DEFAULT_PROJECT_NAME = 'instance-ai';
const DEFAULT_TAGS = ['instance-ai'];
const productTraceStorage = new AsyncLocalStorage<{
	runtime: ProductOtelTraceRuntime;
	currentRun: InstanceAiTraceRun;
}>();

// Per-request proxy auth headers, isolated via AsyncLocalStorage.
// The proxy Client is cached per deployment URL; each concurrent request
// wraps its agent execution in proxyHeaderStore.run(headers, fn) so
// the shared Client's custom fetch reads the correct per-request
// Authorization header without any shared mutable state.
const proxyHeaderStore = new AsyncLocalStorage<Record<string, string>>();

const otelTraceRuntimes = new Map<string, ProductOtelTraceRuntime>();
const hostRequire = createRequire(__filename);

/** Every live {@link ProductTelemetryLifetime}, until its provider has shut down. Drained on process shutdown. */
const activeProductTelemetryLifetimes = new Set<ProductTelemetryLifetime>();

/**
 * Reference-counts how many holders (the root trace, plus any in-flight
 * observational-memory task) still need one trace's dedicated LangSmith
 * provider alive. The root trace holds the initial reference; a queued
 * observer/reflector task (see `InstanceAiTraceContext.onMemoryTaskEvent`)
 * retains its own reference before its async body starts, so the provider
 * can't shut down mid-flight even though the root trace usually finalizes
 * first. The provider force-flushes then shuts down exactly once, when the
 * last reference releases.
 */
class ProductTelemetryLifetime {
	private refCount = 1;
	private shutdownPromise: Promise<void> | undefined;

	constructor(private readonly telemetry: BuiltTelemetry) {
		activeProductTelemetryLifetimes.add(this);
	}

	/**
	 * Add a holder and return its release function. The release function is
	 * idempotent — calling it more than once only decrements the refcount once.
	 */
	retain(): () => Promise<void> {
		this.refCount++;
		let released = false;
		return async () => {
			if (released) return;
			released = true;
			await this.decrementAndMaybeShutdown();
		};
	}

	/** Release the trace's own root holder. Callers are responsible for their own idempotence (the root release is already guarded by `ProductOtelTraceRuntime.shutdown`). */
	async release(): Promise<void> {
		await this.decrementAndMaybeShutdown();
	}

	/** Force shutdown now regardless of outstanding holders. Intended for tests and process shutdown. */
	async shutdownNow(): Promise<void> {
		await this.shutdown();
	}

	private async decrementAndMaybeShutdown(): Promise<void> {
		this.refCount = Math.max(0, this.refCount - 1);
		if (this.refCount > 0) return;
		await this.shutdown();
	}

	private async shutdown(): Promise<void> {
		this.shutdownPromise ??= (async () => {
			try {
				await Telemetry.shutdown(this.telemetry);
			} catch {
				// Telemetry teardown is best-effort.
			}
			activeProductTelemetryLifetimes.delete(this);
		})();
		await this.shutdownPromise;
	}
}

/** Shut down every live trace's product telemetry provider. Intended for tests and process shutdown. */
export async function shutdownProductTelemetryProviders(): Promise<void> {
	const lifetimes = [...activeProductTelemetryLifetimes];
	await Promise.all(lifetimes.map(async (lifetime) => await lifetime.shutdownNow()));
}

/**
 * Fetch wrapper for LangSmith clients:
 * - Forces gzip encoding to avoid brotli decompressors (8.6 MB native memory each).
 * - Treats 409 Conflict as success — LangSmith returns 409 "payloads already received"
 *   when a patchRun retry arrives after the first attempt already landed. The data is
 *   persisted; the SDK's internal catch(console.error) is just noise.
 */
const gzipFetch: typeof globalThis.fetch = async (input, init) => {
	const headers = new Headers(init?.headers);
	if (!headers.has('Accept-Encoding')) {
		headers.set('Accept-Encoding', 'gzip, deflate');
	}
	const response = await globalThis.fetch(input, { ...init, headers });
	if (response.status === 409) {
		return new Response(null, { status: 200, statusText: 'OK (409 suppressed)' });
	}
	return response;
};

let cachedProxyClient: { client: Client; apiUrl: string } | null = null;
let cachedDirectClient: Client | null = null;

const OTEL_TRACE_VERSION = 'otel-v2';
const LANGSMITH_TRACEABLE = 'langsmith.traceable';
const LANGSMITH_TRACE_NAME = 'langsmith.trace.name';
const LANGSMITH_SPAN_KIND = 'langsmith.span.kind';
const LANGSMITH_SPAN_TAGS = 'langsmith.span.tags';

interface ProductOtelTraceRuntime {
	telemetry: BuiltTelemetry;
	spans: Map<string, OtelApiSpan>;
	contexts: Map<string, OtelContext>;
	pendingOperations: Map<string, InstanceAiTraceRun>;
	/** Work started in the trace that can outlive the root run. The release waits for it. */
	backgroundOperations: Set<Promise<unknown>>;
	releaseDeferred: boolean;
	shutdown: boolean;
	lifetime: ProductTelemetryLifetime;
}

/** Upper limit for how long a background operation can keep a closed trace open. */
const BACKGROUND_OPERATION_RELEASE_TIMEOUT_MS = 2 * 60 * 1000;

interface OTelTracer {
	startSpan(
		name: string,
		options?: { attributes?: Record<string, AttributeValue> },
		context?: OtelContext,
	): OtelApiSpan;
}

function isOtelTracer(value: unknown): value is OTelTracer {
	return (
		value !== null &&
		typeof value === 'object' &&
		typeof Reflect.get(value, 'startSpan') === 'function'
	);
}

function langsmithTraceIdFromOtelTraceId(traceId: string): string {
	return `${traceId.substring(0, 8)}-${traceId.substring(8, 12)}-${traceId.substring(
		12,
		16,
	)}-${traceId.substring(16, 20)}-${traceId.substring(20, 32)}`;
}

function langsmithRunIdFromOtelSpanId(spanId: string): string {
	const paddedHex = spanId.padStart(16, '0');
	return `00000000-0000-0000-${paddedHex.substring(0, 4)}-${paddedHex.substring(4, 16)}`;
}

function stableDottedOrder(parentRun: InstanceAiTraceRun | undefined, runId: string): string {
	return parentRun?.dottedOrder ? `${parentRun.dottedOrder}.${runId}` : runId;
}

function inferDisplayKind(name: string): string {
	if (name === 'turn') return 'turn';
	if (name.startsWith('agent:')) return 'agent';
	if (name.startsWith('llm:')) return 'llm';
	if (name.startsWith('tool:')) return 'tool';
	if (name.startsWith('prepare:')) return 'prepare';
	if (name.startsWith('resume:')) return 'resume';
	if (name.startsWith('background task:')) return 'background_task';
	if (name.startsWith('hitl:')) return 'hitl';
	if (name.startsWith('internal:')) return 'internal';
	return 'operation';
}

function inferDisplayGroup(
	metadata: Record<string, unknown> | undefined,
	name: string,
): string | undefined {
	const role =
		typeof metadata?.agent_role === 'string'
			? metadata.agent_role
			: typeof metadata?.subagent_role === 'string'
				? metadata.subagent_role
				: undefined;
	if (role) {
		return formatAgentRoleLabel(role);
	}

	if (name.startsWith('prepare:')) return 'preparation';
	if (name.startsWith('hitl:')) return 'human-in-the-loop';
	if (name === 'turn') return 'conversation';
	return undefined;
}

function inferDisplayPhase(metadata: Record<string, unknown> | undefined): string | undefined {
	return typeof metadata?.execution_mode === 'string'
		? formatTraceLabel(metadata.execution_mode)
		: undefined;
}

function buildProductSpanMetadata(options: {
	name: string;
	canonicalName?: string;
	metadata?: Record<string, unknown>;
}): Record<string, unknown> {
	const canonicalName = options.canonicalName ?? options.name;
	const displayGroup = inferDisplayGroup(options.metadata, options.name);
	const displayPhase = inferDisplayPhase(options.metadata);
	const displayDefaults = {
		trace_version: OTEL_TRACE_VERSION,
		'instance_ai.trace_version': OTEL_TRACE_VERSION,
		display_kind: inferDisplayKind(options.name),
		...(displayGroup ? { display_group: displayGroup } : {}),
		...(displayPhase ? { display_phase: displayPhase } : {}),
	};

	return (
		mergeMetadata(displayDefaults, options.metadata, {
			display_name: options.name,
			'instance_ai.display_name': options.name,
			'instance_ai.canonical_name': canonicalName,
			'instance_ai.run_name': canonicalName,
		}) ?? {}
	);
}

function buildProductSpanAttributes(options: {
	name: string;
	canonicalName?: string;
	runType?: string;
	tags?: string[];
	metadata?: Record<string, unknown>;
	inputs?: unknown;
	root?: boolean;
}): Record<string, AttributeValue> {
	const attributes: Record<string, AttributeValue> = {
		[LANGSMITH_TRACEABLE]: 'true',
		[LANGSMITH_TRACE_NAME]: options.name,
		[LANGSMITH_SPAN_KIND]: options.runType ?? 'chain',
		'instance_ai.trace_version': OTEL_TRACE_VERSION,
	};

	const tags = normalizeTags(DEFAULT_TAGS, options.tags);
	if (tags?.length) {
		// LangSmith reads tags only from a comma-separated string, not from an array.
		attributes[LANGSMITH_SPAN_TAGS] = tags.join(', ');
	}

	const metadata = buildProductSpanMetadata(options);
	for (const [key, value] of Object.entries(metadata ?? {})) {
		const attributeValue = toTelemetryAttributeValue(value);
		if (attributeValue === undefined) continue;
		attributes[key] = attributeValue;
		if (!key.startsWith('langsmith.metadata.')) {
			attributes[`langsmith.metadata.${key}`] = attributeValue;
		}
	}

	const inputs =
		options.inputs === undefined
			? undefined
			: stringifyTracePayload(options.inputs, { conversationText: options.root === true });
	if (inputs !== undefined) {
		attributes[GEN_AI_PROMPT] = inputs;
	}

	return attributes;
}

function stringifyTracePayload(
	value: unknown,
	options?: SanitizeTracePayloadOptions,
): string | undefined {
	try {
		return JSON.stringify(sanitizeTracePayload(value, options));
	} catch {
		return undefined;
	}
}

/** Only a root run carries the user message and the assistant reply of a turn. */
function conversationTextFor(run: InstanceAiTraceRun): SanitizeTracePayloadOptions {
	return { conversationText: run.parentRunId === undefined };
}

function startProductSpan(
	runtime: ProductOtelTraceRuntime,
	options: {
		projectName: string;
		name: string;
		canonicalName?: string;
		runType?: string;
		tags?: string[];
		metadata?: Record<string, unknown>;
		inputs?: unknown;
		parentRun?: InstanceAiTraceRun;
		parentContext?: OtelContext;
		root?: boolean;
	},
): InstanceAiTraceRun {
	if (!isOtelTracer(runtime.telemetry.tracer)) {
		throw new Error('Instance AI tracing requires an OpenTelemetry tracer');
	}

	const spanMetadata = buildProductSpanMetadata(options);
	const parentContext = options.root
		? ROOT_CONTEXT
		: (options.parentContext ??
			(options.parentRun ? runtime.contexts.get(options.parentRun.id) : undefined) ??
			otelContext.active());
	const span = runtime.telemetry.tracer.startSpan(
		options.name,
		{
			attributes: buildProductSpanAttributes(options),
		},
		parentContext,
	);
	const spanContext = span.spanContext();
	const traceId = langsmithTraceIdFromOtelTraceId(spanContext.traceId);
	const runId = langsmithRunIdFromOtelSpanId(spanContext.spanId);
	const spanContextWithSpan = otelTrace.setSpan(parentContext ?? otelContext.active(), span);
	const parentRun = options.parentRun;
	const runMetadata = mergeMetadata(parentRun?.metadata, spanMetadata);
	const run: InstanceAiTraceRun = {
		id: runId,
		name: options.name,
		runType: options.runType ?? 'chain',
		projectName: options.projectName,
		startTime: Date.now(),
		traceId,
		otelTraceId: spanContext.traceId,
		otelSpanId: spanContext.spanId,
		dottedOrder: stableDottedOrder(parentRun, runId),
		executionOrder: parentRun ? parentRun.childExecutionOrder + 1 : 0,
		childExecutionOrder: 0,
		...(parentRun ? { parentRunId: parentRun.id } : {}),
		...(options.tags ? { tags: normalizeTags(DEFAULT_TAGS, parentRun?.tags, options.tags) } : {}),
		...(runMetadata ? { metadata: runMetadata } : {}),
		...(options.inputs !== undefined
			? {
					inputs: sanitizeTracePayload(options.inputs, { conversationText: options.root === true }),
				}
			: {}),
	};

	if (parentRun) {
		parentRun.childExecutionOrder += 1;
	}

	runtime.spans.set(run.id, span);
	runtime.contexts.set(run.id, spanContextWithSpan);
	return run;
}

async function finishProductSpan(
	runtime: ProductOtelTraceRuntime,
	run: InstanceAiTraceRun,
	options?: ProductSpanFinishOptions,
): Promise<void> {
	const span = runtime.spans.get(run.id);
	if (!span) return;

	const metadata = mergeMetadata(options?.metadata);
	const attributes: Record<string, AttributeValue> = {};
	for (const [key, value] of Object.entries(metadata ?? {})) {
		const attributeValue = toTelemetryAttributeValue(value);
		if (attributeValue === undefined) continue;
		attributes[key] = attributeValue;
		attributes[`langsmith.metadata.${key}`] = attributeValue;
	}

	if (options?.outputs !== undefined) {
		let completion: string | undefined;
		let runOutputs: Record<string, unknown> | undefined;
		if (options.rawOutputs) {
			// Lossless pre-bounded payload; the export scrubber still redacts inside it.
			const raw = rawTracePayload(options.outputs);
			try {
				completion = JSON.stringify(raw);
				runOutputs = raw;
			} catch {
				// Unserializable (cycles) — fall through to the sanitized path.
			}
		}
		completion ??= stringifyTracePayload(options.outputs, conversationTextFor(run));
		runOutputs ??= sanitizeTracePayload(options.outputs, conversationTextFor(run));
		if (completion !== undefined) {
			attributes[GEN_AI_COMPLETION] = completion;
		}
		run.outputs = runOutputs;
	}

	run.endTime = Date.now();
	run.metadata = mergeMetadata(run.metadata, metadata);

	try {
		if (Object.keys(attributes).length > 0) {
			span.setAttributes(attributes);
		}

		if (options?.error) {
			span.recordException(new Error(options.error));
			span.setStatus({ code: SpanStatusCode.ERROR, message: options.error });
			run.error = options.error;
		} else {
			span.setStatus({ code: SpanStatusCode.OK });
		}

		span.end();
	} finally {
		runtime.spans.delete(run.id);
		runtime.contexts.delete(run.id);
	}

	if (options?.forceFlush === true) {
		await Telemetry.forceFlush(runtime.telemetry);
	}
}

async function finishProductSpanBestEffort(
	runtime: ProductOtelTraceRuntime,
	run: InstanceAiTraceRun,
	options?: ProductSpanFinishOptions,
): Promise<void> {
	try {
		await finishProductSpan(runtime, run, options);
	} catch {
		// Product tracing is best-effort and must not fail or mask agent execution.
	}
}

/**
 * Release a trace's OTel bookkeeping: mark it not-live, drop its span/context
 * maps, and release the trace's own reference on its dedicated provider (see
 * `ProductTelemetryLifetime`). Callers that need pending spans flushed before
 * this (e.g. the root run) pass `forceFlush: true` to their own span-finish
 * call first — see `finishRun`. The provider shuts down once every
 * reference — this root release plus any in-flight observational-memory task
 * leases — has released, so spans from background tasks that outlive the
 * trace still export.
 */
async function releaseProductOtelRuntime(
	runtime: ProductOtelTraceRuntime,
	traceId: string,
): Promise<void> {
	if (runtime.shutdown || runtime.releaseDeferred) return;

	if (runtime.backgroundOperations.size > 0) {
		// Do not block the caller. Release after the background work settles, so its
		// spans finish normally instead of being cancelled.
		runtime.releaseDeferred = true;
		void settleBackgroundOperations(runtime).then(async () => {
			runtime.releaseDeferred = false;
			runtime.backgroundOperations.clear();
			await releaseProductOtelRuntime(runtime, traceId);
		});
		return;
	}

	runtime.shutdown = true;
	for (const run of runtime.pendingOperations.values()) {
		await finishProductSpanBestEffort(runtime, run, {
			error: 'Operation did not finish before the trace closed',
			metadata: { final_status: 'cancelled' },
		});
	}
	runtime.pendingOperations.clear();
	runtime.spans.clear();
	runtime.contexts.clear();
	otelTraceRuntimes.delete(traceId);

	await runtime.lifetime.release();
}

async function settleBackgroundOperations(runtime: ProductOtelTraceRuntime): Promise<void> {
	let timer: NodeJS.Timeout | undefined;
	const timeout = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, BACKGROUND_OPERATION_RELEASE_TIMEOUT_MS);
		timer.unref?.();
	});
	const allSettled = (async () => {
		// Operations can register while earlier ones are in flight.
		while (runtime.backgroundOperations.size > 0) {
			const operations = [...runtime.backgroundOperations];
			await Promise.allSettled(operations);
			for (const operation of operations) runtime.backgroundOperations.delete(operation);
		}
	})();
	try {
		await Promise.race([allSettled, timeout]);
	} finally {
		clearTimeout(timer);
	}
}

async function withProxyHeaders<T>(
	proxyConfig: ServiceProxyConfig | undefined,
	fn: () => T | Promise<T>,
): Promise<T> {
	if (!proxyConfig) return await fn();

	const headers = await proxyConfig.getAuthHeaders();
	return await proxyHeaderStore.run(headers, fn);
}

async function withProxyHeadersBestEffort<T>(
	proxyConfig: ServiceProxyConfig | undefined,
	fn: () => T | Promise<T>,
): Promise<T> {
	if (!proxyConfig) return await fn();

	let headers: Record<string, string>;
	try {
		headers = await proxyConfig.getAuthHeaders();
	} catch {
		return await fn();
	}

	return await proxyHeaderStore.run(headers, fn);
}

async function withProductSpanContext<T>(
	runtime: ProductOtelTraceRuntime,
	run: InstanceAiTraceRun,
	fn: () => Promise<T>,
): Promise<T> {
	const spanContext = runtime.contexts.get(run.id);
	if (!spanContext) {
		return await fn();
	}

	return await productTraceStorage.run(
		{ runtime, currentRun: run },
		async () => await otelContext.with(spanContext, fn),
	);
}

async function withProductSpanContextBestEffort<T>(
	runtime: ProductOtelTraceRuntime,
	run: InstanceAiTraceRun,
	fn: () => Promise<T>,
): Promise<T> {
	let callbackStarted = false;
	try {
		return await withProductSpanContext(runtime, run, async () => {
			callbackStarted = true;
			return await fn();
		});
	} catch (error) {
		if (!callbackStarted) {
			return await fn();
		}
		throw error;
	}
}

function createFallbackChildRun(
	projectName: string,
	parentRun: InstanceAiTraceRun,
	init: InstanceAiTraceRunInit,
): InstanceAiTraceRun {
	const executionOrder = parentRun.childExecutionOrder + 1;
	const id = `${parentRun.id}:child:${executionOrder}`;
	const metadata = mergeMetadata(parentRun.metadata, init.metadata);
	parentRun.childExecutionOrder = executionOrder;

	return {
		id,
		name: init.name,
		runType: init.runType ?? 'chain',
		projectName,
		startTime: Date.now(),
		traceId: parentRun.traceId,
		dottedOrder: stableDottedOrder(parentRun, id),
		executionOrder,
		childExecutionOrder: 0,
		parentRunId: parentRun.id,
		...(init.tags ? { tags: normalizeTags(DEFAULT_TAGS, parentRun.tags, init.tags) } : {}),
		...(metadata ? { metadata } : {}),
		...(init.inputs !== undefined ? { inputs: sanitizeTracePayload(init.inputs) } : {}),
	};
}

function getCurrentProductTrace():
	| { runtime: ProductOtelTraceRuntime; currentRun: InstanceAiTraceRun }
	| undefined {
	return productTraceStorage.getStore();
}

/** Reuse the active product provider and parent for synchronous verification helpers. */
export function getCurrentHelperTelemetry(name: string): BuiltTelemetry | undefined {
	const current = getCurrentProductTrace();
	if (!current || current.runtime.shutdown || !current.runtime.telemetry.enabled) return undefined;
	return {
		...current.runtime.telemetry,
		functionId: name,
		metadata: toTelemetryMetadata(current.currentRun.metadata, {
			evalRole: 'helper',
			agent_role: name,
		}),
		recordInputs: false,
		recordOutputs: false,
		runtimeRootSpanEnabled: true,
		rootAnchored: false,
		traceModelRequests: true,
	};
}

function getActiveOtelContextWithSpan(expectedTraceId?: string): OtelContext | undefined {
	const activeContext = otelContext.active();
	const activeSpanContext = otelTrace.getSpan(activeContext)?.spanContext();
	if (!activeSpanContext) {
		return undefined;
	}
	if (expectedTraceId && activeSpanContext.traceId !== expectedTraceId) {
		return undefined;
	}
	return activeContext;
}

function spanMetadataAttributes(
	metadata: Record<string, unknown> | undefined,
): Record<string, AttributeValue> {
	const attributes: Record<string, AttributeValue> = {};
	for (const [key, value] of Object.entries(metadata ?? {})) {
		const attributeValue = toTelemetryAttributeValue(value);
		if (attributeValue === undefined) continue;
		attributes[key] = attributeValue;
		if (!key.startsWith('langsmith.metadata.')) {
			attributes[`langsmith.metadata.${key}`] = attributeValue;
		}
	}
	return attributes;
}

function updateProductRunMetadata(
	runtime: ProductOtelTraceRuntime,
	run: InstanceAiTraceRun,
	metadata: Record<string, unknown>,
): void {
	const mergedMetadata = mergeMetadata(run.metadata, metadata);
	if (!mergedMetadata) return;

	run.metadata = mergedMetadata;
	const attributes = spanMetadataAttributes(metadata);
	if (Object.keys(attributes).length > 0) {
		try {
			runtime.spans.get(run.id)?.setAttributes(attributes);
		} catch {
			// Product tracing is best-effort and must not fail agent execution.
		}
	}
}

function updateProductRunInputs(
	runtime: ProductOtelTraceRuntime,
	run: InstanceAiTraceRun,
	inputs: Record<string, unknown>,
): void {
	const mergedInputs = sanitizeTracePayload(
		mergeTraceInputs(run.inputs, inputs),
		conversationTextFor(run),
	);
	run.inputs = mergedInputs;

	const prompt = stringifyTracePayload(mergedInputs, conversationTextFor(run));
	if (prompt !== undefined) {
		try {
			runtime.spans.get(run.id)?.setAttributes({ [GEN_AI_PROMPT]: prompt });
		} catch {
			// Product tracing is best-effort and must not fail agent execution.
		}
	}
}

/** Get a LangSmith Client that uses gzip encoding (no brotli). */
function getOrCreateDirectClient(): Client {
	if (cachedDirectClient) return cachedDirectClient;
	cachedDirectClient = new Client({
		autoBatchTracing: false,
		fetchImplementation: gzipFetch,
	});
	return cachedDirectClient;
}

function getOrCreateProxyClient(proxyConfig: ServiceProxyConfig): Client {
	if (cachedProxyClient?.apiUrl === proxyConfig.apiUrl) return cachedProxyClient.client;

	const proxyFetch: typeof globalThis.fetch = async (input, init) => {
		const merged = new Headers(init?.headers);
		const contextHeaders = proxyHeaderStore.getStore();
		if (contextHeaders) {
			for (const [key, value] of Object.entries(contextHeaders)) {
				merged.set(key, value);
			}
		}
		return await gzipFetch(input, { ...init, headers: merged });
	};

	const client = new Client({
		apiUrl: proxyConfig.apiUrl,
		apiKey: '-', // proxy manages auth
		autoBatchTracing: false,
		fetchImplementation: proxyFetch,
	});
	cachedProxyClient = { client, apiUrl: proxyConfig.apiUrl };
	return client;
}

export interface BrowserExtensionTraceContext {
	connectionState: 'connected' | 'disconnected';
	version?: string;
}

interface CreateInstanceAiTraceContextOptions {
	projectName?: string;
	threadId: string;
	conversationId?: string;
	messageGroupId?: string;
	messageId: string;
	runId: string;
	userId: string;
	modelId?: unknown;
	input: unknown;
	metadata?: Record<string, unknown>;
	n8nVersion?: string;
	workflowSdkVersion?: string;
	browserExtension?: BrowserExtensionTraceContext;
	/** When set, traces are routed through the AI service proxy instead of directly to LangSmith. */
	proxyConfig?: ServiceProxyConfig;
}

interface CreateInternalOperationTraceContextOptions
	extends Omit<CreateInstanceAiTraceContextOptions, 'messageId'> {
	operationName: string;
	messageId?: string;
}

interface CurrentTraceSpanOptions<T = unknown> {
	name: string;
	canonicalName?: string;
	runType?: string;
	tags?: string[];
	metadata?: Record<string, unknown>;
	inputs?: unknown;
	processOutputs?: (result: T) => unknown;
	processResult?: (
		result: T,
	) => InstanceAiTraceRunFinishOptions | Promise<InstanceAiTraceRunFinishOptions>;
}

type NativeToolContext = ToolContext | InterruptibleToolContext;
type TraceableNativeTool = BuiltTool & { handler: NonNullable<BuiltTool['handler']> };
type ProductSpanFinishOptions = InstanceAiTraceRunFinishOptions & { forceFlush?: boolean };

function readBooleanEnvFlag(value: string | undefined): boolean | undefined {
	const normalized = value?.toLowerCase();
	if (normalized === 'true') return true;
	if (normalized === 'false') return false;
	return undefined;
}

// LANGSMITH_PROJECT lets deployments (e.g. eval CI) route product traces off the default project.
function resolveDefaultProjectName(): string {
	return process.env.LANGSMITH_PROJECT ?? process.env.LANGCHAIN_PROJECT ?? DEFAULT_PROJECT_NAME;
}

/**
 * Whether a trace context is created. Pass `true` when the caller has a
 * tracing proxy config. Callers use it to skip work that only a trace needs.
 */
export function isLangSmithTracingEnabled(proxyAvailable = false): boolean {
	if (readBooleanEnvFlag(process.env.N8N_DIAGNOSTICS_ENABLED) === false) {
		return false;
	}

	const tracingFlag = readBooleanEnvFlag(
		process.env.LANGCHAIN_TRACING_V2 ?? process.env.LANGSMITH_TRACING,
	);
	if (tracingFlag === false) {
		return false;
	}
	if (proxyAvailable) {
		return true;
	}

	return Boolean(
		process.env.LANGSMITH_API_KEY ??
			process.env.LANGCHAIN_API_KEY ??
			process.env.LANGSMITH_ENDPOINT ??
			process.env.LANGCHAIN_ENDPOINT ??
			tracingFlag === true,
	);
}

function isInternalOperationTracingEnabled(): boolean {
	return (
		process.env.N8N_INSTANCE_AI_TRACE_INTERNAL === 'true' ||
		process.env.N8N_INSTANCE_AI_TRACE_INCLUDE_INTERNAL === 'true'
	);
}

function normalizeTags(...tagGroups: Array<string[] | undefined>): string[] | undefined {
	const merged = tagGroups.flatMap((group) => group ?? []).filter(Boolean);
	if (merged.length === 0) return undefined;
	return [...new Set(merged)];
}

/** Merges tags into a span's comma-separated `langsmith.span.tags` attribute. */
function addLangSmithSpanTags(span: unknown, tags: string[]): unknown {
	if (!isRecord(span) || !isRecord(span.attributes)) return span;
	const current = span.attributes[LANGSMITH_SPAN_TAGS];
	const existing = typeof current === 'string' ? current.split(',').map((tag) => tag.trim()) : [];
	span.attributes[LANGSMITH_SPAN_TAGS] = normalizeTags(existing, tags)?.join(', ');
	return span;
}

function mergeMetadata(
	...records: Array<Record<string, unknown> | undefined>
): Record<string, unknown> | undefined {
	const merged: Record<string, unknown> = {};
	for (const record of records) {
		if (!record) continue;
		for (const [key, value] of Object.entries(record)) {
			if (value !== undefined) {
				merged[key] =
					key === 'model_id' ? serializeModelIdForTrace(value) : sanitizeTraceValue(value);
			}
		}
	}
	return Object.keys(merged).length > 0 ? merged : undefined;
}

/**
 * Unconditionally remove the cached OTel runtime for a trace.
 * Call after run finalization (success or failure) so its OTel runtime can be
 * garbage-collected.
 */
export function releaseTraceClient(traceId: string): void {
	const runtime = otelTraceRuntimes.get(traceId);
	if (!runtime) {
		return;
	}

	void releaseProductOtelRuntime(runtime, traceId);
}

export interface SubmitLangsmithUserFeedbackOptions {
	langsmithRunId: string;
	langsmithTraceId: string;
	key: string;
	score?: number;
	value?: string | number | boolean;
	comment?: string;
	feedbackId?: string;
	sourceInfo?: Record<string, unknown>;
	proxyConfig?: ServiceProxyConfig;
}

/**
 * Submit a feedback record against a LangSmith run. Returns `false` if LangSmith
 * tracing is disabled (no client available); otherwise returns `true` on success.
 * Callers are responsible for deciding what to do with network errors — this
 * helper surfaces them so the caller can log without branching on client setup.
 */
export async function submitLangsmithUserFeedback(
	options: SubmitLangsmithUserFeedbackOptions,
): Promise<boolean> {
	if (!isLangSmithTracingEnabled(!!options.proxyConfig)) {
		return false;
	}

	const client = options.proxyConfig
		? getOrCreateProxyClient(options.proxyConfig)
		: getOrCreateDirectClient();

	const call = async () => {
		await client.createFeedback(options.langsmithRunId, options.key, {
			score: options.score,
			value: options.value,
			// Feedback skips the span exporter, so its free text is scrubbed here.
			comment: options.comment === undefined ? undefined : scrubTelemetryText(options.comment),
			feedbackId: options.feedbackId,
			sourceInfo: options.sourceInfo,
			feedbackSourceType: 'api',
		});
	};

	await withProxyHeaders(options.proxyConfig, call);
	return true;
}

export function appendRootRunMetadata(
	root: InstanceAiTraceRun,
	patch: Record<string, unknown>,
): void {
	const runtime = getCurrentProductTrace()?.runtime ?? otelTraceRuntimes.get(root.traceId);
	if (runtime) {
		updateProductRunMetadata(runtime, root, patch);
		return;
	}

	const mergedMetadata = mergeMetadata(root.metadata, patch);
	if (mergedMetadata) {
		root.metadata = mergedMetadata;
	}
}

export function setTracePromptVersion(
	tracing: InstanceAiTraceContext | undefined,
	version: string | undefined,
): void {
	if (!tracing || version === undefined) return;
	const metadata = { prompt_version: version };
	appendRootRunMetadata(tracing.rootRun, metadata);
	if (tracing.actorRun.id !== tracing.rootRun.id) {
		appendRootRunMetadata(tracing.actorRun, metadata);
	}
}

/** Serialized `provider/model` id for LangSmith metadata and AI SDK telemetry. */
export function modelIdTraceMetadata(
	modelId: unknown,
): { model_id: string } | Record<string, never> {
	if (modelId === undefined) {
		return {};
	}
	const serialized = serializeModelIdForTrace(modelId);
	return typeof serialized === 'string' && serialized.length > 0 ? { model_id: serialized } : {};
}

export function setTraceModelId(
	tracing: InstanceAiTraceContext | undefined,
	modelId: unknown,
): void {
	if (!tracing) return;
	const metadata = modelIdTraceMetadata(modelId);
	if (!('model_id' in metadata)) return;
	appendRootRunMetadata(tracing.rootRun, metadata);
	if (tracing.actorRun.id !== tracing.rootRun.id) {
		appendRootRunMetadata(tracing.actorRun, metadata);
	}
}

/** A run that is not a chat turn has no mode, so its trace records none. */
export function setTraceApprovalMode(
	tracing: InstanceAiTraceContext | undefined,
	approvalMode: InstanceAiApprovalMode | undefined,
): void {
	if (!tracing || !approvalMode) return;
	const metadata = { approval_mode: approvalMode };
	appendRootRunMetadata(tracing.rootRun, metadata);
	if (tracing.actorRun.id !== tracing.rootRun.id) {
		appendRootRunMetadata(tracing.actorRun, metadata);
	}
}

export function appendGeneratedWorkflowIdToRootMetadata(
	root: InstanceAiTraceRun,
	workflowId: string,
): void {
	const generatedWorkflowIds = root.metadata?.generated_workflow_ids;
	const existing = Array.isArray(generatedWorkflowIds)
		? generatedWorkflowIds.filter((value): value is string => typeof value === 'string')
		: [];
	if (existing.includes(workflowId)) {
		return;
	}
	appendRootRunMetadata(root, { generated_workflow_ids: [...existing, workflowId] });
}

export function mergeTraceRunInputs(
	run: InstanceAiTraceRun | undefined,
	inputs: Record<string, unknown>,
): void {
	if (!run) {
		return;
	}

	const runtime = getCurrentProductTrace()?.runtime ?? otelTraceRuntimes.get(run.traceId);
	if (runtime) {
		updateProductRunInputs(runtime, run, inputs);
		return;
	}

	run.inputs = sanitizeTracePayload(mergeTraceInputs(run.inputs, inputs), conversationTextFor(run));
}

export async function withCurrentTraceSpan<T>(
	options: CurrentTraceSpanOptions<T>,
	fn: () => Promise<T>,
): Promise<T> {
	const currentProductTrace = getCurrentProductTrace();
	if (!currentProductTrace || currentProductTrace.runtime.shutdown) {
		return await fn();
	}

	const activeParentContext = getActiveOtelContextWithSpan(
		currentProductTrace.currentRun.otelTraceId,
	);
	let spanRun: InstanceAiTraceRun;
	try {
		spanRun = startProductSpan(currentProductTrace.runtime, {
			projectName: currentProductTrace.currentRun.projectName,
			name: options.name,
			canonicalName: options.canonicalName,
			runType: options.runType ?? 'chain',
			tags: options.tags,
			metadata: mergeMetadata(currentProductTrace.currentRun.metadata, options.metadata),
			inputs: options.inputs,
			parentRun: currentProductTrace.currentRun,
			...(activeParentContext ? { parentContext: activeParentContext } : {}),
		});
	} catch {
		return await fn();
	}

	currentProductTrace.runtime.pendingOperations.set(spanRun.id, spanRun);
	try {
		const result = await withProductSpanContextBestEffort(currentProductTrace.runtime, spanRun, fn);
		let finish: InstanceAiTraceRunFinishOptions = {};
		try {
			finish = (await options.processResult?.(result)) ?? {
				...(options.processOutputs ? { outputs: options.processOutputs(result) } : {}),
			};
		} catch {
			// Trace serialization must not change the operation result.
		}
		await finishProductSpanBestEffort(currentProductTrace.runtime, spanRun, {
			...finish,
			metadata: { final_status: finish.error ? 'error' : 'completed', ...finish.metadata },
		});
		return result;
	} catch (error) {
		await finishProductSpanBestEffort(currentProductTrace.runtime, spanRun, {
			error: getErrorMessage(error),
			metadata: { final_status: isAbortError(error) ? 'cancelled' : 'error' },
		});
		throw error;
	} finally {
		currentProductTrace.runtime.pendingOperations.delete(spanRun.id);
	}
}

function buildSuspendMetadata(
	toolName: string,
	suspendPayload: unknown,
): Record<string, unknown> | undefined {
	if (!isRecord(suspendPayload)) {
		return { tool_name: toolName };
	}

	return {
		tool_name: toolName,
		...(typeof suspendPayload.requestId === 'string'
			? { request_id: suspendPayload.requestId }
			: {}),
		...(typeof suspendPayload.inputType === 'string'
			? { input_type: suspendPayload.inputType }
			: {}),
		...(typeof suspendPayload.severity === 'string' ? { severity: suspendPayload.severity } : {}),
	};
}

function isInterruptibleToolContext(
	context: NativeToolContext,
): context is InterruptibleToolContext {
	return isRecord(context) && typeof context.suspend === 'function';
}

function getToolCallId(context: NativeToolContext): string | undefined {
	return isRecord(context) && typeof context.toolCallId === 'string'
		? context.toolCallId
		: undefined;
}

async function startAndFinishProductChildSpan(
	currentTrace: { runtime: ProductOtelTraceRuntime; currentRun: InstanceAiTraceRun },
	options: {
		name: string;
		canonicalName?: string;
		runType?: string;
		tags?: string[];
		metadata?: Record<string, unknown>;
		inputs?: unknown;
		outputs?: unknown;
		rawOutputs?: boolean;
		error?: string;
		forceFlush?: boolean;
	},
): Promise<void> {
	const activeParentContext = getActiveOtelContextWithSpan(currentTrace.currentRun.otelTraceId);
	let childRun: InstanceAiTraceRun;
	try {
		childRun = startProductSpan(currentTrace.runtime, {
			projectName: currentTrace.currentRun.projectName,
			name: options.name,
			canonicalName: options.canonicalName,
			runType: options.runType ?? 'chain',
			tags: options.tags,
			metadata: mergeMetadata(currentTrace.currentRun.metadata, options.metadata),
			inputs: options.inputs,
			parentRun: currentTrace.currentRun,
			...(activeParentContext ? { parentContext: activeParentContext } : {}),
		});
	} catch {
		return;
	}
	await finishProductSpanBestEffort(currentTrace.runtime, childRun, {
		...(options.outputs !== undefined ? { outputs: options.outputs } : {}),
		...(options.rawOutputs ? { rawOutputs: true } : {}),
		...(options.error ? { error: options.error } : {}),
		metadata: {
			final_status: options.error ? 'error' : 'completed',
		},
		forceFlush: options.forceFlush,
	});
}

function isLiveTraceHandle(
	tracing: InstanceAiTraceContext | undefined,
): tracing is InstanceAiTraceContext {
	return tracing !== undefined && (tracing.isLive?.() ?? true);
}

/** Whether {@link emitTraceOnlyChildRun} would export a run, so callers can skip costly payloads. */
function trackBackgroundOperation(
	runtime: ProductOtelTraceRuntime,
	operation: Promise<unknown>,
): void {
	if (runtime.shutdown) return;
	runtime.backgroundOperations.add(operation);
	void operation
		.catch(() => undefined)
		.finally(() => runtime.backgroundOperations.delete(operation));
}

/**
 * Run `work` detached from the caller, in the trace that `emitTraceOnlyChildRun`
 * would export to, and keep that trace open until `work` settles. Prefers the
 * ambient trace for the same reason `emitTraceOnlyChildRun` does. Without one,
 * `work` is bound to the handle's actor run now: finishing a run drops its span
 * context, so a child run started after that would land in a trace of its own.
 */
export function runDetachedInTrace(
	fallbackTracing: InstanceAiTraceContext | undefined,
	work: () => Promise<void>,
): void {
	const currentTrace = getCurrentProductTrace();
	if (currentTrace && !currentTrace.runtime.shutdown) {
		trackBackgroundOperation(
			currentTrace.runtime,
			work().catch(() => undefined),
		);
		return;
	}
	if (!isLiveTraceHandle(fallbackTracing)) {
		void work().catch(() => undefined);
		return;
	}
	const run = fallbackTracing.actorRun;
	const runtime = otelTraceRuntimes.get(run.traceId);
	const spanContext = runtime?.contexts.get(run.id);
	const operation = (
		runtime && spanContext
			? productTraceStorage.run(
					{ runtime, currentRun: run },
					async () => await otelContext.with(spanContext, work),
				)
			: work()
	).catch(() => undefined);
	fallbackTracing.keepOpenUntilSettled?.(operation);
}

export function canEmitTraceOnlyChildRun(fallbackTracing: InstanceAiTraceContext | undefined) {
	const currentTrace = getCurrentProductTrace();
	return (
		(currentTrace !== undefined && !currentTrace.runtime.shutdown) ||
		isLiveTraceHandle(fallbackTracing)
	);
}

/**
 * Emit a trace-only child run, preferring the current turn's ambient trace: a
 * tool suspended in one turn and resumed in a later one holds a stale handle
 * whose shut-down runtime silently exports nothing. Returns the path taken.
 */
export async function emitTraceOnlyChildRun(
	fallbackTracing: InstanceAiTraceContext | undefined,
	init: InstanceAiTraceRunInit,
	finish: { outputs: unknown; rawOutputs?: boolean },
): Promise<'ambient' | 'handle' | 'skipped'> {
	// Raw payloads are flagged in metadata so the export scrubber lifts its
	// structural depth cap for them — keyed on producer-set metadata, not on a
	// span name any tool could claim.
	const metadata = finish.rawOutputs
		? { ...init.metadata, raw_trace_payload: true }
		: init.metadata;
	const currentTrace = getCurrentProductTrace();
	if (currentTrace && !currentTrace.runtime.shutdown) {
		await startAndFinishProductChildSpan(currentTrace, {
			name: init.name,
			canonicalName: init.canonicalName,
			runType: init.runType,
			tags: init.tags,
			metadata,
			inputs: init.inputs,
			outputs: finish.outputs,
			rawOutputs: finish.rawOutputs,
		});
		return 'ambient';
	}
	// A dead handle's runs are spanless and export nothing — don't claim 'handle'.
	if (isLiveTraceHandle(fallbackTracing)) {
		try {
			const run = await fallbackTracing.startChildRun(fallbackTracing.actorRun, {
				...init,
				metadata,
			});
			await fallbackTracing.finishRun(run, {
				outputs: finish.outputs,
				...(finish.rawOutputs ? { rawOutputs: true } : {}),
			});
			return 'handle';
		} catch {
			// Best-effort: tracing must never break the caller.
		}
	}
	return 'skipped';
}

async function traceProductSuspendableToolExecute(
	tool: TraceableNativeTool,
	input: unknown,
	context: NativeToolContext,
	currentTrace: { runtime: ProductOtelTraceRuntime; currentRun: InstanceAiTraceRun },
): Promise<unknown> {
	const resumeData = isInterruptibleToolContext(context) ? context.resumeData : undefined;
	const isResume = resumeData !== undefined && resumeData !== null;
	const toolCallId = getToolCallId(context);

	const originalSuspend = isInterruptibleToolContext(context) ? context.suspend : undefined;
	const wrappedContext: NativeToolContext =
		typeof originalSuspend === 'function'
			? {
					...context,
					suspend: async (suspendPayload: unknown, options?: ToolSuspendOptions) => {
						await startAndFinishProductChildSpan(currentTrace, {
							name: 'hitl: suspend',
							canonicalName: 'instance-ai.hitl.suspend',
							runType: 'chain',
							tags: ['hitl'],
							metadata: mergeMetadata(buildSuspendMetadata(tool.name, suspendPayload), {
								...(toolCallId ? { tool_call_id: toolCallId } : {}),
							}),
							inputs: suspendPayload,
							outputs: suspendPayload,
							forceFlush: true,
						});
						return await originalSuspend(suspendPayload, options);
					},
				}
			: context;

	if (isResume) {
		await startAndFinishProductChildSpan(currentTrace, {
			name: 'hitl: resume',
			canonicalName: 'instance-ai.hitl.resume',
			runType: 'chain',
			tags: ['hitl', 'resume'],
			metadata: mergeMetadata(buildSuspendMetadata(tool.name, resumeData), {
				approved: isRecord(resumeData) ? resumeData.approved : undefined,
				...(toolCallId ? { tool_call_id: toolCallId } : {}),
			}),
			inputs: resumeData,
			outputs: {
				status: 'resumed',
			},
			forceFlush: true,
		});
	}

	return await tool.handler(input, wrappedContext);
}

async function traceSuspendableToolExecute(
	tool: TraceableNativeTool,
	input: unknown,
	context: NativeToolContext,
): Promise<unknown> {
	const currentProductTrace = getCurrentProductTrace();
	if (!currentProductTrace) {
		return await tool.handler(input, context);
	}

	return await traceProductSuspendableToolExecute(tool, input, context, currentProductTrace);
}

function createTraceContext(
	projectName: string,
	traceKind: InstanceAiTraceContext['traceKind'],
	rootRun: InstanceAiTraceRun,
	actorRun: InstanceAiTraceRun,
	otelRuntime: ProductOtelTraceRuntime,
	proxyConfig?: ServiceProxyConfig,
	telemetryFactory?: (options: InstanceAiTelemetryOptions) => Telemetry | BuiltTelemetry,
): InstanceAiTraceContext {
	otelTraceRuntimes.set(rootRun.traceId, otelRuntime);

	// Keyed by ScopedMemoryTaskInfo.id, released exactly once on whichever
	// terminal event (`completed` | `failed` | `skipped`) arrives first for
	// that task. A `queued` task retains the trace's provider synchronously —
	// before its async observer/reflector body starts — so the provider can't
	// shut down mid-flight even though the root trace usually finalizes first
	// (see MemoryOrchestrator.saveToMemory, which schedules memory tasks
	// before the stream's `finish` chunk).
	const memoryTaskReleases = new Map<string, () => Promise<void>>();
	const onMemoryTaskEvent = (event: ScopedMemoryTaskEvent): void => {
		if (event.type === 'queued') {
			memoryTaskReleases.set(event.task.id, otelRuntime.lifetime.retain());
			return;
		}
		if (event.type === 'started') return;
		const release = memoryTaskReleases.get(event.task.id);
		if (!release) return;
		memoryTaskReleases.delete(event.task.id);
		void release();
	};

	const startChildRun = async (
		parentRun: InstanceAiTraceRun,
		init: InstanceAiTraceRunInit,
	): Promise<InstanceAiTraceRun> =>
		await withProxyHeadersBestEffort(proxyConfig, () => {
			const activeParentContext = getActiveOtelContextWithSpan(parentRun.otelTraceId);
			try {
				return startProductSpan(otelRuntime, {
					projectName,
					name: init.name,
					canonicalName: init.canonicalName,
					runType: init.runType,
					tags: init.tags,
					metadata: mergeMetadata(parentRun.metadata, init.metadata),
					inputs: init.inputs,
					parentRun,
					...(activeParentContext ? { parentContext: activeParentContext } : {}),
				});
			} catch {
				return createFallbackChildRun(projectName, parentRun, init);
			}
		});

	const withActiveSpan = async <T>(run: InstanceAiTraceRun, fn: () => Promise<T>): Promise<T> =>
		await withProxyHeadersBestEffort(
			proxyConfig,
			async () => await withProductSpanContextBestEffort(otelRuntime, run, fn),
		);
	const withRunTree = withActiveSpan;

	const finishRun = async (
		run: InstanceAiTraceRun,
		finishOptions?: InstanceAiTraceRunFinishOptions,
	): Promise<void> => {
		const isRootRun = !run.parentRunId;
		await withProxyHeadersBestEffort(
			proxyConfig,
			async () =>
				await finishProductSpanBestEffort(
					otelRuntime,
					run,
					isRootRun ? { ...finishOptions, forceFlush: true } : finishOptions,
				),
		);
		if (isRootRun) {
			await withProxyHeadersBestEffort(
				proxyConfig,
				async () => await releaseProductOtelRuntime(otelRuntime, run.traceId),
			);
		}
	};

	const failRun = async (
		run: InstanceAiTraceRun,
		error: unknown,
		metadata?: Record<string, unknown>,
	): Promise<void> => {
		const isRootRun = !run.parentRunId;
		await withProxyHeadersBestEffort(
			proxyConfig,
			async () =>
				await finishProductSpanBestEffort(otelRuntime, run, {
					error: getErrorMessage(error),
					metadata,
					forceFlush: isRootRun,
				}),
		);
		if (isRootRun) {
			await withProxyHeadersBestEffort(
				proxyConfig,
				async () => await releaseProductOtelRuntime(otelRuntime, run.traceId),
			);
		}
	};

	const ctx: InstanceAiTraceContext = {
		projectName,
		traceKind,
		...(proxyConfig ? { proxyConfig } : {}),
		rootRun,
		actorRun,
		messageRun: rootRun,
		orchestratorRun: actorRun,
		startChildRun,
		isLive: () => !otelRuntime.shutdown,
		withRunTree,
		withActiveSpan,
		toHeaders: () => ({}),
		finishRun,
		failRun,
		onMemoryTaskEvent,
		keepOpenUntilSettled: (operation) => trackBackgroundOperation(otelRuntime, operation),
		...(telemetryFactory ? { getTelemetry: telemetryFactory } : {}),
		wrapTools: (tools, traceOptions) => {
			if (ctx.replayMode === 'replay' && ctx.traceIndex && ctx.idRemapper) {
				return replayWrapTools(tools, ctx.traceIndex, ctx.idRemapper, traceOptions);
			}
			if (ctx.replayMode === 'record' && ctx.traceWriter) {
				return recordWrapTools(tools, ctx.traceWriter, traceOptions);
			}
			return wrapTools(tools, traceOptions);
		},
		replayMode: 'off',
	};

	return ctx;
}

function isTraceableNativeTool(value: unknown): value is TraceableNativeTool {
	return (
		isRecord(value) &&
		typeof value.name === 'string' &&
		typeof value.description === 'string' &&
		typeof value.handler === 'function'
	);
}

function wrapToolHandler(tool: TraceableNativeTool): TraceableNativeTool {
	return {
		...tool,
		handler: async (input, context) => await traceSuspendableToolExecute(tool, input, context),
	};
}

function shouldTraceLocalToolExecution(tool: TraceableNativeTool): boolean {
	return tool.suspendSchema !== undefined || tool.resumeSchema !== undefined;
}

function wrapTools(
	tools: InstanceAiToolRegistry,
	_options?: InstanceAiToolTraceOptions,
): InstanceAiToolRegistry {
	const wrapped = createToolRegistry();

	for (const [name, tool] of tools) {
		wrapped.set(
			name,
			isTraceableNativeTool(tool) && shouldTraceLocalToolExecution(tool)
				? wrapToolHandler(tool)
				: tool,
		);
	}

	return wrapped;
}

// ── Replay wrappers ─────────────────────────────────────────────────────────

/**
 * Tier 1: Real execution + ID remapping.
 * Executes the tool for real with remapped input, then learns new ID mappings
 * by comparing the recorded output against the actual output.
 */
function replayWrapTool(
	tool: TraceableNativeTool,
	traceIndex: TraceIndex,
	idRemapper: IdRemapper,
	agentRole: string,
): TraceableNativeTool {
	return {
		...tool,
		handler: async (input, context) => {
			const event = traceIndex.nextMatching(agentRole, tool.name);
			const remappedInput: unknown = idRemapper.remapInput(input);
			const realOutput = await tool.handler(remappedInput, context);
			if (event) {
				idRemapper.learn(event.output, realOutput);
			}
			return realOutput;
		},
	};
}

/**
 * Tier 2: Pure replay — for tools that need external services (web, MCP).
 * Returns the recorded output (with IDs remapped to current-run values).
 */
function pureReplayWrapTool(
	tool: TraceableNativeTool,
	traceIndex: TraceIndex,
	idRemapper: IdRemapper,
	agentRole: string,
): TraceableNativeTool {
	return {
		...tool,
		handler: async (_input, _context) => {
			const event = traceIndex.nextMatching(agentRole, tool.name);
			if (!event) {
				throw new Error(
					`No recorded output for pure-replay tool "${tool.name}" in role "${agentRole}"`,
				);
			}
			return await Promise.resolve(idRemapper.remapOutput(event.output));
		},
	};
}

function replayWrapTools(
	tools: InstanceAiToolRegistry,
	traceIndex: TraceIndex,
	idRemapper: IdRemapper,
	options?: InstanceAiToolTraceOptions,
): InstanceAiToolRegistry {
	const agentRole = options?.agentRole ?? 'orchestrator';
	const wrapped = createToolRegistry();

	for (const [name, tool] of tools) {
		if (!isTraceableNativeTool(tool)) {
			wrapped.set(name, tool);
			continue;
		}

		if (PURE_REPLAY_TOOLS.has(tool.name)) {
			wrapped.set(name, pureReplayWrapTool(tool, traceIndex, idRemapper, agentRole));
		} else {
			wrapped.set(name, replayWrapTool(tool, traceIndex, idRemapper, agentRole));
		}
	}

	return wrapped;
}

// ── Recording wrappers ──────────────────────────────────────────────────────

/**
 * Wraps a tool to record its I/O to a TraceWriter. Replay records stable
 * Instance AI events and intentionally does not depend on LangSmith run shape.
 */
function recordWrapTool(
	tool: TraceableNativeTool,
	traceWriter: TraceWriter,
	agentRole: string,
): TraceableNativeTool {
	return {
		...tool,
		handler: async (input, context) => {
			const resumeData = isInterruptibleToolContext(context) ? context.resumeData : undefined;
			const inputRecord = (input ?? {}) as Record<string, unknown>;
			let capturedSuspendPayload: Record<string, unknown> | undefined;
			let recordedSuspend = false;
			const wrappedContext: NativeToolContext = isInterruptibleToolContext(context)
				? {
						...context,
						suspend: async (suspendPayload: unknown, options?: ToolSuspendOptions) => {
							capturedSuspendPayload = isRecord(suspendPayload) ? suspendPayload : {};
							traceWriter.recordToolSuspend(
								agentRole,
								tool.name,
								inputRecord,
								{},
								capturedSuspendPayload,
							);
							recordedSuspend = true;
							return await context.suspend(suspendPayload, options);
						},
					}
				: context;

			const result = await tool.handler(input, wrappedContext);
			const outputRecord = (result ?? {}) as Record<string, unknown>;

			if (resumeData !== undefined && resumeData !== null) {
				traceWriter.recordToolResume(
					agentRole,
					tool.name,
					inputRecord,
					outputRecord,
					resumeData as Record<string, unknown>,
				);
			} else if (capturedSuspendPayload) {
				if (!recordedSuspend) {
					traceWriter.recordToolSuspend(
						agentRole,
						tool.name,
						inputRecord,
						{},
						capturedSuspendPayload,
					);
				}
			} else {
				traceWriter.recordToolCall(agentRole, tool.name, inputRecord, outputRecord);
			}

			return result;
		},
	};
}

function recordWrapTools(
	tools: InstanceAiToolRegistry,
	traceWriter: TraceWriter,
	options?: InstanceAiToolTraceOptions,
): InstanceAiToolRegistry {
	const agentRole = options?.agentRole ?? 'orchestrator';
	const wrapped = createToolRegistry();

	for (const [name, tool] of tools) {
		if (!isTraceableNativeTool(tool)) {
			wrapped.set(name, tool);
			continue;
		}
		wrapped.set(name, recordWrapTool(tool, traceWriter, agentRole));
	}

	return wrapped;
}

/**
 * Creates a minimal InstanceAiTraceContext that only supports trace replay/record
 * wrapping — no LangSmith integration. Used when E2E_TESTS is
 * set but LangSmith isn't configured.
 */
export function createTraceReplayOnlyContext(): InstanceAiTraceContext {
	const stubRun: InstanceAiTraceRun = {
		id: 'stub',
		name: 'stub',
		runType: 'chain',
		projectName: '',
		startTime: Date.now(),
		traceId: 'stub',
		dottedOrder: '',
		executionOrder: 0,
		childExecutionOrder: 0,
	};

	const ctx: InstanceAiTraceContext = {
		projectName: '',
		traceKind: 'message_turn',
		rootRun: stubRun,
		actorRun: stubRun,
		messageRun: stubRun,
		orchestratorRun: stubRun,
		startChildRun: async () => await Promise.resolve(stubRun),
		withRunTree: async (_run, fn) => await fn(),
		withActiveSpan: async (_run, fn) => await fn(),
		toHeaders: () => ({}),
		finishRun: async () => {},
		failRun: async () => {},
		wrapTools: (tools, traceOptions) => {
			if (ctx.replayMode === 'replay' && ctx.traceIndex && ctx.idRemapper) {
				return replayWrapTools(tools, ctx.traceIndex, ctx.idRemapper, traceOptions);
			}
			if (ctx.replayMode === 'record' && ctx.traceWriter) {
				return recordWrapTools(tools, ctx.traceWriter, traceOptions);
			}
			return tools;
		},
		replayMode: 'off',
	};

	return ctx;
}

interface TraceRuntimeVersions {
	agents_version?: string;
	workflow_sdk_version?: string;
}

let traceRuntimeVersions: Promise<TraceRuntimeVersions> | undefined;

function extractPackageVersion(packageJson: unknown): string | undefined {
	if (!packageJson || typeof packageJson !== 'object') return undefined;

	if (!('version' in packageJson)) return undefined;

	const { version } = packageJson;
	return typeof version === 'string' ? version : undefined;
}

async function readPackageVersion(packageName: string): Promise<string | undefined> {
	try {
		return extractPackageVersion(hostRequire(`${packageName}/package.json`));
	} catch {
		// Some workspace packages do not export package.json. Fall back to
		// resolving the package entry point and walking upward to its package root.
	}

	try {
		let current = dirname(hostRequire.resolve(packageName));
		const { root } = parse(current);
		while (current !== root) {
			const packageJsonPath = join(current, 'package.json');
			try {
				return extractPackageVersion(JSON.parse(await readFile(packageJsonPath, 'utf8')));
			} catch {
				current = dirname(current);
			}
		}
	} catch {
		// Best effort only; traces still work without package version metadata.
	}

	return undefined;
}

async function getTraceRuntimeVersions(): Promise<TraceRuntimeVersions> {
	traceRuntimeVersions ??= (async () => {
		const [agentsVersion, workflowSdkVersion] = await Promise.all([
			readPackageVersion('@n8n/agents'),
			readPackageVersion('@n8n/workflow-sdk'),
		]);
		return {
			...(agentsVersion ? { agents_version: agentsVersion } : {}),
			...(workflowSdkVersion ? { workflow_sdk_version: workflowSdkVersion } : {}),
		};
	})();

	return await traceRuntimeVersions;
}

async function buildBaseMetadata(
	options: CreateInstanceAiTraceContextOptions,
): Promise<Record<string, unknown>> {
	return {
		thread_id: options.threadId,
		'langsmith.metadata.thread_id': options.threadId,
		conversation_id: options.conversationId ?? options.threadId,
		message_group_id: options.messageGroupId,
		message_id: options.messageId,
		run_id: options.runId,
		activation_id: options.runId,
		user_id: options.userId,
		'instance_ai.trace_version': OTEL_TRACE_VERSION,
		...(await getTraceRuntimeVersions()),
		...(options.n8nVersion !== undefined ? { n8n_version: options.n8nVersion } : {}),
		...(options.workflowSdkVersion !== undefined
			? { workflow_sdk_version: options.workflowSdkVersion }
			: {}),
		...(options.browserExtension
			? {
					browser_connection_state: options.browserExtension.connectionState,
					...(options.browserExtension.version !== undefined
						? { browser_extension_version: options.browserExtension.version }
						: {}),
				}
			: {}),
		...(options.modelId !== undefined
			? { model_id: serializeModelIdForTrace(options.modelId) }
			: {}),
		...options.metadata,
	};
}

function buildInternalOperationMetadata(operationName: string): Record<string, unknown> {
	return {
		agent_role: operationName,
		execution_mode: 'internal',
		trace_kind: 'internal_operation',
		operation_name: operationName,
	};
}

function createTelemetryFactory(options: {
	projectName: string;
	traceKind: InstanceAiTraceContext['traceKind'];
	rootRun: InstanceAiTraceRun;
	actorRun: InstanceAiTraceRun;
	getActorRun?: () => InstanceAiTraceRun;
	baseMetadata: Record<string, unknown>;
	proxyConfig?: ServiceProxyConfig;
	baseTelemetry?: BuiltTelemetry;
}): (telemetryOptions: InstanceAiTelemetryOptions) => BuiltTelemetry | Telemetry {
	return (telemetryOptions) => {
		const actorRun = options.getActorRun?.() ?? options.actorRun;
		const agentRole = telemetryOptions.agentRole;
		const executionMode =
			telemetryOptions.executionMode ??
			(options.traceKind === 'background_subagent' ? 'background_subagent' : 'foreground');
		const metadata = toTelemetryMetadata(
			options.baseMetadata,
			{
				prompt_version: options.rootRun.metadata?.prompt_version,
				...(typeof options.rootRun.metadata?.model_id === 'string'
					? { model_id: options.rootRun.metadata.model_id }
					: {}),
			},
			telemetryOptions.metadata,
			{
				agent_role: agentRole,
				execution_mode: executionMode,
				trace_kind: options.traceKind,
				langsmith_trace_id: options.rootRun.traceId,
				langsmith_root_run_id: options.rootRun.id,
				langsmith_actor_run_id: actorRun.id,
			},
		);
		const functionId = telemetryOptions.functionId ?? formatTelemetryFunctionId(agentRole);

		if (options.baseTelemetry) {
			return {
				...options.baseTelemetry,
				traceModelRequests: true,
				functionId,
				metadata,
				recordInputs: true,
				recordOutputs: true,
				runtimeRootSpanEnabled: false,
			};
		}

		return createLangSmithTelemetryBuilder(options.projectName, options.proxyConfig)
			.functionId(functionId)
			.metadata(metadata)
			.recordInputs(true)
			.recordOutputs(true)
			.runtimeRootSpan(false);
	};
}

function createLangSmithTelemetryBuilder(
	projectName: string,
	proxyConfig?: ServiceProxyConfig,
): LangSmithTelemetry {
	const traceTags = proxyConfig?.traceTags;
	return new LangSmithTelemetry({
		project: projectName,
		transformExportedSpan: traceTags?.length
			? (span) => addLangSmithSpanTags(redactLangSmithTelemetrySpan(span), traceTags)
			: redactLangSmithTelemetrySpan,
		...(proxyConfig
			? {
					apiKey: '-',
					endpoint: proxyConfig.apiUrl,
					headers: proxyConfig.getAuthHeaders,
				}
			: {}),
	});
}

async function createProductOtelRuntime(
	projectName: string,
	proxyConfig?: ServiceProxyConfig,
): Promise<ProductOtelTraceRuntime> {
	const telemetry = await createLangSmithTelemetryBuilder(projectName, proxyConfig)
		.functionId('instance-ai.product')
		.metadata({})
		.recordInputs(true)
		.recordOutputs(true)
		.build();

	return {
		telemetry,
		spans: new Map(),
		contexts: new Map(),
		pendingOperations: new Map(),
		backgroundOperations: new Set(),
		releaseDeferred: false,
		shutdown: false,
		lifetime: new ProductTelemetryLifetime(telemetry),
	};
}

function createProductTraceContext(options: {
	projectName: string;
	traceKind: InstanceAiTraceContext['traceKind'];
	rootRun: InstanceAiTraceRun;
	actorRun: InstanceAiTraceRun;
	otelRuntime: ProductOtelTraceRuntime;
	baseMetadata: Record<string, unknown>;
	proxyConfig?: ServiceProxyConfig;
	getActorRun?: () => InstanceAiTraceRun;
}): InstanceAiTraceContext {
	return createTraceContext(
		options.projectName,
		options.traceKind,
		options.rootRun,
		options.actorRun,
		options.otelRuntime,
		options.proxyConfig,
		createTelemetryFactory({
			projectName: options.projectName,
			traceKind: options.traceKind,
			rootRun: options.rootRun,
			actorRun: options.actorRun,
			...(options.getActorRun ? { getActorRun: options.getActorRun } : {}),
			baseMetadata: options.baseMetadata,
			baseTelemetry: options.otelRuntime.telemetry,
			...(options.proxyConfig ? { proxyConfig: options.proxyConfig } : {}),
		}),
	);
}

export async function createInstanceAiTraceContext(
	options: CreateInstanceAiTraceContextOptions,
): Promise<InstanceAiTraceContext | undefined> {
	if (!isLangSmithTracingEnabled(!!options.proxyConfig)) {
		return undefined;
	}

	const projectName = options.projectName ?? resolveDefaultProjectName();
	const baseMetadata = await buildBaseMetadata(options);

	const createTraceRuns = async () => {
		const otelRuntime = await createProductOtelRuntime(projectName, options.proxyConfig);
		const traceContextRef: { current?: InstanceAiTraceContext } = {};
		const messageRun = startProductSpan(otelRuntime, {
			projectName,
			name: 'turn',
			canonicalName: 'instance-ai.message_turn',
			runType: 'chain',
			tags: ['message-turn'],
			metadata: mergeMetadata(baseMetadata, {
				agent_role: 'message_turn',
				execution_mode: 'foreground',
				trace_kind: 'message_turn',
			}),
			inputs: options.input,
			root: true,
		});
		const tracing = createProductTraceContext({
			projectName,
			traceKind: 'message_turn',
			rootRun: messageRun,
			actorRun: messageRun,
			otelRuntime,
			baseMetadata,
			getActorRun: () => traceContextRef.current?.actorRun ?? messageRun,
			...(options.proxyConfig ? { proxyConfig: options.proxyConfig } : {}),
		});
		traceContextRef.current = tracing;
		return tracing;
	};

	try {
		return await withProxyHeaders(options.proxyConfig, createTraceRuns);
	} catch {
		return undefined;
	}
}

export async function continueInstanceAiTraceContext(
	existingContext: InstanceAiTraceContext,
	options: CreateInstanceAiTraceContextOptions,
): Promise<InstanceAiTraceContext | undefined>;
export async function continueInstanceAiTraceContext(
	existingContext: InstanceAiTraceContext | undefined,
	options: CreateInstanceAiTraceContextOptions,
): Promise<InstanceAiTraceContext | undefined>;
export async function continueInstanceAiTraceContext(
	existingContext: InstanceAiTraceContext | undefined,
	options: CreateInstanceAiTraceContextOptions,
): Promise<InstanceAiTraceContext | undefined> {
	const proxyConfig = options.proxyConfig ?? existingContext?.proxyConfig;
	if (!existingContext && !isLangSmithTracingEnabled(!!proxyConfig)) {
		return undefined;
	}
	if (existingContext?.rootRun.traceId === 'stub' && !isLangSmithTracingEnabled(!!proxyConfig)) {
		return existingContext;
	}

	const promptVersion = existingContext?.rootRun.metadata?.prompt_version;
	const baseMetadata = await buildBaseMetadata({
		...options,
		metadata: {
			...(typeof promptVersion === 'string' ? { prompt_version: promptVersion } : {}),
			...options.metadata,
		},
	});
	const projectName =
		existingContext?.projectName ?? options.projectName ?? resolveDefaultProjectName();
	const continuedMetadata =
		existingContext && existingContext.rootRun.traceId !== 'stub'
			? {
					continued_from_trace_id:
						existingContext.rootRun.otelTraceId ?? existingContext.rootRun.traceId,
					continued_from_run_id: existingContext.rootRun.id,
					resumed_from_trace_id:
						existingContext.rootRun.otelTraceId ?? existingContext.rootRun.traceId,
					...(existingContext.actorRun.otelSpanId
						? { resumed_from_span_id: existingContext.actorRun.otelSpanId }
						: {}),
					resumed_from_activation_id: existingContext.actorRun.id,
				}
			: {};

	const createContinuation = async () => {
		const otelRuntime = await createProductOtelRuntime(projectName, proxyConfig);
		const rootRun = startProductSpan(otelRuntime, {
			projectName,
			name: `resume: ${formatResumeReasonLabel(options.metadata?.resume_reason)}`,
			canonicalName: 'instance-ai.orchestrator_resume',
			runType: 'chain',
			tags: ['orchestrator-resume'],
			metadata: mergeMetadata(baseMetadata, {
				agent_role: 'orchestrator_resume',
				execution_mode: 'resume',
				trace_kind: 'orchestrator_resume',
				...continuedMetadata,
			}),
			inputs: options.input,
			root: true,
		});
		const orchestratorRun = startProductSpan(otelRuntime, {
			projectName,
			name: 'agent: orchestrator',
			canonicalName: 'instance-ai.agent.orchestrator',
			runType: 'chain',
			tags: ['orchestrator', 'resume'],
			metadata: mergeMetadata(baseMetadata, {
				agent_role: 'orchestrator',
				execution_mode: 'resume',
				trace_kind: 'orchestrator_resume',
				...continuedMetadata,
			}),
			inputs: options.input,
			parentRun: rootRun,
		});

		return createProductTraceContext({
			projectName,
			traceKind: 'orchestrator_resume',
			rootRun,
			actorRun: orchestratorRun,
			otelRuntime,
			baseMetadata,
			...(proxyConfig ? { proxyConfig } : {}),
		});
	};

	try {
		return await withProxyHeaders(proxyConfig, createContinuation);
	} catch {
		return undefined;
	}
}

export async function createInternalOperationTraceContext(
	options: CreateInternalOperationTraceContextOptions,
): Promise<InstanceAiTraceContext | undefined> {
	if (!isInternalOperationTracingEnabled()) return undefined;
	return await createOperationTraceContext(options);
}

const SANDBOX_TRACE_TIMEOUT_MS = 1_000;

interface SandboxLifecycleTraceOptions {
	detached?: boolean;
	resolveConfig?: () => Promise<{ userId: string; proxyConfig?: ServiceProxyConfig }>;
}

export async function withSandboxLifecycleTrace<T>(
	threadId: string,
	operation: string,
	inputs: Record<string, unknown>,
	fn: () => Promise<T>,
	options?: SandboxLifecycleTraceOptions,
): Promise<T> {
	const current = getCurrentProductTrace();
	if (
		!options?.detached &&
		current &&
		!current.runtime.shutdown &&
		current.currentRun.metadata?.thread_id === threadId
	) {
		return await withCurrentTraceSpan(
			{
				name: `sandbox: ${operation}`,
				canonicalName: `instance-ai.sandbox.${operation}`,
				tags: ['sandbox'],
				metadata: { sandbox_operation: operation },
				inputs,
			},
			fn,
		);
	}

	let tracing: InstanceAiTraceContext | undefined;
	try {
		if (isLangSmithTracingEnabled(true)) {
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), SANDBOX_TRACE_TIMEOUT_MS);
			timer.unref();
			try {
				tracing = await raceWithAbort(async () => {
					const config = await options?.resolveConfig?.();
					if (controller.signal.aborted) return undefined;
					const created = await createOperationTraceContext({
						threadId,
						runId: randomUUID(),
						userId: config?.userId ?? 'system',
						proxyConfig: config?.proxyConfig,
						operationName: `sandbox.${operation}`,
						metadata: { sandbox_operation: operation },
						input: inputs,
					});
					if (controller.signal.aborted && created) {
						releaseTraceClient(created.rootRun.traceId);
						return undefined;
					}
					return created;
				}, controller.signal);
			} finally {
				clearTimeout(timer);
			}
		}
	} catch {
		// Trace setup must not prevent cleanup.
	}
	if (!tracing) {
		return await productTraceStorage.exit(async () => await otelContext.with(ROOT_CONTEXT, fn));
	}

	try {
		// Authentication was resolved within the setup deadline.
		const runtime = otelTraceRuntimes.get(tracing.rootRun.traceId);
		const result = runtime
			? await withProductSpanContextBestEffort(runtime, tracing.rootRun, fn)
			: await fn();
		try {
			await raceWithAbort(
				async () =>
					await tracing.finishRun(tracing.rootRun, { metadata: { final_status: 'completed' } }),
				AbortSignal.timeout(SANDBOX_TRACE_TIMEOUT_MS),
			);
		} catch {
			// Export failures must not change the cleanup result.
		}
		return result;
	} catch (error) {
		try {
			await raceWithAbort(
				async () =>
					await tracing.failRun(tracing.rootRun, error, {
						final_status: isAbortError(error) ? 'cancelled' : 'error',
					}),
				AbortSignal.timeout(SANDBOX_TRACE_TIMEOUT_MS),
			);
		} catch {
			// Preserve the cleanup error.
		}
		throw error;
	} finally {
		releaseTraceClient(tracing.rootRun.traceId);
	}
}

async function createOperationTraceContext(
	options: CreateInternalOperationTraceContextOptions,
): Promise<InstanceAiTraceContext | undefined> {
	if (!isLangSmithTracingEnabled(!!options.proxyConfig)) {
		return undefined;
	}

	const projectName = options.projectName ?? resolveDefaultProjectName();
	const baseMetadata = await buildBaseMetadata({
		...options,
		messageId: options.messageId ?? `internal:${options.operationName}:${options.runId}`,
		metadata: mergeMetadata(options.metadata, {
			operation_name: options.operationName,
		}),
	});

	const createInternalRuns = async () => {
		const otelRuntime = await createProductOtelRuntime(projectName, options.proxyConfig);
		const internalMetadata = buildInternalOperationMetadata(options.operationName);
		const rootRun = startProductSpan(otelRuntime, {
			projectName,
			name: `internal: ${formatInternalOperationLabel(options.operationName)}`,
			canonicalName: `instance-ai.internal.${options.operationName}`,
			runType: 'chain',
			tags: ['internal-operation'],
			metadata: mergeMetadata(baseMetadata, internalMetadata),
			inputs: options.input,
			root: true,
		});

		return createProductTraceContext({
			projectName,
			traceKind: 'internal_operation',
			rootRun,
			actorRun: rootRun,
			otelRuntime,
			baseMetadata: mergeMetadata(baseMetadata, internalMetadata) ?? baseMetadata,
			...(options.proxyConfig ? { proxyConfig: options.proxyConfig } : {}),
		});
	};

	try {
		return await withProxyHeaders(options.proxyConfig, createInternalRuns);
	} catch {
		return undefined;
	}
}
