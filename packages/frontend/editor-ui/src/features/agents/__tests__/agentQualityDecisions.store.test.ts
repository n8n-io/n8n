import type { ModelDismissal, PublishDecision, QualityDecisions } from '@n8n/api-types';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentQualityDecisionsStore } from '@/features/agents/agentQualityDecisions.store';

const { getQualityDecisions, dismissModel, undoModelDismissal } = vi.hoisted(() => ({
	getQualityDecisions: vi.fn(),
	dismissModel: vi.fn(),
	undoModelDismissal: vi.fn(),
}));

vi.mock('@/features/agents/agentQualityDecisions.api', () => ({
	getQualityDecisions,
	dismissModel,
	undoModelDismissal,
}));
vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: '/rest' } }),
}));

const published: PublishDecision = {
	modelKey: 'openrouter/amazon/nova@c2',
	decision: 'published',
	userId: 'u1',
	userName: 'Ada',
	at: '2026-12-17T10:00:00.000Z',
	comparisonId: 'cmp-1',
};
const dismissal: ModelDismissal = {
	baselineKey: 'openai/gpt@c1',
	modelKey: 'openrouter/amazon/nova@c2',
	userId: 'u1',
	userName: 'Ada',
	at: '2026-12-17T10:00:00.000Z',
	comparisonId: 'cmp-1',
};
const decisions: QualityDecisions = { published: [published], dismissals: [dismissal] };

