import type { PackageRequirements } from './requirements.schema';

/** Drops empty requirement lists. Returns `undefined` when no list is left. */
export function compactRequirements(input: PackageRequirements): PackageRequirements | undefined {
	const { agents, credentials, dataTables, workflows, variables, tags, customFields, nodeTypes } =
		input;
	const requirements: PackageRequirements = {
		...(agents?.length ? { agents } : {}),
		...(credentials?.length ? { credentials } : {}),
		...(dataTables?.length ? { dataTables } : {}),
		...(workflows?.length ? { workflows } : {}),
		...(variables?.length ? { variables } : {}),
		...(tags?.length ? { tags } : {}),
		...(customFields?.length ? { customFields } : {}),
		...(nodeTypes?.length ? { nodeTypes } : {}),
	};
	return Object.keys(requirements).length > 0 ? requirements : undefined;
}
