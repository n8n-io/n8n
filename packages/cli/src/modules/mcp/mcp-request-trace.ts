import {
	MCP_UNKNOWN_CLIENT_NAME,
	McpObservability,
	normalizeMcpMethod,
	protocolVersionOf,
	type McpRequestTrace,
} from '@n8n/backend-services/observability';
import { Container } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import type { NextFunction, Request, Response } from 'express';

import { OAuthClientRepository } from '@/modules/oauth-server/database/repositories/oauth-client.repository';

import type { McpCallerAuth } from '@n8n/backend-services/auth';

const CLIENT_NAME_MAX_LENGTH = 255;

/** What the shared tool wrapper needs to record a call. */
export interface ToolCallTracing {
	requestTrace: McpRequestTrace;
	clientName: string;
}

const requestTraces = new WeakMap<Request, McpRequestTrace>();

/** The trace of a request. Absent when `traceMcpRequest` did not run, or when nothing records it. */
export const requestTraceOf = (req: Request) => requestTraces.get(req);

/**
 * Starts the trace of a request to the instance MCP server. It must be the first middleware of a
 * route, so that a request that a later middleware refuses gets a trace too.
 */
export function traceMcpRequest(req: Request, res: Response, next: NextFunction) {
	const requestTrace = Container.get(McpObservability).startRequest({
		method: normalizeMcpMethod(req.body),
		httpMethod: req.method,
		serverType: 'instance',
		preview: false,
		protocolVersion: protocolVersionOf(req.body, req.headers['mcp-protocol-version']),
	});
	if (!requestTrace.isRecording()) {
		next();
		return;
	}
	requestTraces.set(req, requestTrace);
	// `close` comes after a full response and also after a client that disconnects.
	res.once('close', () =>
		requestTrace.end({
			httpStatus: res.statusCode,
			clientDisconnected: !res.writableFinished,
		}),
	);
	next();
}

/**
 * Keeps the trace open while an async middleware runs. Without it, a client that disconnects during
 * the sign-in ends the trace before the handler can add the tool call. The handler must hold the
 * trace itself as soon as `next` calls it.
 */
export function holdTraceOpen(
	middleware: (req: Request, res: Response, next: NextFunction) => Promise<void>,
) {
	return async (req: Request, res: Response, next: NextFunction) => {
		const run = async () => await middleware(req, res, next);
		await (requestTraceOf(req)?.holdOpen(run) ?? run());
	};
}

/**
 * The registered OAuth name of the AI client, as for custom MCP servers. The name that a client
 * declares in the request is not used, because each new value adds a new series to the metric.
 */
export async function tracedClientName(caller: McpCallerAuth | undefined): Promise<string> {
	const registered = caller?.clientId
		? await Container.get(OAuthClientRepository)
				.findById(caller.clientId, {})
				.then((client) => client?.name)
				.catch(() => undefined)
		: undefined;
	return Array.from(registered || MCP_UNKNOWN_CLIENT_NAME)
		.slice(0, CLIENT_NAME_MAX_LENGTH)
		.join('');
}

/** The SDK answers a call to a tool that is not registered with this message. */
export function isUnknownToolError(body: unknown, message: string): boolean {
	if (!isRecord(body) || body.method !== 'tools/call' || !isRecord(body.params)) return false;
	return message === `Tool ${String(body.params.name)} not found`;
}
