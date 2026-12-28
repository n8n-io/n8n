export const MCP_TRACER_NAME = 'n8n-mcp';

/** The client name on spans and metrics when the caller has no registered OAuth client. */
export const MCP_UNKNOWN_CLIENT_NAME = 'unknown';

export const MCP_TOOL_DURATION_METRIC = 'mcp.tool.duration';
export const MCP_TOOL_RESULT_SIZE_METRIC = 'mcp.tool.result_size';
export const MCP_REQUEST_DURATION_METRIC = 'mcp.request.duration';
export const MCP_AGENT_STOPPED_METRIC = 'mcp.agent.stopped';
export const MCP_OAUTH_STEPS_METRIC = 'mcp.oauth.steps';
export const MCP_CLIENT_INITIALIZED_METRIC = 'mcp.client.initialized';
export const MCP_DRAFT_DURATION_METRIC = 'mcp.draft.duration';
export const MCP_BUILDER_ACTION_METRIC = 'mcp.builder.action';

/** Attribute names of MCP spans and metrics. A name is the same on a span and on a metric. */
export const MCP_ATTR = {
	// From the conventions of OpenTelemetry. The MCP and GenAI ones are not stable yet.
	METHOD_NAME: 'mcp.method.name',
	PROTOCOL_VERSION: 'mcp.protocol.version',
	OPERATION_NAME: 'gen_ai.operation.name',
	TOOL_NAME: 'gen_ai.tool.name',
	TOOL_ARGUMENTS: 'gen_ai.tool.call.arguments',
	TOOL_RESULT: 'gen_ai.tool.call.result',
	ERROR_TYPE: 'error.type',
	HTTP_METHOD: 'http.request.method',
	HTTP_STATUS_CODE: 'http.response.status_code',
	RPC_STATUS_CODE: 'rpc.status_code',

	OUTCOME: 'n8n.mcp.outcome',
	CLIENT_NAME: 'n8n.mcp.client.name',
	CLIENT_VERSION: 'n8n.mcp.client.version',
	CLIENT_CAPABILITIES: 'n8n.mcp.client.capabilities',
	CLIENT_EXTENSIONS: 'n8n.mcp.client.extensions',
	SERVER_TYPE: 'n8n.mcp.server.type',
	SERVER_ID: 'n8n.mcp.server.id',
	SERVER_NAME: 'n8n.mcp.server.name',
	SERVER_PREVIEW: 'n8n.mcp.server.preview',
	TOOL_KIND: 'n8n.mcp.tool.kind',
	TOOL_STATUS: 'n8n.mcp.tool.status',
	TOOL_ERROR_REASON: 'n8n.mcp.tool.error_reason',
	TOOL_REFUSAL_REASON: 'n8n.mcp.tool.refusal_reason',
	// Not `oauth`: Sentry hides the value of each attribute whose name contains `auth`.
	SIGN_IN_STEP: 'n8n.mcp.signin.step',
	DRAFT_FIELD: 'n8n.mcp.draft.field',
	DRAFT_STAGE: 'n8n.mcp.draft.stage',
	BUILDER_ACTION: 'n8n.mcp.builder.action',
	BUILDER_RESULT: 'n8n.mcp.builder.result',
	BUILDER_ERROR_REASON: 'n8n.mcp.builder.error_reason',
	BUILDER_SOURCE: 'n8n.mcp.builder.source',

	/** An n8n error in Sentry links to this trace, so the trace must reach Sentry too. */
	ERROR_REPORTED: 'n8n.mcp.error_reported',
	CONVERSATION_ID: 'gen_ai.conversation.id',
	ERROR_MESSAGE: 'error.message',
	EXECUTION_ID: 'n8n.execution.id',
	/** All node runs of the workflow, also the ones without a span. */
	NODE_RUN_COUNT: 'n8n.execution.node_run_count',
	NODE_NAME: 'n8n.node.name',
	NODE_TYPE: 'n8n.node.type',
	NODE_RESOURCE: 'n8n.node.resource',
	NODE_OPERATION: 'n8n.node.operation',
	NODE_RUN_INDEX: 'n8n.node.run_index',

	/** The Data Table and file steps of a call that got no span, because the call had too many. */
	OMITTED_STEP_COUNT: 'n8n.mcp.omitted_step_count',

	DATA_TABLE_OPERATION: 'n8n.data_table.operation',
	DATA_TABLE_ID: 'n8n.data_table.id',
	DATA_TABLE_ROW_COUNT: 'n8n.data_table.row_count',

	FILE_OPERATION: 'n8n.file.operation',
	FILE_ID: 'n8n.file.id',
	FILE_COUNT: 'n8n.file.count',
	/** The size in bytes of the text that the read returned, after the cut. */
	FILE_TEXT_SIZE: 'n8n.file.text_size',
	FILE_TRUNCATED: 'n8n.file.truncated',
} as const;
