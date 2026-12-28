/* eslint-disable import-x/no-extraneous-dependencies -- test-only Vue mounting */
import type { ModelComparisonReport } from '@n8n/api-types';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';

import { useAgentRunSidePane } from '@/features/agents/composables/useAgentRunSidePane';

import AgentModelComparisonReport from '@/features/agents/components/AgentModelComparisonReport.vue';

const state = vi.hoisted(() => ({
	reports: {} as Record<string, unknown>,
	load: vi.fn(),
	cancel: vi.fn(),
	replay: vi.fn(),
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
		replay: state.replay,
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
	trigger: 'manual',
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
			graded: 2,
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
			graded: 2,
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
			goldCaseId: 'g-1',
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
						costUsd: null,
						latencyMs: null,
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
						costUsd: null,
						latencyMs: null,
					},
				],
			},
		},
	],
	...overrides,
});

async function mountReport(current: ModelComparisonReport | null = report()) {
	state.reports = reactive(current ? { 'cmp-1': current } : {}) as Record<string, unknown>;
	const wrapper = mount(AgentModelComparisonReport, {
		props: { projectId: 'p-1', agentId: 'a-1', comparisonId: 'cmp-1' },
	});
	await flushPromises();
	return wrapper;
}

describe('AgentModelComparisonReport', () => {
	beforeEach(() => {
		state.reports = {};
		state.load.mockReset().mockImplementation(async () => state.reports['cmp-1']);
		state.cancel.mockReset().mockResolvedValue(true);
		state.replay.mockReset().mockResolvedValue({ id: 'cmp-1' });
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

	it('shows the page of the change for a finished comparison, with a row for each example', async () => {
		const wrapper = await mountReport(report({ status: 'completed' }));

		expect(wrapper.get('[data-test-id="agent-quality-change-detail"]').text()).toContain(
			'agentQuality.detail.title:{"model":"gpt-4.1"}',
		);
		const swap = wrapper.get('[data-test-id="agent-quality-detail-swap"]').text();
		expect(swap).toContain('gpt-4o-mini');
		expect(swap).toContain('gpt-4.1');
		expect(wrapper.findAll('[data-test-id="agent-quality-detail-example"]')).toHaveLength(1);
		expect(wrapper.find('[data-test-id="comparison-block"]').exists()).toBe(false);
	});

	it('shows what we found only when there is a sentence for it', async () => {
		const without = await mountReport();
		expect(without.text()).not.toContain('agentQuality.detail.found');

		const withText = mount(AgentModelComparisonReport, {
			props: { projectId: 'p-1', agentId: 'a-1', comparisonId: 'cmp-1', found: '81% cheaper' },
		});
		await flushPromises();
		expect(withText.text()).toContain('agentQuality.detail.found');
		expect(withText.text()).toContain('81% cheaper');
	});

	it('shows the result, the cost and the time of each model on each example', async () => {
		const base = report();
		const withNumbers = report({
			cases: [
				{
					...base.cases[0],
					byModel: {
						'openai/gpt-4o-mini@c1': [
							{
								...base.cases[0].byModel['openai/gpt-4o-mini@c1'][0],
								costUsd: 0.038,
								latencyMs: 370000,
							},
						],
						'openai/gpt-4.1@c1': [
							{
								...base.cases[0].byModel['openai/gpt-4.1@c1'][0],
								costUsd: 0.055,
								latencyMs: 407000,
							},
						],
					},
				},
			],
		});
		const wrapper = await mountReport(withNumbers);

		const row = wrapper.get('[data-test-id="agent-quality-detail-example"]').text();
		expect(row).toContain('agentQuality.detail.met');
		expect(row).toContain('agentQuality.detail.missed');
		expect(row).toContain('$0.038');
		expect(row).toContain('6m 10s');
		expect(row).toContain('$0.055');
		expect(row).toContain('6m 47s');
	});

	it('shows an unknown cost and time as unknown, not as zero', async () => {
		const wrapper = await mountReport();

		const row = wrapper.get('[data-test-id="agent-quality-detail-example"]').text();
		expect(row).toContain('agentQuality.landing.unknown');
		expect(row).not.toContain('$0');
	});

	it('opens the replayed session of the tried model from View, and stays on the page', async () => {
		const wrapper = await mountReport();
		const sidePane = useAgentRunSidePane();
		sidePane.close();

		await wrapper.get('[data-test-id="agent-quality-detail-view"]').trigger('click');

		expect(sidePane.openRun.value?.threadId).toBe('session-2');
		expect(state.routerPush).not.toHaveBeenCalled();
		sidePane.close();
	});

	it('turns View off for an example whose run has no session', async () => {
		const base = report();
		const noSession = report({
			cases: [
				{
					...base.cases[0],
					byModel: {
						...base.cases[0].byModel,
						'openai/gpt-4.1@c1': [
							{ ...base.cases[0].byModel['openai/gpt-4.1@c1'][0], sessionId: null },
						],
					},
				},
			],
		});
		const wrapper = await mountReport(noSession);

		expect(
			wrapper.get('[data-test-id="agent-quality-detail-view"]').attributes('disabled'),
		).toBeDefined();
	});

	it('goes back to the Quality home from the breadcrumb', async () => {
		const wrapper = await mountReport();

		await wrapper.get('[data-test-id="agent-quality-detail-back"]').trigger('click');

		expect(wrapper.emitted('back')).toHaveLength(1);
		expect(state.routerPush).not.toHaveBeenCalled();
	});

	describe('replay', () => {
		const replayingReport = () => {
			const base = report();
			const key = 'openai/gpt-4.1@c1';
			return report({
				status: 'running',
				cases: [
					{
						...base.cases[0],
						byModel: {
							...base.cases[0].byModel,
							[key]: [
								{
									...base.cases[0].byModel[key][0],
									runId: 'r3',
									status: 'running',
									verdict: null,
									sessionId: null,
								},
							],
						},
					},
				],
			});
		};

		it('replays one example from its button', async () => {
			const wrapper = await mountReport();

			await wrapper.get('[data-test-id="agent-quality-detail-replay"]').trigger('click');
			await flushPromises();

			expect(state.replay).toHaveBeenCalledWith('p-1', 'a-1', 'cmp-1', ['g-1']);
			expect(state.pollingStart).toHaveBeenCalled();
		});

		it('replays every example from Replay all', async () => {
			const wrapper = await mountReport();

			await wrapper.get('[data-test-id="agent-quality-detail-replay-all"]').trigger('click');
			await flushPromises();

			expect(state.replay).toHaveBeenCalledWith('p-1', 'a-1', 'cmp-1', undefined);
		});

		it('turns Replay off for an example that is no longer a gold case', async () => {
			const base = report();
			const wrapper = await mountReport(
				report({ cases: [{ ...base.cases[0], goldCaseId: null }] }),
			);

			expect(
				wrapper.get('[data-test-id="agent-quality-detail-replay"]').attributes('disabled'),
			).toBeDefined();
			expect(
				wrapper.get('[data-test-id="agent-quality-detail-replay-all"]').attributes('disabled'),
			).toBeDefined();
		});

		it('tells the user when the replay cannot start, and shows no lane', async () => {
			const error = new Error('This agent already has a model comparison running.');
			state.replay.mockRejectedValue(error);
			const wrapper = await mountReport();
			// Polling starts when the page opens. Only a replay that started would start it again.
			state.pollingStart.mockClear();

			await wrapper.get('[data-test-id="agent-quality-detail-replay"]').trigger('click');
			await flushPromises();

			expect(state.showError).toHaveBeenCalledWith(error, 'agentQuality.detail.replayError');
			expect(wrapper.find('[data-test-id="agent-quality-detail-lane"]').exists()).toBe(false);
			expect(state.pollingStart).not.toHaveBeenCalled();
		});

		it('keeps the page and shows a live lane while the example runs, with Stop in place of Replay', async () => {
			const wrapper = await mountReport();
			await wrapper.get('[data-test-id="agent-quality-detail-replay"]').trigger('click');
			await flushPromises();

			state.reports['cmp-1'] = replayingReport();
			await flushPromises();

			expect(wrapper.find('[data-test-id="agent-quality-change-detail"]').exists()).toBe(true);
			expect(wrapper.find('[data-test-id="comparison-block"]').exists()).toBe(false);
			expect(wrapper.findAll('[data-test-id="agent-quality-detail-lane"]')).toHaveLength(1);
			const button = wrapper.get('[data-test-id="agent-quality-detail-replay"]');
			expect(button.attributes('aria-label')).toContain('agentQuality.detail.stopLabel');
			// One job runs the examples, so Replay all waits for it.
			expect(
				wrapper.get('[data-test-id="agent-quality-detail-replay-all"]').attributes('disabled'),
			).toBeDefined();
		});

		it('stops the replay with Stop', async () => {
			const wrapper = await mountReport();
			await wrapper.get('[data-test-id="agent-quality-detail-replay"]').trigger('click');
			await flushPromises();
			state.reports['cmp-1'] = replayingReport();
			await flushPromises();

			await wrapper.get('[data-test-id="agent-quality-detail-replay"]').trigger('click');
			await flushPromises();

			expect(state.cancel).toHaveBeenCalledWith('p-1', 'a-1', 'cmp-1');
		});

		it('shows the result again when the replay ends', async () => {
			const wrapper = await mountReport();
			await wrapper.get('[data-test-id="agent-quality-detail-replay"]').trigger('click');
			await flushPromises();
			state.reports['cmp-1'] = replayingReport();
			await flushPromises();

			state.reports['cmp-1'] = report();
			await flushPromises();

			expect(wrapper.find('[data-test-id="agent-quality-detail-lane"]').exists()).toBe(false);
			expect(
				wrapper.get('[data-test-id="agent-quality-detail-replay"]').attributes('aria-label'),
			).toContain('agentQuality.detail.replayLabel');
		});

		it('ends the replay when a poll finds a final status', async () => {
			const wrapper = await mountReport();
			await wrapper.get('[data-test-id="agent-quality-detail-replay"]').trigger('click');
			await flushPromises();
			state.reports['cmp-1'] = replayingReport();
			await state.pollingFetch?.();
			await flushPromises();
			expect(wrapper.find('[data-test-id="agent-quality-change-detail"]').exists()).toBe(true);

			state.reports['cmp-1'] = report();
			await state.pollingFetch?.();
			await flushPromises();

			// A later run of the comparison shows its run tiles, not the lanes of a replay.
			state.reports['cmp-1'] = replayingReport();
			await flushPromises();
			expect(wrapper.find('[data-test-id="agent-quality-change-detail"]').exists()).toBe(false);
		});
	});

	it('keeps the numbers hidden while the comparison runs', async () => {
		const wrapper = await mountReport(report({ status: 'running', finishedRuns: 1 }));

		expect(wrapper.get('[data-test-id="comparison-block"]').attributes('data-revealed')).toBe(
			'false',
		);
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
