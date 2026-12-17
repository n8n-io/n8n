import type { IWorkflowExecuteAdditionalData, McpEventFunctions, Workflow } from 'n8n-workflow';

export function getMcpEventListFunctions(
	additionalData: IWorkflowExecuteAdditionalData,
	workflow: Workflow,
): Omit<McpEventFunctions, 'sendMcpEvent'> {
	const provider = additionalData['mcp-servers']?.mcpEventsProvider;
	if (!provider) return {};
	return {
		listMcpEventServers: async () => await provider.listServers(workflow, additionalData.projectId),
		listMcpEventTypes: async (serverId) =>
			await provider.listEventTypes(workflow, serverId, additionalData.projectId),
	};
}

export function getMcpEventHelperFunctions(
	additionalData: IWorkflowExecuteAdditionalData,
	workflow: Workflow,
): McpEventFunctions {
	const provider = additionalData['mcp-servers']?.mcpEventsProvider;
	if (!provider) return {};
	return {
		...getMcpEventListFunctions(additionalData, workflow),
		sendMcpEvent: async (input) =>
			await provider.send(workflow, input, {
				projectId: additionalData.projectId,
				executionId: additionalData.executionId,
			}),
	};
}
