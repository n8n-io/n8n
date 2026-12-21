/* eslint-disable import-x/no-extraneous-dependencies -- test-only Vue mounting */
import type { ModelAggregate, ModelComparisonReport, ModelComparisonSummary } from '@n8n/api-types';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive, ref } from 'vue';

import AgentImproveSection from '@/features/agents/components/AgentImproveSection.vue';
import type { AgentJsonConfig } from '@/features/agents/types';
import { FIXTURE_NOW, FIXTURE_SUGGESTION } from '@/features/agents/utils/improveFixtures';

const state = vi.hoisted(() => ({
	list: vi.fn(),
	load: vi.fn(),
	routerPush: vi.fn(),
	showError: vi.fn(),
	openModalWithData: vi.fn(),
	query: {} as Record<string, string>,
}));

/** The data of the comparisons store. Reactive, so a test can change it while the tab shows. */
const live = reactive({
	summaries: [] as ModelComparisonSummary[],
	reports: {} as Record<string, ModelComparisonReport>,
});

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, string> }) =>
			options?.interpolate ? `${key} ${JSON.stringify(options.interpolate)}` : key,
	}),
}));
vi.mock('vue-router', () => ({
	useRoute: () => reactive({ query: state.query }),
	useRouter: () => ({ push: state.routerPush }),
}));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError: state.showError }) }));
vi.mock('@/app/stores/ui.store', () => ({
	useUIStore: () => ({ openModalWithData: state.openModalWithData }),
}));
vi.mock('@/features/agents/composables/useModelCatalog', () => ({
	useModelCatalog: () => ({ catalog: ref({}), ensureLoaded: vi.fn() }),
}));
vi.mock('@/features/agents/agentComparisons.store', () => ({
	useAgentComparisonsStore: () => ({
		summariesFor: (agentId: string) => (agentId === 'a-1' ? live.summaries : []),
		reportFor: (agentId: string, id: string) => (agentId === 'a-1' ? live.reports[id] : undefined),
		list: state.list,
		load: state.load,
	}),
}));
vi.mock('@/features/agents/components/AgentModelComparisonReport.vue', () => ({
	default: {
		name: 'AgentModelComparisonReport',
		props: ['comparisonId'],
		emits: ['back'],
		template:
			'<div data-test-id="comparison-report-stub">{{ comparisonId }}<button data-test-id="report-back" @click="$emit(\'back\')" /></div>',
	},
}));

const summary = (
	id: string,
	overrides: Partial<ModelComparisonSummary> = {},
): ModelComparisonSummary => ({
	id,
	status: 'completed',
	createdAt: '2026-12-04T10:00:00.000Z',
	baselineModelKey: 'openai/gpt-4o-mini@c1',
	modelKeys: ['openai/gpt-4o@c1'],
	repeats: 1,
	totalRuns: 4,
	finishedRuns: 4,
	...overrides,
});

const aggregate = (modelKey: string, overrides: Partial<ModelAggregate> = {}): ModelAggregate => ({
	modelKey,
	model: modelKey.split('@')[0],
	isBaseline: false,
	runs: 2,
	achieved: 2,
	notAchieved: 0,
	inconclusive: 0,
	failed: 0,
	achievedRate: 1,
	costRuns: 2,
	meanCostUsd: 0.02,
	meanLatencyMs: 2000,
	meanTotalTokens: null,
	meanDeviations: null,
	totalDeviations: 0,
	meanJudgeCostUsd: null,
	delta: null,
	...overrides,
});

const report = (id: string): ModelComparisonReport => ({
	id,
	agentId: 'a-1',
	status: 'completed',
	baselineModelKey: 'openai/gpt-4o-mini@c1',
	repeats: 1,
	totalRuns: 4,
	finishedRuns: 4,
	createdAt: '2026-12-04T10:00:00.000Z',
	startedAt: null,
	finishedAt: null,
	error: null,
	skipped: [],
	models: [
		aggregate('openai/gpt-4o-mini@c1', { isBaseline: true, meanCostUsd: 0.01 }),
		aggregate('openai/gpt-4o@c1'),
	],
	cases: [],
});

