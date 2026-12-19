import { NodeConnectionTypes, nodeHasOutputType, type INodeType } from 'n8n-workflow';

type ModelNodeType = Pick<INodeType, 'description' | 'supplyData'>;

/** Detected by `supplyData` together with an AI language model output, as on a chat model node. */
export function suppliesLanguageModel<T extends ModelNodeType>(
	nodeType: T,
): nodeType is T & Required<Pick<INodeType, 'supplyData'>> {
	return (
		typeof nodeType.supplyData === 'function' &&
		nodeHasOutputType(nodeType.description, NodeConnectionTypes.AiLanguageModel)
	);
}
