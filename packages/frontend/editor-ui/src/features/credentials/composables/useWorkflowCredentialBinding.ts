import { ResponseError } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';

import { getWorkflow } from '@/app/api/workflows';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { getNodeCredentialTypes } from '@/features/setupPanel/setupPanel.utils';

/** A node to change, and the credential that it had when the user started to connect. */
export type CredentialBindingTarget = { nodeName: string; assignedId?: string | null };

/**
 * Attaches a credential to the nodes of a saved workflow, without an open editor.
 *
 * The write uses the checksum of a fresh read, so it cannot replace a change that another
 * person or an MCP client made. On a conflict it reads again and tries one more time. A node that
 * got another credential or another sign-in method in the meantime does not change.
 */
export function useWorkflowCredentialBinding() {
	const rootStore = useRootStore();
	const workflowsStore = useWorkflowsStore();
	const nodeTypesStore = useNodeTypesStore();

	async function bindCredential(
		workflowId: string,
		targets: CredentialBindingTarget[],
		credential: { id: string; name: string; type: string },
	): Promise<void> {
		for (let attempt = 0; ; attempt++) {
			const { nodes, versionId, checksum } = await getWorkflow(
				rootStore.restApiContext,
				workflowId,
			);
			const nodesToChange = nodes.filter((node) => {
				const target = targets.find(({ nodeName }) => nodeName === node.name);
				if (!target) return false;
				const currentId = node.credentials?.[credential.type]?.id ?? undefined;
				return (
					currentId === (target.assignedId ?? undefined) &&
					getNodeCredentialTypes(nodeTypesStore, node).includes(credential.type)
				);
			});
			if (nodesToChange.length === 0) return;

			for (const node of nodesToChange) {
				node.credentials = {
					...node.credentials,
					[credential.type]: { id: credential.id, name: credential.name },
				};
			}

			try {
				await workflowsStore.updateWorkflow(workflowId, {
					nodes,
					versionId,
					expectedChecksum: checksum,
				});
				return;
			} catch (error) {
				const isConflict = error instanceof ResponseError && error.httpStatusCode === 409;
				if (!isConflict || attempt > 0) throw error;
			}
		}
	}

	return { bindCredential };
}
