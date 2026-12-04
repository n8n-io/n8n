import {
	SELF_HEALING_STATUS_BATCH_LIMIT,
	type ExecutionSelfHealingStatus,
	type WorkflowSelfHealingStatus,
} from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { ref } from 'vue';

import { isSelfHealingEnabled } from '@/features/collaboration/projects/projects.utils';

import * as selfHealingApi from './selfHealing.api';

const workflowStatusMap = ref(new Map<string, WorkflowSelfHealingStatus>());
const executionStatusMap = ref(new Map<string, ExecutionSelfHealingStatus>());

// Overlapping refetches can resolve out of order. Track the newest applied generation
// per ID so a newer failure does not block an older valid response, and bump a clear
// floor on logout so in-flight pre-clear responses are ignored.
let requestCounter = 0;
let clearGeneration = 0;
const workflowAppliedGeneration = new Map<string, number>();
const executionAppliedGeneration = new Map<string, number>();

// The backend omits uncovered workflows without open fixes (and inaccessible ones),
// so a missing ID means "not covered and no open fixes", not "unknown".
const emptyWorkflowStatus = (): WorkflowSelfHealingStatus => ({
	covered: false,
	configurationId: null,
	openFixCount: 0,
});

function toBatches(ids: string[]): string[][] {
	const uniqueIds = [...new Set(ids.filter(Boolean))];
	const batches: string[][] = [];
	for (let i = 0; i < uniqueIds.length; i += SELF_HEALING_STATUS_BATCH_LIMIT) {
		batches.push(uniqueIds.slice(i, i + SELF_HEALING_STATUS_BATCH_LIMIT));
	}
	return batches;
}

/**
 * Fetches statuses in batches. `write` receives `undefined` for an ID that the response
 * omits. A failed batch keeps the cached values, because status indicators are supplementary.
 */
async function fetchInBatches<T>(
	ids: string[],
	appliedGenerations: Map<string, number>,
	request: (batch: string[]) => Promise<Record<string, T>>,
	write: (id: string, status: T | undefined) => void,
): Promise<void> {
	if (!isSelfHealingEnabled()) return;

	await Promise.all(
		toBatches(ids).map(async (batch) => {
			const generation = ++requestCounter;
			try {
				const result = await request(batch);
				if (generation <= clearGeneration) return;
				for (const id of batch) {
					if (generation <= (appliedGenerations.get(id) ?? 0)) continue;
					appliedGenerations.set(id, generation);
					write(id, Object.hasOwn(result, id) ? result[id] : undefined);
				}
			} catch {
				// Keep the cached values of this batch.
			}
		}),
	);
}

/** Clears cached statuses. The statuses depend on the signed-in user, so logout calls this. */
export function clearSelfHealingStatusCache(): void {
	clearGeneration = ++requestCounter;
	workflowStatusMap.value = new Map();
	executionStatusMap.value = new Map();
	workflowAppliedGeneration.clear();
	executionAppliedGeneration.clear();
}

export function useSelfHealingStatus() {
	const rootStore = useRootStore();

	/** Fetch batch self-healing status (coverage, configuration ID, open fix count) for workflows. */
	async function fetchWorkflowStatuses(workflowIds: string[]): Promise<void> {
		await fetchInBatches(
			workflowIds,
			workflowAppliedGeneration,
			async (batch) =>
				await selfHealingApi.getWorkflowSelfHealingStatuses(rootStore.restApiContext, batch),
			(id, status) => workflowStatusMap.value.set(id, status ?? emptyWorkflowStatus()),
		);
	}

	/** Fetch batch self-healing open fix links for executions. */
	async function fetchExecutionStatuses(executionIds: string[]): Promise<void> {
		await fetchInBatches(
			executionIds,
			executionAppliedGeneration,
			async (batch) =>
				await selfHealingApi.getExecutionSelfHealingStatuses(rootStore.restApiContext, batch),
			(id, status) => {
				if (status) executionStatusMap.value.set(id, status);
				else executionStatusMap.value.delete(id);
			},
		);
	}

	function getWorkflowStatus(workflowId: string): WorkflowSelfHealingStatus | undefined {
		return workflowStatusMap.value.get(workflowId);
	}

	function isWorkflowCovered(workflowId: string): boolean {
		return workflowStatusMap.value.get(workflowId)?.covered ?? false;
	}

	function getWorkflowConfigurationId(workflowId: string): number | null {
		return workflowStatusMap.value.get(workflowId)?.configurationId ?? null;
	}

	function getOpenFixCount(workflowId: string): number {
		return workflowStatusMap.value.get(workflowId)?.openFixCount ?? 0;
	}

	function getExecutionStatus(executionId: string): ExecutionSelfHealingStatus | undefined {
		return executionStatusMap.value.get(executionId);
	}

	function hasExecutionFix(executionId: string): boolean {
		return executionStatusMap.value.has(executionId);
	}

	return {
		fetchWorkflowStatuses,
		fetchExecutionStatuses,
		getWorkflowStatus,
		isWorkflowCovered,
		getWorkflowConfigurationId,
		getOpenFixCount,
		getExecutionStatus,
		hasExecutionFix,
		clearCache: clearSelfHealingStatusCache,
	};
}
