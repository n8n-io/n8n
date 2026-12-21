/* eslint-disable import-x/no-extraneous-dependencies -- test-only Vue mounting */
import type { ModelComparisonReport } from '@n8n/api-types';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AgentModelComparisonReport from '@/features/agents/components/AgentModelComparisonReport.vue';

const state = vi.hoisted(() => ({
	reports: {} as Record<string, unknown>,
	load: vi.fn(),
	cancel: vi.fn(),
	routerPush: vi.fn(),
	showError: vi.fn(),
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
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError: state.showError }) }));
vi.mock('@/features/agents/agentComparisons.store', () => ({
	useAgentComparisonsStore: () => ({
		reportFor: (agentId: string, id: string) =>
			agentId === 'a-1' ? (state.reports[id] as ModelComparisonReport | undefined) : undefined,
		load: state.load,
		cancel: state.cancel,
	}),
}));
vi.mock('@/features/agents/composables/useComparisonPolling', async (importOriginal) => ({
	isPermanentError: (
		await importOriginal<typeof import('@/features/agents/composables/useComparisonPolling')>()
	).isPermanentError,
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
			meanLatencyMs: 1000,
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
			byModel: {
				'openai/gpt-4o-mini@c1': [
					{
						runId: 'r1',
						repeatIndex: 0,
						status: 'completed',
						verdict: 'achieved',
						sessionId: 'session-1',
					},
				],
			},
		},
	],
	...overrides,
});

