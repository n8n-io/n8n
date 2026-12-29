import type {
	ModelComparisonEstimate,
	ModelComparisonReport,
	ModelComparisonSummary,
	QualityCheckCadence,
	QualityCheckSchedule,
} from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { defineStore } from 'pinia';
import { ref } from 'vue';

import * as comparisonsApi from './agentComparisons.api';
import type { StartComparisonInput } from './agentComparisons.api';

/** The model comparisons of the agent that is open: the list, and the reports that were opened. */
export const useAgentComparisonsStore = defineStore('agentComparisons', () => {
	const rootStore = useRootStore();

	const summaries = ref<ModelComparisonSummary[]>([]);
	const reports = ref<Record<string, ModelComparisonReport>>({});
	/** When the checks of the agent run. `null` when it has no schedule. */
	const schedule = ref<QualityCheckSchedule | null>(null);

	/** The newest call of `list`, so that an older response that ends later does not win. */
	let listToken = 0;
	/** The newest load of a schedule. A response of an older load (another agent) is dropped. */
	let scheduleToken = 0;

	async function list(projectId: string, agentId: string): Promise<void> {
		const token = ++listToken;
		const next = await comparisonsApi.listComparisons(rootStore.restApiContext, projectId, agentId);
		if (token === listToken) summaries.value = next;
	}

	async function load(
		projectId: string,
		agentId: string,
		comparisonId: string,
	): Promise<ModelComparisonReport> {
		const report = await comparisonsApi.getComparison(
			rootStore.restApiContext,
			projectId,
			agentId,
			comparisonId,
		);
		reports.value = { ...reports.value, [comparisonId]: report };
		return report;
	}

	async function estimate(
		projectId: string,
		agentId: string,
		input: StartComparisonInput,
	): Promise<ModelComparisonEstimate> {
		return await comparisonsApi.estimateComparison(
			rootStore.restApiContext,
			projectId,
			agentId,
			input,
		);
	}

	async function start(
		projectId: string,
		agentId: string,
		input: StartComparisonInput,
	): Promise<{ id: string }> {
		return await comparisonsApi.startComparison(
			rootStore.restApiContext,
			projectId,
			agentId,
			input,
		);
	}

	/** Runs the tried models again, on some examples or on all of them. */
	async function replay(
		projectId: string,
		agentId: string,
		comparisonId: string,
		goldCaseIds?: string[],
	): Promise<{ id: string }> {
		return await comparisonsApi.replayComparison(
			rootStore.restApiContext,
			projectId,
			agentId,
			comparisonId,
			goldCaseIds,
		);
	}

	/** `true` when the server stopped a running job. */
	async function cancel(
		projectId: string,
		agentId: string,
		comparisonId: string,
	): Promise<boolean> {
		const { cancelled } = await comparisonsApi.cancelComparison(
			rootStore.restApiContext,
			projectId,
			agentId,
			comparisonId,
		);
		return cancelled;
	}

	async function remove(projectId: string, agentId: string, comparisonId: string): Promise<void> {
		await comparisonsApi.deleteComparison(
			rootStore.restApiContext,
			projectId,
			agentId,
			comparisonId,
		);
		summaries.value = summaries.value.filter((summary) => summary.id !== comparisonId);
		reports.value = Object.fromEntries(
			Object.entries(reports.value).filter(([id]) => id !== comparisonId),
		);
	}

	/**
	 * Loads the schedule of the agent. The schedule of the agent before is cleared first, so a save
	 * while the load runs or after it failed cannot send that schedule to this agent.
	 */
	async function loadSchedule(projectId: string, agentId: string): Promise<void> {
		const token = ++scheduleToken;
		schedule.value = null;
		const next = await comparisonsApi.getQualityCheckSchedule(
			rootStore.restApiContext,
			projectId,
			agentId,
		);
		if (token === scheduleToken) schedule.value = next;
	}

	async function saveSchedule(
		projectId: string,
		agentId: string,
		body: { cadence: QualityCheckCadence; spendCapUsd: number },
	): Promise<void> {
		const token = scheduleToken;
		const saved = await comparisonsApi.saveQualityCheckSchedule(
			rootStore.restApiContext,
			projectId,
			agentId,
			body,
		);
		// Another agent opened while the save ran: its schedule stays.
		if (token === scheduleToken) schedule.value = saved;
	}

	return {
		summaries,
		reports,
		schedule,
		list,
		load,
		estimate,
		start,
		replay,
		cancel,
		remove,
		loadSchedule,
		saveSchedule,
	};
});
