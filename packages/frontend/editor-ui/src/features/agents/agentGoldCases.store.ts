import type { GoldCaseRecord, GoldCaseState } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

import * as goldCasesApi from './agentGoldCases.api';

export type GoldCaseUiState = GoldCaseState | 'empty';

/**
 * The gold cases of the agent that is open. A session without a record is `empty`. The Sessions list
 * and the session header read the state of a session here.
 */
export const useAgentGoldCasesStore = defineStore('agentGoldCases', () => {
	const rootStore = useRootStore();

	const records = ref<GoldCaseRecord[]>([]);
	const loading = ref(false);
	/** The agent whose records are loaded, as `projectId:agentId`. */
	const loadedKey = ref<string | null>(null);

	// The newest requested agent. A response for an agent that the user left is dropped, as in the
	// sessions store.
	let latestKey: string | null = null;

	const stateByThread = computed(
		() => new Map(records.value.map((record) => [record.threadId, record.state])),
	);
	const goldCases = computed(() => records.value.filter((record) => record.state === 'gold'));

	/** The records of this agent have loaded. Until then, `goldCases` can belong to another agent. */
	function isLoadedFor(projectId: string, agentId: string): boolean {
		return loadedKey.value === `${projectId}:${agentId}`;
	}

	function stateFor(threadId: string): GoldCaseUiState {
		return stateByThread.value.get(threadId) ?? 'empty';
	}

	async function load(projectId: string, agentId: string): Promise<void> {
		const key = `${projectId}:${agentId}`;
		latestKey = key;
		loading.value = true;
		try {
			const loaded = await goldCasesApi.listGoldCases(rootStore.restApiContext, projectId, agentId);
			if (latestKey === key) {
				records.value = loaded;
				loadedKey.value = key;
			}
		} finally {
			if (latestKey === key) loading.value = false;
		}
	}

	function withState(
		current: GoldCaseRecord[],
		threadId: string,
		state: GoldCaseUiState,
	): GoldCaseRecord[] {
		const others = current.filter((record) => record.threadId !== threadId);
		if (state === 'empty') return others;
		const known = current.find((record) => record.threadId === threadId);
		// A new record has no id yet. The reload after the request fills it.
		return [...others, { id: '', firstUserMessage: '', ...known, threadId, state }];
	}

	/** Shows the new state at once. The state goes back and the error is thrown when the server refuses. */
	async function setState(
		projectId: string,
		agentId: string,
		threadId: string,
		state: GoldCaseUiState,
	): Promise<void> {
		const key = `${projectId}:${agentId}`;
		const before = records.value;
		// The agent that `before` belongs to. Another load can replace the records meanwhile.
		const beforeKey = loadedKey.value;
		records.value = withState(before, threadId, state);
		try {
			await goldCasesApi.setGoldCaseState(
				rootStore.restApiContext,
				projectId,
				agentId,
				threadId,
				state,
			);
		} catch (error) {
			// Roll back only when no load replaced the records meanwhile. Otherwise `before` holds
			// the records of another load, maybe of another agent.
			if (latestKey === key && loadedKey.value === beforeKey) records.value = before;
			throw error;
		}
		// When the user has opened another agent meanwhile, a reload of this one would replace the
		// load of the other agent, so do not reload.
		if (latestKey !== key) return;
		try {
			await load(projectId, agentId);
		} catch {
			// The state is saved. The ids come with the next load.
		}
	}

	return { records, loading, goldCases, isLoadedFor, stateFor, load, setState };
});
