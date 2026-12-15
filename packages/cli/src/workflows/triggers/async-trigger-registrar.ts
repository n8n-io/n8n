import type { INode } from 'n8n-workflow';

/** Registers and deregisters the trigger nodes of the types it handles, in place of the webhook and in-memory registrars. */
export interface AsyncTriggerRegistrar {
	/** Decides on the node type and version, and may load the type, but not the workflow. A listed type that fails to load counts as handled, so its registration can still be removed. */
	handles(node: Pick<INode, 'type' | 'typeVersion'>): boolean;
	/** A rejection fails every node in `nodes` until publication retries them. `nodes` can hold a node that is already registered, and a call must not take effect after a later `deregister` of the same node. */
	register(workflowId: string, nodes: INode[]): Promise<void>;
	/** A rejection with a `UserError` abandons the nodes; any other rejection fails the deactivation for retry. An id that is not registered is not an error. */
	deregister(workflowId: string, nodeIds: string[]): Promise<void>;
	/** Publication registers again any handled node of the published version that is missing from the result, or every one if the call rejects. */
	registeredNodeIds(workflowId: string): Promise<Set<string>>;
}
