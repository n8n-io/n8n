import type { INode } from 'n8n-workflow';

export interface AsyncTriggerRegistrar {
	handles(nodeType: string): boolean;
	register(workflowId: string, nodes: INode[]): Promise<void>;
	deregister(workflowId: string, nodeIds: string[]): Promise<void>;
	registeredNodeIds(workflowId: string): Promise<Set<string>>;
}
