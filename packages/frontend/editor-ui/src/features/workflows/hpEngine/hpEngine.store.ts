import { makeRestApiRequest } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import type { IConnections, IDataObject, INode, IWorkflowSettings } from 'n8n-workflow';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

export interface HpNodeCompatibility {
	name: string;
	type: string;
	typeVersion: number | null;
	status: 'native' | 'fallback' | 'unknown_custom_node' | 'error';
	reason: string | null;
	details: string | null;
}

/** Where the canvas workflow would run, from `POST /rest/hp-engine/compatibility`. */
export interface HpRoutingExplanation {
	enabled: boolean;
	route: boolean;
	reason: string | null;
	nodes: HpNodeCompatibility[];
}

/**
 * Holds the HP Engine compatibility of the workflow open on the canvas, so the badge
 * next to the Run button and the per-node markers read the same answer.
 */
export const useHpEngineStore = defineStore('hpEngine', () => {
	const rootStore = useRootStore();
	const explanation = ref<HpRoutingExplanation | null>(null);
	const loading = ref(false);
	let requestSeq = 0;

	/** Nodes that keep the workflow on n8n, by node name. */
	const blockingNodes = computed(() => {
		const byName = new Map<string, HpNodeCompatibility>();
		const current = explanation.value;
		if (!current?.enabled || current.route) return byName;
		for (const node of current.nodes) {
			if (node.status !== 'native') byName.set(node.name, node);
		}
		return byName;
	});

	async function check(workflow: {
		id?: string;
		name?: string;
		nodes: INode[];
		connections: IConnections;
		settings?: IWorkflowSettings;
	}): Promise<void> {
		const seq = ++requestSeq;
		loading.value = true;
		try {
			const result = await makeRestApiRequest<HpRoutingExplanation>(
				rootStore.restApiContext,
				'POST',
				'/hp-engine/compatibility',
				{
					id: workflow.id,
					name: workflow.name,
					nodes: workflow.nodes,
					connections: workflow.connections,
					settings: workflow.settings ?? {},
				} as unknown as IDataObject,
			);
			// A slower, older request must not overwrite the answer for a newer canvas state.
			if (seq === requestSeq) explanation.value = result;
		} catch {
			if (seq === requestSeq) explanation.value = null;
		} finally {
			if (seq === requestSeq) loading.value = false;
		}
	}

	function reset(): void {
		requestSeq++;
		explanation.value = null;
		loading.value = false;
	}

	return { explanation, loading, blockingNodes, check, reset };
});
