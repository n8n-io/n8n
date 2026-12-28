import type { McpServerRequestOutcome, McpServerUrlTarget } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import {
	McpObservability,
	normalizeMcpMethod,
	protocolVersionOf,
	refusalOutcome,
	responseOutcome,
	rpcCodeOf,
	type McpRequestTrace,
	type RpcSignals,
} from '@n8n/backend-services/observability';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import {
	createIpRateLimit,
	Delete,
	Get,
	Options,
	Post,
	RootLevelController,
} from '@n8n/decorators';
import { Container } from '@n8n/di';
import { lazyImport } from '@n8n/utils/lazy-import';
import type { Request, Response } from 'express';

import type { McpServerRecord } from '../database/repositories/mcp-server.repository';
import { McpServersConfig } from '../mcp-servers.config';
import { McpServerConnectionRecorder } from '../services/mcp-server-connection-recorder.service';
import {
	MCP_SERVER_PREVIEW_SEGMENT,
	MCP_SERVERS_PATH,
	McpServerProtectedResource,
	type McpServerServed,
} from '../services/mcp-server-protected-resource.service';
import { McpServerRequestMetricsService } from '../services/mcp-server-request-metrics.service';
import type { McpServerCaller } from '../services/mcp-server-runtime.service';
import { McpServerRuntimeService } from '../services/mcp-server-runtime.service';

type RuntimeRequest = Request<{ slug: string }>;

// The routes skip the n8n session and take a bearer token, so they get an IP rate limit, as the
// instance MCP does.
const routeOptions = {
	skipAuth: true,
	usesTemplates: true,
	ipRateLimit: createIpRateLimit(Container.get(McpServersConfig).rateLimit),
} as const;

const PREVIEW_PATH = `/:slug/${MCP_SERVER_PREVIEW_SEGMENT}`;

/**
 * The MCP endpoint of each custom server: MCP over streamable HTTP, with no session and no SSE.
 * Each POST carries the token, and n8n builds a new MCP server object for the request, so any
 * main instance can answer. `/:slug` serves the published version, and `/:slug/preview` (the
 * "Test URL" in the UI) serves the draft.
 */
@RootLevelController(MCP_SERVERS_PATH)
export class McpServerRuntimeController {
	constructor(
		private readonly resources: McpServerProtectedResource,
		private readonly runtime: McpServerRuntimeService,
		private readonly connections: McpServerConnectionRecorder,
		private readonly metrics: McpServerRequestMetricsService,
		private readonly observability: McpObservability,
		private readonly logger: Logger,
	) {}

	@Post('/:slug', routeOptions)
	async handle(req: RuntimeRequest, res: Response) {
		await this.serve(req, res, 'published');
	}

	@Post(PREVIEW_PATH, routeOptions)
	async handlePreview(req: RuntimeRequest, res: Response) {
		await this.serve(req, res, 'preview');
	}

	private async serve(req: RuntimeRequest, res: Response, target: McpServerUrlTarget) {
		const method = normalizeMcpMethod(req.body);
		const served = await this.traceRequest(
			req,
			res,
			target,
			method,
			async (requestTrace) => await this.answer(req, res, target, method, requestTrace),
		);
		// After the end of the trace, so that the request duration leaves out the client name lookup.
		if (served) await this.trackInitialize(served.server, served.caller, req.body);
	}

	/**
	 * Every request gets one trace, also a refused request and a request that throws. A CORS
	 * preflight gets none, because it is not a request of an MCP client to the server.
	 */
	private async traceRequest<T>(
		req: RuntimeRequest,
		res: Response,
		target: McpServerUrlTarget,
		method: string,
		answer: (requestTrace: McpRequestTrace) => Promise<T>,
	): Promise<T> {
		const requestTrace = this.observability.startRequest({
			method,
			httpMethod: req.method,
			serverType: 'custom',
			preview: target === 'preview',
			protocolVersion: protocolVersionOf(req.body, req.headers['mcp-protocol-version']),
		});
		let httpStatus = 500;
		try {
			const result = await requestTrace.run(async () => await answer(requestTrace));
			httpStatus = res.statusCode;
			return result;
		} finally {
			requestTrace.end({
				httpStatus,
				clientDisconnected: res.destroyed && !res.writableFinished,
			});
		}
	}

