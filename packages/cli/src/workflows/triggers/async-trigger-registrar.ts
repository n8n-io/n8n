import type { INode } from 'n8n-workflow';

/** Registers and deregisters the trigger nodes of the types it handles, in place of the webhook and in-memory registrars. */
export interface AsyncTriggerRegistrar {
	/** Decides on the node type and version alone, without loading the type. */
	handles(node: Pick<INode, 'type' | 'typeVersion'>): boolean;
	/** A rejection fails every node in `nodes`, and the registrar retries a failed registration itself. A call must not take effect after a later `deregister` of the same node. */
	register(workflowId: string, nodes: INode[]): Promise<void>;
	/** A rejection with a `UserError` abandons the nodes; any other rejection fails the deactivation for retry. An id that is not registered is not an error. */
	deregister(workflowId: string, nodeIds: string[]): Promise<void>;
	/** Publication registers again any handled node of the published version that is missing from the result. */
	registeredNodeIds(workflowId: string): Promise<Set<string>>;
}
