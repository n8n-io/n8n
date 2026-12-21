import { useEngineV2Compatibility } from '@n8n/frontend-module-engine-v2';
import { NodeConnectionTypes, NodeHelpers } from 'n8n-workflow';
import { computed, toValue, type MaybeRefOrGetter } from 'vue';

import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import {
	injectWorkflowDocumentStore,
	type WorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';

/**
 * The engine v2 compatibility of a workflow document: the injected one, or `documentStore`.
 * It follows every change to the document, so a paste or an import needs no extra call.
 */
export function useWorkflowEngineV2Compatibility(
	documentStore?: MaybeRefOrGetter<WorkflowDocumentStore>,
) {
	const store = documentStore
		? computed(() => toValue(documentStore))
		: injectWorkflowDocumentStore();
	const nodeTypesStore = useNodeTypesStore();

	const compatibility = useEngineV2Compatibility({
		nodes: () => store.value.allNodes,
		connections: () => store.value.connectionsBySourceNode,
		settings: () => store.value.settings,
		// The store exposes its settings read-only, and the check takes a mutable workflow.
		settingsSnapshot: () => store.value.getSettingsSnapshot(),
	});

	/**
	 * The output that a node of this type connects with: the first output other than `main`,
	 * for a sub-node with fixed outputs. A node with outputs that depend on its parameters,
	 * such as a vector store, counts as a main node.
	 */
	function connectionTypeOf(nodeTypeName: string): string | undefined {
		const description = nodeTypesStore.getNodeType(nodeTypeName);
		if (!description || typeof description.outputs === 'string') return undefined;
		if (!NodeHelpers.isSubNodeType(description)) return undefined;
		return NodeHelpers.getConnectionTypes(description.outputs).find(
			(type) => type !== NodeConnectionTypes.Main,
		);
	}

	/**
	 * The outputs of the node type decide if the node is a sub-node, not the place where the
	 * node creator was opened. A drag from the output of a chat model also lists main nodes.
	 */
	function isNodeTypeIncompatible(nodeTypeName: string): boolean {
		return compatibility.isNodeTypeIncompatible(nodeTypeName, connectionTypeOf(nodeTypeName));
	}

	return { ...compatibility, isNodeTypeIncompatible };
}
