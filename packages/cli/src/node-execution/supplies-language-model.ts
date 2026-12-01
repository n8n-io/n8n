import { NodeConnectionTypes, nodeHasOutputType, type INodeType } from 'n8n-workflow';

type ModelNodeType = Pick<INodeType, 'description' | 'supplyData'>;

/** Whether a node supplies a language model through `supplyData`, like a chat model node. */
export function suppliesLanguageModel<T extends ModelNodeType>(
	nodeType: T,
): nodeType is T & Required<Pick<INodeType, 'supplyData'>> {
	return (
		typeof nodeType.supplyData === 'function' &&
		nodeHasOutputType(nodeType.description, NodeConnectionTypes.AiLanguageModel)
	);
}
