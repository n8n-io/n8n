/* eslint-disable import-x/no-extraneous-dependencies -- test-only Vue mounting */
import type { ModelComparisonReport } from '@n8n/api-types';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AgentModelPicker from '@/features/agents/components/AgentModelPicker.vue';
import { useAgentRunSidePane } from '@/features/agents/composables/useAgentRunSidePane';

import AgentModelComparisonReport from '@/features/agents/components/AgentModelComparisonReport.vue';

const state = vi.hoisted(() => ({
	reports: {} as Record<string, unknown>,
	load: vi.fn(),
	cancel: vi.fn(),
	routerPush: vi.fn(),
	showError: vi.fn(),
	showMessage: vi.fn(),
	pollingStart: vi.fn(),
	pollingStop: vi.fn(),
	pollingFetch: undefined as undefined | (() => Promise<{ status: string }>),
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, unknown> }) =>
			options?.interpolate ? `${key}:${JSON.stringify(options.interpolate)}` : key,
	}),
}));
vi.mock('vue-router', () => ({
	useRouter: () => ({ push: state.routerPush }),
}));
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: state.showError, showMessage: state.showMessage }),
}));
vi.mock('@/features/agents/agentComparisons.store', () => ({
	useAgentComparisonsStore: () => ({
		reports: state.reports,
		load: state.load,
		cancel: state.cancel,
	}),
}));
vi.mock('@/features/agents/agentSessions.store', () => ({
	useAgentSessionsStore: () => ({
		getThreadDetail: vi.fn(async () => ({ thread: {}, executions: [] })),
	}),
}));
vi.mock('@/features/agents/composables/useComparisonPolling', () => ({
	useComparisonPolling: (fetch: () => Promise<{ status: string }>) => {
		state.pollingFetch = fetch;
		return { polling: { value: false }, start: state.pollingStart, stop: state.pollingStop };
	},
}));

const report = (overrides: Partial<ModelComparisonReport> = {}): ModelComparisonReport => ({
	id: 'cmp-1',
	agentId: 'a-1',
	status: 'completed',
	baselineModelKey: 'openai/gpt-4o-mini@c1',
	repeats: 2,
	totalRuns: 4,
	finishedRuns: 4,
	createdAt: '2026-12-04T10:00:00.000Z',
	startedAt: '2026-12-04T10:00:01.000Z',
	finishedAt: '2026-12-04T10:05:00.000Z',
	error: null,
	skipped: [],
	models: [
		{
			modelKey: 'openai/gpt-4o-mini@c1',
			model: 'openai/gpt-4o-mini',
			isBaseline: true,
			runs: 2,
			achieved: 2,
			notAchieved: 0,
			inconclusive: 0,
			failed: 0,
			achievedRate: 1,
			costRuns: 2,
			meanCostUsd: 0.01,
			meanLatencyMs: 12000,
			meanTotalTokens: 100,
			meanDeviations: 0,
			totalDeviations: 0,
			meanJudgeCostUsd: null,
			delta: null,
		},
		{
			modelKey: 'openai/gpt-4.1@c1',
			model: 'openai/gpt-4.1',
			isBaseline: false,
			runs: 2,
			achieved: 1,
			notAchieved: 1,
			inconclusive: 0,
			failed: 0,
			achievedRate: 0.5,
			costRuns: 2,
			meanCostUsd: 0.01,
			meanLatencyMs: 8000,
			meanTotalTokens: 100,
			meanDeviations: 0,
			totalDeviations: 0,
			meanJudgeCostUsd: null,
			delta: null,
		},
	],
	cases: [
		{
			originalThreadId: 'thread-1',
			caseTitle: 'Where is my order?',
			goal: null,
			byModel: {
				'openai/gpt-4o-mini@c1': [
					{
						runId: 'r1',
						repeatIndex: 0,
						status: 'completed',
						verdict: 'achieved',
						sessionId: 'session-1',
						verdictReason: null,
					},
				],
				'openai/gpt-4.1@c1': [
					{
						runId: 'r2',
						repeatIndex: 0,
						status: 'completed',
						verdict: 'not_achieved',
						sessionId: 'session-2',
						verdictReason: null,
					},
				],
			},
		},
	],
	...overrides,
});

async function mountReport(current: ModelComparisonReport | null = report()) {
	state.reports = current ? { 'cmp-1': current } : {};
	const wrapper = mount(AgentModelComparisonReport, {
		props: { projectId: 'p-1', agentId: 'a-1', comparisonId: 'cmp-1' },
	});
	await flushPromises();
	return wrapper;
}

