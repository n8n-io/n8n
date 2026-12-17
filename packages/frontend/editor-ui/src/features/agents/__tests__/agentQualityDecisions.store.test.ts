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

	it('dismisses a model and reloads', async () => {
		dismissModel.mockResolvedValue(undefined);
		getQualityDecisions.mockResolvedValue(decisions);
		const store = useAgentQualityDecisionsStore();

		await store.dismiss('project-1', 'agent-1', 'cmp-1', 'openrouter/amazon/nova@c2');

		expect(dismissModel).toHaveBeenCalledWith({ baseUrl: '/rest' }, 'project-1', 'agent-1', {
			comparisonId: 'cmp-1',
			modelKey: 'openrouter/amazon/nova@c2',
		});
		expect(getQualityDecisions).toHaveBeenCalledTimes(1);
		expect(store.dismissalFor('openai/gpt@c1', 'openrouter/amazon/nova@c2')).toEqual(dismissal);
	});

	it('undoes a dismissal and reloads', async () => {
		undoModelDismissal.mockResolvedValue(undefined);
		getQualityDecisions.mockResolvedValue({ published: [], dismissals: [] });
		const store = useAgentQualityDecisionsStore();

		await store.undoDismissal('project-1', 'agent-1', 'openai/gpt@c1', 'openrouter/amazon/nova@c2');

		expect(undoModelDismissal).toHaveBeenCalledWith({ baseUrl: '/rest' }, 'project-1', 'agent-1', {
			baselineKey: 'openai/gpt@c1',
			modelKey: 'openrouter/amazon/nova@c2',
		});
		expect(getQualityDecisions).toHaveBeenCalledTimes(1);
	});
});
