import type { INode } from 'n8n-workflow';

/** Registers and deregisters the trigger nodes of the types it handles, in place of the webhook and in-memory registrars. */
export interface AsyncTriggerRegistrar {
	handles(node: Pick<INode, 'type' | 'typeVersion'>): boolean;
	/** A rejection fails activation for every node in `nodes`. The registrar retries a failed registration itself. */
	register(workflowId: string, nodes: INode[]): Promise<void>;
	/** A rejection with a `UserError` abandons the nodes; any other rejection fails the deactivation for retry. */
	deregister(workflowId: string, nodeIds: string[]): Promise<void>;
	/** Publication registers again any handled node of the published version that is missing from the result. */
	registeredNodeIds(workflowId: string): Promise<Set<string>>;
}
