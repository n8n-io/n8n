import { EventMessageTypeNames } from 'n8n-workflow';

import type { McpResolvedAuthType } from '@n8n/backend-services/auth';

import type { EventNamesMcpType } from '.';
import { AbstractEventMessage } from './abstract-event-message';
import type { AbstractEventMessageOptions } from './abstract-event-message-options';
import type { AbstractEventPayload } from './abstract-event-payload';

// --------------------------------------
// EventMessage class for MCP server events
// --------------------------------------
export interface EventPayloadMcp extends AbstractEventPayload {
	msg?: string;
	// Redactable user fields (transformed by `@Redactable()` on the relay)
	userId?: string;
	_email?: string;
	_firstName?: string;
	_lastName?: string;
	globalRole?: string;
	/** Login of the service account that acted. Absent for people. */
	loginId?: string;
	toolName?: string;
	workflowId?: string;
	status?: 'success' | 'error';
	errorMessage?: string;
	authType?: McpResolvedAuthType;
	clientId?: string;
	clientName?: string;
	enabled?: boolean;
	/** The daily Gateway credits limit of a token issued to an app outside n8n, in USD. */
	dailySpendLimitUsd?: number;
	/** Who may let apps outside n8n use Gateway credits. */
	gatewayCreditsAccess?: string;
	gatewayCreditsAllowedRedirectUris?: string[];
}

export interface EventMessageMcpOptions extends AbstractEventMessageOptions {
	eventName: EventNamesMcpType;

	payload?: EventPayloadMcp;
}

export class EventMessageMcp extends AbstractEventMessage {
	readonly __type = EventMessageTypeNames.mcp;

	eventName: EventNamesMcpType;

	payload: EventPayloadMcp;

	constructor(options: EventMessageMcpOptions) {
		super(options);
		if (options.payload) this.setPayload(options.payload);
		if (options.anonymize) {
			this.anonymize();
		}
	}

	setPayload(payload: EventPayloadMcp): this {
		this.payload = payload;
		return this;
	}
}
