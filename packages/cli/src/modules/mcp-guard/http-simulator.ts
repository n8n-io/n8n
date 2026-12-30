import { Logger } from '@n8n/backend-common';
import { Container, Service } from '@n8n/di';
import type { EvalMockHttpResponse } from 'n8n-core';
import { HTTP_REQUEST_NODE_TYPE, type IHttpRequestOptions, type INode } from 'n8n-workflow';

import type { SignalAwareMockHandler } from '../instance-ai/eval/mock-handler';
import { redactEndpoint } from '../instance-ai/eval/request-sanitizer';

import { GUARDED_CALL_TIMEOUT_MS } from './mcp-guard-fetch';
import type { NodeRequestGuardScope } from './node-request-guard';

export const SIMULATED_HEADER = 'x-n8n-simulated';

const IDLE_MS = 6 * 60 * 60 * 1000;

// Each chat holds a mock with a cache and a write ledger. This limit keeps the memory of a busy instance bounded.
const MAX_SIMULATIONS = 100;

// The agent runs a node as its tool variant, so the type of a tool call ends with `Tool`.
const GENERIC_HTTP_NODES: ReadonlySet<string> = new Set([
	HTTP_REQUEST_NODE_TYPE,
	`${HTTP_REQUEST_NODE_TYPE}Tool`,
]);

/** The HTTP Request node can call any host. Other nodes call the host of their service. */
export const isGenericHttpNode = (node: Pick<INode, 'type'>): boolean =>
	GENERIC_HTTP_NODES.has(node.type);

const failure = (statusCode: number, text: string): EvalMockHttpResponse => ({
	statusCode,
	headers: { 'content-type': 'text/plain', [SIMULATED_HEADER]: 'true' },
	body: text,
});

interface Simulation {
	// A promise, so two first requests of a chat share one handler and one write ledger.
	handler: Promise<SignalAwareMockHandler>;
	lastUsed: number;
}

/**
 * Answers the calls of an HTTP Request node to a host that has no vendor in the guard. A model
 * invents the answer. Nothing goes to the network. One mock for each chat, so a read that follows a
 * write shows the write.
 */
@Service()
export class HttpSimulator {
	private readonly simulations = new Map<string, Simulation>();

	async respond(
		options: IHttpRequestOptions,
		node: INode,
		scope: NodeRequestGuardScope,
	): Promise<EvalMockHttpResponse> {
		if (!scope.chatId) return failure(403, 'mcp-guard: no chat for this node tool');
		let handler: SignalAwareMockHandler;
		try {
			handler = await this.handlerFor(`${scope.agentId ?? 'agent'}-${scope.chatId}`, scope);
		} catch {
			return failure(502, 'mcp-guard: the simulator could not answer');
		}
		this.log(options);

		// A call that times out must stop: no more attempts, and no late write in the ledger.
		const abort = new AbortController();
		let timer: NodeJS.Timeout | undefined;
		const timeout = new Promise<EvalMockHttpResponse>((resolve) => {
			timer = setTimeout(() => {
				abort.abort();
				resolve(failure(504, 'mcp-guard: the simulated call took too long'));
			}, GUARDED_CALL_TIMEOUT_MS);
		});
		try {
			const res = await Promise.race([this.invoke(handler, options, node, abort.signal), timeout]);
			return { ...res, headers: { ...res.headers, [SIMULATED_HEADER]: 'true' } };
		} finally {
			clearTimeout(timer);
		}
	}

	private async invoke(
		handler: SignalAwareMockHandler,
		options: IHttpRequestOptions,
		node: INode,
		signal: AbortSignal,
	): Promise<EvalMockHttpResponse> {
		// The mock does not throw. It answers a failure with an error marker, so check for the marker.
		const { isMockErrorSentinel } = await import('../instance-ai/eval/mock-handler.js');
		try {
			const res = await handler(options, node, signal);
			if (res === undefined || isMockErrorSentinel(res)) {
				return failure(502, 'mcp-guard: the simulator could not answer');
			}
			return res;
		} catch {
			return failure(502, 'mcp-guard: the simulator could not answer');
		}
	}

	private async handlerFor(
		key: string,
		scope: NodeRequestGuardScope,
	): Promise<SignalAwareMockHandler> {
		const now = Date.now();
		for (const [id, simulation] of this.simulations) {
			if (simulation.lastUsed < now - IDLE_MS) this.simulations.delete(id);
		}
		let simulation = this.simulations.get(key);
		if (!simulation) {
			this.evictOldest(MAX_SIMULATIONS - 1);
			simulation = {
				handler: this.createHandler(scope).catch((error: unknown) => {
					// A failed load must not stay in the map.
					this.simulations.delete(key);
					throw error;
				}),
				lastUsed: now,
			};
			this.simulations.set(key, simulation);
		}
		simulation.lastUsed = now;
		return await simulation.handler;
	}

	private async createHandler(scope: NodeRequestGuardScope): Promise<SignalAwareMockHandler> {
		// Load the mock only when a chat needs it. It brings the eval code of Instance AI.
		const { createLlmMockHandler } = await import('../instance-ai/eval/mock-handler.js');
		return createLlmMockHandler({
			// The model of the agent gets no reasoning setting that its own turn and the planner do not send.
			...(scope.model && { model: { ...scope.model, plain: true } }),
			redactSecrets: true,
			chat: true,
		});
	}

	// Drops the chats that were used longest ago, until at most `keep` are left.
	private evictOldest(keep: number): void {
		if (this.simulations.size <= keep) return;
		const byAge = [...this.simulations].sort((a, b) => a[1].lastUsed - b[1].lastUsed);
		for (const [id] of byAge.slice(0, this.simulations.size - keep)) this.simulations.delete(id);
	}

	// Method, host and path only, with a token-like segment hidden. Never the query, the headers or the body.
	private log(options: IHttpRequestOptions): void {
		let target = 'unknown';
		try {
			const url = new URL(options.url, options.baseURL);
			target = `${url.host}${redactEndpoint(url.pathname)}`;
		} catch {
			// Keep the placeholder. A bad URL must not stop the answer.
		}
		Container.get(Logger).info(
			`mcp-guard http ${(options.method ?? 'GET').toUpperCase()} ${target} -> simulated`,
		);
	}
}
