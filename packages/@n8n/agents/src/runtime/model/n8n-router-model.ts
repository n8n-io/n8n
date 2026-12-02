import { isRecord } from '@n8n/utils/is-record';
import type * as AiSdk from 'ai';

import { loadAi } from './lazy-ai';
import type { FetchFn } from './model-factory';
import type { ModelConfig } from '../../types/sdk/agent';

/** The current AI SDK model interface, which every chat provider package implements. */
type RoutedModel = Extract<
	Parameters<typeof AiSdk.wrapLanguageModel>[0]['model'],
	{ specificationVersion: 'v4' }
>;
type CallOptions = Parameters<RoutedModel['doGenerate']>[0];

/**
 * The answer of the router: the model to call, and the n8n credential type of
 * its provider. The gateway and n8n name some providers differently, so they
 * identify a provider by its credential type.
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
	let ask: string | undefined;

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
		// The latest user message is the task, even when it has no text.
		if (ask === undefined && message.role === 'user') ask = texts.join('\n');
	}

	return {
		ask: (ask ?? '').slice(0, MAX_ASK_CHARS),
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

/**
 * The n8n Router as a model. For each ask it lets the gateway choose a model,
 * then sends the call to that model's provider in the provider's own API, with
 * a Gateway credits credential. The gateway admits and bills that call as any
 * other, so the router needs no translation between provider APIs.
 *
 * The choice is kept while the ask stays the same, so the model calls of one
 * agent turn (the tool loop) use one model and cost one decide request.
 */
export function createN8nRouterModel(options: N8nRouterModelOptions): RoutedModel {
	const decideUrl = `${options.baseURL.replace(/\/+$/, '')}/decide`;
	let current: { key: string; model: Promise<RoutedModel> } | undefined;

	async function decide(view: RequestView, signal?: AbortSignal): Promise<RoutedModel> {
		const requestBodyValues = {
			model: options.preset,
			request: view,
			...(options.credentialTypes && { credentialTypes: options.credentialTypes }),
		};
		const send = options.fetch ?? globalThis.fetch;
		const response = await send(decideUrl, {
			method: 'POST',
			headers: {
				...options.headers,
				'content-type': 'application/json',
				authorization: `Bearer ${options.apiKey}`,
			},
			body: JSON.stringify(requestBodyValues),
			signal,
		});
		const responseBody = await response.text();
		let parsed: unknown;
		try {
			parsed = JSON.parse(responseBody);
		} catch {
			parsed = undefined;
		}
		if (!response.ok || !isChoice(parsed)) {
			throw new (loadAi().APICallError)({
				message: errorMessage(parsed, response.status),
				url: decideUrl,
				requestBodyValues,
				statusCode: response.status,
				responseBody,
			});
		}

		const model = options.buildModel(
			await options.resolveTarget({ credentialType: parsed.credentialType, model: parsed.model }),
		);
		if (typeof model === 'string' || model.specificationVersion !== 'v4') {
			throw new Error(`The n8n Router cannot call the model "${parsed.model}"`);
		}
		return model;
	}

	async function route(callOptions: CallOptions): Promise<RoutedModel> {
		const view = buildRequestView(callOptions);
		const key = JSON.stringify([view.ask, view.hasTools, view.hasImages]);
		if (current?.key !== key) {
			const entry = { key, model: decide(view, callOptions.abortSignal) };
			current = entry;
			// A failed decision is not kept: the next call asks again.
			entry.model.catch(() => {
				if (current === entry) current = undefined;
			});
		}
		return await current.model;
	}

	return {
		specificationVersion: 'v4',
		provider: 'n8n-router',
		modelId: options.preset,
		// The target is unknown until the call, so no URL is passed through: the AI
		// SDK downloads files and sends their data, which every provider accepts.
		supportedUrls: {},
		doGenerate: async (callOptions) => await (await route(callOptions)).doGenerate(callOptions),
		doStream: async (callOptions) => await (await route(callOptions)).doStream(callOptions),
	};
}
