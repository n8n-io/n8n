import type { WorkflowDocument } from '@n8n/frontend-module-sdk';
import type { INode, INodeParameters } from 'n8n-workflow';

import { useUIStore } from '@/app/stores/ui.store';
import {
	injectWorkflowDocumentStore,
	provideWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';

/**
 * The shell side of the `workflowDocument` capability. A module form that renders the
 * `parameter-input-list` slot outside the workflow editor keeps its active node here.
 *
 * Call during component setup. With `provide: true`, the caller re-provides the resolved
 * document to its subtree, because the NDV parameter components inject it and the caller
 * can mount where no workflow document is provided.
 */
export function useWorkflowDocument({
	provide = false,
}: { provide?: boolean } = {}): WorkflowDocument {
	const workflowDocumentStore = provide
		? provideWorkflowDocumentStore()
		: injectWorkflowDocumentStore();
	// Derived from the document: the caller cannot inject what it provides.
	const ndvStore = () => useNDVStore(workflowDocumentStore.value.documentId);
	const uiStore = useUIStore();

	function removeNode(nodeName: string) {
		const node = workflowDocumentStore.value.getNodeByName(nodeName);
		if (node) {
			workflowDocumentStore.value.removeNode(node);
		}
	}

	return {
		setActiveNode(node: INode) {
			removeNode(node.name);
			ndvStore().setActiveNodeName(node.name, 'other');
			workflowDocumentStore.value.addNode(node);
		},
		updateNodeParameters(nodeName: string, parameters: INodeParameters) {
			workflowDocumentStore.value.updateNodeProperties({
				name: nodeName,
				properties: { parameters, position: [0, 0] },
			});
		},
		removeNode,
		removeAllNodes() {
			workflowDocumentStore.value.removeAllNodes();
		},
		nodeCredentials(nodeName: string) {
			return workflowDocumentStore.value.getNodeByName(nodeName)?.credentials;
		},
		clearActiveNode() {
			ndvStore().unsetActiveNodeName();
		},
		async prepare() {
			const credentialsStore = useCredentialsStore();
			await credentialsStore.fetchCredentialTypes(false);
			await credentialsStore.fetchAllCredentials();
			uiStore.nodeViewInitialized = false;
		},
		markStateClean() {
			uiStore.markStateClean();
		},
	};
}
