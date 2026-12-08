import { BUILTIN_NODES_PACKAGES } from '@n8n/constants';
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

/** A node type of a package that ships with n8n, such as `n8n-nodes-base.httpRequest`. */
export function isBuiltInNodeType(nodeType: string): boolean {
	return BUILTIN_NODES_PACKAGES.some((packageName) => nodeType.startsWith(`${packageName}.`));
}
