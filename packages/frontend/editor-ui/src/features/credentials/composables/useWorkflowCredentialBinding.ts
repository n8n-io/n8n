import { ResponseError } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';

import { getWorkflow } from '@/app/api/workflows';
import { useWorkflowsStore } from '@/app/stores/workflows.store';

/**
 * Attaches a credential to the nodes of a saved workflow, without an open editor.
 *
 * The write uses the checksum of a fresh read, so it cannot replace a change that another
 * person or an MCP client made. On a conflict it reads again and tries one more time.
 */
export function useWorkflowCredentialBinding() {
	const rootStore = useRootStore();
	const workflowsStore = useWorkflowsStore();

	async function bindCredential(
		workflowId: string,
		nodeNames: string[],
		credential: { id: string; name: string; type: string },
	): Promise<void> {
		for (let attempt = 0; ; attempt++) {
			const { nodes, versionId, checksum } = await getWorkflow(
				rootStore.restApiContext,
				workflowId,
			);
			for (const node of nodes) {
				if (!nodeNames.includes(node.name)) continue;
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
