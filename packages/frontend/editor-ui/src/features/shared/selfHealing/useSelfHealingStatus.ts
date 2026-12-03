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
const executionStatusMap = ref(new Map<string, ExecutionSelfHealingStatus | null>());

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

// Overlapping refetches can resolve out of order. Track the newest request per ID,
// so only that request may write its result to the cache.
let requestCounter = 0;
const workflowRequestGeneration = new Map<string, number>();
const executionRequestGeneration = new Map<string, number>();

function claimGeneration(generations: Map<string, number>, ids: string[]): number {
	const generation = ++requestCounter;
	for (const id of ids) generations.set(id, generation);
	return generation;
}

export function useSelfHealingStatus() {
	const rootStore = useRootStore();

	/** Fetch batch self-healing status (coverage, configuration ID, open fix count) for workflows. */
	async function fetchWorkflowStatuses(workflowIds: string[]): Promise<void> {
		if (!isSelfHealingEnabled()) return;

		await Promise.all(
			toBatches(workflowIds).map(async (batch) => {
				const generation = claimGeneration(workflowRequestGeneration, batch);
				try {
					const result = await selfHealingApi.getWorkflowSelfHealingStatuses(
						rootStore.restApiContext,
						batch,
					);
					for (const id of batch) {
						if (workflowRequestGeneration.get(id) !== generation) continue;
						const status = Object.hasOwn(result, id) ? result[id] : emptyWorkflowStatus();
						workflowStatusMap.value.set(id, status);
					}
				} catch {
					// Status indicators are supplementary — silently ignore errors
				}
			}),
		);
	}

	/** Fetch batch self-healing open fix links for executions. */
	async function fetchExecutionStatuses(executionIds: string[]): Promise<void> {
		if (!isSelfHealingEnabled()) return;

		await Promise.all(
			toBatches(executionIds).map(async (batch) => {
				const generation = claimGeneration(executionRequestGeneration, batch);
				try {
					const result = await selfHealingApi.getExecutionSelfHealingStatuses(
						rootStore.restApiContext,
						batch,
					);
					for (const id of batch) {
						if (executionRequestGeneration.get(id) !== generation) continue;
						const status = Object.hasOwn(result, id) ? result[id] : null;
						executionStatusMap.value.set(id, status);
					}
				} catch {
					// Status indicators are supplementary — silently ignore errors
				}
			}),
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
		return executionStatusMap.value.get(executionId) ?? undefined;
	}

	function hasExecutionFix(executionId: string): boolean {
		return getExecutionStatus(executionId) !== undefined;
	}

	function clearCache(): void {
		workflowStatusMap.value = new Map();
		executionStatusMap.value = new Map();
		workflowRequestGeneration.clear();
		executionRequestGeneration.clear();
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
		clearCache,
	};
}
