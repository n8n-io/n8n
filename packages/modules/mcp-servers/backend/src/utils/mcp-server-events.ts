import type {
	CustomMcpWorkflowTriggerKind,
	McpServerActionSource,
	McpServerAppEvent,
	McpServerOAuthOutcome,
	McpServerOAuthStep,
	McpServerRequestOutcome,
	McpServerShareClickClient,
	McpServerShareClickMethod,
	McpServerToolBrokenReason,
	McpServerToolCallStatus,
	McpServerToolDraftField,
	McpServerToolDraftSource,
	McpServerToolErrorReason,
	McpServerToolKind,
	McpServerToolRefusalReason,
	McpServerUrlTarget,
} from '@n8n/api-types';
import '@n8n/backend-services';

/** Who did a builder action, and where: in the editor, in the n8n Assistant, or through n8n MCP. */
export type McpServerActor = {
	userId: string;
	source: McpServerActionSource;
	threadId?: string;
};

/** Server fields tracked in `mcp-server-updated`. */
export type McpServerUpdatedField = 'name' | 'description';

/** Tool fields tracked in `mcp-server-tool-updated`. */
export type McpServerToolUpdatedField = 'tool_name' | 'description' | 'inputs';

/** Builder write actions tracked when they fail in the backend service. */
export type McpServerBuilderAction =
	| 'create_server'
	| 'update_server'
	| 'change_url'
	| 'delete_server'
	| 'add_tool'
	| 'update_tool'
	| 'remove_tool';

/** Bounded error category for a failed builder action, mapped from the error base class. */
export type McpServerBuilderErrorReason =
	| 'validation'
	| 'conflict'
	| 'not_found'
	| 'permission'
	| 'unexpected';

/** The result of one draft call. */
export type McpServerToolDraftStatus =
	| 'drafted'
	| 'invalid_answer'
	| 'model_failed'
	| 'no_credits'
	| 'not_available';

/** One row of the hourly summary: the requests of one MCP method with one outcome. */
export type McpServerRequestCountRow = {
	method: string;
	outcome: McpServerRequestOutcome;
	/** The JSON-RPC error code of `rpc_error` and `unknown_tool` rows. */
	code?: number;
	count: number;
};

/** One row of the hourly summary: the duration statistics of one MCP method. */
export type McpServerMethodDurationRow = {
	method: string;
	count: number;
	p50: number;
	p95: number;
	max: number;
};

/** One row of the hourly summary: the OAuth steps of custom servers with one outcome. */
export type McpServerOAuthStepRow = {
	step: McpServerOAuthStep;
	outcome: McpServerOAuthOutcome;
	count: number;
};

