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
	[EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE]: 'When Executed by Another Workflow Trigger',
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

/** The kind of trigger that a workflow tool starts with. Telemetry reports it. */
export const CUSTOM_MCP_WORKFLOW_TRIGGER_KINDS = [
	'executeWorkflow',
	'webhook',
	'formTrigger',
	'chatTrigger',
	'scheduleTrigger',
] as const;

export type CustomMcpWorkflowTriggerKind = (typeof CUSTOM_MCP_WORKFLOW_TRIGGER_KINDS)[number];

export type SupportedCustomMcpWorkflowTrigger =
	(typeof SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS)[number];
