/* eslint-disable import-x/no-extraneous-dependencies -- test-only Vue mounting */
import type { ModelAggregate, ModelComparisonReport, ModelComparisonSummary } from '@n8n/api-types';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive, ref } from 'vue';

import AgentImproveSection from '@/features/agents/components/AgentImproveSection.vue';
import type { AgentJsonConfig } from '@/features/agents/types';
import AgentImproveLanding from '@/features/agents/components/improve/AgentImproveLanding.vue';
import { FIXTURE_NOW, FIXTURE_SUGGESTION } from '@/features/agents/utils/improveFixtures';
import { useAgentRunSidePane } from '@/features/agents/composables/useAgentRunSidePane';
import { DEMO_CANDIDATES } from '@/features/agents/utils/improveRunSamples';
import { N8nDropdownMenu } from '@n8n/design-system';

const state = vi.hoisted(() => ({
	list: vi.fn(),
	load: vi.fn(),
	routerPush: vi.fn(),
	routerReplace: vi.fn(),
	showError: vi.fn(),
	openModalWithData: vi.fn(),
}));

/** The route of the tab. Reactive, so a test can change the URL, as back and forward do. */
const route = reactive({ query: {} as Record<string, string> });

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
	useRoute: () => route,
	useRouter: () => ({ push: state.routerPush, replace: state.routerReplace }),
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
		props: ['comparisonId', 'embedded'],
		emits: ['back'],
		template:
			'<div data-test-id="comparison-report-stub" :data-embedded="String(embedded)">{{ comparisonId }}<button data-test-id="report-back" @click="$emit(\'back\')" /></div>',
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

let current: VueWrapper | undefined;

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
	route.query = { ...query };
	const wrapper = mount(AgentImproveSection, {
		props: {
			projectId: 'p-1',
			agentId: 'a-1',
			config,
			canRun,
			canEdit,
			embedded,
			// The builder merges each change into the draft, as the real parent does.
			'onUpdate:config': (change: Partial<AgentJsonConfig>) => {
				void wrapper.setProps({
					config: { ...(wrapper.props('config') as AgentJsonConfig), ...change },
				});
			},
		},
	});
	mounted.push(wrapper);
	current = wrapper;
	await flushPromises();
	return wrapper;
}

const testId = (id: string) => `[data-test-id="${id}"]`;

type Found = ReturnType<Awaited<ReturnType<typeof mountSection>>['get']>;

/** The menu of a row: the dropdown menu inside the element of the row. */
function menuComponent(row: Found) {
	const trigger = row.find(testId('agent-improve-model-menu-trigger'));
	if (!trigger.exists()) return undefined;
	return current
		?.findAllComponents(N8nDropdownMenu)
		.find((menu) =>
			menu
				.findAll(testId('agent-improve-model-menu-trigger'))
				.some((item) => item.element === trigger.element),
		);
}

/** The ids of the items in the menu of a row. A row without a menu has none. */
function menuOf(row: Found): string[] {
	const menu = menuComponent(row);
	if (!menu) return [];
	return (menu.props('items') as Array<{ id: string }>).map((item) => item.id);
}

/** Selects an item in the menu of a row, as a click on it does. */
async function choose(row: Found, id: 'open' | 'apply' | 'undo') {
	expect(menuOf(row)).toContain(id);
	menuComponent(row)?.vm.$emit('select', id);
	await flushPromises();
}

