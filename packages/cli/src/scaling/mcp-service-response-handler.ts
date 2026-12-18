import type { IRun } from 'n8n-workflow';

export type McpServiceResponseHandler = (executionId: string, runData: IRun) => void;

let handler: McpServiceResponseHandler | undefined;

export function registerMcpServiceResponseHandler(next?: McpServiceResponseHandler): void {
	handler = next;
}

export function getMcpServiceResponseHandler(): McpServiceResponseHandler | undefined {
	return handler;
}
