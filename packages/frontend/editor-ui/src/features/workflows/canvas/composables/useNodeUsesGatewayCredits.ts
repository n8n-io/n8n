import { computed, toValue, type MaybeRefOrGetter } from 'vue';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { injectWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';

/**
 * Whether a canvas node runs on Gateway credits: one of its credentials is the
 * managed Gateway credits credential. Drives the "Gateway credits" label.
 */
export function useNodeUsesGatewayCredits(nodeName: MaybeRefOrGetter<string>) {
	const workflowDocumentStore = injectWorkflowDocumentStore();
	const aiGatewayStore = useAiGatewayStore();

	return computed(() =>
		aiGatewayStore.hasGatewayManagedCredential(
			workflowDocumentStore.value.getNodeByName(toValue(nodeName)),
		),
	);
}
