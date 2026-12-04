import { isRecord } from '@n8n/utils/is-record';
import type * as AiSdk from 'ai';

import { loadAi } from './lazy-ai';
import type { FetchFn } from './model-factory';
import {
	countToolErrorsThisTurn,
	isN8nRouterTier,
	MAX_MODEL_CALLS_PER_TIER,
	nextTier,
	TOOL_ERRORS_PER_TIER,
	type N8nRouterTier,
} from './n8n-router-escalation';
import { withPromptCacheMarkers } from './n8n-router-prompt-cache';
import { N8N_ROUTER_TIER_HEADER } from './n8n-router-side-call';
import type { ModelConfig } from '../../types/sdk/agent';

/** The current AI SDK model interface, which every chat provider package implements. */
type RoutedModel = Extract<
	Parameters<typeof AiSdk.wrapLanguageModel>[0]['model'],
	{ specificationVersion: 'v4' }
>;
type CallOptions = Parameters<RoutedModel['doGenerate']>[0];

/**
 * A model that the router names, with the n8n credential type of its provider.
 * The gateway and n8n name some providers differently, so they identify a
 * provider by its credential type.
 */
export interface N8nRouterChoice {
	credentialType: string;
	model: string;
}

/** Returns the model config of a choice, with a credential for its provider. */
export type N8nRouterTargetResolver = (choice: N8nRouterChoice) => Promise<ModelConfig>;

export interface N8nRouterModelOptions {
	/** The preset: the part of the model id after `n8n-router/`. */
	preset: string;
	apiKey: string;
	/** Gateway URL of the router. The decide endpoint is below it. */
	baseURL: string;
	/** Sent with the decide request, for example a custom preset or a tier. */
	headers?: Record<string, string>;
	/** Credential types of the providers the host can call. The router chooses among them. */
	credentialTypes?: string[];
	resolveTarget: N8nRouterTargetResolver;
	/** Builds the model of a resolved target. */
	buildModel: (config: ModelConfig) => AiSdk.LanguageModel;
	fetch?: FetchFn;
}

/** What the router reads to choose a model. It holds the current ask, never the transcript. */
interface RequestView {
	ask: string;
	/** The user message before the ask, so the gateway can rate a short follow-up with it. */
	previousAsk?: string;
	hasTools: boolean;
	hasImages: boolean;
	estimatedInputTokens: number;
	maxOutputTokens?: number;
}

/** About 4 characters per token is good enough for routing. */
const CHARS_PER_TOKEN = 4;
/** Rough tokens per image, so an image-heavy prompt does not size as free. */
const TOKENS_PER_IMAGE = 1_500;
/** The gateway caps the ask as well; this only keeps the request small. */
const MAX_ASK_CHARS = 6_000;

function jsonLength(value: unknown): number {
	try {
		return JSON.stringify(value)?.length ?? 0;
	} catch {
		return 0;
	}
}

/**
 * Build the router's view of a model call. The ask is the latest user message
 * only, so every model call of one agent turn has the same ask. The size covers
 * everything the model receives: messages, tool calls and results, tool schemas.
 */
export function buildRequestView(options: CallOptions): RequestView {
	let chars = options.tools?.length ? jsonLength(options.tools) : 0;
	let images = 0;
	// The texts of the user messages, latest first.
	const asks: string[] = [];

	for (let i = options.prompt.length - 1; i >= 0; i--) {
		const message = options.prompt[i];
		if (typeof message.content === 'string') {
			chars += message.content.length;
			continue;
		}
		const texts: string[] = [];
		for (const part of message.content) {
			if (part.type === 'text' || part.type === 'reasoning') {
				chars += part.text.length;
				if (part.type === 'text') texts.push(part.text);
			} else if (part.type === 'file') {
				// Only images count: the gateway routes by vision support.
				if (part.mediaType.startsWith('image/')) images++;
			} else {
				chars += jsonLength(part);
			}
		}
		if (message.role === 'user') asks.push(texts.join('\n'));
	}

	// The latest user message is the task, even when it has no text.
	const [ask = '', previousAsk = ''] = asks;
	return {
		ask: ask.slice(0, MAX_ASK_CHARS),
		...(previousAsk.length > 0 && { previousAsk: previousAsk.slice(0, MAX_ASK_CHARS) }),
		hasTools: (options.tools?.length ?? 0) > 0,
		hasImages: images > 0,
		estimatedInputTokens: Math.ceil(chars / CHARS_PER_TOKEN) + images * TOKENS_PER_IMAGE,
		...(options.maxOutputTokens !== undefined && { maxOutputTokens: options.maxOutputTokens }),
	};
}

