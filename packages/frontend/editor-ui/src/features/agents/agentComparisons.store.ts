import type {
	ModelComparisonEstimate,
	ModelComparisonReport,
	ModelComparisonSummary,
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
	/** The agent that `summaries` belongs to. */
	const summariesAgentId = ref<string | null>(null);
	const reports = ref<Record<string, ModelComparisonReport>>({});
	let listRequest = 0;
	/** The newest report request for each comparison. */
	const reportRequests = new Map<string, number>();
	let reportRequest = 0;

	/** The comparisons of an agent. Empty until the list of that agent has loaded. */
	function summariesFor(agentId: string): ModelComparisonSummary[] {
		return summariesAgentId.value === agentId ? summaries.value : [];
	}

	/** The report of a comparison, when it is loaded and belongs to the agent. */
	function reportFor(agentId: string, comparisonId: string): ModelComparisonReport | undefined {
		const report = reports.value[comparisonId];
		return report?.agentId === agentId ? report : undefined;
	}

	async function list(projectId: string, agentId: string): Promise<void> {
		// Never show the list of another agent, also when this request fails.
		if (summariesAgentId.value !== agentId) {
			summaries.value = [];
			summariesAgentId.value = agentId;
		}
		const request = ++listRequest;
		const result = await comparisonsApi.listComparisons(
			rootStore.restApiContext,
			projectId,
			agentId,
		);
		// A later request, maybe for another agent, owns the list now.
		if (request !== listRequest) return;
		summaries.value = result;
	}

	async function load(
		projectId: string,
		agentId: string,
		comparisonId: string,
	): Promise<ModelComparisonReport> {
		const request = ++reportRequest;
		reportRequests.set(comparisonId, request);
		const report = await comparisonsApi.getComparison(
			rootStore.restApiContext,
			projectId,
			agentId,
			comparisonId,
		);
		const current = reports.value[comparisonId];
		// A response older than the newest request for this comparison, or a running report after
		// a completed one, is out of date. The newer report stays.
		const outdated =
			reportRequests.get(comparisonId) !== request ||
			(current?.status === 'completed' && report.status !== 'completed');
		if (outdated && current) return current;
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

	return {
		summaries,
		reports,
		summariesFor,
		reportFor,
		list,
		load,
		estimate,
		start,
		cancel,
		remove,
	};
});