	/** Returns the server and the caller when the server answered the request without an error. */
	private async answer(
		req: RuntimeRequest,
		res: Response,
		target: McpServerUrlTarget,
		method: ReturnType<typeof normalizeMcpMethod>,
		requestTrace: McpRequestTrace,
	): Promise<{ server: McpServerRecord; caller: McpServerCaller } | undefined> {
		const startedAt = Date.now();
		const recordMetric = (
			outcome: McpServerRequestOutcome,
			serverId?: string,
			rpcCode?: number,
		) => {
			requestTrace.setOutcome(outcome, rpcCode);
			this.metrics.recordRequest({
				method,
				outcome,
				durationMs: Math.max(0, Date.now() - startedAt),
				serverId,
				rpcCode,
			});
		};

		this.setCorsHeaders(res);
		const lookup = await this.resources.lookupServer(req.params.slug, target);
		if (lookup.status !== 'found') {
			recordMetric(lookup.status === 'disabled' ? 'disabled' : 'not_found');
			res.status(404).end();
			return;
		}
		const { server } = lookup;
		requestTrace.setServer(server);
		const served: McpServerServed = { server, target };

		const admitted = await this.runtime.admit(served, req);
		if (!admitted.ok) {
			const status = admitted.reason === 'insufficient_scope' ? 403 : 401;
			recordMetric(refusalOutcome(admitted.reason), server.id);
			res.set('WWW-Authenticate', await this.runtime.challenge(admitted));
			res.status(status).end();
			return;
		}

		const caller = this.runtime.callerOf(admitted.context);
		await this.recordUse(served, caller);

		try {
			const { createMcpHandler } = await lazyImport<typeof import('@modelcontextprotocol/server')>(
				async () => await import('@modelcontextprotocol/server'),
			);
			const { toNodeHandler } = await lazyImport<typeof import('@modelcontextprotocol/node')>(
				async () => await import('@modelcontextprotocol/node'),
			);
			// A JSON-RPC error goes back in a 200 response, so the server reports it here.
			const rpc: RpcSignals = { unknownTool: false };
			const handler = createMcpHandler(
				async () =>
					await this.runtime.createServer(served, caller, {
						onUnknownTool: () => {
							rpc.unknownTool = true;
						},
						onRpcErrorCode: (code) => {
							rpc.errorCode ??= code;
						},
						requestTrace,
					}),
				{ legacy: 'stateless', onerror: (error) => this.logError(error) },
			);
			await toNodeHandler(handler)(req, res, req.body);
			// The same rule as the instance MCP: a request that the server served is a use.
			if (res.statusCode < 400) this.runtime.recordClientUse(served, req, admitted.context);
			const outcome = responseOutcome(res.statusCode, rpc);
			recordMetric(outcome, server.id, rpcCodeOf(rpc.errorCode));
			return outcome === 'ok' ? { server, caller } : undefined;
		} catch (error) {
			this.logError(error);
			recordMetric('error', server.id);
			if (!res.headersSent) {
				res.status(500).json({
					jsonrpc: '2.0',
					error: { code: -32603, message: 'Internal server error' },
					id: null,
				});
			}
			return;
		}
	}

	/** The CORS preflight of a browser-based MCP client. */
	@Options('/:slug', routeOptions)
	preflight(_req: RuntimeRequest, res: Response) {
		this.answerPreflight(res);
	}

	@Options(PREVIEW_PATH, routeOptions)
	preflightPreview(_req: RuntimeRequest, res: Response) {
		this.answerPreflight(res);
	}

	private answerPreflight(res: Response) {
		this.setCorsHeaders(res);
		res.header('Access-Control-Max-Age', '86400');
		res.status(204).end();
	}

	/** The endpoint keeps no session, so it has no stream to offer and nothing to end. */
	@Get('/:slug', routeOptions)
	async get(req: RuntimeRequest, res: Response) {
		await this.methodNotAllowed(req, res, 'published');
	}

	@Get(PREVIEW_PATH, routeOptions)
	async getPreview(req: RuntimeRequest, res: Response) {
		await this.methodNotAllowed(req, res, 'preview');
	}

	@Delete('/:slug', routeOptions)
	async delete(req: RuntimeRequest, res: Response) {
		await this.methodNotAllowed(req, res, 'published');
	}

	@Delete(PREVIEW_PATH, routeOptions)
	async deletePreview(req: RuntimeRequest, res: Response) {
		await this.methodNotAllowed(req, res, 'preview');
	}

	/** The connection row only informs the builder. A failed write must not fail the request. */
	private async recordUse({ server, target }: McpServerServed, caller: McpServerCaller) {
		if (!caller.clientId) return;
		try {
			await this.connections.recordUse(server, caller.userId, caller.clientId, target);
		} catch (error) {
			this.logger.warn('Could not record the use of a custom MCP server', {
				error: ensureError(error).message,
			});
		}
	}

	private async trackInitialize(server: McpServerRecord, caller: McpServerCaller, body: unknown) {
		try {
			await this.runtime.trackInitialize(server, caller, body);
		} catch (error) {
			this.logger.warn('Could not record initialize telemetry for a custom MCP server', {
				error: ensureError(error).message,
			});
		}
	}

	private logError(error: unknown) {
		this.logger.error('Custom MCP server request failed', { error: ensureError(error).message });
	}

	/** An unknown server, or one behind a flag that is off, answers 404 for every method. */
	private async methodNotAllowed(req: RuntimeRequest, res: Response, target: McpServerUrlTarget) {
		await this.traceRequest(req, res, target, normalizeMcpMethod(req.body), async (trace) => {
			this.setCorsHeaders(res);
			const lookup = await this.resources.lookupServer(req.params.slug, target);
			if (lookup.status !== 'found') {
				trace.setOutcome(lookup.status);
				res.status(404).end();
				return;
			}
			trace.setServer(lookup.server);
			trace.setOutcome('bad_request');
			res.set('Allow', 'POST');
			res.status(405).end();
		});
	}

	private setCorsHeaders(res: Response) {
		res.header('Access-Control-Allow-Origin', '*');
		res.header('Access-Control-Allow-Methods', 'POST, OPTIONS');
		res.header(
			'Access-Control-Allow-Headers',
			'Content-Type, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name',
		);
		res.header('Access-Control-Expose-Headers', 'WWW-Authenticate');
	}
}
