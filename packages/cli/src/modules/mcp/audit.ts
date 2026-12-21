import type { Logger } from '@n8n/backend-common';
import { type EventService, loginOf } from '@n8n/backend-services';
import type { McpCallerAuth } from '@n8n/backend-services/auth';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { isRecord } from '@n8n/utils/is-record';
import { createHash } from 'node:crypto';
import { z } from 'zod';

import { clientMetadata } from './client-metadata';
import type { Call, Risk } from './operation';

import type { Telemetry } from '@/telemetry';

type Principal = Pick<Call, 'user' | 'ctx'>;
export type ToolAttempt = {
	wireName: string;
	toolName: string;
	risk?: Risk;
	outcome: 'success' | 'error' | 'cancelled';
	discovery?: unknown;
};

function callerAuth({ security }: Call['ctx']): McpCallerAuth | undefined {
	if (security?.authMethod === 'api-key') return { authType: 'api_key' };
	if (security?.authMethod === 'oauth-access-token' && security.clientId) {
		return { authType: 'oauth', clientId: security.clientId };
	}
	return undefined;
}

// Only client-selected labels can cross the telemetry boundary. Never send free text.
const intent = z.enum(['explore', 'build', 'debug', 'run', 'publish', 'manage']);
const missing = z.enum([
	'file_upload',
	'file_download',
	'credentials',
	'node_options',
	'workflow',
	'agent',
	'data_table',
	'project',
	'knowledge',
	'app',
	'custom_server',
	'other',
]);
const conversationId = z.uuidv4();

function client({ user, ctx }: Principal, params: unknown) {
	const { input_actions, client_capabilities, ...identity } = clientMetadata(params);
	const meta = isRecord(params) && isRecord(params._meta) ? params._meta : {};
	const id = conversationId.safeParse(meta['n8n.io/conversationId']).data;
	const auth = callerAuth(ctx);
	const scope = [
		user.id,
		auth?.authType,
		auth?.clientId,
		identity.client_brand,
		identity.client_type,
	];
	const conversation_key = id
		? createHash('sha256')
				.update(JSON.stringify([...scope, id.toLowerCase()]))
				.digest('hex')
		: undefined;
	return {
		common: {
			user_id: user.id,
			...identity,
			conversation_key,
			client_capabilities: JSON.stringify(client_capabilities),
		},
		input_actions: JSON.stringify(input_actions),
		intent: intent.safeParse(meta['n8n.io/intent']).data,
		missing_capability: missing.safeParse(meta['n8n.io/missingCapability']).data,
	};
}

// Only the catalog produces these names. Do not read names from the search request.
function discoveryFields(result: unknown) {
	if (!isRecord(result)) return {};
	if (typeof result.name === 'string') return { discovered_names: JSON.stringify([result.name]) };
	if (!Array.isArray(result.operations) || typeof result.total !== 'number') return {};
	return {
		discovery_total: result.total,
		discovered_names: JSON.stringify(result.operations.filter(isRecord).map(({ name }) => name)),
	};
}

export class McpAudit {
	constructor(
		private readonly events: EventService,
		private readonly telemetry: Telemetry,
		private readonly logger: Logger,
	) {}

	private track(send: () => void) {
		try {
			send();
		} catch {
			this.logger.warn('Could not record MCP telemetry');
		}
	}

	handshake(principal: Principal, body: unknown, status: number, failed: boolean) {
		if (!isRecord(body) || (body.method !== 'initialize' && body.method !== 'server/discover'))
			return;
		this.track(() => {
			const { common } = client(principal, body.params);
			// The legacy SDK returns HTTP 200 for an unsupported server/discover request.
			const error =
				failed ||
				status >= 400 ||
				(body.method === 'server/discover' && common.protocol_version !== '2026-07-28');
			this.telemetry.track(TELEMETRY_EVENT.MCP.USER_CONNECTED_TO_MCP_SERVER, {
				...common,
				user_kind: principal.user.kind,
				auth_type: callerAuth(principal.ctx)?.authType,
				mcp_connection_status: error ? 'error' : 'success',
				http_status: error ? status : undefined,
			});
		});
	}

	listed(principal: Principal, params: unknown, names: string[]) {
		this.track(() =>
			this.telemetry.track(TELEMETRY_EVENT.MCP.TOOLS_LISTED, {
				...client(principal, params).common,
				tool_count: names.length,
				listed_tool_names: JSON.stringify(names),
			}),
		);
	}

	record(call: Call, attempt: ToolAttempt, started: number, params: unknown) {
		const { user, ctx } = call;
		const { toolName, wireName, risk, outcome } = attempt;
		const auth = callerAuth(ctx);
		const duration = Math.round(performance.now() - started);
		// Keep the sinks independent. Neither failure changes the result of an operation.
		try {
			this.events.emit('mcp-tool-called', {
				user: { id: user.id },
				toolName,
				status: outcome === 'success' ? 'success' : 'error',
				...auth,
				...loginOf(ctx),
			});
		} catch {
			this.logger.warn('Could not record the MCP audit event');
		}
		this.track(() => {
			const { common, input_actions, intent, missing_capability } = client(call, params);
			this.telemetry.track(TELEMETRY_EVENT.MCP.USER_CALLED_MCP_TOOL, {
				...common,
				user_kind: user.kind,
				tool_name: toolName,
				wire_tool_name: wireName,
				auth_type: auth?.authType,
				risk,
				outcome,
				results: { success: outcome === 'success' },
				duration_ms: duration,
				input_actions,
				intent: intent ?? toolName,
				intent_source: intent ? 'client' : 'operation',
				missing_capability,
				...discoveryFields(attempt.discovery),
			});
			if (wireName === 'unknown' && outcome === 'error') {
				this.telemetry.track(TELEMETRY_EVENT.MCP.UNAVAILABLE_TOOL_REQUESTED, {
					user_id: user.id,
					client_brand: common.client_brand,
					client_type: common.client_type,
					tool_name: wireName,
				});
			}
		});
	}
}