describe('AgentModelComparisonReport', () => {
	beforeEach(() => {
		state.reports = {};
		state.load.mockReset().mockResolvedValue(undefined);
		state.cancel.mockReset().mockResolvedValue(true);
		state.routerPush.mockReset();
		state.showError.mockReset();
		state.showMessage.mockReset();
		state.pollingStart.mockReset();
		state.pollingStop.mockReset();
	});

	it('starts polling the report when the page opens', async () => {
		await mountReport();

		expect(state.pollingStart).toHaveBeenCalledTimes(1);
		await state.pollingFetch?.();
		expect(state.load).toHaveBeenCalledWith('p-1', 'a-1', 'cmp-1');
	});

	it('says Compare next to the back button, and shows the comparison block and the cases', async () => {
		const wrapper = await mountReport();

		expect(wrapper.find('[data-test-id="comparison-back"]').exists()).toBe(true);
		expect(wrapper.get('[data-test-id="comparison-title"]').text()).toBe(
			'agentComparison.report.compareTitle',
		);
		expect(wrapper.get('[data-test-id="agent-run-rows-progress"]').text()).toContain(
			'agentRunRows.triedOn',
		);
		// A finished comparison needs no status or progress: the numbers say how it went.
		expect(wrapper.find('[data-test-id="comparison-status"]').exists()).toBe(false);
		expect(wrapper.find('[data-test-id="comparison-progress"]').exists()).toBe(false);
		const rows = wrapper.get('[data-test-id="agent-run-rows"]');
		expect(rows.attributes('data-mode')).toBe('compare');
		expect(rows.text()).toContain('gpt-4o-mini');
		expect(rows.text()).toContain('gpt-4.1');
		expect(wrapper.findAll('[data-test-id="agent-run-row"]')).toHaveLength(1);
		// One candidate: the "Trying" header is a plain chip, not a menu.
		expect(wrapper.findComponent(AgentModelPicker).exists()).toBe(false);
	});

	it('reveals the numbers when every row has finished, and marks the better value only', async () => {
		const wrapper = await mountReport();

		expect(wrapper.get('[data-test-id="comparison-block"]').attributes('data-revealed')).toBe(
			'true',
		);
		// The totals mark the better value of each row; a tie marks none.
		const better = (total: string) =>
			wrapper
				.findAll(`[data-total="${total}"] [data-test-id="agent-run-rows-total-value"]`)
				.map((value) => value.attributes('data-better') === 'true');
		expect(better('reached')).toEqual([true, false]);
		expect(better('time')).toEqual([false, true]);
	});

	it('keeps the numbers hidden while the comparison runs', async () => {
		const wrapper = await mountReport(report({ status: 'running', finishedRuns: 1 }));

		expect(wrapper.get('[data-test-id="comparison-block"]').attributes('data-revealed')).toBe(
			'false',
		);
	});

	it('states plainly that the tried model missed a goal, with no switch', async () => {
		const wrapper = await mountReport();

		const callout = wrapper.get('[data-test-id="agent-quality-callout"]');
		expect(callout.text()).toContain('agentComparison.verdict.missed');
		expect(wrapper.find('[data-test-id="comparison-switch"]').exists()).toBe(false);
	});

	it('offers a switch when the tried model reaches as many goals for less, and emits it', async () => {
		const base = report();
		const [now, trying] = base.models;
		const wrapper = await mountReport(
			report({
				models: [now, { ...trying, achieved: now.achieved, meanCostUsd: 0 }],
			}),
		);

		expect(wrapper.get('[data-test-id="agent-quality-callout"]').text()).toContain(
			'agentComparison.verdict.lowerCost',
		);
		await wrapper.get('[data-test-id="comparison-switch"]').trigger('click');
		expect(wrapper.emitted('apply')?.[0]?.[0]).toEqual(
			expect.objectContaining({ type: 'model', modelKey: trying.modelKey, result: 'lowerCost' }),
		);
		expect(state.showMessage).not.toHaveBeenCalled();
	});

	it('keeps a higher cost in the callout of a faster model, and still offers the switch', async () => {
		const base = report();
		const [now, trying] = base.models;
		const wrapper = await mountReport(
			report({
				models: [
					now,
					{
						...trying,
						achieved: now.achieved,
						meanCostUsd: (now.meanCostUsd ?? 0) * 1.02,
						meanLatencyMs: (now.meanLatencyMs ?? 0) / 2,
					},
				],
			}),
		);

		expect(wrapper.get('[data-test-id="agent-quality-callout"]').text()).toContain(
			'agentComparison.verdict.fasterSlightCost',
		);
		await wrapper.get('[data-test-id="comparison-switch"]').trigger('click');
		expect(wrapper.emitted('apply')?.[0]?.[0]).toEqual(
			expect.objectContaining({ result: 'faster' }),
		);
	});

	it('offers a switch for the candidate when more than two models were compared', async () => {
		const base = report();
		const third = { ...base.models[1], modelKey: 'openai/o3@c1', model: 'openai/o3' };
		const wrapper = await mountReport(report({ models: [...base.models, third] }));

		expect(wrapper.findComponent(AgentModelPicker).props('options')).toHaveLength(2);
		expect(wrapper.get('[data-test-id="agent-run-rows"]').text()).toContain('gpt-4.1');
	});

	it('offers Cancel while the comparison runs, and cancels it', async () => {
		const wrapper = await mountReport(report({ status: 'running', finishedRuns: 1 }));

		expect(wrapper.get('[data-test-id="comparison-status"]').text()).toContain(
			'agentComparison.status.running',
		);
		expect(wrapper.get('[data-test-id="comparison-progress"]').text()).toContain(
			'agentComparison.report.progress:{"finished":1,"total":4}',
		);
		await wrapper.get('[data-test-id="comparison-cancel"]').trigger('click');
		await flushPromises();

		expect(state.cancel).toHaveBeenCalledWith('p-1', 'a-1', 'cmp-1');
		expect(state.load).toHaveBeenCalledWith('p-1', 'a-1', 'cmp-1');
	});

	it.each(['completed', 'failed', 'cancelled'] as const)(
		'offers no Cancel for a comparison that is %s',
		async (status) => {
			const wrapper = await mountReport(report({ status }));

			expect(wrapper.find('[data-test-id="comparison-cancel"]').exists()).toBe(false);
		},
	);

	it('shows why a comparison failed', async () => {
		const wrapper = await mountReport(
			report({ status: 'failed', error: 'The server restarted during the comparison.' }),
		);

		expect(wrapper.get('[data-test-id="comparison-error"]').text()).toContain(
			'The server restarted during the comparison.',
		);
	});

	it('lists the cases that were skipped, with their reason', async () => {
		const wrapper = await mountReport(
			report({
				skipped: [
					{
						goldCaseId: 'g9',
						threadId: 't9',
						caseTitle: 'Where is my parcel?',
						reason: 'The session has no clear goal.',
					},
				],
			}),
		);

		const skipped = wrapper.get('[data-test-id="comparison-skipped"]');
		expect(skipped.text()).toContain('agentComparison.report.skipped');
		expect(skipped.findAll('[data-test-id="comparison-skipped-case"]')).toHaveLength(1);
		expect(skipped.text()).toContain('Where is my parcel?');
		expect(skipped.text()).toContain('The session has no clear goal.');
	});

	it('shows no skipped section when no case was skipped', async () => {
		const wrapper = await mountReport();

		expect(wrapper.find('[data-test-id="comparison-skipped"]').exists()).toBe(false);
	});

	it('opens the replayed session of a run read-only in the side pane, and stays on the page', async () => {
		const wrapper = await mountReport();
		const sidePane = useAgentRunSidePane();
		sidePane.close();

		await wrapper
			.get('[data-test-id="agent-run-row-cell"][data-column="openai/gpt-4o-mini@c1"]')
			.trigger('click');

		expect(sidePane.openRun.value?.threadId).toBe('session-1');
		expect(state.routerPush).not.toHaveBeenCalled();
		sidePane.close();
	});

	it('goes back to the Quality home from the back button', async () => {
		const wrapper = await mountReport();

		await wrapper.get('[data-test-id="comparison-back"]').trigger('click');

		expect(wrapper.emitted('back')).toHaveLength(1);
		expect(state.routerPush).not.toHaveBeenCalled();
	});

	it('shows no report and no number before the first report arrives', async () => {
		const wrapper = await mountReport(null);

		expect(wrapper.find('[data-test-id="comparison-block"]').exists()).toBe(false);
		expect(wrapper.find('[data-test-id="comparison-progress"]').exists()).toBe(false);
	});

	it('shows an error when the report cannot be loaded', async () => {
		const error = new Error('Comparison "cmp-1" not found');
		state.load.mockRejectedValue(error);
		await mountReport(null);

		await state.pollingFetch?.().catch(() => {});
		await flushPromises();

		expect(state.showError).toHaveBeenCalledWith(error, 'agentComparison.report.loadError');
	});
});