export interface McpServerEventMap {
	'mcp-server-created': McpServerActor & { serverId: string; projectId: string };
	'mcp-server-updated': McpServerActor & { serverId: string; fields: McpServerUpdatedField[] };
	'mcp-server-url-changed': McpServerActor & { serverId: string; connectionCount: number };
	'mcp-server-published': McpServerActor & {
		serverId: string;
		projectId: string;
		versionNumber: number;
		/** The number of capabilities of the published version. */
		capabilityCount: number;
		/** The number of capabilities that the publish added, changed, or removed. */
		changedCapabilityCount: number;
		firstPublish: boolean;
	};
	'mcp-server-unpublished': McpServerActor & {
		serverId: string;
		projectId: string;
		versionNumber: number;
	};
	'mcp-server-deleted': McpServerActor & {
		serverId: string;
		projectId: string;
		serverAgeSeconds: number;
		toolCount: number;
	};
	'mcp-server-tool-added': McpServerActor & {
		serverId: string;
		toolId: string;
		toolKind: McpServerToolKind;
		draftSource: McpServerToolDraftSource;
		/** The trigger of a workflow tool. Absent for an agent tool. */
		workflowTrigger?: CustomMcpWorkflowTriggerKind;
	};
	'mcp-server-tool-updated': McpServerActor & {
		serverId: string;
		toolId: string;
		toolKind: McpServerToolKind;
		fields: McpServerToolUpdatedField[];
		draftSource: McpServerToolDraftSource;
	};
	'mcp-server-tool-removed': McpServerActor & {
		serverId: string;
		toolId: string;
		toolKind: McpServerToolKind;
		toolAgeSeconds: number;
	};
	'mcp-server-builder-action-failed': McpServerActor & {
		action: McpServerBuilderAction;
		errorReason: McpServerBuilderErrorReason;
		errorName: string;
		serverId?: string;
		toolKind?: McpServerToolKind;
	};
	'mcp-server-tool-drafted': McpServerActor & {
		serverId: string;
		/** `both` for the first draft of a tool. One field for a "Generate" click. */
		field: McpServerToolDraftField | 'both';
		/** `add_step` for step 2 of the add modal, before the tool exists. `tool` for a saved tool. */
		stage: 'add_step' | 'tool';
		status: McpServerToolDraftStatus;
		durationMs: number;
	};
	/** The first authorized request of a person with one AI client on a server. */
	'mcp-server-connected': {
		serverId: string;
		userId: string;
		clientName: string;
		isCreator: boolean;
		/** The URL that the client connected to: the server URL or the preview URL. */
		target: McpServerUrlTarget;
	};
	'mcp-server-person-blocked': McpServerActor & { serverId: string; blockedUserId: string };
	'mcp-server-access-restored': McpServerActor & { serverId: string; restoredUserId: string };
	/** An AI client called a tool. `clientName` comes from the OAuth client registration. */
	'mcp-server-tool-called': {
		serverId: string;
		userId: string;
		toolId: string;
		clientName: string;
		isCreator: boolean;
		toolKind: McpServerToolKind;
		/** The number of the published version that answered. Null for the preview, which serves the draft. */
		versionNumber: number | null;
		/** The call came to the preview URL. */
		isPreview: boolean;
		/** The trigger of a workflow tool run. Absent for an agent tool or a call that did not start a run. */
		workflowTrigger?: CustomMcpWorkflowTriggerKind;
		status: McpServerToolCallStatus;
		errorReason?: McpServerToolErrorReason;
		refusalReason?: McpServerToolRefusalReason;
		durationMs: number;
		resultBytes?: number;
		/** The MCP App that the call opened, or that made the call. Absent for other calls. */
		appId?: string;
		appEvent?: McpServerAppEvent;
	};
	/** An AI client read the `SKILL.md` of a skill of the server. */
	'mcp-server-skill-read': {
		serverId: string;
		userId: string;
		clientName: string;
		skillId: string;
	};
	/** An AI client read a file of the server, as a resource or through a tool. */
	'mcp-server-file-read': {
		serverId: string;
		userId: string;
		clientName: string;
		fileId: string;
		via: 'resource' | 'tool';
	};
	/** An agent run hit the 5 minute hard stop after the tool call returned. */
	'mcp-server-agent-run-stopped': {
		serverId: string;
		userId: string;
		toolId: string;
		durationMs: number;
	};
	/** An AI client sent an authorized MCP `initialize` request to a custom MCP server. */
	'mcp-server-client-initialized': {
		serverId: string;
		userId: string;
		clientName: string;
		clientVersion?: string;
		protocolVersion: string;
		capabilities: string[];
		extensions: string[];
	};
	/** A load of the share page. `userId` is absent for a person who is not signed in. */
	'mcp-server-share-viewed': {
		serverId?: string;
		userId?: string;
		canConnect: boolean;
		result: 'found' | 'not_found';
	};
	/** A client click on the share page by a person who is not signed in. */
	'mcp-server-share-clicked': {
		serverId: string;
		client: McpServerShareClickClient;
		method: McpServerShareClickMethod;
	};
	/** Daily instance-wide snapshot of custom MCP servers (BigQuery only). */
	'mcp-server-snapshot': {
		enabled: boolean;
		serverCount: number;
		projectCount: number;
		serversWithoutTools: number;
		toolCountByKind: Partial<Record<McpServerToolKind, number>>;
		brokenToolCountByReason: Partial<Record<McpServerToolBrokenReason, number>>;
		activeConnectionCount: number;
		blockedPersonCount: number;
	};
	/** Hourly summary of runtime requests and OAuth steps per main process (BigQuery only). */
	'mcp-server-requests-summary': {
		requests: McpServerRequestCountRow[];
		durations: McpServerMethodDurationRow[];
		oauthSteps: McpServerOAuthStepRow[];
		serverCountWithRequests: number;
	};
}

declare module '@n8n/backend-services' {
	interface EventMap extends McpServerEventMap {}
}
