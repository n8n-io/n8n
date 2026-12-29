/** Shared agent factory + helpers for eval LLM calls (hint generation, mock responses, pin data). */

import {
	Agent,
	Tool,
	type AnthropicThinkingEffort,
	type BuiltTelemetry,
	type ExecutionOptions,
	type FetchFn,
	type GenerateResult,
	type ModelConfig,
	type ModelGuardrail,
} from '@n8n/agents';
import {
	getProviderPrefix,
	parseGoogleVertexServiceAccount,
	splitModelId,
} from '@n8n/ai-utilities/agent-config';
import { isRecord } from '@n8n/utils/is-record';
import { readFileSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';

import { evalUsageGuardrail } from './eval-usage';
import { parseModelHeadersJson } from './parse-model-headers';
import { applyAgentThinking } from '../agent/apply-agent-thinking';

export { Tool };

// ---------------------------------------------------------------------------
// Model constants
// ---------------------------------------------------------------------------

/** Default for eval agents with no model set. CI uses the same model for its mocks. */
const EVAL_MODEL = 'anthropic/claude-sonnet-5-5';
export const JUDGE_MODEL = 'anthropic/claude-sonnet-5-5';
const JUDGE_EFFORT: AnthropicThinkingEffort = 'high';

// ---------------------------------------------------------------------------
// Model config resolution
// ---------------------------------------------------------------------------

const PROVIDER_API_KEY_ENV: Record<string, string> = {
	anthropic: 'ANTHROPIC_API_KEY',
	google: 'GOOGLE_GENERATIVE_AI_API_KEY',
	openai: 'OPENAI_API_KEY',
	xai: 'XAI_API_KEY',
};

export interface EvalModelConfig {
	modelId: string;
	provider: string;
	providerModelId: string;
	apiKey: string;
	url?: string;
	headers?: Record<string, string>;
}

function getModelId(model?: string): string {
	const modelId =
		model ??
		process.env.N8N_INSTANCE_AI_EVAL_MODEL ??
		process.env.N8N_INSTANCE_AI_MODEL ??
		EVAL_MODEL;
	return modelId;
}

/**
 * True when the resolved model is the Instance AI builder model (or there is
 * no separate builder model). False when resolving a dedicated eval model
 * (N8N_INSTANCE_AI_EVAL_MODEL / explicit arg) that differs from the builder —
 * in that case we must not reuse the builder's API key or custom base URL.
 */
function isResolvingBuilderModel(modelId: string): boolean {
	const builderModel = process.env.N8N_INSTANCE_AI_MODEL?.trim();
	if (!builderModel) return true;
	return modelId === builderModel;
}

/**
 * The dedicated eval model's own endpoint: `N8N_INSTANCE_AI_EVAL_MODEL_URL` (with
 * `N8N_INSTANCE_AI_EVAL_MODEL_API_KEY`) applies to `N8N_INSTANCE_AI_EVAL_MODEL` only,
 * as the builder pair applies to the builder model. A judge or fixed helper id uses it
 * only when it equals that model id.
 */
function getDedicatedEvalEndpoint(modelId: string): { url: string; apiKey?: string } | undefined {
	const url = process.env.N8N_INSTANCE_AI_EVAL_MODEL_URL?.trim();
	const evalModel = process.env.N8N_INSTANCE_AI_EVAL_MODEL?.trim();
	// Compare with the builder model directly: with no builder model set,
	// `isResolvingBuilderModel` treats every model as the builder.
	const builderModel = process.env.N8N_INSTANCE_AI_MODEL?.trim();
	if (!url || modelId !== evalModel || modelId === builderModel) return undefined;
	return { url, apiKey: process.env.N8N_INSTANCE_AI_EVAL_MODEL_API_KEY?.trim() || undefined };
}

function getApiKey(modelId: string): string {
	const provider = getProviderPrefix(modelId);
	const evalEndpoint = getDedicatedEvalEndpoint(modelId);
	if (evalEndpoint) {
		// Never fall back to the builder's or provider keys: they belong to other endpoints.
		if (evalEndpoint.apiKey) return evalEndpoint.apiKey;
		if (provider === 'custom') return '';
		throw new Error(
			`Missing API key for eval model "${modelId}". Set N8N_INSTANCE_AI_EVAL_MODEL_API_KEY for N8N_INSTANCE_AI_EVAL_MODEL_URL.`,
		);
	}
	const providerKeyEnv = PROVIDER_API_KEY_ENV[provider];
	const providerKey = providerKeyEnv ? process.env[providerKeyEnv] : undefined;
	const anthropicLegacy = provider === 'anthropic' ? process.env.N8N_AI_ANTHROPIC_KEY : undefined;
	const genericKey = process.env.N8N_INSTANCE_AI_MODEL_API_KEY;

	// Builder model: prefer the lane's N8N_INSTANCE_AI_MODEL_API_KEY.
	// Separate eval model (e.g. Anthropic mocks while builder is custom/openai):
	// prefer provider-native keys so an OpenAI/empty builder key is not sent to Anthropic.
	const key = isResolvingBuilderModel(modelId)
		? (genericKey ?? anthropicLegacy ?? providerKey)
		: (anthropicLegacy ?? providerKey ?? genericKey);

	if (!key) {
		// custom/* OpenAI-compatible routers may be keyless (URL only) or
		// header-auth (URL + headers). Both are valid without an API key.
		if (isResolvingBuilderModel(modelId) && allowsKeylessCustomEndpoint(provider)) return '';
		throw new Error(
			`Missing API key for eval model "${modelId}". Set N8N_INSTANCE_AI_MODEL_API_KEY${
				provider === 'anthropic'
					? ' or N8N_AI_ANTHROPIC_KEY or ANTHROPIC_API_KEY'
					: providerKeyEnv
						? ` or ${providerKeyEnv}`
						: ''
			} in your environment.`,
		);
	}
	return key;
}

function getModelUrl(): string | undefined {
	const url = process.env.N8N_INSTANCE_AI_MODEL_URL?.trim();
	if (!url) return undefined;
	return url;
}

function getModelHeaders(): Record<string, string> | undefined {
	return parseModelHeadersJson(process.env.EVAL_MODAL_LLM_HEADERS);
}

function allowsKeylessCustomEndpoint(provider: string): boolean {
	if (!getModelUrl()) return false;
	if (getModelHeaders()) return true;

	return provider === 'custom';
}

export function resolveEvalModelConfig(model?: string): EvalModelConfig {
	const modelId = getModelId(model);
	const { provider, model: providerModelId } = splitModelId(modelId);
	// Builder endpoint (URL/headers) only applies when resolving that builder model.
	// A dedicated Anthropic eval model must hit Anthropic, not the custom/Foundry base.
	const evalEndpoint = getDedicatedEvalEndpoint(modelId);
	const attachBuilderEndpoint = !evalEndpoint && isResolvingBuilderModel(modelId);
	return {
		modelId,
		provider,
		providerModelId,
		apiKey: getApiKey(modelId),
		url: evalEndpoint?.url ?? (attachBuilderEndpoint ? getModelUrl() : undefined),
		headers: attachBuilderEndpoint ? getModelHeaders() : undefined,
	};
}

/** Judge-only model, so a judge A/B leaves the user proxy and the mocks on their own model. */
function judgeModelOverride(): string | undefined {
	const model = process.env.N8N_INSTANCE_AI_EVAL_JUDGE_MODEL?.trim();
	if (!model) return undefined;
	return model;
}

export function resolveJudgeModel(): string {
	return judgeModelOverride() ?? JUDGE_MODEL;
}

const EFFORTS: readonly AnthropicThinkingEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

function effortFromEnv(name: string): AnthropicThinkingEffort | undefined {
	const value = process.env[name]?.trim();
	if (!value) return undefined;
	const effort = EFFORTS.find((candidate) => candidate === value);
	if (!effort) throw new Error(`${name} must be one of ${EFFORTS.join(', ')}; got "${value}"`);
	return effort;
}

function resolveEvalEffort(options: {
	judge?: boolean;
	model?: string;
	resolvedModel?: ModelConfig;
	effort?: AnthropicThinkingEffort;
}): AnthropicThinkingEffort | undefined {
	if (options.judge) return effortFromEnv('N8N_INSTANCE_AI_EVAL_JUDGE_EFFORT') ?? JUDGE_EFFORT;
	// A caller that pins or passes its model (an in-product helper) uses its own effort, or the standard one.
	if (options.model !== undefined || options.resolvedModel !== undefined) return options.effort;
	return effortFromEnv('N8N_INSTANCE_AI_EVAL_EFFORT');
}

// ---------------------------------------------------------------------------
// Agent factory
// ---------------------------------------------------------------------------

/** Anthropic `providerOptions` payload that marks the preceding block as an ephemeral cache breakpoint. */
export const EPHEMERAL_CACHE = {
	anthropic: { cacheControl: { type: 'ephemeral' as const } },
};

const CACHE_PROVIDER_OPTS = {
	providerOptions: EPHEMERAL_CACHE,
};

function resolveVertexEnvModelConfig(modelId: string): ModelConfig | undefined {
	const location =
		process.env.N8N_INSTANCE_AI_VERTEX_LOCATION?.trim() ||
		process.env.GOOGLE_VERTEX_LOCATION?.trim() ||
		'global';
	const googleCredentials =
		process.env.N8N_INSTANCE_AI_VERTEX_SERVICE_ACCOUNT_JSON?.trim() || undefined;
	const serviceAccount = parseGoogleVertexServiceAccount(googleCredentials);
	const project =
		process.env.N8N_INSTANCE_AI_VERTEX_PROJECT_ID?.trim() ||
		process.env.GOOGLE_VERTEX_PROJECT?.trim() ||
		serviceAccount?.projectId ||
		'';

	if (modelId.startsWith('google-vertex-anthropic/')) {
		if (!project) {
			throw new Error(
				`Missing Google Vertex project for eval model "${modelId}". Set N8N_INSTANCE_AI_VERTEX_PROJECT_ID or GOOGLE_VERTEX_PROJECT (or include project_id in N8N_INSTANCE_AI_VERTEX_SERVICE_ACCOUNT_JSON).`,
			);
		}
		return {
			id: modelId as `google-vertex-anthropic/${string}`,
			project,
			location,
			...(googleCredentials ? { googleCredentials } : {}),
		};
	}

	if (modelId.startsWith('google-vertex/')) {
		if (!project || !serviceAccount?.clientEmail || !serviceAccount.privateKey) {
			throw new Error(
				`Missing Google Vertex credentials for eval model "${modelId}". Set N8N_INSTANCE_AI_VERTEX_SERVICE_ACCOUNT_JSON (with client_email and private_key) and N8N_INSTANCE_AI_VERTEX_PROJECT_ID (or project_id in the JSON).`,
			);
		}
		return {
			id: modelId as `google-vertex/${string}`,
			project,
			location,
			clientEmail: serviceAccount.clientEmail,
			privateKey: serviceAccount.privateKey,
		};
	}

	return undefined;
}

/** Env-based eval model, for harness callers that have no host-resolved model. */
function resolveAgentModel(model?: string): ModelConfig {
	const modelId = getModelId(model);
	const vertexModel = resolveVertexEnvModelConfig(modelId);
	if (vertexModel) return vertexModel;

	const { apiKey, url, headers } = resolveEvalModelConfig(modelId);
	return {
		id: modelId,
		apiKey,
		url,
		...(headers ? { headers } : {}),
	};
}

/** Step hooks that append one JSON line per model call to `N8N_INSTANCE_AI_EVAL_USAGE_LOG`, to price eval runs. */
function usageLogHooks(
	name: string,
	effort: AnthropicThinkingEffort | undefined,
): Pick<ExecutionOptions, 'onStepStart' | 'onStepEnd'> {
	const file = process.env.N8N_INSTANCE_AI_EVAL_USAGE_LOG?.trim();
	if (!file) return {};

	const startedAt = new Map<string, number>();
	return {
		onStepStart: (step) => {
			startedAt.set(`${step.callId}:${step.stepNumber}`, Date.now());
		},
		onStepEnd: async (step) => {
			const key = `${step.callId}:${step.stepNumber}`;
			const start = startedAt.get(key);
			startedAt.delete(key);
			const line = JSON.stringify({
				at: new Date().toISOString(),
				agent: name,
				model: step.model.modelId,
				effort: effort ?? 'default',
				durationMs: start === undefined ? null : Date.now() - start,
				stopReason: step.rawFinishReason ?? step.finishReason,
				inputTokens: step.usage.inputTokens,
				cacheReadTokens: step.usage.inputTokenDetails.cacheReadTokens,
				cacheWriteTokens: step.usage.inputTokenDetails.cacheWriteTokens,
				outputTokens: step.usage.outputTokens,
				reasoningTokens: step.usage.outputTokenDetails.reasoningTokens,
			});
			try {
				await appendFile(file, `${line}\n`);
			} catch {
				// Diagnostics must never fail a run.
			}
		},
	};
}

/**
 * Same switch as `InstanceAiConfig.modelRequestLabels`, read here so harness callers share it.
 * Parses as `@n8n/config` does: the env value as is, else the trimmed `_FILE` contents.
 */
function requestLabelsEnabled(): boolean {
	const name = 'N8N_INSTANCE_AI_MODEL_REQUEST_LABELS';
	const filePath = process.env[`${name}_FILE`];
	const value = process.env[name] ?? (filePath ? readFileSync(filePath, 'utf8').trim() : '');
	return ['true', '1'].includes(value.toLowerCase());
}

function stopWhen(isDone: () => boolean): ModelGuardrail {
	return {
		before: async () =>
			await Promise.resolve(isDone() ? { action: 'stop', code: 'done' } : { action: 'allow' }),
	};
}

export function createEvalAgent(
	name: string,
	options: {
		model?: string;
		/**
		 * Host-resolved model for in-product helpers. Used as is: it skips the
		 * environment lookup that `model` goes through.
		 */
		resolvedModel?: ModelConfig;
		/** Thinking effort for a pinned `model` or a `resolvedModel`. Ignored without one. */
		effort?: AnthropicThinkingEffort;
		/**
		 * Send the model no reasoning setting and no label from the environment. Set it for the model
		 * of a user: a custom endpoint can refuse a setting that the user's own agent does not send.
		 */
		plain?: boolean;
		instructions: string;
		cache?: boolean;
		modelFetch?: FetchFn;
		telemetry?: BuiltTelemetry;
		/** Use `N8N_INSTANCE_AI_EVAL_JUDGE_MODEL` / `_JUDGE_EFFORT` instead of the default eval settings. */
		judge?: boolean;
		/** Ends the run before the next model call when it returns true, for example after a tool took the answer. */
		isDone?: () => boolean;
	},
): Agent {
	const model =
		options.resolvedModel ??
		resolveAgentModel(
			options.judge ? (judgeModelOverride() ?? options.model ?? JUDGE_MODEL) : options.model,
		);
	const agent = new Agent(name).model(model);
	// The SDK accepts only `[A-Za-z0-9._-]` in a caller id.
	if (!options.plain && requestLabelsEnabled())
		agent.functionId(name.replace(/[^A-Za-z0-9._-]+/g, '-'));
	if (options.modelFetch) agent.modelFetch(options.modelFetch);
	if (options.telemetry) agent.telemetry(options.telemetry);

	if (options.cache) {
		agent.instructions(options.instructions, CACHE_PROVIDER_OPTS);
	} else {
		agent.instructions(options.instructions);
	}

	const effort = resolveEvalEffort(options);
	if (!options.plain) applyAgentThinking(agent, model, effort);
	// `configuration()` replaces the defaults it was given before: put any other default option in this call.
	agent.configuration({
		...usageLogHooks(name, effort),
		guardrails: {
			hooks: [evalUsageGuardrail(name), ...(options.isDone ? [stopWhen(options.isDone)] : [])],
		},
	});

	return agent;
}

// ---------------------------------------------------------------------------
// Text extraction
// ---------------------------------------------------------------------------

/**
 * A failed eval model call. `Agent.generate` returns errors on the result
 * instead of throwing, so reading such a result as empty text turned a bad key
 * or an outage into "the model sent bad output".
 * Keep "model provider" and the HTTP status in the message: external eval
 * consumers match them to tell a provider outage from a case failure.
 */
class EvalModelCallError extends Error {
	constructor(cause: unknown) {
		const apiError = providerError(cause);
		const status =
			isRecord(apiError) && typeof apiError.statusCode === 'number'
				? apiError.statusCode
				: undefined;
		const detail = cause instanceof Error ? cause.message : String(cause);
		super(`Eval model provider call failed${status ? ` (HTTP ${status})` : ''}: ${detail}`, {
			cause,
		});
		this.name = 'EvalModelCallError';
	}
}

/** The provider's own error: the SDK wraps it in a retry error once its retries run out. */
function providerError(error: unknown): unknown {
	return isRecord(error) && 'lastError' in error ? error.lastError : error;
}

/** An AI SDK API call error (directly or as the last retry), not a runtime or setup error. */
function isProviderError(error: unknown): boolean {
	const apiError = providerError(error);
	return isRecord(apiError) && typeof apiError.isRetryable === 'boolean';
}

/**
 * What a log may say about a failed call to the model of a user: the HTTP status and the error type.
 * Never the provider's text. It can repeat the key, a header value or a part of them in any form.
 */
export function evalErrorSummary(error: unknown): string {
	const cause = error instanceof EvalModelCallError ? providerError(error.cause) : error;
	const status = isRecord(cause) && typeof cause.statusCode === 'number' ? cause.statusCode : 0;
	const type = cause instanceof Error ? cause.name : typeof cause;
	return `model call failed (${status ? `HTTP ${status}, ` : ''}${type})`;
}

/** False only for a model error the provider marked as permanent (bad key, bad request). */
export function isRetryableEvalError(error: unknown): boolean {
	if (!(error instanceof EvalModelCallError)) return true;
	const apiError = providerError(error.cause);
	return !(isRecord(apiError) && apiError.isRetryable === false);
}

/**
 * Assistant text of an eval call. Throws when the call itself failed. Only a
 * provider error is reported as one; any other agent failure is thrown as is.
 */
export function extractText(result: GenerateResult): string {
	if (result.finishReason === 'error') {
		if (isProviderError(result.error)) throw new EvalModelCallError(result.error);
		throw result.error instanceof Error ? result.error : new Error(String(result.error));
	}
	const texts: string[] = [];
	for (const msg of result.messages) {
		if (!('role' in msg) || msg.role !== 'assistant') continue;
		if (!('content' in msg) || !Array.isArray(msg.content)) continue;
		for (const part of msg.content) {
			if (
				typeof part === 'object' &&
				part !== null &&
				'type' in part &&
				part.type === 'text' &&
				'text' in part
			) {
				texts.push(String(part.text));
			}
		}
	}
	return texts.join('');
}
