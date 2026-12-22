import { computed, toValue, type MaybeRefOrGetter } from 'vue';
import type { INodeUi } from '@/Interface';
import { useFocusPanelStore } from '@/app/stores/focusPanel.store';
import { injectWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { useExperimentalNdvStore } from '@/features/workflows/canvas/experimental/experimentalNdv.store';
import {
	CanvasNodeRenderType,
	isCanvasGroupNode,
	type CanvasNodeOrGroup,
} from '@/features/workflows/canvas/canvas.types';

/**
 * Gives the node that the focus panel shows.
 *
 * When the experimental NDV is off or a parameter is focused, this is the node of that parameter.
 * Otherwise it is the first selected canvas element, if it is a default node and not a group.
 */
export function useFocusedNode(selectedNodes: MaybeRefOrGetter<CanvasNodeOrGroup[]>) {
	const focusPanelStore = useFocusPanelStore();
	const experimentalNdvStore = useExperimentalNdvStore();
	const workflowDocumentStore = injectWorkflowDocumentStore();

	return computed<INodeUi | undefined>(() => {
		const resolvedParameter = focusPanelStore.resolvedParameter;

		if (!experimentalNdvStore.isNdvInFocusPanelEnabled || resolvedParameter) {
			return resolvedParameter?.node;
		}

		const selected = toValue(selectedNodes)[0];

		return selected &&
			!isCanvasGroupNode(selected) &&
			selected.data?.render.type === CanvasNodeRenderType.Default
			? (workflowDocumentStore?.value?.allNodes ?? []).find((n) => n.id === selected.id)
			: undefined;
	});
}
