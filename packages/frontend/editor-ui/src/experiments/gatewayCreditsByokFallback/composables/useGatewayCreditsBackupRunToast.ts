import { h } from 'vue';
import type { IRunData } from 'n8n-workflow';
import { N8nButton } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useToast, type NotificationHandle } from '@n8n/composables/useToast';
import type { WorkflowDocumentId } from '@/app/stores/workflowDocument.store';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';

// Module-level so that consecutive runs replace the toast instead of stacking it.
let activeToast: NotificationHandle | null = null;

/**
 * The nodes whose own credential failed in this run, so the run used Gateway credits.
 * A partial run gets the tasks of an earlier run again. Give `startedAt`, the start of
 * this execution, so that tasks that started before it do not count.
 */
export function getGatewayCreditsBackupNodes(
	runData: IRunData | undefined,
	startedAt?: number,
): string[] {
	const nodes = new Set<string>();
	for (const tasks of Object.values(runData ?? {})) {
		for (const task of tasks) {
			if (startedAt !== undefined && task.startTime < startedAt) continue;
			for (const node of task.metadata?.gatewayCreditsFallback?.nodes ?? []) nodes.add(node);
		}
	}
	return [...nodes];
}

/**
 * Tells the user after a run that a credential failed and the run used Gateway credits.
 * On the canvas the run succeeds, so without this toast the user does not see the failure.
 */
export function useGatewayCreditsBackupRunToast() {
	const i18n = useI18n();
	const toast = useToast();

	/** Shows the toast when the run used Gateway credits as a backup. Returns whether it did. */
	function showIfBackupUsed(
		runData: IRunData | undefined,
		documentId: WorkflowDocumentId,
		startedAt?: number,
	) {
		const nodes = getGatewayCreditsBackupNodes(runData, startedAt);
		activeToast?.close();
		activeToast = null;
		if (nodes.length === 0) return false;

		const openNode = () => {
			activeToast?.close();
			useNDVStore(documentId).setActiveNodeName(nodes[0], 'other');
		};

		activeToast = toast.showMessage({
			type: 'warning',
			duration: 0,
			title: i18n.baseText('experiments.gatewayCreditsByokFallback.runToast.title'),
			message: h('span', [
				i18n.baseText('experiments.gatewayCreditsByokFallback.runToast.message', {
					interpolate: { nodes: nodes.map((node) => `"${node}"`).join(', ') },
				}),
				' ',
				h(N8nButton, {
					variant: 'ghost',
					size: 'xsmall',
					label: i18n.baseText('experiments.gatewayCreditsByokFallback.runToast.checkCredential'),
					onClick: openNode,
					'data-test-id': 'gateway-credits-backup-toast-open-node',
				}),
			]),
		});
		return true;
	}

	return { showIfBackupUsed };
}
