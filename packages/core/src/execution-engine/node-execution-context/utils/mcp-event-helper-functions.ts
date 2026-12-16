import type { IWorkflowExecuteAdditionalData, McpEventFunctions, Workflow } from 'n8n-workflow';

/** Lets a node send an MCP event to a custom MCP server, and list the servers and their events. */
export function getMcpEventHelperFunctions(
	additionalData: IWorkflowExecuteAdditionalData,
	workflow: Workflow,
): Partial<McpEventFunctions> {
	const provider = additionalData['mcp-servers']?.mcpEventsProvider;
	if (!provider) return {};
	return {
		listMcpEventServers: async () => await provider.listServers(workflow, additionalData.projectId),
		listMcpEventTypes: async (serverId) =>
			await provider.listEventTypes(workflow, serverId, additionalData.projectId),
		sendMcpEvent: async (input) =>
			await provider.send(workflow, input, {
				projectId: additionalData.projectId,
				executionId: additionalData.executionId,
			}),
	};
}