function errorMessage(body: unknown, status: number): string {
	const error = isRecord(body) && isRecord(body.error) ? body.error : body;
	const message = isRecord(error) ? error.message : undefined;
	return typeof message === 'string' && message.length > 0
		? message
		: `The n8n Router could not choose a model (HTTP ${status})`;
}

function isChoice(value: unknown): value is N8nRouterChoice {
	return (
		isRecord(value) &&
		typeof value.credentialType === 'string' &&
		value.credentialType.length > 0 &&
		typeof value.model === 'string' &&
		value.model.length > 0
	);
}

/** The choices of one decision: the chosen model first, then its fallbacks in order. */
function readChoices(value: unknown): N8nRouterChoice[] | undefined {
	if (!isChoice(value)) return undefined;
	const fallbacks: unknown[] =
		isRecord(value) && Array.isArray(value.fallbacks) ? value.fallbacks : [];
	return [value, ...fallbacks.filter(isChoice)].map(({ credentialType, model }) => ({
		credentialType,
		model,
	}));
}

/**
 * Whether a failed call is worth sending to another model. A cancelled call is
 * not, and neither is one that the gateway refused for the caller's token or
 * credits: every provider would refuse it the same way.
 */
function canFallBack(error: unknown, signal: AbortSignal | undefined): boolean {
	if (signal?.aborted) return false;
	const { APICallError } = loadAi();
	return !(
		APICallError.isInstance(error) &&
		(error.statusCode === 401 || error.statusCode === 402)
	);
}

/** The models of one decision, and what the turn has needed from them so far. */
interface Route {
	/** The chosen model first, then its fallbacks in order. */
	choices: N8nRouterChoice[];
	/** Built on first use. */
	models: Array<RoutedModel | undefined>;
	/** Index of the model to call: the chosen one, or the fallback that worked. */
	start: number;
	/** The tier that the gateway gave the ask. */
	tier?: N8nRouterTier;
	/** Model calls made on this route. */
	calls: number;
	/** Failed tool calls of the turn at the time the route was chosen. */
	toolErrorsBefore: number;
}

/**
 * The n8n Router as a model. For each ask it lets the gateway choose a model,
 * then sends the call to that model's provider in the provider's own API, with
 * a Gateway credits credential. The gateway admits and bills that call as any
 * other, so the router needs no translation between provider APIs.
 *
 * The choice is kept while the ask stays the same, so the model calls of one
 * agent turn (the tool loop) use one model and cost one decide request.
 *
 * Fallback: the gateway can name fallbacks with its choice. When a call fails
 * before it answers, the next fallback gets the call, and the rest of the turn
 * stays on the model that worked. A stream that breaks after it started is not
 * retried: its output is already with the caller.
 *
 * Escalation: a turn that struggles on its model (tool calls that fail, or a
 * tool loop that does not end) moves one tier up in the preset, and again while
 * the trouble goes on. So a cheap first choice is a bounded risk.
 */
