import { NodeConnectionTypes, type INodeType } from 'n8n-workflow';

type ModelNodeType = Pick<INodeType, 'description' | 'supplyData'>;

/** Whether a node supplies a language model through `supplyData`, like a chat model node. */
export function suppliesLanguageModel<T extends ModelNodeType>(
	nodeType: T,
): nodeType is T & Required<Pick<INodeType, 'supplyData'>> {
	const { outputs } = nodeType.description;
	return (
		typeof nodeType.supplyData === 'function' &&
		Array.isArray(outputs) &&
		outputs.some((output) =>
			typeof output === 'string'
				? output === NodeConnectionTypes.AiLanguageModel
				: output.type === NodeConnectionTypes.AiLanguageModel,
		)
	);
}