describe('AgentImproveSection', () => {
	beforeEach(() => {
		live.summaries = [];
		live.reports = {};
		state.list.mockReset().mockResolvedValue(undefined);
		state.load.mockReset().mockResolvedValue(undefined);
		state.routerPush.mockReset();
		state.routerReplace.mockReset();
		state.showError.mockReset();
		state.openModalWithData.mockReset();
	});

	afterEach(() => {
		for (const wrapper of mounted.splice(0)) wrapper.unmount();
		vi.useRealTimers();
	});

	it('shows Now and the suggestion in one table in the suggestion demo, and loads no comparisons', async () => {
		const wrapper = await mountSection({
			query: { improveDemo: 'suggestion' },
			// Real data in the store never shows in a demo.
			summaries: [summary('cmp-1')],
			reports: { 'cmp-1': report('cmp-1') },
		});

		expect(state.list).not.toHaveBeenCalled();
		expect(state.load).not.toHaveBeenCalled();
		// One table: no At launch row.
		expect(wrapper.find(testId('agent-improve-model-launch')).exists()).toBe(false);
		expect(wrapper.get(testId('agent-improve-model-now')).text()).toContain(FIXTURE_NOW.name);
		const suggestion = wrapper.get(testId('agent-improve-model-suggestion'));
		expect(suggestion.text()).toContain(FIXTURE_SUGGESTION?.name);
		// The suggestion also shows as the banner above the table.
		expect(wrapper.get(testId('agent-improve-suggestion')).text()).toContain(
			FIXTURE_SUGGESTION?.name,
		);
		expect(suggestion.get(testId('agent-improve-model-tag')).text()).toContain(
			'agentImprove.role.suggested',
		);
		expect(wrapper.find(testId('agent-improve-note')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-try-another')).exists()).toBe(true);
		// The cards of the examples are on the page of the model, not in the table.
		expect(wrapper.find(testId('agent-improve-model-examples')).exists()).toBe(false);
		expect(wrapper.text()).not.toContain('gpt-4o-mini');
	});

	it('opens the page of the suggestion in the demo, and a test in the test pane', async () => {
		const wrapper = await mountSection({ query: { improveDemo: 'suggestion' } });

		wrapper.findComponent(AgentImproveLanding).vm.$emit('open', 'suggestion');
		await flushPromises();

		const page = wrapper.get(testId('agent-improve-model-page'));
		expect(page.text()).toContain(FIXTURE_SUGGESTION?.name);
		const cards = page.findAll('[data-test-id^="agent-improve-example-"]');
		expect(cards.length).toBeGreaterThan(0);

		await cards[0].trigger('click');
		expect(useAgentRunSidePane().openRun.value?.demoTile?.id).toBe(
			cards[0].attributes('data-test-id')?.replace('agent-improve-example-', ''),
		);
		// The test pane shows the test as one conversation of the model of the page.
		expect(useAgentRunSidePane().openRun.value?.demoTile?.conversation).toMatchObject({
			model: FIXTURE_SUGGESTION?.name,
		});

		await wrapper.get(testId('agent-improve-model-page-back')).trigger('click');
		expect(wrapper.find(testId('agent-improve-model-page')).exists()).toBe(false);
		expect(useAgentRunSidePane().openRun.value).toBeNull();
	});

	it('shows the note that all is good in the good demo', async () => {
		const wrapper = await mountSection({ query: { improveDemo: 'good' } });

		expect(wrapper.find(testId('agent-improve-model-suggestion')).exists()).toBe(false);
		const note = wrapper.get(testId('agent-improve-note'));
		expect(note.attributes('data-state')).toBe('none');
		expect(note.text()).toContain('agentImprove.note.none');
	});

	it('shows the note for too few gold cases in its demo, and disables Try another model', async () => {
		const wrapper = await mountSection({ query: { improveDemo: 'few-examples' } });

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
		expect(wrapper.find(testId('agent-improve-model-suggestion')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-model-launch')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-note')).exists()).toBe(false);
		const tried = wrapper.get(testId('agent-improve-model-table'));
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
		expect(menuOf(row)).toEqual([]);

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
		await choose(row, 'apply');

		expect(wrapper.emitted('update:config')?.[0][0]).toMatchObject({
			model: 'openai/gpt-4o',
			credential: 'c1',
		});
		expect(row.get(testId('agent-improve-model-summary')).text()).toBe(
			'agentImprove.models.appliedShort',
		);

		await choose(row, 'undo');
		expect(wrapper.emitted('update:config')?.[1][0]).toMatchObject({
			model: 'openai/gpt-5.4',
			credential: 'cred-openai',
		});
	});

	it('hides Apply to draft without edit access, and Try another model without run access', async () => {
		const wrapper = await mountSection({
			summaries: [summary('cmp-1')],
			reports: { 'cmp-1': report('cmp-1') },
			canEdit: false,
			canRun: false,
		});
		const row = wrapper.get(testId('agent-improve-model-cmp-1:openai/gpt-4o@c1'));
		expect(menuOf(row)).not.toContain('apply');
		expect(wrapper.find(testId('agent-improve-apply')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-try-another')).exists()).toBe(false);
	});

	it('shows an empty state with Try another model, and no fixture data, without comparisons', async () => {
		const wrapper = await mountSection();

		expect(wrapper.find(testId('agent-improve-empty')).exists()).toBe(true);
		expect(wrapper.find(testId('agent-improve-landing')).exists()).toBe(false);
		expect(wrapper.text()).not.toContain(FIXTURE_NOW.name);
		expect(wrapper.text()).not.toContain(FIXTURE_SUGGESTION?.name ?? 'none');
		expect(wrapper.find(testId('agent-improve-try-another')).exists()).toBe(true);
	});

	it('shows a loading state, not fixture data, while the list loads', async () => {
		state.list.mockImplementation(async () => await new Promise<void>(() => {}));
		const wrapper = await mountSection();

		expect(wrapper.find(testId('agent-improve-list-loading')).exists()).toBe(true);
		expect(wrapper.find(testId('agent-improve-landing')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-empty')).exists()).toBe(false);
	});

	it('ignores the quality param of earlier builds', async () => {
		const wrapper = await mountSection({ query: { quality: 'few-examples' } });

		expect(wrapper.find(testId('agent-improve-empty')).exists()).toBe(true);
		expect(wrapper.find(testId('agent-improve-note')).exists()).toBe(false);
	});

	it('follows the demo in the URL on back and forward, and forgets what the demo applied', async () => {
		const wrapper = await mountSection({
			query: { improveDemo: 'suggestion' },
			summaries: [summary('cmp-1')],
			reports: { 'cmp-1': report('cmp-1') },
		});
		await wrapper.get(testId('agent-improve-apply')).trigger('click');
		expect(wrapper.text()).toContain('agentImprove.models.applied');

		// Back to the real URL.
		delete route.query.improveDemo;
		await flushPromises();

		expect(state.list).toHaveBeenCalledWith('p-1', 'a-1');
		expect(wrapper.find(testId('agent-improve-model-suggestion')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-model-launch')).exists()).toBe(false);
		expect(wrapper.text()).not.toContain('agentImprove.models.applied');
		expect(wrapper.get(testId('agent-improve-model-now')).text()).toContain('gpt-4o-mini');

		// Forward to the demo again: it starts fresh.
		route.query.improveDemo = 'suggestion';
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-model-suggestion')).exists()).toBe(true);
		expect(wrapper.text()).not.toContain('agentImprove.models.applied');
		expect(wrapper.text()).not.toContain('gpt-4o-mini');
	});

	it('keeps a started comparison when the demo comes back and goes again', async () => {
		vi.useFakeTimers();
		const wrapper = await mountSection({
			summaries: [summary('cmp-1')],
			reports: { 'cmp-1': report('cmp-1') },
		});
		await wrapper.get(testId('agent-improve-try-another')).trigger('click');
		const { data } = state.openModalWithData.mock.calls[0][0] as {
			data: { onStarted: (id: string) => void };
		};
		data.onStarted('cmp-new');
		await flushPromises();
		expect(wrapper.find(testId('agent-improve-model-cmp-new:pending')).exists()).toBe(true);

		route.query.improveDemo = 'good';
		await flushPromises();
		expect(wrapper.find(testId('agent-improve-model-cmp-new:pending')).exists()).toBe(false);
		state.list.mockClear();
		await vi.advanceTimersByTimeAsync(5000 * 3);
		// A demo loads nothing.
		expect(state.list).not.toHaveBeenCalled();

		delete route.query.improveDemo;
		await flushPromises();
		expect(wrapper.find(testId('agent-improve-model-cmp-new:pending')).exists()).toBe(true);
	});

	it('shows the intro of the demo only in a demo', async () => {
		const real = await mountSection({
			summaries: [summary('cmp-1')],
			reports: { 'cmp-1': report('cmp-1') },
		});
		expect(real.get(testId('agent-improve-intro')).text()).toBe('agentImprove.introManual');

		const demo = await mountSection({ query: { improveDemo: 'good' } });
		expect(demo.get(testId('agent-improve-intro')).text()).toBe('agentImprove.intro');
	});

	it('does not poll after the page closed when a late Retry works', async () => {
		vi.useFakeTimers();
		state.list.mockRejectedValueOnce(new Error('offline'));
		const wrapper = await mountSection();
		expect(wrapper.find(testId('agent-improve-error')).exists()).toBe(true);

		let finishList: () => void = () => {};
		state.list.mockImplementationOnce(
			async () =>
				await new Promise<void>((resolve) => {
					finishList = () => {
						live.summaries = [summary('cmp-2', { status: 'running', finishedRuns: 1 })];
						resolve();
					};
				}),
		);
		await wrapper.get(testId('agent-improve-retry')).trigger('click');
		wrapper.unmount();
		finishList();
		await flushPromises();
		state.list.mockClear();
		await vi.advanceTimersByTimeAsync(5000 * 3);

		expect(state.list).not.toHaveBeenCalled();
		expect(state.showError).toHaveBeenCalledTimes(1);
	});

	it('does not change the pending state of a new agent when a late Retry fails', async () => {
		vi.useFakeTimers();
		const wrapper = await mountSection();
		await wrapper.get(testId('agent-improve-try-another')).trigger('click');
		const { data } = state.openModalWithData.mock.calls[0][0] as {
			data: { onStarted: (id: string) => void };
		};
		data.onStarted('cmp-a1');
		await vi.advanceTimersByTimeAsync(5000 * 10);
		expect(wrapper.find(testId('agent-improve-start-error')).exists()).toBe(true);

		let failList: (error: Error) => void = () => {};
		state.list.mockImplementationOnce(
			async () =>
				await new Promise<void>((_, reject) => {
					failList = reject;
				}),
		);
		await wrapper.get(testId('agent-improve-start-retry')).trigger('click');

		// The user goes to another agent and starts a comparison there.
		await wrapper.setProps({ agentId: 'a-2' });
		await flushPromises();
		await wrapper.get(testId('agent-improve-try-another')).trigger('click');
		const second = state.openModalWithData.mock.calls[1][0] as {
			data: { onStarted: (id: string) => void };
		};
		second.data.onStarted('cmp-a2');
		await flushPromises();
		expect(wrapper.find(testId('agent-improve-pending')).exists()).toBe(true);

		failList(new Error('offline'));
		await flushPromises();

		// The new agent stays pending.
		expect(wrapper.find(testId('agent-improve-pending')).exists()).toBe(true);
		expect(wrapper.find(testId('agent-improve-start-error')).exists()).toBe(false);
	});

	it('adds a model in the demo as a row that plays its example cards, and opens no dialog', async () => {
		vi.useFakeTimers();
		const wrapper = await mountSection({ query: { improveDemo: 'suggestion' } });
		const candidate = DEMO_CANDIDATES[0];

		wrapper.findComponent(AgentImproveLanding).vm.$emit('tryModel', candidate.modelKey);
		await flushPromises();

		expect(state.openModalWithData).not.toHaveBeenCalled();
		const row = () => wrapper.get(testId(`agent-improve-model-demo:${candidate.modelKey}`));
		expect(row().find(testId('agent-improve-model-running')).exists()).toBe(true);

		// The clock of a card ticks while it runs, so run a fixed time, not every timer.
		await vi.advanceTimersByTimeAsync(120_000);
		await flushPromises();

		expect(row().find(testId('agent-improve-model-running')).exists()).toBe(false);
		expect(row().text()).toContain(candidate.name);
		// A demo row never loads real data.
		expect(state.list).not.toHaveBeenCalled();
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

	it('does nothing when the comparison starts after the user went to another agent', async () => {
		const wrapper = await mountSection();
		await wrapper.get(testId('agent-improve-try-another')).trigger('click');
		const { data } = state.openModalWithData.mock.calls[0][0] as {
			data: { onStarted: (id: string) => void };
		};

		await wrapper.setProps({ agentId: 'a-2' });
		await flushPromises();
		state.list.mockClear();

		data.onStarted('cmp-of-a-1');
		await flushPromises();

		expect(state.list).not.toHaveBeenCalled();
		expect(wrapper.find(testId('agent-improve-pending')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-empty')).exists()).toBe(true);
	});

	it('does nothing when the comparison starts after the page closed', async () => {
		vi.useFakeTimers();
		const wrapper = await mountSection();
		await wrapper.get(testId('agent-improve-try-another')).trigger('click');
		const { data } = state.openModalWithData.mock.calls[0][0] as {
			data: { onStarted: (id: string) => void };
		};
		wrapper.unmount();
		state.list.mockClear();

		data.onStarted('cmp-new');
		await vi.advanceTimersByTimeAsync(5000 * 3);

		expect(state.list).not.toHaveBeenCalled();
	});

	it('shows a pending row for a started comparison until the list shows it', async () => {
		vi.useFakeTimers();
		const wrapper = await mountSection({
			summaries: [summary('cmp-1')],
			reports: { 'cmp-1': report('cmp-1') },
		});
		await wrapper.get(testId('agent-improve-try-another')).trigger('click');
		const { data } = state.openModalWithData.mock.calls[0][0] as {
			data: { onStarted: (id: string) => void };
		};

		data.onStarted('cmp-new');
		await flushPromises();

		const pending = wrapper.get(testId('agent-improve-model-cmp-new:pending'));
		expect(pending.text()).toContain('agentImprove.models.pending');
		expect(menuOf(pending)).toEqual([]);
		// The real rows stay next to it.
		expect(wrapper.find(testId('agent-improve-model-cmp-1:openai/gpt-4o@c1')).exists()).toBe(true);

		// The next poll shows the comparison: its rows replace the pending row.
		state.list.mockImplementationOnce(async () => {
			live.summaries = [
				summary('cmp-new', { status: 'running', finishedRuns: 0, modelKeys: ['openai/o3@c1'] }),
				summary('cmp-1'),
			];
		});
		await vi.advanceTimersByTimeAsync(5000);
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-model-cmp-new:pending')).exists()).toBe(false);
		expect(
			wrapper
				.get(testId('agent-improve-model-cmp-new:openai/o3@c1'))
				.find(testId('agent-improve-model-running'))
				.exists(),
		).toBe(true);
	});

	it('counts failed list loads toward the limit for a started comparison, then shows an error with Retry', async () => {
		vi.useFakeTimers();
		const wrapper = await mountSection();
		await wrapper.get(testId('agent-improve-try-another')).trigger('click');
		const { data } = state.openModalWithData.mock.calls[0][0] as {
			data: { onStarted: (id: string) => void };
		};
		state.list.mockClear();
		state.list.mockRejectedValue(new Error('offline'));

		data.onStarted('cmp-new');
		await flushPromises();
		expect(wrapper.find(testId('agent-improve-pending')).exists()).toBe(true);
		expect(wrapper.find(testId('agent-improve-start-error')).exists()).toBe(false);

		await vi.advanceTimersByTimeAsync(5000 * 10);
		await flushPromises();

		// Every rejected load counts. Polling stops at the limit.
		expect(state.list).toHaveBeenCalledTimes(6);
		expect(wrapper.find(testId('agent-improve-start-error')).exists()).toBe(true);
		// A list that loaded before keeps its own error toast away.
		expect(state.showError).not.toHaveBeenCalled();

		state.list.mockReset().mockImplementation(async () => {
			live.summaries = [summary('cmp-new', { status: 'running', finishedRuns: 0 })];
		});
		await wrapper.get(testId('agent-improve-start-retry')).trigger('click');
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-start-error')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-model-running')).exists()).toBe(true);
		expect(wrapper.find(testId('agent-improve-model-suggestion')).exists()).toBe(false);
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

		state.list.mockImplementationOnce(async () => {
			live.summaries = [summary('cmp-new', { status: 'running', finishedRuns: 0 })];
		});
		await wrapper.get(testId('agent-improve-start-retry')).trigger('click');
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-start-error')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-model-running')).exists()).toBe(true);
	});

	it('loads the list again after A, B and back to A, and shows the error when it fails', async () => {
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
			.get(testId('agent-improve-model-open'))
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
			.get(testId('agent-improve-model-open'))
			.trigger('click');
		expect(wrapper.get(testId('comparison-report-stub')).text()).toContain('cmp-1');
		// The report of an embedded builder does not open replays, which would change the host route.
		expect(wrapper.get(testId('comparison-report-stub')).attributes('data-embedded')).toBe('true');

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
		expect(wrapper.find(testId('agent-improve-model-suggestion')).exists()).toBe(false);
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
		expect(menuOf(row)).not.toContain('apply');
		await row.get(testId('agent-improve-model-open')).trigger('click');
		expect(state.routerPush).toHaveBeenCalledWith({ query: { comparison: 'cmp-2' } });
		// No fixture data next to the real comparison.
		expect(wrapper.find(testId('agent-improve-model-suggestion')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-note')).exists()).toBe(false);
	});

	it('forgets the report error of one agent when it switches to another', async () => {
		state.load.mockRejectedValueOnce(new Error('offline'));
		const wrapper = await mountSection({ summaries: [summary('cmp-1')] });
		expect(wrapper.find(testId('agent-improve-report-error')).exists()).toBe(true);

		// The other agent has no comparison, so it shows the empty state, not fixture data.
		await wrapper.setProps({ agentId: 'a-2' });
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-report-error')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-empty')).exists()).toBe(true);
		expect(wrapper.text()).not.toContain(FIXTURE_NOW.name);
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
		expect(wrapper.find(testId('agent-improve-empty')).exists()).toBe(true);
	});

	it('applies the suggestion of the demo on this page only, and undoes it', async () => {
		const wrapper = await mountSection({ query: { improveDemo: 'suggestion' } });
		const suggestion = wrapper.get(testId('agent-improve-model-suggestion'));

		await wrapper.get(testId('agent-improve-apply')).trigger('click');
		expect(suggestion.get(testId('agent-improve-model-summary')).text()).toBe(
			'agentImprove.models.appliedShort',
		);

		// The banner offers Undo, and so does the menu of the row.
		expect(menuOf(suggestion)).toContain('undo');
		await choose(wrapper, 'undo');
		expect(wrapper.find(testId('agent-improve-apply')).exists()).toBe(true);
		// The fixture model never goes to the draft.
		expect(wrapper.emitted('update:config')).toBeUndefined();
	});

	it('hides Apply to draft in the demo without edit access', async () => {
		const wrapper = await mountSection({ query: { improveDemo: 'suggestion' }, canEdit: false });

		expect(wrapper.find(testId('agent-improve-apply')).exists()).toBe(false);
	});

	it('shows the start error again when Retry fails, and keeps it until a Retry works', async () => {
		vi.useFakeTimers();
		const wrapper = await mountSection();
		await wrapper.get(testId('agent-improve-try-another')).trigger('click');
		const { data } = state.openModalWithData.mock.calls[0][0] as {
			data: { onStarted: (id: string) => void };
		};
		data.onStarted('cmp-new');
		await vi.advanceTimersByTimeAsync(5000 * 10);
		expect(wrapper.find(testId('agent-improve-start-error')).exists()).toBe(true);

		state.list.mockRejectedValueOnce(new Error('offline'));
		await wrapper.get(testId('agent-improve-start-retry')).trigger('click');
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-start-error')).exists()).toBe(true);
		expect(wrapper.find(testId('agent-improve-pending')).exists()).toBe(false);
		// Nothing polls behind the error.
		state.list.mockClear();
		await vi.advanceTimersByTimeAsync(5000 * 3);
		expect(state.list).not.toHaveBeenCalled();

		state.list.mockImplementationOnce(async () => {
			live.summaries = [summary('cmp-new', { status: 'running', finishedRuns: 0 })];
		});
		await wrapper.get(testId('agent-improve-start-retry')).trigger('click');
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-start-error')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-model-running')).exists()).toBe(true);
	});

	it('loads a report that is still running for a completed comparison again, a bounded number of times, then shows an error with Retry', async () => {
		vi.useFakeTimers();
		state.load.mockImplementation(async () => {
			live.reports['cmp-1'] = { ...report('cmp-1'), status: 'running' };
		});
		const wrapper = await mountSection({ summaries: [summary('cmp-1')] });
		expect(wrapper.find(testId('agent-improve-loading')).exists()).toBe(true);

		await vi.advanceTimersByTimeAsync(3000 * 10);
		await flushPromises();

		expect(state.load).toHaveBeenCalledTimes(5);
		expect(wrapper.find(testId('agent-improve-loading')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-report-error')).exists()).toBe(true);

		state.load.mockImplementation(async () => {
			live.reports['cmp-1'] = report('cmp-1');
		});
		await wrapper.get(testId('agent-improve-report-retry')).trigger('click');
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-report-error')).exists()).toBe(false);
		expect(wrapper.get(testId('agent-improve-model-now')).text()).toContain('gpt-4o-mini');
	});

	it('keeps the report attempts and a Retry while the list polls for another run', async () => {
		vi.useFakeTimers();
		state.load.mockImplementation(async () => {
			live.reports['cmp-1'] = { ...report('cmp-1'), status: 'running' };
		});
		// Every poll replaces the summary objects, as the store does.
		state.list.mockImplementation(async () => {
			live.summaries = [
				summary('cmp-2', { status: 'running', finishedRuns: 1, modelKeys: ['openai/o3@c1'] }),
				summary('cmp-1'),
			];
		});
		const wrapper = await mountSection({
			summaries: [
				summary('cmp-2', { status: 'running', finishedRuns: 1, modelKeys: ['openai/o3@c1'] }),
				summary('cmp-1'),
			],
		});

		await vi.advanceTimersByTimeAsync(3000 * 10);
		await flushPromises();

		// Five attempts in total, also with a poll every 5 s.
		expect(state.load).toHaveBeenCalledTimes(5);
		expect(wrapper.find(testId('agent-improve-report-error')).exists()).toBe(true);

		state.load.mockClear();
		await wrapper.get(testId('agent-improve-report-retry')).trigger('click');
		await vi.advanceTimersByTimeAsync(3000 * 10);
		await flushPromises();

		expect(state.load).toHaveBeenCalledTimes(5);
		expect(wrapper.find(testId('agent-improve-report-error')).exists()).toBe(true);
	});

	it('ends a waiting Retry of the report when the agent changes', async () => {
		vi.useFakeTimers();
		state.load.mockImplementation(async () => {
			live.reports['cmp-1'] = { ...report('cmp-1'), status: 'running' };
		});
		const wrapper = await mountSection({ summaries: [summary('cmp-1')] });
		await vi.advanceTimersByTimeAsync(3000 * 10);
		expect(wrapper.find(testId('agent-improve-report-error')).exists()).toBe(true);

		await wrapper.get(testId('agent-improve-report-retry')).trigger('click');
		await flushPromises();
		state.load.mockClear();
		await wrapper.setProps({ agentId: 'a-2' });
		await vi.advanceTimersByTimeAsync(3000 * 10);

		expect(state.load).not.toHaveBeenCalled();
		expect(wrapper.find(testId('agent-improve-empty')).exists()).toBe(true);
	});

	it('stops polling on a permanent list error after a list loaded, and shows an error with Retry', async () => {
		vi.useFakeTimers();
		const wrapper = await mountSection({
			summaries: [summary('cmp-2', { status: 'running', finishedRuns: 1 })],
		});
		expect(wrapper.find(testId('agent-improve-landing')).exists()).toBe(true);

		state.list.mockRejectedValue(Object.assign(new Error('not found'), { httpStatusCode: 404 }));
		await vi.advanceTimersByTimeAsync(5000);
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-error')).exists()).toBe(true);
		expect(state.showError).toHaveBeenCalledTimes(1);
		state.list.mockClear();
		await vi.advanceTimersByTimeAsync(5000 * 5);
		expect(state.list).not.toHaveBeenCalled();

		state.list.mockReset().mockResolvedValue(undefined);
		await wrapper.get(testId('agent-improve-retry')).trigger('click');
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-error')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-landing')).exists()).toBe(true);
	});

	it('keeps the list and polls on a passing list error after a list loaded', async () => {
		vi.useFakeTimers();
		const wrapper = await mountSection({
			summaries: [summary('cmp-2', { status: 'running', finishedRuns: 1 })],
		});

		state.list.mockRejectedValueOnce(Object.assign(new Error('busy'), { httpStatusCode: 503 }));
		await vi.advanceTimersByTimeAsync(5000);
		state.list.mockClear();
		await vi.advanceTimersByTimeAsync(5000);

		expect(wrapper.find(testId('agent-improve-error')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-landing')).exists()).toBe(true);
		expect(state.showError).not.toHaveBeenCalled();
		expect(state.list).toHaveBeenCalledTimes(1);
	});

	it('labels the baseline Now only while the agent runs its model, else with its date', async () => {
		const wrapper = await mountSection({
			summaries: [summary('cmp-1')],
			reports: { 'cmp-1': report('cmp-1') },
		});
		// The agent runs openai/gpt-5.4. The baseline of the comparison is gpt-4o-mini.
		const label = () =>
			wrapper.get(testId('agent-improve-model-now')).get(testId('agent-improve-model-tag')).text();
		expect(label()).toContain('agentImprove.baselineOn');
		expect(label()).not.toBe('agentImprove.role.current');

		await wrapper.setProps({
			config: { ...config, model: 'openai/gpt-4o-mini' } as AgentJsonConfig,
		});
		expect(label()).toBe('agentImprove.role.current');
	});

	it('keeps the applied model and its Undo when a newer comparison replaces the rows', async () => {
		vi.useFakeTimers();
		const wrapper = await mountSection({
			summaries: [
				summary('cmp-2', { status: 'running', finishedRuns: 1, modelKeys: ['openai/o3@c1'] }),
				summary('cmp-1'),
			],
			reports: { 'cmp-1': report('cmp-1') },
		});
		const appliedRow = () => wrapper.find(testId('agent-improve-model-cmp-1:openai/gpt-4o@c1'));
		await choose(appliedRow(), 'apply');
		expect(wrapper.emitted('update:config')).toHaveLength(1);

		// cmp-2 completes without gpt-4o: the newest rows no longer have the applied model.
		state.list.mockImplementationOnce(async () => {
			live.summaries = [summary('cmp-2', { modelKeys: ['openai/o3@c1'] }), summary('cmp-1')];
			live.reports = {
				...live.reports,
				'cmp-2': {
					...report('cmp-2'),
					models: [
						aggregate('openai/gpt-4o-mini@c1', { isBaseline: true, meanCostUsd: 0.01 }),
						aggregate('openai/o3@c1'),
					],
				},
			};
		});
		await vi.advanceTimersByTimeAsync(5000);
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-model-cmp-2:openai/o3@c1')).exists()).toBe(true);
		const row = appliedRow();
		expect(row.exists()).toBe(true);
		expect(row.get(testId('agent-improve-model-summary')).text()).toBe(
			'agentImprove.models.appliedShort',
		);
		// Its changes were measured against another baseline, so it shows none.
		expect(row.text()).not.toContain('agentImprove.delta');

		await choose(row, 'undo');
		expect(wrapper.emitted('update:config')?.[1][0]).toMatchObject({ model: 'openai/gpt-5.4' });
		expect(appliedRow().exists()).toBe(false);
	});

	it('moves the applied state to the newer row of the same model', async () => {
		vi.useFakeTimers();
		const wrapper = await mountSection({
			summaries: [
				summary('cmp-2', { status: 'running', finishedRuns: 1, modelKeys: ['openai/o3@c1'] }),
				summary('cmp-1'),
			],
			reports: { 'cmp-1': report('cmp-1') },
		});
		const oldRow = wrapper.get(testId('agent-improve-model-cmp-1:openai/gpt-4o@c1'));
		await choose(oldRow, 'apply');

		state.list.mockImplementationOnce(async () => {
			live.summaries = [summary('cmp-2'), summary('cmp-1')];
			live.reports = { ...live.reports, 'cmp-2': report('cmp-2') };
		});
		await vi.advanceTimersByTimeAsync(5000);
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-model-cmp-1:openai/gpt-4o@c1')).exists()).toBe(false);
		const row = wrapper.get(testId('agent-improve-model-cmp-2:openai/gpt-4o@c1'));
		expect(row.get(testId('agent-improve-model-summary')).text()).toBe(
			'agentImprove.models.appliedShort',
		);
		expect(menuOf(row)).toContain('undo');
	});

	it('undoes only the fields that Apply changed, and keeps a later draft edit', async () => {
		const wrapper = await mountSection({
			summaries: [summary('cmp-1')],
			reports: { 'cmp-1': report('cmp-1') },
		});
		const row = () => wrapper.get(testId('agent-improve-model-cmp-1:openai/gpt-4o@c1'));
		await choose(row(), 'apply');
		await flushPromises();

		// The user edits the instructions and the provider tools of the draft after Apply.
		const edited = {
			...(wrapper.props('config') as AgentJsonConfig),
			instructions: 'Edited after Apply',
			providerTools: { 'openai.web_search': {} },
		} as unknown as AgentJsonConfig;
		await wrapper.setProps({ config: edited });

		await choose(row(), 'undo');
		const undo = wrapper.emitted('update:config')?.[1][0] as Partial<AgentJsonConfig>;
		expect(undo).toEqual({ model: 'openai/gpt-5.4', credential: 'cred-openai' });
		expect(undo).not.toHaveProperty('instructions');
		expect(undo).not.toHaveProperty('providerTools');
	});

	it('hides Undo when the user changed the applied model since', async () => {
		const wrapper = await mountSection({
			summaries: [summary('cmp-1')],
			reports: { 'cmp-1': report('cmp-1') },
		});
		const row = () => wrapper.get(testId('agent-improve-model-cmp-1:openai/gpt-4o@c1'));
		await choose(row(), 'apply');
		await flushPromises();
		expect(menuOf(row())).toContain('undo');

		await wrapper.setProps({
			config: { ...(wrapper.props('config') as AgentJsonConfig), model: 'openai/o3' },
		});

		expect(menuOf(row())).not.toContain('undo');
		expect(row().text()).not.toContain('agentImprove.models.applied');
		expect(wrapper.emitted('update:config')).toHaveLength(1);
	});

	it('keeps an older run that fails after a newer one completed', async () => {
		vi.useFakeTimers();
		const older = summary('cmp-old', {
			status: 'running',
			finishedRuns: 1,
			createdAt: '2026-12-04T09:00:00.000Z',
			modelKeys: ['openai/o3@c1'],
		});
		const newer = summary('cmp-new', { status: 'running', finishedRuns: 1 });
		const wrapper = await mountSection({ summaries: [newer, older] });
		expect(wrapper.find(testId('agent-improve-model-cmp-old:openai/o3@c1')).exists()).toBe(true);

		// The newer run completes first, then the older one fails on its final poll.
		state.list.mockImplementationOnce(async () => {
			live.summaries = [summary('cmp-new'), older];
			live.reports = { 'cmp-new': report('cmp-new') };
		});
		await vi.advanceTimersByTimeAsync(5000);
		state.list.mockImplementationOnce(async () => {
			live.summaries = [summary('cmp-new'), { ...older, status: 'failed', finishedRuns: 2 }];
		});
		await vi.advanceTimersByTimeAsync(5000);
		await flushPromises();

		const row = wrapper.get(testId('agent-improve-model-cmp-old:openai/o3@c1'));
		expect(row.get(testId('agent-improve-model-ended')).text()).toBe(
			'agentComparison.status.failed',
		);
		expect(wrapper.find(testId('agent-improve-model-cmp-new:openai/gpt-4o@c1')).exists()).toBe(
			true,
		);
	});

	it('keeps an older run that completes after a newer one, with access to its report', async () => {
		vi.useFakeTimers();
		const older = summary('cmp-old', {
			status: 'running',
			finishedRuns: 1,
			createdAt: '2026-12-04T09:00:00.000Z',
			modelKeys: ['openai/o3@c1'],
		});
		const wrapper = await mountSection({
			summaries: [summary('cmp-new'), older],
			reports: { 'cmp-new': report('cmp-new') },
		});

		state.list.mockImplementationOnce(async () => {
			live.summaries = [summary('cmp-new'), { ...older, status: 'completed', finishedRuns: 2 }];
		});
		await vi.advanceTimersByTimeAsync(5000);
		await flushPromises();

		const row = wrapper.get(testId('agent-improve-model-cmp-old:openai/o3@c1'));
		expect(row.get(testId('agent-improve-model-ended')).text()).toBe(
			'agentComparison.status.completed',
		);
		// The newest completed comparison still gives the results.
		expect(wrapper.get(testId('agent-improve-model-now')).text()).toContain('gpt-4o-mini');
	});

	it('orders the runs by when they started, not by their place in the list', async () => {
		const wrapper = await mountSection({
			// The list comes back oldest first.
			summaries: [
				summary('cmp-old', { createdAt: '2026-12-01T10:00:00.000Z', modelKeys: ['openai/o3@c1'] }),
				summary('cmp-new'),
			],
			reports: { 'cmp-new': report('cmp-new') },
		});

		// The newest completed comparison gives the rows, not the first in the list.
		expect(wrapper.find(testId('agent-improve-model-cmp-new:openai/gpt-4o@c1')).exists()).toBe(
			true,
		);
		expect(state.load).not.toHaveBeenCalledWith('p-1', 'a-1', 'cmp-old');
	});

	it('keeps the rows of the same model in two comparisons apart, in any order of finishing', async () => {
		vi.useFakeTimers();
		// Both comparisons test gpt-4o. The older one still runs.
		const older = summary('cmp-old', {
			status: 'running',
			finishedRuns: 1,
			createdAt: '2026-12-04T09:00:00.000Z',
		});
		const wrapper = await mountSection({
			summaries: [summary('cmp-new', { status: 'running', finishedRuns: 1 }), older],
		});
		const oldRow = () => wrapper.find(testId('agent-improve-model-cmp-old:openai/gpt-4o@c1'));
		const newRow = () => wrapper.find(testId('agent-improve-model-cmp-new:openai/gpt-4o@c1'));
		expect(oldRow().exists()).toBe(true);
		expect(newRow().exists()).toBe(true);

		// The newer comparison completes while the older one runs: its result shows.
		state.list.mockImplementationOnce(async () => {
			live.summaries = [summary('cmp-new'), older];
			live.reports = { 'cmp-new': report('cmp-new') };
		});
		await vi.advanceTimersByTimeAsync(5000);
		await flushPromises();
		expect(newRow().find(testId('agent-improve-model-running')).exists()).toBe(false);
		expect(newRow().text()).toContain('agentImprove.delta.up');
		expect(oldRow().find(testId('agent-improve-model-running')).exists()).toBe(true);

		// Then the older one fails on its final poll: its failure shows, and the result stays.
		state.list.mockImplementationOnce(async () => {
			live.summaries = [summary('cmp-new'), { ...older, status: 'failed', finishedRuns: 2 }];
		});
		await vi.advanceTimersByTimeAsync(5000);
		await flushPromises();
		expect(oldRow().get(testId('agent-improve-model-ended')).text()).toBe(
			'agentComparison.status.failed',
		);
		expect(newRow().text()).toContain('agentImprove.delta.up');
	});

	it('keeps two overlapping starts pending until each one shows, when the first callback arrives last', async () => {
		vi.useFakeTimers();
		const wrapper = await mountSection({
			summaries: [summary('cmp-1')],
			reports: { 'cmp-1': report('cmp-1') },
		});
		await wrapper.get(testId('agent-improve-try-another')).trigger('click');
		await wrapper.get(testId('agent-improve-try-another')).trigger('click');
		const first = state.openModalWithData.mock.calls[0][0] as {
			data: { onStarted: (id: string) => void };
		};
		const second = state.openModalWithData.mock.calls[1][0] as {
			data: { onStarted: (id: string) => void };
		};
		const pending = (id: string) => wrapper.find(testId(`agent-improve-model-${id}:pending`));
		const running = (id: string) => ({
			...summary(id, { status: 'running', finishedRuns: 0, modelKeys: [`openai/${id}@c1`] }),
		});

		// The second start ends first. The list does not show it yet.
		second.data.onStarted('cmp-b');
		await flushPromises();
		// The first callback arrives last. It does not replace the newer start.
		first.data.onStarted('cmp-a');
		await flushPromises();
		expect(pending('cmp-a').exists()).toBe(true);
		expect(pending('cmp-b').exists()).toBe(true);

		// The list shows the first run only. The second start still waits, and polling goes on.
		state.list.mockImplementationOnce(async () => {
			live.summaries = [running('cmp-a'), summary('cmp-1')];
		});
		await vi.advanceTimersByTimeAsync(5000);
		await flushPromises();
		expect(pending('cmp-a').exists()).toBe(false);
		expect(pending('cmp-b').exists()).toBe(true);
		expect(wrapper.find(testId('agent-improve-model-cmp-a:openai/cmp-a@c1')).exists()).toBe(true);

		state.list.mockImplementation(async () => {
			live.summaries = [running('cmp-b'), running('cmp-a'), summary('cmp-1')];
		});
		await vi.advanceTimersByTimeAsync(5000);
		await flushPromises();
		expect(pending('cmp-b').exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-model-cmp-b:openai/cmp-b@c1')).exists()).toBe(true);
		expect(wrapper.find(testId('agent-improve-start-error')).exists()).toBe(false);
	});

	it('ends only the wait of a start that does not show, and Retry waits for it again', async () => {
		vi.useFakeTimers();
		const wrapper = await mountSection({
			summaries: [summary('cmp-1')],
			reports: { 'cmp-1': report('cmp-1') },
		});
		await wrapper.get(testId('agent-improve-try-another')).trigger('click');
		const { data } = state.openModalWithData.mock.calls[0][0] as {
			data: { onStarted: (id: string) => void };
		};
		data.onStarted('cmp-a');
		await flushPromises();
		// A second start, three polls later, has its own wait.
		await vi.advanceTimersByTimeAsync(5000 * 3);
		data.onStarted('cmp-b');
		await flushPromises();
		await vi.advanceTimersByTimeAsync(5000);
		await flushPromises();

		// cmp-a reaches its limit first. The tab shows the error with Retry.
		await vi.advanceTimersByTimeAsync(5000);
		await flushPromises();
		expect(wrapper.find(testId('agent-improve-start-error')).exists()).toBe(true);

		state.list.mockImplementation(async () => {
			live.summaries = [
				summary('cmp-a', { status: 'running', finishedRuns: 0, modelKeys: ['openai/o3@c1'] }),
				summary('cmp-b', {
					status: 'running',
					finishedRuns: 0,
					modelKeys: ['anthropic/claude-sonnet-4@c2'],
				}),
				summary('cmp-1'),
			];
		});
		await wrapper.get(testId('agent-improve-start-retry')).trigger('click');
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-start-error')).exists()).toBe(false);
		expect(wrapper.find(testId('agent-improve-model-cmp-a:openai/o3@c1')).exists()).toBe(true);
		expect(
			wrapper.find(testId('agent-improve-model-cmp-b:anthropic/claude-sonnet-4@c2')).exists(),
		).toBe(true);
	});

	it('keeps a started run that the list first shows as failed, after a newer one completed', async () => {
		vi.useFakeTimers();
		const wrapper = await mountSection({
			summaries: [summary('cmp-1', { createdAt: '2026-12-04T08:00:00.000Z' })],
			reports: { 'cmp-1': report('cmp-1') },
		});
		await wrapper.get(testId('agent-improve-try-another')).trigger('click');
		const { data } = state.openModalWithData.mock.calls[0][0] as {
			data: { onStarted: (id: string) => void };
		};
		data.onStarted('cmp-started');
		await flushPromises();

		// A newer comparison completes, and the started one first shows as failed.
		state.list.mockImplementation(async () => {
			live.summaries = [
				summary('cmp-newer', { createdAt: '2026-12-04T11:00:00.000Z' }),
				summary('cmp-started', {
					status: 'failed',
					createdAt: '2026-12-04T09:00:00.000Z',
					modelKeys: ['openai/o3@c1'],
				}),
				summary('cmp-1', { createdAt: '2026-12-04T08:00:00.000Z' }),
			];
			live.reports = { ...live.reports, 'cmp-newer': report('cmp-newer') };
		});
		await vi.advanceTimersByTimeAsync(5000);
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-model-cmp-started:pending')).exists()).toBe(false);
		expect(
			wrapper
				.get(testId('agent-improve-model-cmp-started:openai/o3@c1'))
				.get(testId('agent-improve-model-ended'))
				.text(),
		).toBe('agentComparison.status.failed');
	});

	it('shows the applied row once when its comparison becomes history after a newer result without its model', async () => {
		vi.useFakeTimers();
		const running = summary('cmp-1', { status: 'running', finishedRuns: 1 });
		const wrapper = await mountSection({ summaries: [running] });

		state.list.mockImplementationOnce(async () => {
			live.summaries = [summary('cmp-1')];
			live.reports = { 'cmp-1': report('cmp-1') };
		});
		await vi.advanceTimersByTimeAsync(5000);
		await flushPromises();
		const key = testId('agent-improve-model-cmp-1:openai/gpt-4o@c1');
		await choose(wrapper.get(key), 'apply');
		await flushPromises();

		// A newer comparison completes without gpt-4o. cmp-1, seen running, becomes history.
		state.list.mockImplementation(async () => {
			live.summaries = [
				summary('cmp-2', { createdAt: '2026-12-04T12:00:00.000Z', modelKeys: ['openai/o3@c1'] }),
				summary('cmp-1'),
			];
			live.reports = {
				...live.reports,
				'cmp-2': {
					...report('cmp-2'),
					models: [
						aggregate('openai/gpt-4o-mini@c1', { isBaseline: true, meanCostUsd: 0.01 }),
						aggregate('openai/o3@c1'),
					],
				},
			};
		});
		// The user opens a report and comes back, which loads the list again.
		route.query.comparison = 'cmp-1';
		await flushPromises();
		delete route.query.comparison;
		await flushPromises();
		await vi.advanceTimersByTimeAsync(0);
		await flushPromises();

		expect(wrapper.find(testId('agent-improve-model-cmp-2:openai/o3@c1')).exists()).toBe(true);
		expect(wrapper.findAll(key)).toHaveLength(1);
		expect(wrapper.get(key).get(testId('agent-improve-model-summary')).text()).toBe(
			'agentImprove.models.appliedShort',
		);
	});

	describe('in any order of start, complete, fail and cancel', () => {
		/** A small seeded random generator, so a failure names the seed that shows it. */
		const random = (seed: number) => () => {
			seed = (seed + 0x6d2b79f5) | 0;
			let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
		const MODEL = 'openai/gpt-4o@c1';
		const IDS = ['cmp-a', 'cmp-b', 'cmp-c'] as const;
		type Final = 'completed' | 'failed' | 'cancelled';

		it.each(Array.from({ length: 30 }, (_, seed) => seed + 1))(
			'shows one row per comparison and model, and the applied row once (seed %i)',
			async (seed) => {
				vi.useFakeTimers();
				const next = random(seed);
				const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)];

				// Each comparison starts, then ends. Some show in the list only when they end.
				const runs = new Map<
					string,
					{ createdAt: string; status: 'running' | Final; hidden: boolean }
				>();
				const events: Array<{ id: string; kind: 'start' | 'end' }> = [];
				const left = IDS.map((id) => ({ id, steps: ['start', 'end'] as Array<'start' | 'end'> }));
				while (left.some((run) => run.steps.length)) {
					const run = pick(left.filter((item) => item.steps.length));
					events.push({ id: run.id, kind: run.steps.shift()! });
				}

				state.list.mockImplementation(async () => {
					const listed = [...runs.entries()].filter(([, run]) => !run.hidden);
					live.summaries = listed.map(([id, run]) =>
						summary(id, {
							status: run.status,
							createdAt: run.createdAt,
							finishedRuns: run.status === 'running' ? 1 : 4,
						}),
					);
					live.reports = Object.fromEntries(
						listed.filter(([, run]) => run.status === 'completed').map(([id]) => [id, report(id)]),
					);
				});
				const wrapper = await mountSection();
				// The modal gives the same start callback each time, so keep the first one.
				await wrapper.get(testId('agent-improve-try-another')).trigger('click');
				const { data } = state.openModalWithData.mock.calls[0][0] as {
					data: { onStarted: (id: string) => void };
				};
				const start = data.onStarted;
				let applied = false;
				let order = 0;

				for (const event of events) {
					if (event.kind === 'start') {
						order += 1;
						runs.set(event.id, {
							createdAt: new Date(Date.UTC(2026, 11, 4, 10, order)).toISOString(),
							status: 'running',
							hidden: next() < 0.5,
						});
						start(event.id);
					} else {
						const run = runs.get(event.id)!;
						run.status = pick(['completed', 'failed', 'cancelled'] as const);
						run.hidden = false;
					}
					await vi.advanceTimersByTimeAsync(5000);
					await flushPromises();

					// Apply the model of the newest result once, when there is one.
					const resultRows = wrapper.findAll('[data-test-id^="agent-improve-model-cmp-"]');
					if (!applied && next() < 0.5) {
						const target = resultRows.find(
							(row) =>
								row.attributes('data-test-id')?.endsWith(MODEL) &&
								!row.find(testId('agent-improve-model-running')).exists() &&
								!row.find(testId('agent-improve-model-ended')).exists(),
						);
						if (target) {
							await choose(target, 'apply');
							await flushPromises();
							applied = true;
						}
					}

					if (!wrapper.find(testId('agent-improve-landing')).exists()) continue;
					const keys = wrapper
						.findAll('[data-test-id^="agent-improve-model-cmp-"]')
						.map((row) => row.attributes('data-test-id'));
					// No key shows twice.
					expect(new Set(keys).size, `seed ${seed}`).toBe(keys.length);
					// Every comparison that this page started has one row for the model, or its
					// pending row while the list does not show it yet.
					for (const id of runs.keys()) {
						const shown = keys.filter(
							(key) =>
								key === `agent-improve-model-${id}:${MODEL}` ||
								key === `agent-improve-model-${id}:pending`,
						);
						expect(shown, `seed ${seed}, ${id}`).toHaveLength(1);
					}
					// The applied row shows once at most.
					const appliedRows = wrapper
						.findAll(testId('agent-improve-model-summary'))
						.filter((item) => item.text() === 'agentImprove.models.appliedShort');
					expect(appliedRows.length, `seed ${seed}`).toBeLessThanOrEqual(1);
				}
			},
		);
	});
});