async function mountReport(current: ModelComparisonReport | null = report(), embedded = false) {
	state.reports = current ? { 'cmp-1': current } : {};
	const wrapper = mount(AgentModelComparisonReport, {
		props: { projectId: 'p-1', agentId: 'a-1', comparisonId: 'cmp-1', embedded },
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
		state.pollingStart.mockReset();
		state.pollingStop.mockReset();
	});

	it('starts polling the report when the page opens', async () => {
		await mountReport();

		expect(state.pollingStart).toHaveBeenCalledTimes(1);
		await state.pollingFetch?.();
		expect(state.load).toHaveBeenCalledWith('p-1', 'a-1', 'cmp-1');
	});

	it('shows the status, the progress, the table of models and the cases', async () => {
		const wrapper = await mountReport();

		expect(wrapper.get('[data-test-id="comparison-status"]').text()).toContain(
			'agentComparison.status.completed',
		);
		expect(wrapper.get('[data-test-id="comparison-progress"]').text()).toContain(
			'agentComparison.report.progress:{"finished":4,"total":4}',
		);
		expect(wrapper.findAll('[data-test-id="comparison-row"]')).toHaveLength(1);
		expect(wrapper.findAll('[data-test-id="comparison-case-row"]')).toHaveLength(1);
	});

	it('offers Cancel while the comparison runs, and cancels it', async () => {
		const wrapper = await mountReport(report({ status: 'running', finishedRuns: 1 }));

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

	it('shows only the reason for a skipped case with no title', async () => {
		const wrapper = await mountReport(
			report({
				skipped: [
					{ goldCaseId: 'g9', threadId: 't9', caseTitle: '', reason: 'You cannot open it.' },
				],
			}),
		);

		const item = wrapper.get('[data-test-id="comparison-skipped-case"]');
		expect(item.text()).toBe('You cannot open it.');
	});

	it('shows no skipped section when no case was skipped', async () => {
		const wrapper = await mountReport();

		expect(wrapper.find('[data-test-id="comparison-skipped"]').exists()).toBe(false);
	});

	it('opens the replayed session of a run', async () => {
		const wrapper = await mountReport();

		await wrapper.get('[data-test-id="comparison-run"] button').trigger('click');

		expect(state.routerPush).toHaveBeenCalledWith({
			name: 'AgentSessionDetailView',
			params: { projectId: 'p-1', agentId: 'a-1', threadId: 'session-1' },
		});
	});

	it('asks to go back to the list of comparisons', async () => {
		const wrapper = await mountReport();

		await wrapper.get('[data-test-id="comparison-back"]').trigger('click');

		expect(wrapper.emitted('back')).toHaveLength(1);
	});

	it('shows no report and no number before the first report arrives', async () => {
		const wrapper = await mountReport(null);

		expect(wrapper.find('[data-test-id="comparison-row"]').exists()).toBe(false);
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

	it('shows the error once while polling retries a passing failure', async () => {
		state.load.mockRejectedValue(Object.assign(new Error('offline'), { httpStatusCode: 503 }));
		const wrapper = await mountReport(null);

		for (let i = 0; i < 3; i++) await state.pollingFetch?.().catch(() => {});
		await flushPromises();

		expect(state.showError).toHaveBeenCalledTimes(1);
		expect(state.pollingStop).not.toHaveBeenCalled();
		expect(wrapper.find('[data-test-id="comparison-load-error"]').exists()).toBe(false);
	});

	it('stops polling on a missing report, and shows one error with Retry', async () => {
		state.load.mockRejectedValue(Object.assign(new Error('not found'), { httpStatusCode: 404 }));
		const wrapper = await mountReport(null);

		await state.pollingFetch?.().catch(() => {});
		await flushPromises();

		expect(state.showError).toHaveBeenCalledTimes(1);
		expect(state.pollingStop).toHaveBeenCalled();
		expect(wrapper.find('[data-test-id="comparison-load-error"]').exists()).toBe(true);

		state.pollingStart.mockClear();
		await wrapper.get('[data-test-id="comparison-load-retry"]').trigger('click');

		expect(state.pollingStart).toHaveBeenCalledTimes(1);
		expect(wrapper.find('[data-test-id="comparison-load-error"]').exists()).toBe(false);
	});
	it('stops polling on a missing report also when a running report is cached, and shows one error with Retry', async () => {
		state.load.mockRejectedValue(Object.assign(new Error('not found'), { httpStatusCode: 404 }));
		const wrapper = await mountReport(report({ status: 'running', finishedRuns: 1 }));

		for (let i = 0; i < 3; i++) await state.pollingFetch?.().catch(() => {});
		await flushPromises();

		expect(state.pollingStop).toHaveBeenCalled();
		expect(state.showError).toHaveBeenCalledTimes(1);
		expect(wrapper.find('[data-test-id="comparison-load-error"]').exists()).toBe(true);
		// The cached report does not show next to the error.
		expect(wrapper.find('[data-test-id="comparison-status"]').exists()).toBe(false);
		expect(wrapper.find('[data-test-id="comparison-cancel"]').exists()).toBe(false);

		state.pollingStart.mockClear();
		await wrapper.get('[data-test-id="comparison-load-retry"]').trigger('click');

		expect(state.pollingStart).toHaveBeenCalledTimes(1);
		expect(wrapper.find('[data-test-id="comparison-load-error"]').exists()).toBe(false);
	});

	it('keeps polling with a cached report on a passing error or a rate limit', async () => {
		const wrapper = await mountReport(report({ status: 'running', finishedRuns: 1 }));

		for (const httpStatusCode of [503, 408, 429]) {
			state.load.mockRejectedValueOnce(Object.assign(new Error('busy'), { httpStatusCode }));
			await state.pollingFetch?.().catch(() => {});
		}
		await flushPromises();

		expect(state.pollingStop).not.toHaveBeenCalled();
		expect(state.showError).not.toHaveBeenCalled();
		expect(wrapper.find('[data-test-id="comparison-load-error"]').exists()).toBe(false);
	});

	it('shows no toast for a load that fails after the page closed', async () => {
		let failLoad: (error: Error) => void = () => {};
		state.load.mockImplementation(
			async () =>
				await new Promise((_, reject) => {
					failLoad = reject;
				}),
		);
		const wrapper = await mountReport(null);
		const pending = state.pollingFetch?.().catch(() => {});
		wrapper.unmount();

		failLoad(Object.assign(new Error('not found'), { httpStatusCode: 404 }));
		await pending;
		await flushPromises();

		expect(state.showError).not.toHaveBeenCalled();
	});

	it('does not open a replayed session in an embedded builder, because that would change the host route', async () => {
		const wrapper = await mountReport(report(), true);

		expect(wrapper.find('[data-test-id="comparison-run"] button').exists()).toBe(false);
		expect(wrapper.find('[data-test-id="comparison-run"]').exists()).toBe(true);
		expect(state.routerPush).not.toHaveBeenCalled();
	});

	it('ignores a late permanent error of an older request after Cancel loaded the report again', async () => {
		let failPoll: (error: Error) => void = () => {};
		state.load.mockImplementationOnce(
			async () =>
				await new Promise((_, reject) => {
					failPoll = reject;
				}),
		);
		const wrapper = await mountReport(report({ status: 'running', finishedRuns: 1 }));
		const poll = state.pollingFetch?.();

		// Cancel, and the newer load works.
		state.load.mockImplementationOnce(async () => {
			state.reports = { 'cmp-1': report({ status: 'cancelled' }) };
			return state.reports['cmp-1'];
		});
		await wrapper.get('[data-test-id="comparison-cancel"]').trigger('click');
		await flushPromises();

		failPoll(Object.assign(new Error('not found'), { httpStatusCode: 404 }));
		// The older request ends as a passing result, so the polling does not stop on it.
		await expect(poll).resolves.toEqual({ status: 'running' });
		await flushPromises();

		expect(state.pollingStop).not.toHaveBeenCalled();
		expect(state.showError).not.toHaveBeenCalled();
		expect(wrapper.find('[data-test-id="comparison-load-error"]').exists()).toBe(false);
	});

	it('ignores a late success of an older request after a newer one failed for good', async () => {
		let finishPoll: () => void = () => {};
		state.load.mockImplementationOnce(
			async () =>
				await new Promise((resolve) => {
					finishPoll = () => resolve(report());
				}),
		);
		const wrapper = await mountReport(report({ status: 'running', finishedRuns: 1 }));
		const older = state.pollingFetch?.();

		state.load.mockRejectedValueOnce(Object.assign(new Error('gone'), { httpStatusCode: 404 }));
		await state.pollingFetch?.().catch(() => {});
		await flushPromises();
		expect(wrapper.find('[data-test-id="comparison-load-error"]').exists()).toBe(true);

		finishPoll();
		await older;
		await flushPromises();

		// The error of the newest request stays, with one toast.
		expect(wrapper.find('[data-test-id="comparison-load-error"]').exists()).toBe(true);
		expect(state.showError).toHaveBeenCalledTimes(1);
	});

	it('shows a cancel error only when the cancel fails, not when the load after it fails', async () => {
		const wrapper = await mountReport(report({ status: 'running', finishedRuns: 1 }));
		state.load.mockRejectedValueOnce(Object.assign(new Error('busy'), { httpStatusCode: 503 }));

		await wrapper.get('[data-test-id="comparison-cancel"]').trigger('click');
		await flushPromises();

		expect(state.showError).not.toHaveBeenCalledWith(
			expect.anything(),
			'agentComparison.report.cancelError',
		);
	});
});
