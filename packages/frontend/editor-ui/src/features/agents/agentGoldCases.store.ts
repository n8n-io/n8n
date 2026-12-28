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

	// The newest requested agent. A response for an agent that the user left is dropped, as in the
	// sessions store.
	let latestKey: string | null = null;

	const stateByThread = computed(
		() => new Map(records.value.map((record) => [record.threadId, record.state])),
	);
	const goldCases = computed(() => records.value.filter((record) => record.state === 'gold'));

	function stateFor(threadId: string): GoldCaseUiState {
		return stateByThread.value.get(threadId) ?? 'empty';
	}

	/** What the user wanted in the session. `null` until the first comparison finds it. */
	function goalFor(threadId: string): string | null {
		return records.value.find((record) => record.threadId === threadId)?.goal ?? null;
	}

	async function load(projectId: string, agentId: string): Promise<void> {
		const key = `${projectId}:${agentId}`;
		latestKey = key;
		loading.value = true;
		try {
			const loaded = await goldCasesApi.listGoldCases(rootStore.restApiContext, projectId, agentId);
			if (latestKey === key) records.value = loaded;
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
		return [...others, { id: '', firstUserMessage: '', goal: null, ...known, threadId, state }];
	}

	/** Shows the new state at once. The state goes back and the error is thrown when the server refuses. */
	async function setState(
		projectId: string,
		agentId: string,
		threadId: string,
		state: GoldCaseUiState,
	): Promise<void> {
		const before = records.value;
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
			records.value = before;
			throw error;
		}
		try {
			await load(projectId, agentId);
		} catch {
			// The state is saved. The ids come with the next load.
		}
	}

	return { records, loading, goldCases, stateFor, goalFor, load, setState };
});
