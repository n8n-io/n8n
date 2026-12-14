import { ConflictError } from '@n8n/errors';

export class McpServerAgentToolTakenError extends ConflictError {
	constructor(readonly agentId: string) {
		super(`The server already has the agent "${agentId}" as a tool.`);
	}
}
