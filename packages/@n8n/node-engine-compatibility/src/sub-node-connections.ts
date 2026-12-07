import {
	NodeHelpers,
	Workflow,
	type INode,
	type INodeTypeDescription,
	type INodeTypes,
	type IWorkflowBase,
} from 'n8n-workflow';

import { MAIN_CONNECTION_TYPE } from './constants';
import { tolerantNodeTypes } from './v1-adapters';
import type { ConvertOptions } from './v1-workflow-converter';

type ConnectionCheck = NonNullable<ConvertOptions['isConnectionAllowed']>;

/**
 * Runs `convert` with a check that allows a sub-node connection of a type only
 * when the sub-node declares an output of this type and its target declares an
 * input of this type.
 */
export async function withSubNodeConnectionCheck<T>(
	workflow: IWorkflowBase,
	nodeTypes: INodeTypes,
	convert: (isConnectionAllowed: ConnectionCheck) => T,
): Promise<T> {
	const hasSubNodes = Object.values(workflow.connections).some((connectionsByType) =>
		Object.keys(connectionsByType).some((type) => type !== MAIN_CONNECTION_TYPE),
	);
	if (!hasSubNodes) return convert(() => true);

	// Like v1 at run time: the workflow adds the parameter defaults that the
	// `inputs` and `outputs` expressions read. Copies keep the input unchanged.
	const v1Workflow = new Workflow({
		nodes: workflow.nodes.map((node) => ({ ...node })),
		connections: workflow.connections,
		active: false,
		nodeTypes: tolerantNodeTypes(nodeTypes),
	});
	const describe = (node: INode): INodeTypeDescription | undefined => {
		try {
			return nodeTypes.getByNameAndVersion(node.type, node.typeVersion)?.description;
		} catch {
			return undefined;
		}
	};

	const isConnectionAllowed: ConnectionCheck = ({ source, target, type }) => {
		const sourceType = describe(source);
		const targetType = describe(target);
		// An unknown node type fails its step at run time, as on v1.
		if (sourceType === undefined || targetType === undefined) return true;

		// `$parameter` reads the node of `v1Workflow` with the same name.
		const outputs = NodeHelpers.getNodeOutputs(v1Workflow, source, sourceType);
		const inputs = NodeHelpers.getNodeInputs(v1Workflow, target, targetType);
		return declares(sourceType.outputs, outputs, type) && declares(targetType.inputs, inputs, type);
	};

	// The VM expression engine evaluates only while the workflow holds an isolate.
	return await v1Workflow.expression.withIsolate(async () => convert(isConnectionAllowed));
}

function declares(
	declared: INodeTypeDescription['inputs'] | INodeTypeDescription['outputs'],
	connections: Parameters<typeof NodeHelpers.getConnectionTypes>[0],
	type: string,
): boolean {
	// The helpers return an empty list when an expression fails. Then the node
	// type cannot answer, and v1 would still run the workflow.
	if (typeof declared === 'string' && (!Array.isArray(connections) || connections.length === 0)) {
		return true;
	}
	return (
		Array.isArray(connections) &&
		NodeHelpers.getConnectionTypes(connections).some((declaredType) => declaredType === type)
	);
}
