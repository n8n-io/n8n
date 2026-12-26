import { createTestingPinia } from '@pinia/testing';
import type { ModelDismissal, PublishDecision } from '@n8n/api-types';
import userEvent from '@testing-library/user-event';
import { computed, ref } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { convertToDisplayDate } from '@/app/utils/formatters/dateFormatter';
import { useAgentQualityDecisionsStore } from '@/features/agents/agentQualityDecisions.store';

import AgentQualitySection from '@/features/agents/components/AgentQualitySection.vue';

const NOW_KEY = 'openai/gpt@c1';
const TRIED_KEY = 'openrouter/nova@c2';
const AT = '2026-12-17T10:00:00.000Z';
const DATE = convertToDisplayDate(AT).date;

const { showError, canUpdate } = vi.hoisted(() => ({
	showError: vi.fn(),
	canUpdate: { value: true },
}));

vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError }) }));
vi.mock('vue-router', () => ({
	useRoute: () => ({ query: {} }),
	useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock('@/features/agents/composables/useModelCatalog', () => ({
	useModelCatalog: () => ({ catalog: ref({}) }),
}));
vi.mock('@/features/agents/composables/useAgentPermissions', () => ({
	useAgentPermissions: () => ({ canUpdate: computed(() => canUpdate.value) }),
}));
vi.mock('@/features/agents/composables/useQualityModels', () => ({
	useQualityModels: () => ({
		exampleCount: ref(5),
		isChecking: computed(() => false),
		checkRun: computed(() => undefined),
		tried: ref([
			{
				modelKey: TRIED_KEY,
				model: 'openrouter/nova',
				comparisonId: 'cmp-1',
				status: 'completed',
				error: null,
				numbers: {
					goals: { reached: 5, total: 5 },
					costUsd: 0.01,
					timeMs: 1000,
				},
				baselineNumbers: null,
				tile: { phase: 'done', lines: [] },
				hasResult: true,
			},
		]),
		nowNumbers: ref({ goals: { reached: 4, total: 5 }, costUsd: 0.02, timeMs: 2000 }),
		tryModels: ref({}),
		credentialsByProvider: ref(null),
		selectCredential: vi.fn(),
		catalogLoading: ref(false),
		tryPicked: vi.fn(),
		retry: vi.fn(),
		remove: vi.fn(),
	}),
}));

const published = (modelKey: string, decision: PublishDecision['decision']): PublishDecision => ({
	modelKey,
	decision,
	userId: 'u1',
	userName: 'Rodrigo',
	at: AT,
	comparisonId: 'cmp-1',
});
const dismissal = (baselineKey: string): ModelDismissal => ({
	baselineKey,
	modelKey: TRIED_KEY,
	userId: 'u1',
	userName: 'Rodrigo',
	at: AT,
	comparisonId: 'cmp-1',
});

const renderSection = createComponentRenderer(AgentQualitySection, {
	props: {
		projectId: 'p1',
		agentId: 'a1',
		config: { name: 'Agent', instructions: '', model: 'openai/gpt', credential: 'c1' },
		activeVersionId: 'v1',
	},
});

function setup(decisions: { published: PublishDecision[]; dismissals: ModelDismissal[] }) {
	const pinia = createTestingPinia({ stubActions: true });
	const store = mockedStore(useAgentQualityDecisionsStore);
	// The lookups are actions, so the stub answers them from the given decisions.
	store.publishedFor.mockImplementation((key) =>
		decisions.published.find((d) => d.modelKey === key),
	);
	store.dismissalFor.mockImplementation((baseline, key) =>
		decisions.dismissals.find((d) => d.baselineKey === baseline && d.modelKey === key),
	);
	store.load.mockResolvedValue(undefined);
	store.dismiss.mockResolvedValue(undefined);
	return { pinia, store };
}

describe('AgentQualitySection decisions', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		canUpdate.value = true;
	});

	it('loads the decisions on mount and when the active version changes', async () => {
		const { pinia, store } = setup({ published: [], dismissals: [] });
		const { rerender } = renderSection({ pinia });

		expect(store.load).toHaveBeenCalledWith('p1', 'a1');
		await rerender({ activeVersionId: 'v2' });

		expect(store.load).toHaveBeenCalledTimes(2);
	});

	it('labels the Now row and an undone candidate row', () => {
		const { pinia } = setup({
			published: [published(NOW_KEY, 'published'), published(TRIED_KEY, 'undone')],
			dismissals: [],
		});
		const { getAllByTestId } = renderSection({ pinia });

		expect(getAllByTestId('agent-quality-decision').map((el) => el.textContent?.trim())).toEqual([
			`Published from Quality · Rodrigo · ${DATE}`,
			`Undone · Rodrigo · ${DATE}`,
		]);
	});

	it('does not show a published decision on a candidate row', () => {
		const { pinia } = setup({ published: [published(TRIED_KEY, 'published')], dismissals: [] });
		const { queryByTestId } = renderSection({ pinia });

		expect(queryByTestId('agent-quality-decision')).not.toBeInTheDocument();
	});

	it('does not show a dismissal made against another baseline', () => {
		const { pinia } = setup({ published: [], dismissals: [dismissal('other/model@c9')] });
		const { queryByTestId } = renderSection({ pinia });

		expect(queryByTestId('agent-quality-decision')).not.toBeInTheDocument();
		expect(queryByTestId('agent-quality-undo-dismissal')).not.toBeInTheDocument();
	});

	it('dismisses a candidate from its comparison with Keep current', async () => {
		const { pinia, store } = setup({ published: [], dismissals: [] });
		const { getByTestId } = renderSection({ pinia });

		await userEvent.setup().click(getByTestId('agent-quality-keep-current'));

		expect(store.dismiss).toHaveBeenCalledWith('p1', 'a1', 'cmp-1', TRIED_KEY);
	});

	it('shows neither Keep current nor Undo to a reader', () => {
		canUpdate.value = false;
		const { pinia } = setup({ published: [], dismissals: [dismissal(NOW_KEY)] });
		const { getByTestId, queryByTestId } = renderSection({ pinia });

		expect(getByTestId('agent-quality-decision')).toHaveTextContent('Dismissed');
		expect(queryByTestId('agent-quality-keep-current')).not.toBeInTheDocument();
		expect(queryByTestId('agent-quality-undo-dismissal')).not.toBeInTheDocument();
	});

	it('undoes a dismissal of the current baseline', async () => {
		const { pinia, store } = setup({ published: [], dismissals: [dismissal(NOW_KEY)] });
		const { getByTestId } = renderSection({ pinia });

		expect(getByTestId('agent-quality-decision')).toHaveTextContent(
			`Dismissed · Rodrigo · ${DATE}`,
		);
		await userEvent.setup().click(getByTestId('agent-quality-undo-dismissal'));

		expect(store.undoDismissal).toHaveBeenCalledWith('p1', 'a1', NOW_KEY, TRIED_KEY);
	});

	it('shows an error toast when the dismissal fails', async () => {
		const { pinia, store } = setup({ published: [], dismissals: [] });
		store.dismiss.mockRejectedValue(new Error('forbidden'));
		const { getByTestId } = renderSection({ pinia });

		await userEvent.setup().click(getByTestId('agent-quality-keep-current'));

		expect(showError).toHaveBeenCalledWith(expect.any(Error), 'Could not save the decision');
	});
});
