import { h } from 'vue';
import { POLICY_VIOLATION_KIND, type PolicyViolation } from '@n8n/api-types';
import { useToast, type NotificationHandle } from '@n8n/composables/useToast';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import {
	PolicyViolationList,
	type PolicyViolationListItem,
} from '@n8n/frontend-module-type-availability-policies';
import { canvasEventBus } from '@/features/workflows/canvas/canvas.eventBus';
import {
	CREDENTIAL_TYPE_SUBJECT,
	NODE_TYPE_SUBJECT,
	usePolicyViolationLabels,
} from '@/app/composables/usePolicyViolationLabels';
import type { INodeUi } from '@/Interface';
import { hasNodeCredentialFilled } from '@/app/utils/nodes/nodeTransforms';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useNodeVersionPickerFlag } from '@/features/ndv/settings/composables/useNodeVersionPickerFlag';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
	type WorkflowDocumentId,
} from '@/app/stores/workflowDocument.store';

type PolicyRefusedAction = 'save' | 'publish' | 'execute';

let activeToast: { handle: NotificationHandle; refusedAction: PolicyRefusedAction } | undefined;

const NODE_MATCHER: Record<string, ((subject: string) => (node: INodeUi) => boolean) | undefined> =
	{
		[NODE_TYPE_SUBJECT]: (subject) => (node) => node.type === subject,
		[CREDENTIAL_TYPE_SUBJECT]: (subject) => (node) => hasNodeCredentialFilled(node, subject),
	};

export function isWorkflowDocumentOpenOnCanvas(documentId: WorkflowDocumentId): boolean {
	return (
		!useUIStore().isReadOnlyView &&
		createWorkflowDocumentId(useWorkflowsStore().workflowId) === documentId
	);
}

export function usePolicyViolationToast() {
	const toast = useToast();
	const telemetry = useTelemetry();
	const { labelOf } = usePolicyViolationLabels();
	const nodeTypesStore = useNodeTypesStore();
	const isVersionPickerEnabled = useNodeVersionPickerFlag();

	function nodeIdsFor(
		{ subject, subjectType, kind }: PolicyViolationListItem,
		documentId: WorkflowDocumentId,
	): string[] {
		const matcher = subjectType ? NODE_MATCHER[subjectType] : undefined;
		if (subject === undefined || !matcher) return [];

		const nodes = useWorkflowDocumentStore(documentId).allNodes.filter(matcher(subject));
		if (kind !== POLICY_VIOLATION_KIND.nodeTypeDeprecated) return nodes.map((node) => node.id);
		// Nodes of the same type on a supported version are fine, so the jump skips them.
		// Node types loaded before the deprecation mark no node, so the jump then keeps them all.
		const deprecated = nodes.filter((node) => nodeTypesStore.isNodeDeprecated(node));
		return (deprecated.length > 0 ? deprecated : nodes).map((node) => node.id);
	}

	function showPolicyViolationToast(
		violations: PolicyViolation[],
		title: string,
		refusedAction: PolicyRefusedAction,
		documentId: WorkflowDocumentId,
	) {
		activeToast?.handle.close();
		const handle = toast.showMessage(
			{
				title,
				type: 'error',
				duration: 0,
				message: h(PolicyViolationList, {
					violations,
					labelOf,
					versionMoveHint: isVersionPickerEnabled.value,
					isJumpable: (violation: PolicyViolationListItem) =>
						isWorkflowDocumentOpenOnCanvas(documentId) &&
						nodeIdsFor(violation, documentId).length > 0,
					onJump: (violation: PolicyViolationListItem) => {
						const ids = nodeIdsFor(violation, documentId);
						if (ids.length === 0) return;
						canvasEventBus.emit('nodes:select', { ids, panIntoView: true });
						telemetry.track(TELEMETRY_EVENT.POLICIES.USER_JUMPED_TO_POLICY_VIOLATION, {
							refused_action: refusedAction,
							violation_kind: violation.kind,
							violation_count: violations.length,
						});
					},
				}),
			},
			false,
		);
		telemetry.track('Instance FE emitted error', {
			error_title: title,
			error_message: violations.map(({ message }) => message).join('; '),
			caused_by_credential: false,
			workflow_id: useWorkflowDocumentStore(documentId).workflowId,
		});
		activeToast = { handle, refusedAction };
	}

	/**
	 * A successful save only settles a refused save: save grandfathers the stored node types,
	 * so a publish or execution refusal can still apply after it.
	 */
	function closePolicyViolationToast(resolvedAction: PolicyRefusedAction) {
		if (activeToast?.refusedAction !== resolvedAction) return;

		activeToast.handle.close();
		activeToast = undefined;
	}

	return { showPolicyViolationToast, closePolicyViolationToast };
}
