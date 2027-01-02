import { isRecord } from '@n8n/utils/is-record';
import { NodeHelpers } from 'n8n-workflow';
import type { INode, INodeListSearchResult, INodeTypeDescription } from 'n8n-workflow';

/** The options of one resource field of a node, as the editor gets them for its dropdown. */
export type SetupLookup = (
	node: INode,
	methodName: string,
	path: string,
) => Promise<INodeListSearchResult>;

const isEmpty = (value: unknown) =>
	value === undefined ||
	value === null ||
	value === '' ||
	(typeof value === 'string' && value.startsWith('<__PLACEHOLDER_VALUE__'));

/**
 * Completes the setup that a build left to the user. A resource field with no value gets the
 * only option that the node's own lookup returns in the user's account, as the user picks it
 * at setup. A field with no option, or with more than one, stays empty: the user would have
 * to choose, and the case does not say what.
 *
 * Fields are filled in the order of the node description, so a field that depends on another
 * one (a sheet of a spreadsheet) is looked up after it.
 *
 * Returns one line for each field it filled: `<node>.<field> = "<option>"`.
 */
export async function pickOnlySetupOptions(
	nodes: INode[],
	describe: (node: INode) => INodeTypeDescription | undefined,
	lookup: SetupLookup,
): Promise<string[]> {
	const picked: string[] = [];
	for (const node of nodes) {
		if (node.disabled) continue;
		const description = describe(node);
		for (const property of description?.properties ?? []) {
			if (property.type !== 'resourceLocator') continue;
			const current: unknown = node.parameters[property.name];
			if (!isRecord(current) || current.__rl !== true || !isEmpty(current.value)) continue;
			if (!description) continue;
			if (!NodeHelpers.displayParameter(node.parameters, property, node, description)) continue;
			const listMode = property.modes?.find((mode) => mode.typeOptions?.searchListMethod);
			const methodName = listMode?.typeOptions?.searchListMethod;
			if (!listMode || !methodName) continue;

			let options: INodeListSearchResult;
			try {
				options = await lookup(node, methodName, `parameters.${property.name}`);
			} catch {
				// The lookup failed: the field stays empty and is reported as empty.
				continue;
			}
			if (options.results.length !== 1 || options.paginationToken) continue;

			const [only] = options.results;
			node.parameters[property.name] = {
				__rl: true,
				mode: listMode.name,
				value: only.value,
				cachedResultName: only.name,
				...(only.url ? { cachedResultUrl: only.url } : {}),
			};
			picked.push(`${node.name}.${property.name} = "${only.name}"`);
		}
	}
	return picked;
}
