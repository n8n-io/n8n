import type { GoldCaseRecord } from '@n8n/api-types';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentGoldCasesStore } from '@/features/agents/agentGoldCases.store';

const { listGoldCases, setGoldCaseState } = vi.hoisted(() => ({
	listGoldCases: vi.fn(),
	setGoldCaseState: vi.fn(),
}));

vi.mock('@/features/agents/agentGoldCases.api', () => ({ listGoldCases, setGoldCaseState }));
vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: '/rest' } }),
}));

const record = (threadId: string, state: 'gold' | 'rejected'): GoldCaseRecord => ({
	id: `case-${threadId}`,
	threadId,
	state,
	firstUserMessage: `Message ${threadId}`,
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

	it('says when the records of an agent have loaded, and not for an agent whose load failed', async () => {
		let resolve: (records: GoldCaseRecord[]) => void = () => {};
		listGoldCases.mockReturnValueOnce(new Promise((done) => (resolve = done)));
		const store = useAgentGoldCasesStore();

		const loading = store.load('project-1', 'agent-1');
		expect(store.isLoadedFor('project-1', 'agent-1')).toBe(false);
		resolve([record('t1', 'gold')]);
		await loading;
		expect(store.isLoadedFor('project-1', 'agent-1')).toBe(true);

		listGoldCases.mockRejectedValueOnce(new Error('offline'));
		await expect(store.load('project-1', 'agent-2')).rejects.toThrow('offline');
		expect(store.isLoadedFor('project-1', 'agent-2')).toBe(false);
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
		setGoldCaseState.mockRejectedValue(new Error('A failed session cannot be an example.'));

		await expect(store.setState('project-1', 'agent-1', 't1', 'rejected')).rejects.toThrow(
			'A failed session cannot be an example.',
		);

		expect(store.stateFor('t1')).toBe('gold');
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

	it('does not roll back to the records of another agent when a save fails after a load', async () => {
		listGoldCases.mockResolvedValueOnce([record('a1', 'gold')]);
		const store = useAgentGoldCasesStore();
		await store.load('project-1', 'agent-1');

		// Agent 2 opens. Its load is slow, and the user marks a session before it ends.
		let answerLoad: (value: GoldCaseRecord[]) => void = () => {};
		listGoldCases.mockReturnValueOnce(
			new Promise<GoldCaseRecord[]>((resolve) => {
				answerLoad = resolve;
			}),
		);
		const load = store.load('project-1', 'agent-2');
		let refuseSave: (error: Error) => void = () => {};
		setGoldCaseState.mockReturnValueOnce(
			new Promise<void>((_, reject) => {
				refuseSave = reject;
			}),
		);
		const save = store.setState('project-1', 'agent-2', 'b1', 'gold');
		answerLoad([record('b2', 'gold')]);
		await load;
		refuseSave(new Error('refused'));
		await expect(save).rejects.toThrow('refused');

		expect(store.isLoadedFor('project-1', 'agent-2')).toBe(true);
		expect(store.goldCases.map((item) => item.threadId)).toEqual(['b2']);
	});

	it('does not reload an agent that the user left while its save ran', async () => {
		listGoldCases.mockResolvedValueOnce([]);
		const store = useAgentGoldCasesStore();
		await store.load('project-1', 'agent-1');

		let answerSave: () => void = () => {};
		setGoldCaseState.mockReturnValueOnce(
			new Promise<void>((resolve) => {
				answerSave = resolve;
			}),
		);
		const save = store.setState('project-1', 'agent-1', 't1', 'gold');
		listGoldCases.mockResolvedValueOnce([record('t2', 'gold')]);
		await store.load('project-1', 'agent-2');
		answerSave();
		await save;

		expect(listGoldCases).toHaveBeenCalledTimes(2);
		expect(store.isLoadedFor('project-1', 'agent-2')).toBe(true);
		expect(store.goldCases.map((item) => item.threadId)).toEqual(['t2']);
	});
});