describe('useAgentQualityDecisionsStore', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
	});

	it('loads the decisions and answers publishedFor and dismissalFor', async () => {
		getQualityDecisions.mockResolvedValue(decisions);
		const store = useAgentQualityDecisionsStore();

		await store.load('project-1', 'agent-1');

		expect(getQualityDecisions).toHaveBeenCalledWith({ baseUrl: '/rest' }, 'project-1', 'agent-1');
		expect(store.publishedFor('openrouter/amazon/nova@c2')).toEqual(published);
		expect(store.publishedFor('other@c')).toBeUndefined();
		expect(store.dismissalFor('openai/gpt@c1', 'openrouter/amazon/nova@c2')).toEqual(dismissal);
		expect(store.dismissalFor('other@c', 'openrouter/amazon/nova@c2')).toBeUndefined();
	});

	it('drops a response for an agent that the user left', async () => {
		let answerFirst: (value: QualityDecisions) => void = () => {};
		getQualityDecisions
			.mockReturnValueOnce(
				new Promise<QualityDecisions>((resolve) => {
					answerFirst = resolve;
				}),
			)
			.mockResolvedValueOnce({ published: [], dismissals: [] });
		const store = useAgentQualityDecisionsStore();

		const first = store.load('project-1', 'agent-1');
		await store.load('project-1', 'agent-2');
		answerFirst(decisions);
		await first;

		expect(store.publishedFor('openrouter/amazon/nova@c2')).toBeUndefined();
	});

	it('drops an older response of the same agent that returns after a newer one', async () => {
		let answerFirst: (value: QualityDecisions) => void = () => {};
		getQualityDecisions
			.mockReturnValueOnce(
				new Promise<QualityDecisions>((resolve) => {
					answerFirst = resolve;
				}),
			)
			.mockResolvedValueOnce(decisions);
		const store = useAgentQualityDecisionsStore();

		const first = store.load('project-1', 'agent-1');
		await store.load('project-1', 'agent-1');
		answerFirst({ published: [], dismissals: [] });
		await first;

		expect(store.dismissalFor('openai/gpt@c1', 'openrouter/amazon/nova@c2')).toEqual(dismissal);
	});

	it('dismisses a model and reloads', async () => {
		dismissModel.mockResolvedValue(undefined);
		getQualityDecisions.mockResolvedValueOnce({ published: [], dismissals: [] });
		getQualityDecisions.mockResolvedValue(decisions);
		const store = useAgentQualityDecisionsStore();
		await store.load('project-1', 'agent-1');

		await store.dismiss('project-1', 'agent-1', 'cmp-1', 'openrouter/amazon/nova@c2');

		expect(dismissModel).toHaveBeenCalledWith({ baseUrl: '/rest' }, 'project-1', 'agent-1', {
			comparisonId: 'cmp-1',
			modelKey: 'openrouter/amazon/nova@c2',
		});
		expect(getQualityDecisions).toHaveBeenCalledTimes(2);
		expect(store.dismissalFor('openai/gpt@c1', 'openrouter/amazon/nova@c2')).toEqual(dismissal);
	});

	it('undoes a dismissal and reloads', async () => {
		undoModelDismissal.mockResolvedValue(undefined);
		getQualityDecisions.mockResolvedValueOnce(decisions);
		getQualityDecisions.mockResolvedValue({ published: [], dismissals: [] });
		const store = useAgentQualityDecisionsStore();
		await store.load('project-1', 'agent-1');

		await store.undoDismissal('project-1', 'agent-1', 'openai/gpt@c1', 'openrouter/amazon/nova@c2');

		expect(undoModelDismissal).toHaveBeenCalledWith({ baseUrl: '/rest' }, 'project-1', 'agent-1', {
			baselineKey: 'openai/gpt@c1',
			modelKey: 'openrouter/amazon/nova@c2',
		});
		expect(getQualityDecisions).toHaveBeenCalledTimes(2);
		expect(store.dismissalFor('openai/gpt@c1', 'openrouter/amazon/nova@c2')).toBeUndefined();
	});

	it('does not reject a dismissal when the write worked and the reload failed', async () => {
		dismissModel.mockResolvedValue(undefined);
		getQualityDecisions.mockResolvedValueOnce(decisions);
		getQualityDecisions.mockRejectedValue(new Error('offline'));
		const store = useAgentQualityDecisionsStore();
		await store.load('project-1', 'agent-1');

		await expect(
			store.dismiss('project-1', 'agent-1', 'cmp-1', 'openrouter/amazon/nova@c2'),
		).resolves.toBeUndefined();
	});

	it('rejects a dismissal when the write failed', async () => {
		dismissModel.mockRejectedValue(new Error('forbidden'));
		getQualityDecisions.mockResolvedValue(decisions);
		const store = useAgentQualityDecisionsStore();
		await store.load('project-1', 'agent-1');
		getQualityDecisions.mockClear();

		await expect(
			store.dismiss('project-1', 'agent-1', 'cmp-1', 'openrouter/amazon/nova@c2'),
		).rejects.toThrow('forbidden');
		expect(getQualityDecisions).not.toHaveBeenCalled();
	});

	it('does not reject an undo when the write worked and the reload failed', async () => {
		undoModelDismissal.mockResolvedValue(undefined);
		getQualityDecisions.mockResolvedValueOnce(decisions);
		getQualityDecisions.mockRejectedValue(new Error('offline'));
		const store = useAgentQualityDecisionsStore();
		await store.load('project-1', 'agent-1');

		await expect(
			store.undoDismissal('project-1', 'agent-1', 'openai/gpt@c1', 'openrouter/amazon/nova@c2'),
		).resolves.toBeUndefined();
	});

	describe('a write that ends after the user opened another agent', () => {
		const otherDecisions: QualityDecisions = {
			published: [{ ...published, modelKey: 'other/model@c3' }],
			dismissals: [],
		};

		// Opens agent 1, starts the write, opens agent 2, then ends the write.
		async function writeThenOpenOther(
			write: (store: ReturnType<typeof useAgentQualityDecisionsStore>) => Promise<void>,
			answerWrite: () => void,
		) {
			const store = useAgentQualityDecisionsStore();
			getQualityDecisions.mockResolvedValueOnce(decisions);
			await store.load('project-1', 'agent-1');
			const pending = write(store);
			getQualityDecisions.mockResolvedValue(otherDecisions);
			await store.load('project-1', 'agent-2');
			answerWrite();
			await pending;
			return store;
		}

		it('does not reload agent 1 after a dismissal, so agent 2 keeps its decisions', async () => {
			let answer: () => void = () => {};
			dismissModel.mockReturnValueOnce(
				new Promise<void>((resolve) => {
					answer = resolve;
				}),
			);

			const store = await writeThenOpenOther(
				async (s) => await s.dismiss('project-1', 'agent-1', 'cmp-1', 'openrouter/amazon/nova@c2'),
				() => answer(),
			);

			expect(getQualityDecisions).toHaveBeenCalledTimes(2);
			expect(getQualityDecisions).toHaveBeenLastCalledWith(
				{ baseUrl: '/rest' },
				'project-1',
				'agent-2',
			);
			expect(store.decisions).toEqual(otherDecisions);
		});

		it('does not reload agent 1 after an undo, so agent 2 keeps its decisions', async () => {
			let answer: () => void = () => {};
			undoModelDismissal.mockReturnValueOnce(
				new Promise<void>((resolve) => {
					answer = resolve;
				}),
			);

			const store = await writeThenOpenOther(
				async (s) =>
					await s.undoDismissal(
						'project-1',
						'agent-1',
						'openai/gpt@c1',
						'openrouter/amazon/nova@c2',
					),
				() => answer(),
			);

			expect(getQualityDecisions).toHaveBeenCalledTimes(2);
			expect(store.decisions).toEqual(otherDecisions);
		});
	});

	it('clears the decisions when it loads another agent', async () => {
		getQualityDecisions.mockResolvedValueOnce(decisions);
		const store = useAgentQualityDecisionsStore();
		await store.load('project-1', 'agent-1');

		let answer: (value: QualityDecisions) => void = () => {};
		getQualityDecisions.mockReturnValueOnce(
			new Promise<QualityDecisions>((resolve) => {
				answer = resolve;
			}),
		);
		const second = store.load('project-1', 'agent-2');

		expect(store.publishedFor('openrouter/amazon/nova@c2')).toBeUndefined();
		answer({ published: [], dismissals: [] });
		await second;
	});

	it('keeps the decisions when it reloads the same agent', async () => {
		getQualityDecisions.mockResolvedValueOnce(decisions);
		const store = useAgentQualityDecisionsStore();
		await store.load('project-1', 'agent-1');

		getQualityDecisions.mockReturnValueOnce(new Promise(() => {}));
		void store.load('project-1', 'agent-1');

		expect(store.publishedFor('openrouter/amazon/nova@c2')).toEqual(published);
	});
});
