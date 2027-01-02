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
	// The agent whose load finished. It is `null` while a load for another agent runs or after a failure.
	const loadedKey = ref<string | null>(null);
	// Only the response of the newest list request applies: an older one can return later and is
	// dropped, as in the quality decisions store.
	let latestRequest = 0;
	// The count of local changes (a goal edit or a state change). A list response that started
	// before a local change is older than the records on screen.
	let localChanges = 0;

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

	/** The name of the user who made the gold case. `null` when the record or the author is unknown. */
	function authorFor(threadId: string): string | null {
		return records.value.find((record) => record.threadId === threadId)?.createdByName ?? null;
	}

	/** True when a load for this agent finished and no other agent was loaded after it. */
	function isLoadedFor(projectId: string, agentId: string): boolean {
		return loadedKey.value === `${projectId}:${agentId}`;
	}

	// The request in flight for an agent. A second load of the same agent returns it, but only while
	// no other agent was requested after it and no local change came after it: such a request drops
	// its own response.
	const inFlight = new Map<string, { changes: number; promise: Promise<void> }>();

	async function load(projectId: string, agentId: string): Promise<void> {
		const key = `${projectId}:${agentId}`;
		const running = inFlight.get(key);
		if (running && latestKey === key && running.changes === localChanges) {
			return await running.promise;
		}
		const changes = localChanges;
		const promise: Promise<void> = fetchRecords(projectId, agentId).finally(() => {
			if (inFlight.get(key)?.promise === promise) inFlight.delete(key);
		});
		inFlight.set(key, { changes, promise });
		return await promise;
	}

	async function fetchRecords(projectId: string, agentId: string): Promise<void> {
		const key = `${projectId}:${agentId}`;
		latestKey = key;
		const request = ++latestRequest;
		const changes = localChanges;
		if (loadedKey.value !== key) loadedKey.value = null;
		loading.value = true;
		try {
			const loaded = await goldCasesApi.listGoldCases(rootStore.restApiContext, projectId, agentId);
			if (request !== latestRequest) return;
			// A local change came after the request started. When the records on screen are of this
			// agent, they are newer than the response, so they stay.
			if (changes !== localChanges && loadedKey.value === key) return;
			records.value = loaded;
			loadedKey.value = key;
		} finally {
			if (request === latestRequest) loading.value = false;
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
		return [
			...others,
			{
				id: '',
				firstUserMessage: '',
				goal: null,
				createdBy: null,
				createdByName: null,
				...known,
				threadId,
				state,
			},
		];
	}

	/** True when the store still holds the records of this agent. */
	function holds(projectId: string, agentId: string): boolean {
		return latestKey === `${projectId}:${agentId}`;
	}

	/**
	 * Shows the new state at once. The state goes back and the error is thrown when the server refuses.
	 * When the user opened another agent while the request ran, the records of that agent stay as they
	 * are: no roll back and no reload.
	 */
	async function setState(
		projectId: string,
		agentId: string,
		threadId: string,
		state: GoldCaseUiState,
	): Promise<void> {
		const previous = records.value.find((record) => record.threadId === threadId);
		localChanges++;
		records.value = withState(records.value, threadId, state);
		try {
			await goldCasesApi.setGoldCaseState(
				rootStore.restApiContext,
				projectId,
				agentId,
				threadId,
				state,
			);
		} catch (error) {
			// Only this session goes back, and only when no later change replaced the failed state.
			if (holds(projectId, agentId) && stateFor(threadId) === state) {
				const others = records.value.filter((record) => record.threadId !== threadId);
				records.value = previous ? [...others, previous] : others;
			}
			throw error;
		}
		if (!holds(projectId, agentId)) return;
		try {
			// Not `load`: a request in flight may have read the list before this change.
			await fetchRecords(projectId, agentId);
		} catch {
			// The state is saved. The ids come with the next load.
		}
	}

	/**
	 * Asks the server to save the user messages of a gold session again, also the ones that came
	 * after the user marked it. The server changes only a case that is gold, and never the state, so
	 * a request in flight cannot mark again a case that the user removed. The local check only
	 * saves a request. The error is thrown when the request fails.
	 */
	async function refreshMessages(
		projectId: string,
		agentId: string,
		threadId: string,
	): Promise<void> {
		if (stateFor(threadId) !== 'gold') return;
		await goldCasesApi.refreshGoldCaseMessages(
			rootStore.restApiContext,
			projectId,
			agentId,
			threadId,
		);
	}

	/**
	 * Shows the new goal at once. A list response that started before the edit does not replace it.
	 * The goal goes back and the error is thrown when the server refuses.
	 * Only this goal goes back, and only when the store still holds this agent and the goal still has
	 * the value of the failed edit. A later edit, or the records of another agent, stay.
	 */
	async function setGoal(
		projectId: string,
		agentId: string,
		threadId: string,
		goal: string,
	): Promise<void> {
		const previous = goalFor(threadId);
		localChanges++;
		records.value = records.value.map((record) =>
			record.threadId === threadId ? { ...record, goal } : record,
		);
		try {
			await goldCasesApi.updateGoal(rootStore.restApiContext, projectId, agentId, threadId, goal);
		} catch (error) {
			if (holds(projectId, agentId)) {
				records.value = records.value.map((record) =>
					record.threadId === threadId && record.goal === goal
						? { ...record, goal: previous }
						: record,
				);
			}
			throw error;
		}
	}

	return {
		records,
		loading,
		goldCases,
		stateFor,
		goalFor,
		authorFor,
		isLoadedFor,
		load,
		setState,
		refreshMessages,
		setGoal,
	};
});
