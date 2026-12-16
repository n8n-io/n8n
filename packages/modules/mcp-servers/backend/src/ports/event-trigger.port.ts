import type { McpServerEventTriggerNode } from '@n8n/api-types';
import type { User } from '@n8n/db';

/**
 * The CLI implements this port and registers it when it loads the module.
 *
 * A trigger event of a server needs a trigger node that listens all the time. n8n runs a
 * trigger only as a part of a published workflow. So the adapter keeps one workflow for each
 * trigger event: the trigger node, connected to a "Send MCP Event" node that names the server
 * and the event. A builder can open the workflow and add steps between the two nodes.
 */

export interface EventTriggerInput {
	/** The name of the workflow that the adapter makes. */
	workflowName: string;
	node: McpServerEventTriggerNode;
	serverId: string;
	serverName: string;
	eventName: string;
}

export interface EventTriggerState {
	workflowName: string;
	/** Whether the workflow is published, so the trigger listens. */
	active: boolean;
	/** For a webhook or a form trigger: the production URL that starts the trigger. */
	triggerUrl: string | null;
}

export abstract class EventTriggerPort {
	/** Makes the workflow in the project and publishes it. Acts as `user`. */
	abstract create(
		user: User,
		projectId: string,
		input: EventTriggerInput,
	): Promise<{ workflowId: string }>;

	/** Unpublishes and archives the workflow. A workflow that is gone is not an error. */
	abstract remove(user: User, projectId: string, workflowId: string): Promise<void>;

	/** The state of the workflows that the project owns, by workflow ID. */
	abstract describe(
		projectId: string,
		workflowIds: string[],
	): Promise<Map<string, EventTriggerState>>;

	/** The names of workflows, for the event log. A workflow that is gone has no entry. */
	abstract workflowNames(workflowIds: string[]): Promise<Map<string, string>>;
}
