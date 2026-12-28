import type { GoldCaseRecord } from '@n8n/api-types';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentGoldCasesStore } from '@/features/agents/agentGoldCases.store';

const { listGoldCases, setGoldCaseState, updateGoal, refreshGoldCaseMessages } = vi.hoisted(() => ({
	listGoldCases: vi.fn(),
	setGoldCaseState: vi.fn(),
	updateGoal: vi.fn(),
	refreshGoldCaseMessages: vi.fn(),
}));

vi.mock('@/features/agents/agentGoldCases.api', () => ({
	listGoldCases,
	setGoldCaseState,
	updateGoal,
	refreshGoldCaseMessages,
}));
vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: '/rest' } }),
}));

const record = (
	threadId: string,
	state: 'gold' | 'rejected',
	goal: string | null = null,
): GoldCaseRecord => ({
	id: `case-${threadId}`,
	threadId,
	state,
	firstUserMessage: `Message ${threadId}`,
	goal,
	createdBy: null,
	createdByName: null,
});

describe('useAgentGoldCasesStore', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
	});

	it('loads the gold cases of an agent and answers the state of a session', async () => {
		listGoldCases.mockResolvedValue([record('t1', 'gold'), record('t2', 'rejected')]);
		const store = useAgentGoldCasesStore();

		await store.load('project-1', 'agent-1');

		expect(listGoldCases).toHaveBeenCalledWith({ baseUrl: '/rest' }, 'project-1', 'agent-1');
		expect(store.stateFor('t1')).toBe('gold');
		expect(store.stateFor('t2')).toBe('rejected');
		expect(store.stateFor('unknown')).toBe('empty');
	});

	it('sends one request for concurrent loads of the same agent', async () => {
		listGoldCases.mockResolvedValue([record('t1', 'gold')]);
		const store = useAgentGoldCasesStore();

		await Promise.all([store.load('project-1', 'agent-1'), store.load('project-1', 'agent-1')]);

		expect(listGoldCases).toHaveBeenCalledTimes(1);
		expect(store.stateFor('t1')).toBe('gold');
	});

	it('answers the goal of a session, and null when the goal or the session is unknown', async () => {
		listGoldCases.mockResolvedValue([record('t1', 'gold', 'Find the order'), record('t2', 'gold')]);
		const store = useAgentGoldCasesStore();

		await store.load('project-1', 'agent-1');

		expect(store.goalFor('t1')).toBe('Find the order');
		expect(store.goalFor('t2')).toBeNull();
		expect(store.goalFor('unknown')).toBeNull();
	});

	it('lists only the gold cases for the compare modal', async () => {
		listGoldCases.mockResolvedValue([record('t1', 'gold'), record('t2', 'rejected')]);
		const store = useAgentGoldCasesStore();

		await store.load('project-1', 'agent-1');

		expect(store.goldCases.map((item) => item.threadId)).toEqual(['t1']);
	});

	it('shows the new state at once and reloads the ids after the server accepted it', async () => {
		listGoldCases.mockResolvedValueOnce([]);
		const store = useAgentGoldCasesStore();
		await store.load('project-1', 'agent-1');
		let accept: () => void = () => {};
		setGoldCaseState.mockReturnValue(
			new Promise<{ state: string }>((resolve) => {
				accept = () => resolve({ state: 'gold' });
			}),
		);
		listGoldCases.mockResolvedValueOnce([record('t1', 'gold')]);

		const pending = store.setState('project-1', 'agent-1', 't1', 'gold');

		expect(store.stateFor('t1')).toBe('gold');
		accept();
		await pending;
		expect(setGoldCaseState).toHaveBeenCalledWith(
			{ baseUrl: '/rest' },
			'project-1',
			'agent-1',
			't1',
			'gold',
		);
		expect(store.goldCases).toEqual([record('t1', 'gold')]);
	});

	it('keeps the new state when only the reload fails', async () => {
		listGoldCases.mockResolvedValueOnce([]);
		const store = useAgentGoldCasesStore();
		await store.load('project-1', 'agent-1');
		setGoldCaseState.mockResolvedValue({ state: 'gold' });
		listGoldCases.mockRejectedValueOnce(new Error('offline'));

		await store.setState('project-1', 'agent-1', 't1', 'gold');

		expect(store.stateFor('t1')).toBe('gold');
	});

	it('rolls back and rethrows when the server refuses', async () => {
		listGoldCases.mockResolvedValueOnce([record('t1', 'gold')]);
		const store = useAgentGoldCasesStore();
		await store.load('project-1', 'agent-1');
		setGoldCaseState.mockRejectedValue(new Error('A failed session cannot be a gold case.'));

		await expect(store.setState('project-1', 'agent-1', 't1', 'rejected')).rejects.toThrow(
			'A failed session cannot be a gold case.',
		);

		expect(store.stateFor('t1')).toBe('gold');
	});

	describe('refreshMessages', () => {
		it('asks the server to refresh a gold session, and never sends a state', async () => {
			listGoldCases.mockResolvedValueOnce([record('t1', 'gold')]);
			const store = useAgentGoldCasesStore();
			await store.load('project-1', 'agent-1');
			refreshGoldCaseMessages.mockResolvedValue({ refreshed: true });

			await store.refreshMessages('project-1', 'agent-1', 't1');

			expect(refreshGoldCaseMessages).toHaveBeenCalledWith(
				{ baseUrl: '/rest' },
				'project-1',
				'agent-1',
				't1',
			);
			expect(setGoldCaseState).not.toHaveBeenCalled();
			expect(store.stateFor('t1')).toBe('gold');
		});

		it('does not touch a rejected or an unmarked session', async () => {
			listGoldCases.mockResolvedValueOnce([record('t2', 'rejected')]);
			const store = useAgentGoldCasesStore();
			await store.load('project-1', 'agent-1');

			await store.refreshMessages('project-1', 'agent-1', 't2');
			await store.refreshMessages('project-1', 'agent-1', 'unknown');

			expect(refreshGoldCaseMessages).not.toHaveBeenCalled();
			expect(setGoldCaseState).not.toHaveBeenCalled();
		});

		it('rethrows a refused refresh and keeps the gold state', async () => {
			listGoldCases.mockResolvedValueOnce([record('t1', 'gold')]);
			const store = useAgentGoldCasesStore();
			await store.load('project-1', 'agent-1');
			refreshGoldCaseMessages.mockRejectedValue(new Error('offline'));

			await expect(store.refreshMessages('project-1', 'agent-1', 't1')).rejects.toThrow('offline');
			expect(store.stateFor('t1')).toBe('gold');
		});
	});

	it('removes the record when the state is empty', async () => {
		listGoldCases.mockResolvedValueOnce([record('t1', 'gold')]);
		const store = useAgentGoldCasesStore();
		await store.load('project-1', 'agent-1');
		setGoldCaseState.mockResolvedValue({ state: 'empty' });
		listGoldCases.mockResolvedValueOnce([]);

		await store.setState('project-1', 'agent-1', 't1', 'empty');

		expect(store.stateFor('t1')).toBe('empty');
	});

	it('shows the agent that the user came back to while its first load was in flight', async () => {
		let answerFirst: (value: GoldCaseRecord[]) => void = () => {};
		listGoldCases
			.mockReturnValueOnce(
				new Promise<GoldCaseRecord[]>((resolve) => {
					answerFirst = resolve;
				}),
			)
			.mockResolvedValueOnce([record('t2', 'gold')])
			.mockResolvedValueOnce([record('t1', 'gold')]);
		const store = useAgentGoldCasesStore();

		const first = store.load('project-1', 'agent-1');
		await store.load('project-1', 'agent-2');
		const back = store.load('project-1', 'agent-1');
		answerFirst([record('t1', 'gold')]);
		await Promise.all([first, back]);

		expect(store.goldCases.map((item) => item.threadId)).toEqual(['t1']);
		expect(store.isLoadedFor('project-1', 'agent-1')).toBe(true);
	});

	it('drops a response for an agent that the user left', async () => {
		let answerFirst: (value: GoldCaseRecord[]) => void = () => {};
		listGoldCases
			.mockReturnValueOnce(
				new Promise<GoldCaseRecord[]>((resolve) => {
					answerFirst = resolve;
				}),
			)
			.mockResolvedValueOnce([record('t2', 'gold')]);
		const store = useAgentGoldCasesStore();

		const first = store.load('project-1', 'agent-1');
		await store.load('project-1', 'agent-2');
		answerFirst([record('t1', 'gold')]);
		await first;

		expect(store.goldCases.map((item) => item.threadId)).toEqual(['t2']);
	});

	it('keeps the author of a known record, and defaults them for a new one', async () => {
		listGoldCases.mockResolvedValueOnce([
			{ ...record('t1', 'rejected'), createdBy: 'u1', createdByName: 'Ada' },
		]);
		const store = useAgentGoldCasesStore();
		await store.load('project-1', 'agent-1');
		setGoldCaseState.mockResolvedValue({ state: 'gold' });
		listGoldCases.mockRejectedValue(new Error('offline'));

		await store.setState('project-1', 'agent-1', 't1', 'gold');
		await store.setState('project-1', 'agent-1', 't2', 'gold');

		expect(store.records.find((r) => r.threadId === 't1')).toMatchObject({
			createdBy: 'u1',
			createdByName: 'Ada',
		});
		expect(store.records.find((r) => r.threadId === 't2')).toMatchObject({
			createdBy: null,
			createdByName: null,
		});
		expect(store.authorFor('t1')).toBe('Ada');
		expect(store.authorFor('t2')).toBeNull();
		expect(store.authorFor('unknown')).toBeNull();
	});

	it('shows the new goal at once and keeps it after the server accepted it', async () => {
		listGoldCases.mockResolvedValueOnce([record('t1', 'gold', 'Old goal')]);
		const store = useAgentGoldCasesStore();
		await store.load('project-1', 'agent-1');
		let accept: () => void = () => {};
		updateGoal.mockReturnValue(
			new Promise<{ goal: string }>((resolve) => {
				accept = () => resolve({ goal: 'New goal' });
			}),
		);

		const pending = store.setGoal('project-1', 'agent-1', 't1', 'New goal');

		expect(store.goalFor('t1')).toBe('New goal');
		accept();
		await pending;
		expect(updateGoal).toHaveBeenCalledWith(
			{ baseUrl: '/rest' },
			'project-1',
			'agent-1',
			't1',
			'New goal',
		);
		expect(store.goalFor('t1')).toBe('New goal');
	});

	it('restores the goal and rethrows when the goal request fails', async () => {
		listGoldCases.mockResolvedValueOnce([record('t1', 'gold', 'Old goal')]);
		const store = useAgentGoldCasesStore();
		await store.load('project-1', 'agent-1');
		updateGoal.mockRejectedValue(new Error('refused'));

		await expect(store.setGoal('project-1', 'agent-1', 't1', 'New goal')).rejects.toThrow(
			'refused',
		);

		expect(store.goalFor('t1')).toBe('Old goal');
	});

	describe('a write that ends after the user opened another agent', () => {
		// Opens agent 1, starts the write, then opens agent 2.
		async function startThenOpenOther(
			write: (store: ReturnType<typeof useAgentGoldCasesStore>) => Promise<void>,
		) {
			const store = useAgentGoldCasesStore();
			listGoldCases.mockResolvedValueOnce([record('t1', 'gold', 'Old goal')]);
			await store.load('project-1', 'agent-1');
			const pending = write(store);
			listGoldCases.mockResolvedValueOnce([record('t2', 'gold', 'Goal of agent 2')]);
			await store.load('project-1', 'agent-2');
			return { store, pending };
		}

		it('keeps the examples of agent 2 when a goal edit of agent 1 fails', async () => {
			let refuse: () => void = () => {};
			updateGoal.mockReturnValueOnce(
				new Promise((_resolve, reject) => {
					refuse = () => reject(new Error('refused'));
				}),
			);

			const { store, pending } = await startThenOpenOther(
				async (s) => await s.setGoal('project-1', 'agent-1', 't1', 'New goal'),
			);
			refuse();
			await expect(pending).rejects.toThrow('refused');

			expect(store.records).toEqual([record('t2', 'gold', 'Goal of agent 2')]);
			expect(store.isLoadedFor('project-1', 'agent-2')).toBe(true);
		});

		it('keeps the examples of agent 2 when a state change of agent 1 fails', async () => {
			let refuse: () => void = () => {};
			setGoldCaseState.mockReturnValueOnce(
				new Promise((_resolve, reject) => {
					refuse = () => reject(new Error('refused'));
				}),
			);

			const { store, pending } = await startThenOpenOther(
				async (s) => await s.setState('project-1', 'agent-1', 't1', 'rejected'),
			);
			refuse();
			await expect(pending).rejects.toThrow('refused');

			expect(store.records).toEqual([record('t2', 'gold', 'Goal of agent 2')]);
		});

		it('does not reload agent 1 when its state change ends', async () => {
			let accept: () => void = () => {};
			setGoldCaseState.mockReturnValueOnce(
				new Promise((resolve) => {
					accept = () => resolve({ state: 'rejected' });
				}),
			);

			const { store, pending } = await startThenOpenOther(
				async (s) => await s.setState('project-1', 'agent-1', 't1', 'rejected'),
			);
			accept();
			await pending;

			expect(listGoldCases).toHaveBeenCalledTimes(2);
			expect(store.records).toEqual([record('t2', 'gold', 'Goal of agent 2')]);
			expect(store.isLoadedFor('project-1', 'agent-2')).toBe(true);
		});
	});

	it('keeps a later edit of another goal when a goal edit fails', async () => {
		listGoldCases.mockResolvedValueOnce([
			record('t1', 'gold', 'Old 1'),
			record('t2', 'gold', 'Old 2'),
		]);
		const store = useAgentGoldCasesStore();
		await store.load('project-1', 'agent-1');
		let refuse: () => void = () => {};
		updateGoal
			.mockReturnValueOnce(
				new Promise((_resolve, reject) => {
					refuse = () => reject(new Error('refused'));
				}),
			)
			.mockResolvedValueOnce({ goal: 'New 2' });

		const failing = store.setGoal('project-1', 'agent-1', 't1', 'New 1');
		await store.setGoal('project-1', 'agent-1', 't2', 'New 2');
		refuse();
		await expect(failing).rejects.toThrow('refused');

		expect(store.goalFor('t1')).toBe('Old 1');
		expect(store.goalFor('t2')).toBe('New 2');
	});

	it('keeps a later edit of the same goal when an earlier edit fails', async () => {
		listGoldCases.mockResolvedValueOnce([record('t1', 'gold', 'Old')]);
		const store = useAgentGoldCasesStore();
		await store.load('project-1', 'agent-1');
		let refuse: () => void = () => {};
		updateGoal
			.mockReturnValueOnce(
				new Promise((_resolve, reject) => {
					refuse = () => reject(new Error('refused'));
				}),
			)
			.mockResolvedValueOnce({ goal: 'Second' });

		const failing = store.setGoal('project-1', 'agent-1', 't1', 'First');
		await store.setGoal('project-1', 'agent-1', 't1', 'Second');
		refuse();
		await expect(failing).rejects.toThrow('refused');

		expect(store.goalFor('t1')).toBe('Second');
	});

	it('knows which agent is loaded', async () => {
		listGoldCases.mockResolvedValue([]);
		const store = useAgentGoldCasesStore();
		expect(store.isLoadedFor('project-1', 'agent-1')).toBe(false);

		await store.load('project-1', 'agent-1');
		expect(store.isLoadedFor('project-1', 'agent-1')).toBe(true);
		expect(store.isLoadedFor('project-1', 'agent-2')).toBe(false);

		await store.load('project-1', 'agent-2');
		expect(store.isLoadedFor('project-1', 'agent-1')).toBe(false);
		expect(store.isLoadedFor('project-1', 'agent-2')).toBe(true);
	});

	it('is not loaded for an agent whose load failed, or is still pending', async () => {
		const store = useAgentGoldCasesStore();
		listGoldCases.mockRejectedValueOnce(new Error('offline'));
		await expect(store.load('project-1', 'agent-1')).rejects.toThrow('offline');
		expect(store.isLoadedFor('project-1', 'agent-1')).toBe(false);

		listGoldCases.mockResolvedValueOnce([]);
		await store.load('project-1', 'agent-1');
		expect(store.isLoadedFor('project-1', 'agent-1')).toBe(true);
		listGoldCases.mockReturnValueOnce(new Promise(() => {}));
		void store.load('project-1', 'agent-2');
		expect(store.isLoadedFor('project-1', 'agent-1')).toBe(false);
		expect(store.isLoadedFor('project-1', 'agent-2')).toBe(false);
	});

	describe('a list request and a goal edit', () => {
		beforeEach(() => {
			listGoldCases.mockReset();
			updateGoal.mockReset();
		});

		function deferredList() {
			let answer: (value: GoldCaseRecord[]) => void = () => {};
			listGoldCases.mockReturnValueOnce(
				new Promise<GoldCaseRecord[]>((resolve) => {
					answer = resolve;
				}),
			);
			return (value: GoldCaseRecord[]) => answer(value);
		}

		async function loadedStore() {
			listGoldCases.mockResolvedValueOnce([record('t1', 'gold', 'Old goal')]);
			const store = useAgentGoldCasesStore();
			await store.load('project-1', 'agent-1');
			updateGoal.mockResolvedValue({ goal: 'New goal' });
			return store;
		}

		it('keeps the new goal when a list request that started before the edit answers after it', async () => {
			const store = await loadedStore();
			const answerOld = deferredList();

			const reload = store.load('project-1', 'agent-1');
			await store.setGoal('project-1', 'agent-1', 't1', 'New goal');
			answerOld([record('t1', 'gold', 'Old goal')]);
			await reload;

			expect(store.goalFor('t1')).toBe('New goal');
			expect(store.isLoadedFor('project-1', 'agent-1')).toBe(true);
			expect(store.loading).toBe(false);
		});

		it('applies a list request that started after the edit', async () => {
			const store = await loadedStore();
			const answerOld = deferredList();
			const before = store.load('project-1', 'agent-1');
			await store.setGoal('project-1', 'agent-1', 't1', 'New goal');
			const answerNew = deferredList();

			const after = store.load('project-1', 'agent-1');
			answerNew([record('t1', 'gold', 'New goal'), record('t3', 'gold')]);
			answerOld([record('t1', 'gold', 'Old goal')]);
			await Promise.all([before, after]);

			expect(listGoldCases).toHaveBeenCalledTimes(3);
			expect(store.goalFor('t1')).toBe('New goal');
			expect(store.goldCases.map((item) => item.threadId)).toEqual(['t1', 't3']);
		});

		it('loads the examples of another agent after a goal edit', async () => {
			const store = await loadedStore();
			await store.setGoal('project-1', 'agent-1', 't1', 'New goal');
			listGoldCases.mockResolvedValueOnce([record('t2', 'gold', 'Goal of agent 2')]);

			await store.load('project-1', 'agent-2');

			expect(store.records).toEqual([record('t2', 'gold', 'Goal of agent 2')]);
			expect(store.isLoadedFor('project-1', 'agent-2')).toBe(true);
		});
	});
});
