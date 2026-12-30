import type { McpServerRequestOutcome } from '@n8n/api-types';
import type { RefusalReason } from '@n8n/inbound-auth';
import { isRecord } from '@n8n/utils/is-record';

const KNOWN_MCP_METHODS: ReadonlySet<string> = new Set([
	'initialize',
	'notifications/initialized',
	'ping',
	'tools/list',
	'tools/call',
	'resources/list',
	'resources/templates/list',
	'resources/read',
	'prompts/list',
	'prompts/get',
	'skills/list',
	'skills/get',
	'server/discover',
	'subscriptions/listen',
	'notifications/cancelled',
	'logging/setLevel',
	'completion/complete',
]);

/**
 * Extracts a bounded MCP method label from a JSON-RPC request body so arbitrary client strings
 * cannot cause unbounded memory or warehouse column growth.
 */
export function normalizeMcpMethod(body: unknown): string {
	const item = Array.isArray(body) ? body[0] : body;
	if (!isRecord(item) || typeof item.method !== 'string' || item.method.trim() === '') {
		return 'unknown';
	}
	const method = item.method.trim();
	return KNOWN_MCP_METHODS.has(method) ? method : 'other';
}

/** The outcome of a request with a refused token. Healthy sign-in steps stay apart. */
export function refusalOutcome(reason: RefusalReason | undefined): McpServerRequestOutcome {
	switch (reason) {
		case 'insufficient_scope':
			return 'forbidden';
		case 'no-credential':
			return 'no_credential';
		case 'expired':
			return 'expired';
		case 'audience-mismatch':
			return 'audience_mismatch';
		default:
			return 'unauthorized';
	}
}

/** What the MCP handler reported about one request. */
export interface RpcSignals {
	unknownTool: boolean;
	errorCode?: number;
}

/** The outcome of a request that the MCP handler answered. */
export function responseOutcome(status: number, rpc: RpcSignals): McpServerRequestOutcome {
	if (status >= 500) return 'error';
	if (status === 404) return 'not_found';
	if (status >= 400) return 'bad_request';
	if (rpc.unknownTool) return 'unknown_tool';
	return rpc.errorCode === undefined ? 'ok' : 'rpc_error';
}

/** JSON-RPC reserves -32768 to -32000. Other codes go out as one value, to keep the rows few. */
export function rpcCodeOf(code: number | undefined): number | undefined {
	if (code === undefined) return undefined;
	return Number.isInteger(code) && code >= -32768 && code <= -32000 ? code : 0;
}
