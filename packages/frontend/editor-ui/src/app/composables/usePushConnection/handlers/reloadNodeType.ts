import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import type { ReloadNodeType } from '@n8n/api-types/push/hot-reload';
import { isCommunityPackageName } from 'n8n-workflow';

/**
 * Handles the 'reloadNodeType' event from the push connection, which indicates
 * that a node type needs to be reloaded.
 */
export async function reloadNodeType({ data }: ReloadNodeType) {
	const nodeTypesStore = useNodeTypesStore();
	const isCommunityNode = isCommunityPackageName(data.name);
	if (isCommunityNode) nodeTypesStore.invalidateCommunityNodePreviews();

	await nodeTypesStore.getNodeTypes();
	await nodeTypesStore.getFullNodesProperties([data], !isCommunityNode);
}
