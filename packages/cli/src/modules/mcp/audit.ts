import type { Logger } from '@n8n/backend-common';
import { type EventService, loginOf } from '@n8n/backend-services';
import type { McpCallerAuth } from '@n8n/backend-services/auth';

import { USER_CALLED_MCP_TOOL_EVENT } from './mcp.constants';
import type { Call, Risk } from './operation';

import type { Telemetry } from '@/telemetry';

export type Outcome = 'success' | 'error' | 'cancelled';

function callerAuth({ security }: Call['ctx']): McpCallerAuth | undefined {
	if (security?.authMethod === 'api-key') return { authType: 'api_key' };
	if (security?.authMethod === 'oauth-access-token' && security.clientId) {
		return { authType: 'oauth', clientId: security.clientId };
	}
	return undefined;
}

export class McpAudit {
	constructor(
		private readonly events: EventService,
		private readonly telemetry: Telemetry,
		private readonly logger: Logger,
	) {}

	record(
		{ user, ctx }: Call,
		toolName: string,
		risk: Risk | undefined,
		outcome: Outcome,
		started: number,
	) {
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
		try {
			this.telemetry.track(USER_CALLED_MCP_TOOL_EVENT, {
				user_id: user.id,
				user_kind: user.kind,
				tool_name: toolName,
				auth_type: auth?.authType,
				risk,
				outcome,
				results: { success: outcome === 'success' },
				duration_ms: duration,
			});
		} catch {
			this.logger.warn('Could not record MCP telemetry');
		}
	}
}