export function createN8nRouterModel(options: N8nRouterModelOptions): RoutedModel {
	const routerUrl = options.baseURL.replace(/\/+$/, '');
	const send = options.fetch ?? globalThis.fetch;
	const authHeaders = {
		'content-type': 'application/json',
		authorization: `Bearer ${options.apiKey}`,
	};
	// A side call sets its own tier, so trouble on it never moves it.
	const tierIsSet = Object.keys(options.headers ?? {}).some(
		(header) => header.toLowerCase() === N8N_ROUTER_TIER_HEADER,
	);
	let current: { key: string; route: Promise<Route> } | undefined;

	async function decide(
		callOptions: CallOptions,
		view: RequestView,
		escalateTo?: N8nRouterTier,
	): Promise<Route> {
		const decideUrl = `${routerUrl}/decide`;
		const requestBodyValues = {
			model: options.preset,
			request: view,
			...(options.credentialTypes && { credentialTypes: options.credentialTypes }),
			...(escalateTo && { reason: 'escalation' }),
		};
		const response = await send(decideUrl, {
			method: 'POST',
			headers: {
				...options.headers,
				...(escalateTo && { [N8N_ROUTER_TIER_HEADER]: escalateTo }),
				...authHeaders,
			},
			body: JSON.stringify(requestBodyValues),
			signal: callOptions.abortSignal,
		});
		const responseBody = await response.text();
		let parsed: unknown;
		try {
			parsed = JSON.parse(responseBody);
		} catch {
			parsed = undefined;
		}
		const choices = response.ok ? readChoices(parsed) : undefined;
		if (!choices) {
			throw new (loadAi().APICallError)({
				message: errorMessage(parsed, response.status),
				url: decideUrl,
				requestBodyValues,
				statusCode: response.status,
				responseBody,
			});
		}
		const tier = isRecord(parsed) && isN8nRouterTier(parsed.tier) ? parsed.tier : undefined;
		return {
			choices,
			models: [],
			start: 0,
			...(tier && { tier }),
			calls: 0,
			toolErrorsBefore: countToolErrorsThisTurn(callOptions.prompt),
		};
	}

	/** The route of the ask, moved one tier up when the turn struggles on it. */
	async function routeFor(callOptions: CallOptions): Promise<Route> {
		const view = buildRequestView(callOptions);
		const key = JSON.stringify([view.ask, view.hasTools, view.hasImages]);
		if (current?.key !== key) {
			const entry = { key, route: decide(callOptions, view) };
			current = entry;
			// A failed decision is not kept: the next call asks again.
			entry.route.catch(() => {
				if (current === entry) current = undefined;
			});
		}
		const route = await current.route;

		const toolErrors = countToolErrorsThisTurn(callOptions.prompt);
		const struggles =
			route.calls >= MAX_MODEL_CALLS_PER_TIER ||
			toolErrors - route.toolErrorsBefore >= TOOL_ERRORS_PER_TIER;
		const higherTier = struggles && route.tier && !tierIsSet ? nextTier(route.tier) : undefined;
		if (!higherTier) return route;
		try {
			const escalated = await decide(callOptions, view, higherTier);
			current = { key, route: Promise.resolve(escalated) };
			return escalated;
		} catch {
			// The turn goes on with the model it has. The trouble has to build up
			// again before the next try, so a gateway that is down is not asked on
			// every call.
			route.calls = 0;
			route.toolErrorsBefore = toolErrors;
			return route;
		}
	}

	async function modelAt(route: Route, index: number): Promise<RoutedModel> {
		const built = route.models[index];
		if (built) return built;
		const choice = route.choices[index];
		const model = options.buildModel(await options.resolveTarget(choice));
		if (typeof model === 'string' || model.specificationVersion !== 'v4') {
			throw new Error(`The n8n Router cannot call the model "${choice.model}"`);
		}
		route.models[index] = model;
		return model;
	}

	/** Tell the gateway that a call left `failed`, so fallbacks show in its metrics. */
	function reportFallback(route: Route, failed: N8nRouterChoice, used?: N8nRouterChoice): void {
		const report = async () =>
			await send(`${routerUrl}/fallbacks`, {
				method: 'POST',
				headers: authHeaders,
				body: JSON.stringify({ model: options.preset, tier: route.tier, failed, used }),
			});
		// Only a count: a report that fails must not fail the turn.
		void report().catch(() => {});
	}

	async function call<T>(
		callOptions: CallOptions,
		run: (model: RoutedModel, callOptions: CallOptions) => PromiseLike<T>,
	): Promise<T> {
		const route = await routeFor(callOptions);
		route.calls++;
		const first = route.start;
		let firstError: unknown;
		for (let index = first; index < route.choices.length; index++) {
			const choice = route.choices[index];
			try {
				const result = await run(
					await modelAt(route, index),
					withPromptCacheMarkers(choice.credentialType, callOptions),
				);
				if (index !== first) {
					route.start = index;
					reportFallback(route, route.choices[first], choice);
				}
				return result;
			} catch (error) {
				if (!canFallBack(error, callOptions.abortSignal)) throw error;
				// The error of the chosen model says the most about the user's own preset.
				firstError ??= error;
			}
		}
		if (route.choices.length - first > 1) reportFallback(route, route.choices[first]);
		throw firstError;
	}

	return {
		specificationVersion: 'v4',
		provider: 'n8n-router',
		modelId: options.preset,
		// The target is unknown until the call, so no URL is passed through: the AI
		// SDK downloads files and sends their data, which every provider accepts.
		supportedUrls: {},
		doGenerate: async (callOptions) =>
			await call(callOptions, async (model, prepared) => await model.doGenerate(prepared)),
		doStream: async (callOptions) =>
			await call(callOptions, async (model, prepared) => await model.doStream(prepared)),
	};
}
