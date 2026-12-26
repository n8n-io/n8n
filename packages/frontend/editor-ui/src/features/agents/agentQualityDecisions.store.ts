import type { ModelDismissal, PublishDecision, QualityDecisions } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { defineStore } from 'pinia';
import { ref } from 'vue';

import * as decisionsApi from './agentQualityDecisions.api';

/**
 * The quality decisions of the agent that is open: which models the team published and which
 * better models the team dismissed. Model keys are opaque strings.
 */
export const useAgentQualityDecisionsStore = defineStore('agentQualityDecisions', () => {
	const rootStore = useRootStore();

	const decisions = ref<QualityDecisions>({ published: [], dismissals: [] });

	// The newest requested agent. A change of agent clears the decisions.
	let latestKey: string | null = null;
	// Only the response of the newest request applies: an older one can return later and is dropped.
	let latestRequest = 0;

	function publishedFor(modelKey: string): PublishDecision | undefined {
		return decisions.value.published.find((decision) => decision.modelKey === modelKey);
	}

	function dismissalFor(baselineKey: string, modelKey: string): ModelDismissal | undefined {
		return decisions.value.dismissals.find(
			(dismissal) => dismissal.baselineKey === baselineKey && dismissal.modelKey === modelKey,
		);
	}

	async function load(projectId: string, agentId: string): Promise<void> {
		const key = `${projectId}:${agentId}`;
		// The decisions of another agent never show under this one.
		if (latestKey !== key) decisions.value = { published: [], dismissals: [] };
		latestKey = key;
		const request = ++latestRequest;
		const loaded = await decisionsApi.getQualityDecisions(
			rootStore.restApiContext,
			projectId,
			agentId,
		);
		if (request === latestRequest) decisions.value = loaded;
	}

	/**
	 * The write is saved. A failed reload is no failure: the next load shows the decision. When the
	 * user opened another agent while the write ran, there is no reload: a reload of the agent of the
	 * write would replace the decisions of the agent that is open now.
	 */
	async function reloadAfterWrite(projectId: string, agentId: string): Promise<void> {
		if (latestKey !== `${projectId}:${agentId}`) return;
		try {
			await load(projectId, agentId);
		} catch {
			// The decision is saved. It shows with the next load.
		}
	}

	async function dismiss(
		projectId: string,
		agentId: string,
		comparisonId: string,
		modelKey: string,
	): Promise<void> {
		await decisionsApi.dismissModel(rootStore.restApiContext, projectId, agentId, {
			comparisonId,
			modelKey,
		});
		await reloadAfterWrite(projectId, agentId);
	}

	async function undoDismissal(
		projectId: string,
		agentId: string,
		baselineKey: string,
		modelKey: string,
	): Promise<void> {
		await decisionsApi.undoModelDismissal(rootStore.restApiContext, projectId, agentId, {
			baselineKey,
			modelKey,
		});
		await reloadAfterWrite(projectId, agentId);
	}

	return { decisions, publishedFor, dismissalFor, load, dismiss, undoDismissal };
});
