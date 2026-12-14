import type { INode, INodeTypeDescription } from 'n8n-workflow';
import { NodeHelpers, normalizeNodeShape } from 'n8n-workflow';

/**
 * The fields of a node that a frozen node must keep, in the shape the editor saves, so a re-save
 * of an untouched node compares equal. Without a description, the parameters stay as stored.
 */
export function frozenNodeFields(node: INode, description?: INodeTypeDescription) {
	const {
		position: _position,
		notes,
		onError,
		continueOnFail,
		disabled,
		credentials,
		parameters,
		...rest
	} = normalizeNodeShape(node);

	return {
		...rest,
		parameters: description
			? (NodeHelpers.getNodeParameters(
					description.properties,
					parameters,
					false,
					false,
					node,
					description,
				) ?? {})
			: (parameters ?? {}),
		credentials: credentials ?? {},
		disabled: disabled === true,
		continueOnFail: continueOnFail === true,
		onError: onError ?? 'stopWorkflow',
		notes: notes ?? '',
	};
}