const config = {
	name: 'Agent',
	model: 'openai/gpt-5.4',
	credential: 'cred-openai',
	instructions: '',
} as unknown as AgentJsonConfig;

/** The mounted sections. They unmount after each test, so they do not react to the next test. */
const mounted: Array<{ unmount: () => void }> = [];

async function mountSection({
	summaries = [] as ModelComparisonSummary[],
	reports = {} as Record<string, ModelComparisonReport>,
	query = {} as Record<string, string>,
	embedded = false,
	canRun = true,
	canEdit = true,
} = {}) {
	live.summaries = summaries;
	live.reports = reports;
	state.query = query;
	const wrapper = mount(AgentImproveSection, {
		props: { projectId: 'p-1', agentId: 'a-1', config, canRun, canEdit, embedded },
	});
	mounted.push(wrapper);
	await flushPromises();
	return wrapper;
}

const testId = (id: string) => `[data-test-id="${id}"]`;

describe('AgentImproveSection', () => {
	beforeEach(() => {
		live.summaries = [];
		live.reports = {};
		state.list.mockReset().mockResolvedValue(undefined);
		state.load.mockReset().mockResolvedValue(undefined);
		state.routerPush.mockReset();
		state.showError.mockReset();
		state.openModalWithData.mockReset();
	});

	afterEach(() => {
		for (const wrapper of mounted.splice(0)) wrapper.unmount();
		vi.useRealTimers();
	});

	it('shows At launch, Now and the suggestion, joined by the dashed line', async () => {
		const wrapper = await mountSection();

		expect(state.list).toHaveBeenCalledWith('p-1', 'a-1');
		expect(wrapper.find(testId('agent-improve-model-launch')).exists()).toBe(true);
		expect(wrapper.get(testId('agent-improve-model-now')).text()).toContain(FIXTURE_NOW.name);
		const suggestion = wrapper.get(testId('agent-improve-suggestion'));
		expect(suggestion.text()).toContain(FIXTURE_SUGGESTION?.name);
		// The suggestion is selected first, so its second line is open.
		expect(suggestion.get(testId('agent-improve-model-detail')).attributes('data-open')).toBe(
			'true',
		);
		expect(wrapper.find(testId('agent-improve-note')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-tried')).exists()).toBe(false);
	});

	it('shows the note that all is good when there is no suggestion', async () => {
		const wrapper = await mountSection({ query: { quality: 'good' } });

		expect(wrapper.find(testId('agent-improve-suggestion')).exists()).toBe(false);
		const note = wrapper.get(testId('agent-improve-note'));
		expect(note.attributes('data-state')).toBe('none');
		expect(note.text()).toContain('agentImprove.note.none');
	});

	it('shows the note for too few gold cases, and disables Try another model', async () => {
		const wrapper = await mountSection({ query: { quality: 'few-examples' } });

		expect(wrapper.get(testId('agent-improve-note')).attributes('data-state')).toBe('few');
		expect(
			wrapper.get(testId('agent-improve-try-another')).attributes('aria-disabled') ??
				wrapper.get(testId('agent-improve-try-another')).attributes('disabled'),
		).toBeDefined();
	});

	it('uses the newest completed comparison for Now and Testing other models', async () => {
		const wrapper = await mountSection({
			summaries: [summary('cmp-1')],
			reports: { 'cmp-1': report('cmp-1') },
		});

		expect(wrapper.get(testId('agent-improve-model-now')).text()).toContain('gpt-4o-mini');
		// No fixture data next to real data: no suggestion, no At launch, and no all-good claim.
		expect(wrapper.find(testId('agent-improve-suggestion')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-model-launch')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-note')).exists()).toBe(false);
		const tried = wrapper.get(testId('agent-improve-tried'));
		const row = tried.get(testId('agent-improve-model-cmp-1:openai/gpt-4o@c1'));
		expect(row.text()).toContain('gpt-4o');
		// Twice the cost of now.
		expect(row.text()).toContain('agentImprove.delta.up {"percent":"100"}');
	});

	it('loads the report of the newest completed comparison when it is not loaded', async () => {
		await mountSection({ summaries: [summary('cmp-1')] });

		expect(state.load).toHaveBeenCalledWith('p-1', 'a-1', 'cmp-1');
	});

	it('shows the models of a comparison that runs as rows that cannot be selected', async () => {
		vi.useFakeTimers();
		const wrapper = await mountSection({
			summaries: [summary('cmp-2', { status: 'running', finishedRuns: 1 })],
		});

		const row = wrapper.get(testId('agent-improve-model-cmp-2:openai/gpt-4o@c1'));
		expect(row.get(testId('agent-improve-model-running')).text()).toContain(
			'agentComparison.report.progress',
		);
		expect(row.find(testId('agent-improve-model-radio')).exists()).toBe(false);

		// The list loads again while the comparison runs.
		state.list.mockClear();
		await vi.advanceTimersByTimeAsync(5000);
		expect(state.list).toHaveBeenCalledTimes(1);
	});

	it('applies the selected model to the draft, and puts the old model back on Undo', async () => {
		const wrapper = await mountSection({
			summaries: [summary('cmp-1')],
			reports: { 'cmp-1': report('cmp-1') },
		});
		const row = wrapper.get(testId('agent-improve-model-cmp-1:openai/gpt-4o@c1'));
		await row.get(testId('agent-improve-model-row')).trigger('click');
		await row.get(testId('agent-improve-apply')).trigger('click');

		expect(wrapper.emitted('update:config')?.[0][0]).toMatchObject({
			model: 'openai/gpt-4o',
			credential: 'c1',
		});
		expect(row.get(testId('agent-improve-model-summary')).text()).toBe(
			'agentImprove.models.applied',
		);

		await row.get(testId('agent-improve-undo')).trigger('click');
		expect(wrapper.emitted('update:config')?.[1][0]).toMatchObject({
			model: 'openai/gpt-5.4',
			credential: 'cred-openai',
		});
	});

	it('hides Apply to draft without edit access, and Try another model without run access', async () => {
		const wrapper = await mountSection({ canEdit: false, canRun: false });

		expect(wrapper.find(testId('agent-improve-apply')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-try-another')).exists()).toBe(false);
	});

	it('opens the comparison modal from Try another model', async () => {
		const wrapper = await mountSection();

		await wrapper.get(testId('agent-improve-try-another')).trigger('click');

		expect(state.openModalWithData).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ projectId: 'p-1', agentId: 'a-1' }),
			}),
		);
	});

	it('shows no fixture data after the first comparison starts, also when the list fails to load', async () => {
		const wrapper = await mountSection();
		expect(wrapper.find(testId('agent-improve-suggestion')).exists()).toBe(true);

		await wrapper.get(testId('agent-improve-try-another')).trigger('click');
		const { data } = state.openModalWithData.mock.calls[0][0] as {
			data: { onStarted: (id: string) => void };
		};
		let failList: (error: Error) => void = () => {};
		state.list.mockImplementationOnce(
			async () =>
				await new Promise<void>((_, reject) => {
					failList = reject;
				}),
		);
		data.onStarted('cmp-new');
		await flushPromises();

		// Pending until the list shows the new comparison. No actionable fixture suggestion.
		expect(wrapper.find(testId('agent-improve-pending')).exists()).toBe(true);
		expect(wrapper.find(testId('agent-improve-suggestion')).exists()).toBe(false);

		failList(new Error('offline'));
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-start-error')).exists()).toBe(true);
		expect(wrapper.find(testId('agent-improve-suggestion')).exists()).toBe(false);

		state.list.mockImplementationOnce(async () => {
			live.summaries = [summary('cmp-new', { status: 'running', finishedRuns: 0 })];
		});
		await wrapper.get(testId('agent-improve-start-retry')).trigger('click');
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-start-error')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-model-running')).exists()).toBe(true);
		expect(wrapper.find(testId('agent-improve-suggestion')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-model-launch')).exists()).toBe(false);
	});

	it('polls a bounded number of times for a started comparison, then shows an error with Retry', async () => {
		vi.useFakeTimers();
		const wrapper = await mountSection();
		await wrapper.get(testId('agent-improve-try-another')).trigger('click');
		const { data } = state.openModalWithData.mock.calls[0][0] as {
			data: { onStarted: (id: string) => void };
		};
		state.list.mockClear();

		// The list loads, but without the new comparison.
		data.onStarted('cmp-new');
		await flushPromises();
		expect(wrapper.find(testId('agent-improve-pending')).exists()).toBe(true);

		await vi.advanceTimersByTimeAsync(5000 * 10);
		await flushPromises();

		expect(state.list).toHaveBeenCalledTimes(6);
		expect(wrapper.find(testId('agent-improve-pending')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-start-error')).exists()).toBe(true);
		expect(wrapper.find(testId('agent-improve-suggestion')).exists()).toBe(false);

		state.list.mockImplementationOnce(async () => {
			live.summaries = [summary('cmp-new', { status: 'running', finishedRuns: 0 })];
		});
		await wrapper.get(testId('agent-improve-start-retry')).trigger('click');
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-start-error')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-model-running')).exists()).toBe(true);
	});

	it('loads the list again after A, B and back to A, and shows no fixture data when it fails', async () => {
		const wrapper = await mountSection({
			summaries: [summary('cmp-1')],
			reports: { 'cmp-1': report('cmp-1') },
		});
		expect(wrapper.get(testId('agent-improve-model-now')).text()).toContain('gpt-4o-mini');

		// B loads slowly. The store clears the list of A for it.
		state.list.mockImplementationOnce(async () => await new Promise<void>(() => {}));
		await wrapper.setProps({ agentId: 'a-2' });
		live.summaries = [];
		live.reports = {};

		// Back to A before B loads, and the list of A fails.
		state.list.mockRejectedValueOnce(new Error('offline'));
		await wrapper.setProps({ agentId: 'a-1' });
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-error')).exists()).toBe(true);
		expect(wrapper.find(testId('agent-improve-landing')).exists()).toBe(false);
		expect(wrapper.text()).not.toContain(FIXTURE_NOW.name);
	});

	it('opens the report of a model in the URL from View details', async () => {
		const wrapper = await mountSection({
			summaries: [summary('cmp-1')],
			reports: { 'cmp-1': report('cmp-1') },
			query: { section: 'improve' },
		});

		await wrapper
			.get(testId('agent-improve-model-cmp-1:openai/gpt-4o@c1'))
			.get(testId('agent-improve-model-details'))
			.trigger('click');

		expect(state.routerPush).toHaveBeenCalledWith({
			query: { section: 'improve', comparison: 'cmp-1' },
		});
	});

	it('shows the report from the URL', async () => {
		const wrapper = await mountSection({ query: { comparison: 'cmp-1' } });

		expect(wrapper.get(testId('comparison-report-stub')).text()).toBe('cmp-1');
	});

	it('keeps the open report in local state when embedded', async () => {
		const wrapper = await mountSection({
			summaries: [summary('cmp-1')],
			reports: { 'cmp-1': report('cmp-1') },
			query: { comparison: 'cmp-9' },
			embedded: true,
		});
		// An embedded builder does not read the report from the URL.
		expect(wrapper.find(testId('comparison-report-stub')).exists()).toBe(false);

		await wrapper
			.get(testId('agent-improve-model-cmp-1:openai/gpt-4o@c1'))
			.get(testId('agent-improve-model-details'))
			.trigger('click');
		expect(wrapper.get(testId('comparison-report-stub')).text()).toContain('cmp-1');

		await wrapper.get(testId('report-back')).trigger('click');
		expect(wrapper.find(testId('agent-improve-landing')).exists()).toBe(true);
		expect(state.routerPush).not.toHaveBeenCalled();
	});

	it('shows a loading state, not fixture data, while the report of a completed comparison loads', async () => {
		let resolveLoad = () => {};
		state.load.mockImplementation(
			async () =>
				await new Promise<void>((resolve) => {
					resolveLoad = resolve;
				}),
		);
		const wrapper = await mountSection({ summaries: [summary('cmp-1')] });

		expect(wrapper.find(testId('agent-improve-loading')).exists()).toBe(true);
		expect(wrapper.find(testId('agent-improve-landing')).exists()).toBe(false);
		expect(wrapper.text()).not.toContain(FIXTURE_NOW.name);

		live.reports['cmp-1'] = report('cmp-1');
		resolveLoad();
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-loading')).exists()).toBe(false);
		expect(wrapper.get(testId('agent-improve-model-now')).text()).toContain('gpt-4o-mini');
		expect(wrapper.find(testId('agent-improve-suggestion')).exists()).toBe(false);
	});

	it('shows an error with Retry when the report of a completed comparison fails to load', async () => {
		state.load.mockRejectedValueOnce(new Error('offline'));
		const wrapper = await mountSection({ summaries: [summary('cmp-1')] });

		expect(wrapper.find(testId('agent-improve-report-error')).exists()).toBe(true);
		expect(wrapper.find(testId('agent-improve-landing')).exists()).toBe(false);

		state.load.mockImplementationOnce(async () => {
			live.reports['cmp-1'] = report('cmp-1');
		});
		await wrapper.get(testId('agent-improve-report-retry')).trigger('click');
		await flushPromises();

		expect(state.load).toHaveBeenCalledTimes(2);
		expect(wrapper.find(testId('agent-improve-report-error')).exists()).toBe(false);
		expect(wrapper.get(testId('agent-improve-model-now')).text()).toContain('gpt-4o-mini');
	});

	it('keeps the rows of a comparison that fails, with access to its report', async () => {
		vi.useFakeTimers();
		const wrapper = await mountSection({
			summaries: [summary('cmp-2', { status: 'running', finishedRuns: 1 })],
		});
		expect(wrapper.find(testId('agent-improve-model-running')).exists()).toBe(true);

		// The last poll sees the comparison fail.
		state.list.mockImplementationOnce(async () => {
			live.summaries = [summary('cmp-2', { status: 'failed', finishedRuns: 2 })];
		});
		await vi.advanceTimersByTimeAsync(5000);
		await flushPromises();

		const row = wrapper.get(testId('agent-improve-model-cmp-2:openai/gpt-4o@c1'));
		expect(row.get(testId('agent-improve-model-ended')).text()).toBe(
			'agentComparison.status.failed',
		);
		await row.get(testId('agent-improve-model-radio')).trigger('change');
		expect(row.find(testId('agent-improve-apply')).exists()).toBe(false);
		await row.get(testId('agent-improve-model-details')).trigger('click');
		expect(state.routerPush).toHaveBeenCalledWith({ query: { comparison: 'cmp-2' } });
		// No fixture data next to the real comparison.
		expect(wrapper.find(testId('agent-improve-suggestion')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-note')).exists()).toBe(false);
	});

	it('forgets the report error of one agent when it switches to another', async () => {
		state.load.mockRejectedValueOnce(new Error('offline'));
		const wrapper = await mountSection({ summaries: [summary('cmp-1')] });
		expect(wrapper.find(testId('agent-improve-report-error')).exists()).toBe(true);

		// The other agent has no comparison, so it shows the fixture data.
		await wrapper.setProps({ agentId: 'a-2' });
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-report-error')).exists()).toBe(false);
		expect(wrapper.get(testId('agent-improve-model-now')).text()).toContain(FIXTURE_NOW.name);
		expect(state.list).toHaveBeenLastCalledWith('p-1', 'a-2');
	});

	it('shows an error with Retry after a failed first load, and keeps the toast', async () => {
		state.list.mockRejectedValueOnce(new Error('offline'));
		const wrapper = await mountSection();

		expect(state.showError).toHaveBeenCalledTimes(1);
		expect(wrapper.find(testId('agent-improve-error')).exists()).toBe(true);
		expect(wrapper.find(testId('agent-improve-landing')).exists()).toBe(false);

		await wrapper.get(testId('agent-improve-retry')).trigger('click');
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-error')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-landing')).exists()).toBe(true);
	});
});
