import {
	McpObservability,
	normalizeMcpMethod,
	type McpRequestTrace,
} from '@n8n/backend-services/observability';
import { Container } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import type { NextFunction, Request, Response } from 'express';

import { OAuthClientRepository } from '@/modules/oauth-server/database/repositories/oauth-client.repository';

import type { McpCallerAuth } from '@n8n/backend-services/auth';

const CLIENT_NAME_MAX_LENGTH = 255;
const UNKNOWN_CLIENT_NAME = 'Unknown client';

/** What the shared tool wrapper needs to record a call. */
export interface ToolCallTracing {
	requestTrace: McpRequestTrace;
	clientName: string;
}

const requestTraces = new WeakMap<Request, McpRequestTrace>();

/** The trace of a request. Absent when the request did not go through `traceMcpRequest`. */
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
	});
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
 * The name of the AI client. The registered OAuth name comes first, as for custom MCP servers. A
 * 2025 client sends its own name only in `initialize`, so a tool call often does not have it.
 */
export async function tracedClientName(
	caller: McpCallerAuth | undefined,
	declaredName: unknown,
): Promise<string> {
	const registered = caller?.clientId
		? await Container.get(OAuthClientRepository)
				.findById(caller.clientId, {})
				.then((client) => client?.name)
				.catch(() => undefined)
		: undefined;
	const declared = typeof declaredName === 'string' ? declaredName : undefined;
	const name = registered || declared || UNKNOWN_CLIENT_NAME;
	return Array.from(name).slice(0, CLIENT_NAME_MAX_LENGTH).join('');
}

/** The SDK answers a call to a tool that is not registered with this message. */
export function isUnknownToolError(body: unknown, message: string): boolean {
	if (!isRecord(body) || body.method !== 'tools/call' || !isRecord(body.params)) return false;
	return message === `Tool ${String(body.params.name)} not found`;
}
