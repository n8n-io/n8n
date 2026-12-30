import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import type { RemoveNodeType } from '@n8n/api-types/push/hot-reload';
import type { INodeTypeDescription, INodeTypeNameVersion } from 'n8n-workflow';
import { isCommunityPackageName } from 'n8n-workflow';
import { useCredentialsStore } from '@/features/credentials/credentials.store';

/**
 * Handles the 'removeNodeType' event from the push connection, which indicates
 * that a node type needs to be removed
 */
export async function removeNodeType({ data }: RemoveNodeType) {
	const nodeTypesStore = useNodeTypesStore();
	const credentialsStore = useCredentialsStore();

	if (isCommunityPackageName(data.name)) nodeTypesStore.invalidateCommunityNodePreviews();

	const nodesToBeRemoved: INodeTypeNameVersion[] = [data];

	// Force reload of all credential types
	await credentialsStore.fetchCredentialTypes(false).then(async () => {
		await nodeTypesStore.removeNodeTypes(nodesToBeRemoved as INodeTypeDescription[]);
	});
}
