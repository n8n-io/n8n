import {
	CHAT_TRIGGER_NODE_TYPE,
	EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
	FORM_TRIGGER_NODE_TYPE,
	SCHEDULE_TRIGGER_NODE_TYPE,
	WEBHOOK_NODE_TYPE,
} from 'n8n-workflow';

export const SUPPORTED_PRODUCTION_MCP_TRIGGERS = {
	[SCHEDULE_TRIGGER_NODE_TYPE]: 'Schedule Trigger',
	[WEBHOOK_NODE_TYPE]: 'Webhook Trigger',
	[FORM_TRIGGER_NODE_TYPE]: 'Form Trigger',
	[CHAT_TRIGGER_NODE_TYPE]: 'Chat Trigger',
};

/**
 * Triggers that a workflow tool of a custom MCP server can start with.
 * "When Executed by Another Workflow" has priority when a workflow has more than one.
 */
export const SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS = [
	EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
	WEBHOOK_NODE_TYPE,
	FORM_TRIGGER_NODE_TYPE,
	CHAT_TRIGGER_NODE_TYPE,
	SCHEDULE_TRIGGER_NODE_TYPE,
] as const;

export type SupportedCustomMcpWorkflowTrigger =
	(typeof SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS)[number];
