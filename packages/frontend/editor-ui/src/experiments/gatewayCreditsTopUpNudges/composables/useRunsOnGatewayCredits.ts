import type { INode } from 'n8n-workflow';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';

/** Tells whether a workflow spends Gateway credits when it runs. */
export function useRunsOnGatewayCredits() {
	const aiGatewayStore = useAiGatewayStore();

	/** A disabled node does not run, so its Gateway credential does not count. */
	function runsOnGatewayCredits(nodes: INode[]): boolean {
		return nodes.some(
			(node) => node.disabled !== true && aiGatewayStore.hasGatewayManagedCredential(node),
		);
	}

	return { runsOnGatewayCredits };
}
